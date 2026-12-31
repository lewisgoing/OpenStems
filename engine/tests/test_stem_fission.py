"""Stem Fission: the adapter against the package's own pipeline, with small random models
(no weights are downloaded), and the catalog and domain rules it brought."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
import torch

from openstems.catalog.catalog import load_catalog
from openstems.catalog.store import ModelStore
from openstems.domain.memory import half_precision_bytes, run_memory_bytes
from openstems.domain.model import ModelFile, ModelSpec
from openstems.domain.quality import RunSettings, resolve_settings
from openstems.engines import stem_fission as adapter
from openstems.engines.runner import demix
from openstems.engines.torch_common import EngineError

CHUNK = 8 * 44100
IDS = ("stem-fission-v1-large", "stem-fission-v1-small", "stem-fission-dereverb-v1-large")


def spec_with(stems: tuple[str, ...]) -> ModelSpec:
    file = ModelFile("checkpoint", "encoder.pt", "", "0" * 64, 1)
    return ModelSpec("tiny", "Tiny", "stem_fission", "stem-fission", (file,), stems)


def settings(overlap: int, passes: int = 1) -> RunSettings:
    return RunSettings(CHUNK, overlap, 1, tta=False, precision="fp32", refine_passes=passes)


def song(seconds: float) -> np.ndarray:
    gen = np.random.default_rng(0)
    return (gen.standard_normal((2, int(seconds * 44100))) * 0.1).astype(np.float32)


def tiny(stems: int, passes: int, **more: Any) -> tuple[Any, Any]:
    """An encoder and a separator of the released shape, a few thousand times smaller."""
    from stem_fission.encoder import AudioEncoder, EncoderConfig
    from stem_fission.separator import Separator, SeparatorConfig

    torch.manual_seed(0)
    encoder = AudioEncoder(EncoderConfig(dim=128, depth=1, **more)).eval()
    config = SeparatorConfig(
        stems=stems,
        dim=64,
        heads=1,
        bands=8,
        spectral_dim=16,
        spectral_heads=2,
        feature_layers=2,
        refinement_passes=passes,
    )
    separator = Separator(config).eval()
    for parameter in separator.parameters():  # most start at zero, which separates nothing
        torch.nn.init.normal_(parameter, std=0.05)
    return encoder, separator


@pytest.mark.parametrize(("overlap", "seconds"), [(2, 21.3), (4, 13.0), (2, 5.0)])
def test_small_shape_matches_the_package(overlap: int, seconds: float) -> None:
    """One separator for all four stems, as v1-Small has."""
    pytest.importorskip("stem_fission")
    from stem_fission import StemSeparator

    names = ("drums", "bass", "other", "vocals")
    encoder, separator = tiny(stems=4, passes=0)
    mix = song(seconds)
    reference = StemSeparator(encoder, {names: separator}, names, overlap=overlap).separate(
        torch.from_numpy(mix), 44100
    )
    model = adapter.StemFissionModel(
        spec_with(names), encoder, [(names, separator)], None, torch.device("cpu")
    )
    ours = model.separate(mix, settings(overlap))
    assert list(ours) == list(names)
    for name in names:
        assert ours[name].shape == mix.shape
        assert np.abs(ours[name] - reference[name].numpy()).max() < 1e-5, name


def test_large_shape_matches_the_package_and_runs_only_what_is_asked() -> None:
    """One separator per stem with refinement passes, and the rest of the mix as `other`."""
    pytest.importorskip("stem_fission")
    from stem_fission import StemSeparator

    encoder, vocals = tiny(stems=1, passes=3)
    _, drums = tiny(stems=1, passes=3)
    for parameter in drums.parameters():
        torch.nn.init.normal_(parameter, std=0.03)
    names = ("vocals", "drums", "other")
    separators = {("vocals",): vocals, ("drums",): drums}
    mix = song(12.0)
    reference = StemSeparator(
        encoder, separators, names, residual="other", passes=3, overlap=2
    ).separate(torch.from_numpy(mix), 44100)
    model = adapter.StemFissionModel(
        spec_with(names), encoder, list(separators.items()), "other", torch.device("cpu")
    )
    ours = model.separate(mix, settings(2, passes=3))
    for name in names:
        assert np.abs(ours[name] - reference[name].numpy()).max() < 1e-5, name
    assert np.abs(ours["vocals"] + ours["drums"] + ours["other"] - mix).max() < 1e-6

    # One pass is a different estimate: the setting reaches the separator.
    once = model.separate(mix, settings(2, passes=1), only=frozenset({"vocals"}))
    assert list(once) == ["vocals"]
    assert np.abs(once["vocals"] - ours["vocals"]).max() > 1e-4

    # Only the vocals: the drums separator is never called.
    calls: list[int] = []
    drums.register_forward_hook(lambda *_: calls.append(1))
    alone = model.separate(mix, settings(2, passes=3), only=frozenset({"vocals"}))
    assert not calls and np.array_equal(alone["vocals"], ours["vocals"])
    model.separate(mix, settings(2, passes=3), only=frozenset({"other"}))
    assert calls  # the rest of the mix needs every separator

    model.unload()
    with pytest.raises(EngineError, match="unloaded"):
        model.separate(mix, settings(2))


def test_a_build_without_the_package_says_so(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(adapter, "_package", lambda: None)
    spec = load_catalog().get("stem-fission-v1-small")
    with pytest.raises(EngineError, match="not part of this engine build"):
        adapter.StemFissionEngine().load(spec, ModelStore(tmp_path))


def test_catalog_names_what_the_package_released() -> None:
    pytest.importorskip("stem_fission")
    from stem_fission.models import MODELS

    catalog = load_catalog()
    for model_id in IDS:
        spec = catalog.get(model_id)
        released = MODELS[spec.variation or ""]
        assert spec.architecture == "stem_fission" and spec.license == "MIT"
        assert spec.config is None and not spec.seed
        assert spec.chunk_size == CHUNK and spec.sample_rate == 44100
        assert spec.checkpoint.name == released.encoder_weights
        parts = [f.name for f in spec.weights[1:]]
        assert parts == list(released.separator_weights.values())
        assert len(spec.stems) == len(released.stems)
        # Each file's name ends in the first eight digits of its hash, as the package checks.
        for file in spec.weights:
            assert file.name.removesuffix(".pt").endswith(file.sha256[:8])
            assert "/resolve/42d524af9997186360cc6a5dcc227c6100ac178a/" in file.url
    assert catalog.get(IDS[0]).stems == ("vocals", "drums", "bass", "other")
    assert catalog.get(IDS[1]).stems == ("vocals", "drums", "bass", "other")
    assert catalog.get(IDS[2]).stems == ("dry", "reverb")
    # A separator's outputs get the name the package gives them, whatever order they come
    # in: the small model emits drums first.
    for model_id in IDS[:2]:
        spec = catalog.get(model_id)
        names = adapter.stem_names(MODELS[spec.variation or ""], spec)
        assert all(ours == theirs for theirs, ours in names.items())
    assert next(iter(MODELS["v1-Small"].separator_weights)) == ("drums", "bass", "other", "vocals")
    dereverb = catalog.get(IDS[2])
    assert adapter.stem_names(MODELS["dereverb-v1-Large"], dereverb) == {
        "vocals": "dry",
        "reverb": "reverb",
    }
    with pytest.raises(EngineError, match="catalog names"):
        adapter.stem_names(MODELS["v1-Small"], spec_with(("vocals", "drums")))


def test_weights_in_several_files() -> None:
    catalog = load_catalog()
    large = catalog.get("stem-fission-v1-large")
    assert len(large.weights) == 4 and large.weights_bytes == large.total_bytes
    assert large.weights_sha256 != large.checkpoint.sha256 and len(large.weights_sha256) == 64
    # A change to any part changes the hash a run is cached under.
    other = catalog.get("stem-fission-dereverb-v1-large")
    assert other.weights_sha256 != large.weights_sha256
    # A model in one file keeps its checkpoint's hash, so its cached runs still match.
    sw = catalog.get("bs-roformer-sw")
    assert sw.weights == (sw.checkpoint,) and sw.weights_sha256 == sw.checkpoint.sha256
    # At full precision the working memory doubles above every file's weights, not above
    # the encoder's alone.
    half = half_precision_bytes(large)
    assert half == int(8.85 * 1024**3)
    assert run_memory_bytes(large, True) == large.weights_bytes + 2 * (half - large.weights_bytes)


def test_presets_follow_the_package_quality_settings() -> None:
    spec = load_catalog().get("stem-fission-v1-large")
    got = {q: resolve_settings(q, spec) for q in ("fast", "balanced", "best")}
    assert [(s.refine_passes, s.num_overlap) for s in got.values()] == [(1, 2), (3, 2), (3, 4)]
    assert not any(s.tta for s in got.values()) and all(s.batch_size == 1 for s in got.values())
    assert "refine_passes" not in got["fast"].key_dict()
    assert got["balanced"].key_dict()["refine_passes"] == 3
    # Every other model makes one pass, and its cache key is what it was.
    sw = resolve_settings("best", load_catalog().get("bs-roformer-sw"))
    assert sw.refine_passes == 1 and "refine_passes" not in sw.key_dict()
    assert sw.as_dict()["refine_passes"] == 1


def test_runner_hands_over_short_chunks_unpadded() -> None:
    seen: list[tuple[int, int]] = []

    def model_fn(x: torch.Tensor) -> torch.Tensor:
        seen.append((x.shape[0], x.shape[-1]))
        return x

    mix = torch.randn(2, 2500)
    out = demix(model_fn, mix, num_stems=1, chunk_size=1000, num_overlap=2, batch_size=4,
                pad_short=False)  # fmt: skip
    assert torch.allclose(out[0], mix, atol=1e-6)
    lengths = [length for _, length in seen]
    assert min(lengths) < 1000 and max(lengths) == 1000
    # A short chunk never shares a batch with a longer one.
    assert all(batch == 1 for batch, length in seen if length < 1000)
    assert any(batch > 1 for batch, _ in seen)

    seen.clear()
    demix(model_fn, mix, num_stems=1, chunk_size=1000, num_overlap=2, batch_size=4)
    assert {length for _, length in seen} == {1000}
