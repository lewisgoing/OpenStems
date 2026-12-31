"""Stem Fission adapter: model classes from Meta's stem-fission, inference by the shared runner.

A Stem Fission model is an audio encoder and one or more separators, each in a file of its
own. The encoder turns a chunk into features; a separator masks the chunk's spectrogram with
them. The large model has one separator per stem and takes ``other`` as what is left of the
mix; the small one separates all four stems at once.

Off CUDA the separators' attention runs in slices (`SlicedAttention`): at full precision the
large model's attention matrices come to more than 30 GB for one chunk, which no Mac's
memory budget holds.

The package's own ``StemSeparator`` is not used: it has no progress, cancel or memory
backoff. Its chunking is the runner's (8-second chunks, reflected edges, a fade of a tenth of
a chunk), except that it hands the encoder the last, short chunks of a song unpadded, which
the runner is asked to do as well (``pad_short``). ``scripts/null_test.py`` compares the two.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import torch
import torch.nn.functional as F

from openstems.catalog.store import ModelStore
from openstems.domain.model import ModelSpec
from openstems.domain.quality import RunSettings
from openstems.engines.base import CancelToken, ProgressFn
from openstems.engines.device import empty_cache, is_gpu
from openstems.engines.runner import demix, use_half_precision
from openstems.engines.stft_fallback import ensure_stft
from openstems.engines.torch_common import EngineError, load_device, load_state_dict

# The build for AMD cards carries PyTorch 2.9, which the package does not support.
NOT_IN_THIS_BUILD = (
    "{name}: Stem Fission is not part of this engine build. It needs PyTorch 2.11 or later."
)


# The most attention weights (rows x heads x queries x keys) one call may hold: 1 GB at
# full precision.
ATTENTION_ELEMENTS = 2**28


class SlicedAttention:
    """``torch.nn.functional`` as the package's separator sees it, with one difference: off
    CUDA, ``scaled_dot_product_attention`` takes a large batch a few rows at a time.

    The separator attends within each row of its batch (a frame, or a band) and the rows do
    not see each other, so the slices give what one call gives. One call builds every row's
    attention matrix at once: for the large model at full precision that is 5 to 7 GB each
    for the matrix, its softmax and their sum with the bias, several times per layer. On
    CUDA the package's own call is left as it is.

    Measured on an M1 Max with 32 GB, the large model, one 8-second chunk and one separator:
    156 s in one call (38 GB held by the GPU driver, swapping), 17 s sliced (17 GB held,
    under 8 GB of it in use). Handing the cache back after every slice holds 12 GB and takes
    25 s.
    """

    def __init__(self, functional: Any, limit: int = ATTENTION_ELEMENTS) -> None:
        self._functional = functional
        self.limit = limit

    def __getattr__(self, name: str) -> Any:
        return getattr(self._functional, name)

    def scaled_dot_product_attention(
        self, query: torch.Tensor, key: torch.Tensor, value: torch.Tensor, **kwargs: Any
    ) -> torch.Tensor:
        attend = self._functional.scaled_dot_product_attention
        rows = query.shape[0]
        per_row = query[0].numel() // query.shape[-1] * key.shape[-2]
        step = max(1, self.limit // max(1, per_row))
        if query.device.type == "cuda" or query.dim() != 4 or step >= rows:
            return attend(query, key, value, **kwargs)
        out = torch.cat(
            [
                attend(query[i : i + step], key[i : i + step], value[i : i + step], **kwargs)
                for i in range(0, rows, step)
            ]
        )
        # The Apple GPU keeps every freed block for reuse, and the separator's are large and
        # of many sizes: unless they are handed back as it goes, the cache grows past the
        # machine's memory and the run swaps.
        empty_cache(query.device)
        return out


def _package() -> Any:
    try:
        import stem_fission.encoder
        import stem_fission.models
        import stem_fission.separator
    except ImportError:
        return None
    # Only the separator's own lookups of `F` go through the slicing; nothing else changes.
    if not isinstance(stem_fission.separator.F, SlicedAttention):
        stem_fission.separator.F = SlicedAttention(stem_fission.separator.F)
    return stem_fission


def _build(module: type[torch.nn.Module], config: Any, state: dict[str, Any]) -> torch.nn.Module:
    """``module(config)`` holding ``state``. The module is built without memory of its own
    and takes over the checkpoint's tensors, so the weights are never held twice."""
    with torch.device("meta"):
        built = module(config)
    built.load_state_dict(state, strict=True, assign=True)
    state.clear()
    return built.eval().requires_grad_(False)


def stem_names(released: Any, spec: ModelSpec) -> dict[str, str]:
    """The catalog's name for each of the package's stems. The catalog lists them in the
    order of the package's ``stems`` and may rename them (the de-reverb model's "vocals" is
    "dry"). A separator's own output order is another matter: it is mapped through this."""
    if len(spec.stems) != len(released.stems):
        raise EngineError(
            f"{spec.id}: the model emits {list(released.stems)} but the catalog names "
            f"{list(spec.stems)}"
        )
    return dict(zip(released.stems, spec.stems, strict=True))


class StemFissionModel:
    """An encoder and its separators on a device, run through the shared chunked runner."""

    def __init__(
        self,
        spec: ModelSpec,
        encoder: torch.nn.Module,
        separators: list[tuple[tuple[str, ...], torch.nn.Module]],
        residual: str | None,
        device: torch.device,
    ) -> None:
        self.spec = spec
        self.device = device
        self.encoder: torch.nn.Module | None = encoder
        # Each separator with the catalog's names of the stems it returns, in its order.
        self.separators = separators
        self.residual = residual
        self.vram_bytes = 0
        if is_gpu(device):
            modules = [encoder, *(module for _, module in separators)]
            self.vram_bytes = sum(
                p.numel() * p.element_size() for m in modules for p in m.parameters()
            )

    def separate(
        self,
        mix: np.ndarray,
        settings: RunSettings,
        progress: ProgressFn | None = None,
        cancel: CancelToken | None = None,
        only: frozenset[str] | None = None,
    ) -> dict[str, np.ndarray]:
        encoder = self.encoder
        if encoder is None:
            raise EngineError(f"{self.spec.id}: model was unloaded")
        wanted = [name for name in self.spec.stems if only is None or name in only]
        if not wanted:
            return {}
        # The residual is the mix less every separated stem, so it needs all of them.
        everything = self.residual in wanted
        active = [
            (names, module)
            for names, module in self.separators
            if everything or not set(names).isdisjoint(wanted)
        ]
        emitted = [name for names, _ in active for name in names]
        chunk_size = settings.chunk_size
        passes = settings.refine_passes

        def model_fn(chunk: torch.Tensor) -> torch.Tensor:
            samples = chunk.shape[-1]
            features = encoder(chunk)
            if samples < chunk_size:
                mode = "reflect" if samples > chunk_size // 2 else "constant"
                chunk = F.pad(chunk, (0, chunk_size - samples), mode=mode)
            estimates = [module(chunk, features, passes) for _, module in active]
            return torch.cat(estimates, dim=1)[..., :samples]

        half = settings.precision == "fp16" and use_half_precision(self.device)
        tensor = torch.from_numpy(np.ascontiguousarray(mix, dtype=np.float32))
        try:
            out = demix(
                model_fn,
                tensor,
                num_stems=len(emitted),
                chunk_size=chunk_size,
                num_overlap=settings.num_overlap,
                batch_size=settings.batch_size,
                device=self.device,
                # bfloat16, as the package runs on CUDA: half precision's own range is too
                # small for the model's normalization layers.
                autocast=half,
                autocast_dtype=torch.bfloat16,
                pad_short=False,
                progress=progress,
                cancel=cancel,
            )
        finally:
            empty_cache(self.device)
        stems = {name: out[k].numpy() for k, name in enumerate(emitted)}
        if everything:
            assert self.residual is not None
            rest = np.array(mix, dtype=np.float32)
            for audio in stems.values():
                rest -= audio
            stems[self.residual] = rest
        return {name: np.ascontiguousarray(stems[name]) for name in wanted}

    def unload(self) -> None:
        self.encoder = None
        self.separators = []
        empty_cache(self.device)


class StemFissionEngine:
    name = "stem-fission"

    def load(
        self, spec: ModelSpec, store: ModelStore, device: str | None = None
    ) -> StemFissionModel:
        package = _package()
        if package is None:
            raise EngineError(NOT_IN_THIS_BUILD.format(name=spec.name))
        released = package.models.MODELS.get(spec.variation or "")
        if released is None:
            raise EngineError(f"{spec.id}: stem-fission has no model {spec.variation!r}")
        ours = stem_names(released, spec)
        store.require(spec)
        paths = {file.name: store.file_path(spec, file) for file in spec.weights}
        missing = {released.encoder_weights, *released.separator_weights.values()} - set(paths)
        if missing:
            raise EngineError(f"{spec.id}: the catalog lacks {', '.join(sorted(missing))}")
        target = load_device(device)
        # On the Apple GPU, check the STFT once before any model runs there (stft_fallback.py).
        ensure_stft(target)
        encoder = _build(
            package.encoder.AudioEncoder,
            released.encoder,
            load_state_dict(paths[released.encoder_weights]),
        ).to(target)
        separators = [
            (
                tuple(ours[name] for name in names),
                _build(
                    package.separator.Separator, released.separator, load_state_dict(paths[file])
                ).to(target),
            )
            for names, file in released.separator_weights.items()
        ]
        residual = ours[released.residual] if released.residual else None
        return StemFissionModel(spec, encoder, separators, residual, target)
