# 0030: Stem Fission

Date: 2026-12-30. Status: accepted as experimental. Not in `PLAN.md`. **Run on the owner's
M1 Max only: never on Windows, on CUDA or on an AMD card.**

## Context

Meta released Stem Fission on 2026-12-24: three models under the MIT license, weights on
Hugging Face (`facebook/stem-fission`), inference code on GitHub
(`facebookresearch/stem-fission`). `v1-Large` and `v1-Small` separate a song into vocals,
drums, bass and other; `dereverb-v1-Large` takes the reverb off an isolated vocal. A model is
an audio encoder and one or more separators, each in a file of its own.

## Decision

The three models are in the catalog, behind a fifth architecture, `stem_fission`, and three
experimental recipes: `stem-fission` (the large model), `stem-fission-small` and
`stem-fission-dereverb`. None is in the seed set, so nothing changes for the first download.

- **Model classes from the package, inference by the shared runner**, as ADR 0002 decided
  for the other loaders. `stem-fission` is pinned to a git commit
  (`68b464ecb92f6d6b60747e52a46279b77e401db5`). Its own `StemSeparator` has no progress,
  cancel or memory backoff, so `engines/stem_fission.py` takes its `AudioEncoder` and
  `Separator` and runs them through `runner.demix`. The package's chunking is the runner's
  (8-second chunks, reflected edges, a fade of a tenth of a chunk) but for one thing: it
  hands the encoder the last, short chunks of a song unpadded. The runner gained
  `pad_short=False` for that.
- **Weights in several files.** A model file can be of kind `part`: a further weight file
  beside the checkpoint (the encoder). `ModelSpec.weights`, `weights_bytes` and
  `weights_sha256` cover all of them; the memory rules, the warm-model budget and a run's
  cache key use those. A model in one file keeps its checkpoint's hash, so cached runs of
  the other models still match. There is no config file: the configuration is in the
  package, and `variation` names it.
- **The catalog entries are written by hand** in `scripts/gen_catalog.py`
  (`STEM_FISSION`), since there is no registry to read. URLs are pinned to the Hugging
  Face revision `42d524af9997186360cc6a5dcc227c6100ac178a`, and each run of the script
  checks the hashes and sizes against Hugging Face's listing.
- **Stems are named by the package**, not by position: the small model's separator emits
  drums first. The de-reverb model's `vocals` is our `dry`, as for the other de-reverb
  models. `other` (large) and `reverb` are what is left of the input, taken once for the
  whole song.
- **Quality presets are the package's settings.** Fast is its "medium" (one pass, overlap
  2), Balanced its "high" (three refinement passes, overlap 2), Best its "highest" (three
  passes, overlap 4), with no test-time augmentation. `RunSettings.refine_passes` carries
  the passes; it enters a cache key only when it is not 1. Only the large song model
  refines: for the other two Fast and Balanced give the same audio.
- **The large model runs only the separators it is asked for.** Vocals alone is a third of
  the work; `other` needs all three.
- **Half precision is bfloat16 autocast** on CUDA (`demix(autocast_dtype=...)`), with the
  weights at full precision. The package itself casts the weights to bfloat16 there; plain
  float16 is out, since the normalization layers use an epsilon of 1e-24.
- **Not on the AMD build.** The package asks for PyTorch 2.11 or later and the ROCm build
  has 2.9.1, so `stem-fission` and `torchaudio` (2.11.1, which the encoder imports) are in
  the `cuda`, `cu126` and `mps` groups only. On the AMD build the models are listed, and
  loading one says "Stem Fission is not part of this engine build."
- **`torchcodec` is never installed.** The package lists it for its own file reading, which
  OpenStems does not use; a uv override (`sys_platform == 'never'`) drops it from every
  build.
- **Attention in slices off CUDA** (`SlicedAttention`). The separator attends within each
  row of a batch (a frame, or a band), and one call builds every row's matrix at once. At
  full precision that held 38 GB in the GPU driver for one chunk of the large model on the
  M1 Max, which swapped. The adapter replaces the name `F` in the package's separator
  module with a stand-in that takes large batches a few rows at a time (at most 2^28
  attention weights per call) and hands the Apple GPU's cache back after each such call.
  The numbers are the same. On CUDA the package's call is left alone.

## Seen on the M1 Max (32 GB, macOS 27.2, PyTorch 2.14.1, mps), 2026-12-30

- All eight files downloaded from the pinned revision; `openstems models pull` verified
  the three models (8.9 GB).
- **Against the package's own pipeline** (same device, real weights, an 11 s excerpt, one
  pass): every stem of the small and the large model is identical, sample for sample; the
  large model's `other` differs by -148 dB (rounding in the subtraction).
  `scripts/null_test.py` now does this comparison.
- **The de-reverb model** against the package (a 12 s vocal, one pass): -94 dB. It is not
  identical because the package does not extend the ends of a song for that model and the
  runner always does, so the first and last seconds differ slightly.
- **In the app** (`REAL_FISSION=1 REAL_SONG=... REAL_MODELS=... pnpm e2e -g "Stem Fission"`,
  the built app with the real engine): "Stem Fission (small)" picked in the recipe menu, a
  30 s song separated at Fast, four stems in the panel, played and dragged out, in 51 s.
- **GPU against CPU** (`openstems selftest -m stem-fission-v1-small`): -130 dB.
- **Speed at Fast.** Small: 30 s of audio in 38 s, load included. Large: an 11 s excerpt
  into four stems in 164 s, about 13 s per chunk and separator. The large model is slow on
  a Mac: a four-minute song at Fast is of the order of 40 minutes, and Best six times that.
- **Memory.** One large separator on one chunk: under 8 GB in use, 17 GB held by the driver
  with its cache.

## Still unproven

- Anything on Windows: the `cuda` and `cu126` installs with `torchaudio` from PyPI beside
  PyTorch from the CUDA index, the bfloat16 autocast on a real card (on the CPU it runs and
  stays within 3e-4 of full precision on small random models), speed and memory. The
  `memory_gb` figures are the package README's (7 GB and 4 GB with half-precision weights)
  with the weights counted at full precision; they are not measurements.
- The packaged app: `prepare-package.mjs` builds git-pinned packages into wheels by
  itself, but no package was built with this one in it.

## For whoever tests on Windows

From `engine/`: `uv sync`, `uv run openstems models pull stem-fission-v1-small`,
`uv run openstems selftest -m stem-fission-v1-small`, then
`uv run python ../scripts/null_test.py SONG --models stem-fission-v1-small --seconds 20` and
`uv run python ../scripts/benchmark.py SONG`. Copy a measured peak into `MEMORY_GB` in
`scripts/gen_catalog.py` (and out of `MEMORY_GB_ESTIMATED`).
