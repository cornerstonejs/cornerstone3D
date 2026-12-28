# Reslice benchmark

Run from the repository root with the workspace dependencies installed.

```sh
pnpm exec playwright install chromium
pnpm bench:reslice
pnpm bench:reslice --samples 7 mix tilt view-steep-max view-opposite-max
pnpm bench:reslice --samples 42 --warmup-ms 1100 thick-max thick-min thick-mean thick-sum
```

The default run is offline. It uses a deterministic signed 16-bit volume
with the same dimensions and spacing as the CT in the planar rendering
fixture. Playwright serves the Vite bundle and input from memory. A second
page runs **the same bundle** under a content security policy that blocks
WebAssembly. An independent range scan checks that SIMD loaded in the first
page and that the second took the real JavaScript fallback.

## Compare against another revision on CT and PET

The optional preparation step downloads one series from the public study
in `tests/fixtures/planarRenderingFixture`. It decodes 135 JPEG-LS frames,
orders them by physical position, verifies the voxel checksum and writes
only the voxel bytes. The CT keeps the stored signed 16-bit values. The PET
uses the slope and intercept of each frame to produce Float32 values.
Download, decoding and rescaling are outside the timer.

```sh
bench=packages/core/wasm/reslice/benchmark
out=dist/reslice-benchmark
node "$bench/prepare-volume.mjs"
node "$bench/prepare-volume.mjs" --pet
mkdir -p "$out/beta43"
git archive v6.0.0-beta.43 packages/core/src | tar -xf - -C "$out/beta43"
pnpm bench:reslice --ct "$out/ct.i16" --baseline "$out/beta43" \
  --browser chrome --warmup-ms 1100 --samples 42 --out "$out/chrome.json"
pnpm bench:reslice --pet "$out/pet.f32" --baseline "$out/beta43" \
  --browser chrome --warmup-ms 1100 --samples 42 --out "$out/pet-chrome.json"
```

Use a fresh directory for each baseline. The baseline uses its own core
source and embedded WASM with the same installed dependencies and harness.
The output labels are `wasm` for the working copy with SIMD available,
`baseline` for the optional comparison build with SIMD available, and `js`
for the working copy with WebAssembly blocked. These labels describe the
page configuration. A given operation can still run entirely in JavaScript.

## Workloads

- `range` scans the extrema of a stored acquisition frame. `axial` calls
  `sampleVolumeSlice` to copy and measure a complete plane. A viewport can
  use the original frame directly and avoid this copy.
- `mix` interpolates between two frames. `coronal`, `sagittal`, `tilt`,
  `zoom-axial`, `zoom` and `diagonal` exercise different grid directions and
  spacings. The diagonal grid crosses frames within each output row.
- `axial-max`, `axial-min`, `coronal-max`, `coronal-min` and `sagittal-max`
  use straight slabs of 21 or 25 layers. On integer CT the two coronal cases
  exercise the reduction of contiguous rows within a single frame.
- `tilt-max` and `tilt-mean` sample 12 mm at 25°. `steep-max` and
  `opposite-max` sample 12 mm at ±55°. `thick-max`, `thick-min`, `thick-mean`
  and `thick-sum` use the same 50 mm slab at 25° to compare the four reductions.
  These measure CPU work even if a viewport would use the GPU.
- `view-tilt`, `view-max`, `view-steep-max` and `view-opposite-max` use
  Cornerstone's own fitted slice and slab geometry. The projections are
  10 mm deep at 25°, 55° and −55°. The fitted dimensions can differ by a
  pixel across engines. Compare results within the same browser.

## Reading the measurements

Each case visits seven neighbouring planes. Before timing, the runner
compares the output type, SHA-256 of every pixel buffer, and both extrema
at full precision. A mismatch stops the run. The range-only case checks
the extrema. The clock covers synchronous sampling with a reused destination,
including the sampler's own grid planning, row cache, copies into and out of
WASM, and range calculation. Geometry construction, hashing, texture uploads,
viewport rendering and frame scheduling are excluded.

Each page warms up for at least `--warmup-ms` (default 150). All builds use
the same batch size for a case. Short calls are batched to reduce clock
quantization. The first page and first plane rotate between batches. The two
times are the median and 95th percentile of **milliseconds per call averaged
within each batch**. A batch can be one call for an expensive projection.
For short calls on a coarse clock, increase `--batch-ms` (default 12 in
WebKit and 3 in Chrome and Chromium). This targets a duration for the
fastest build in each case, up to 32,768 calls per batch. If a warmup
measures zero elapsed time, the runner uses 1,024 calls. For example,
`pnpm bench:reslice --browser webkit --batch-ms 60 --samples 42 tilt`
reduces the effect of a one-millisecond clock tick on a submillisecond cut.
Use multiples of seven for `--samples` (default 21), keep other heavy tasks
idle, and repeat on the same machine. The JSON file includes all batches,
warmup times, the initial SIMD probe, browser and module identities, geometry,
work counts and checksums.

For 14 or more batches the runner prints a warning if the median of the
first seven batches and the median of the last seven differ by a factor
greater than 1.5. It keeps all samples. A browser can compile a faster
version of a loop midway through a run. Repeat the affected case on its own
and use the current project as both builds to check the variation.

```sh
pnpm bench:reslice --browser webkit --ct "$out/ct.i16" --baseline "$PWD" \
  --warmup-ms 3500 --samples 70 sagittal
```

## Other options

- `--browser chromium` uses Playwright's Chromium by default. Use `chrome`
  for installed Chrome or `webkit` after `pnpm exec playwright install webkit`.
- For the phantom or CT, `--type i16` keeps the input. `u16` adds 32768.
  `f32` scales by 1/8. The latter two are controlled variants of the same data.
- `--ct FILE` expects 512 × 512 × 135 little-endian Int16 voxels on a
  0.976562 × 0.976562 × 3.27 mm grid.
- `--pet FILE` expects 128 × 128 × 135 little-endian Float32 voxels on a
  4.6875 × 4.6875 × 3.27 mm grid. It uses the input directly. Compare
  the builds on the same input since the two grids do different work.
- `--out FILE` writes the JSON result.
- `--no-fallback` omits the blocked page. Keep it enabled for correctness
  checks unless comparing only two SIMD builds.
- `--profile DIR` writes Chrome DevTools CPU profiles from a separate
  pass over the working copy in Chrome or Chromium. Run profiling separately
  from the measurements you intend to report.

```sh
pnpm bench:reslice --profile dist/reslice-benchmark/profiles \
  --samples 7 --no-fallback mix view-steep-max thick-max
```
