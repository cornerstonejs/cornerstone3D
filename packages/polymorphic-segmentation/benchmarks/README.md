# PolySeg benchmarks

Measure the built Cornerstone WASM package and the add-on's real worker in
headless Chrome. These tests cover conversion, worker communication and slice
cuts. They do not include rendering, network downloads or viewer UI.

See the [before and after comparison](./OPTIMIZATION.md),
[initial release results](./RESULTS.md) and [original ICR fixture run](./BASELINE.md).
All benchmark assets stay outside the published packages.

## Open the recorded comparison

The raw results in [baseline](./baseline) include every timed sample, hashes,
hardware, browser, memory observations and build identifiers. To rebuild
the offline report from the repository root, use Node alone.

```sh
bench=packages/polymorphic-segmentation/benchmarks
node "$bench/report.mjs" \
  --before "$bench/baseline/release.json.gz" \
  --input "$bench/baseline/optimized.json.gz" \
  --profile "$bench/baseline/optimized-profile.json.gz" \
  --portability "$bench/baseline/portability" \
  --output polyseg.html
```

Open `polyseg.html` in a browser. Click an operation to see the samples.
The report calculates speedups from the two supplied files. Omitting
`--before` opens a single run. The original `release.json.gz` was recorded
with the same native binary as `reference.json.gz` and the pre-optimization
worker. The files named `optimized*` use the new implementation.

## Run locally

Use the repository's Node and pnpm versions and install Chrome. Playwright
Chromium is also supported with `POLYSEG_BROWSER_CHANNEL=chromium`.
From the repository root, install dependencies and build the workspace once.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:test
pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:quick
```

The packaging workflow also runs `benchmark:test`. These Node tests check
the built converters against ICR, exercise the scalar fallback and validate
recorded results. They need neither a browser nor a Docker build.

The browser runner bundles local ESM builds and serves them on a temporary loopback
server. It launches one browser per scenario. It needs no external service.
Rebuild changed packages before measuring again. For C++ changes, first run
`pnpm --filter @cornerstonejs/polyseg-wasm build:wasm`, which uses Docker.
The benchmark checks that the generated release module matches the installed
build. Editing C++ alone does not regenerate either binary.

| Command suffix after `pnpm --filter @cornerstonejs/polymorphic-segmentation` | Coverage                                                                                                                                  |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `benchmark:quick`                                                            | 39 cases across eight inputs. Use during development.                                                                                     |
| `benchmark:full`                                                             | 121 cases across 27 inputs. Includes 512³ volumes and a million-point contour set. Allow several minutes and multiple GiB of free memory. |
| `benchmark:profile`                                                          | Direct conversions on a separate instrumented build. See below.                                                                           |
| `benchmark --list`                                                           | Available inputs and default warm counts.                                                                                                 |
| `benchmark BODY.dat`                                                         | One original fixture. The default is `Trans.dat`.                                                                                         |
| `benchmark --all`                                                            | The original eight fixtures and 58 operations.                                                                                            |
| `benchmark --case edit --case mpr --samples 20`                              | A named subset. The sample count overrides the default warm count.                                                                        |

### Compare a change

Use the same machine, Chrome version, power settings and input set. Keep
other workloads quiet and run the two measurements sequentially. Warm
medians on submillisecond tasks can vary considerably. Repeat borderline
results in a fresh browser and inspect raw samples before claiming a gain.

```sh
# From the repository root. The Node command resolves paths from this directory.
node packages/polymorphic-segmentation/benchmarks/run.mjs --full --output before.json

# Rebuild after changes, then run the same suite.
node packages/polymorphic-segmentation/benchmarks/run.mjs --full --compare before.json --output after.json
node packages/polymorphic-segmentation/benchmarks/report.mjs --input after.json --output report.html
```

To compare a subset with the recorded release, use

```sh
node packages/polymorphic-segmentation/benchmarks/run.mjs --case edit --case labels-100 \
  --compare packages/polymorphic-segmentation/benchmarks/baseline/release.json.gz \
  --output current.json
```

Use `--reference` with the quick, full or named workload to run the original
ICR launcher and WASM in the same Cornerstone harness. That option keeps the
current worker JavaScript. It isolates native changes. Keep a pre-change
report when comparing changes to the worker itself.

```sh
node packages/polymorphic-segmentation/benchmarks/run.mjs --quick --reference --output icr.json
node packages/polymorphic-segmentation/benchmarks/run.mjs --quick --compare icr.json --output current.json
```

Both `--output` and `--compare` support JSON and gzip-compressed `.json.gz`.
The runner saves a checkpoint after each input. Only completed reports are
valid baselines. The original positional and `--all --json` commands keep
their array format for existing scripts. Use `--output` for the full report.
Package scripts resolve relative file names from the package directory.

Each comparison pairs an input and operation. The speed ratio is the old
warm median divided by the new warm median. A ratio above one means the
new run finished faster. A failed output check suppresses ratios for the
affected input and sets a nonzero exit code. A change in environment or
warm sample count is reported. There is no fixed wall-time cutoff for a
performance regression.

### Check browser and CPU compatibility

Only the smoothing loop in labelmap-to-surface conversion uses SIMD.
The main WASM module loads without SIMD. The first smoothing call tries
to instantiate a small embedded module. If this fails the instance uses
the scalar loop for all calls. Both paths run the same 20 iterations.

The optional `--simd check` probe records successful instantiation. With
`--simd off` the benchmark makes the embedded kernel fail to link in
the page and the worker. The package, WASM file, input hashes and
expected results are identical. Run both modes for each browser and
pass their directory to the report with `--portability`. Use regular
release runs for performance comparisons.

```sh
bench=packages/polymorphic-segmentation/benchmarks
mkdir -p portability
POLYSEG_BROWSER_CHANNEL=chrome node "$bench/run.mjs" --full --simd check --output portability/chrome-check.json.gz
POLYSEG_BROWSER_CHANNEL=chrome node "$bench/run.mjs" --full --simd off --output portability/chrome-off.json.gz
```

Other supported channels include `msedge`, `chromium`, `firefox` and
`webkit`. Install the corresponding Playwright browsers first when
needed. Firefox and WebKit run the memory workloads without the
Chromium-only process sampler. Playwright WebKit is a separate browser
build from Safari.

### Inspect native stages

```sh
pnpm --filter @cornerstonejs/polyseg-wasm build:profile
node packages/polymorphic-segmentation/benchmarks/run.mjs --profile --output stages.json
node packages/polymorphic-segmentation/benchmarks/report.mjs --input after.json --profile stages.json --output report.html
```

The pinned VTK Docker build enables `POLYSEG_PROFILE` and writes to
`packages/polyseg-wasm/build/profile`. Rebuild it after changing native
sources. It records JS input conversion, VTK construction, contour preparation,
triangulation, caps, rasterization, flying edges, smoothing, JS output
allocation and copying where applicable. Remaining time is grouped
under `other`. A stage can disappear when an implementation no longer
needs a particular copy or intermediate structure.

Instrumentation has a cost. Use release builds for speed comparisons and
the separate profile to identify expensive stages. A profile and a release
report cannot be compared as if they were the same build. Stage medians
are calculated independently and need not sum to the overall median.

## What each workload holds fixed

| Input                                              | Controlled change                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Five original `.dat` files                         | Six native conversions and four worker operations per file. The worker fills individual slices in JS. Native contour rasterization first builds a surface. Each has its own expected mask.                                                                         |
| Three original NIfTI files                         | Surface extraction for the fixture labels, single-label extraction when applicable and the real worker. The largest volume has 512 × 512 × 545 voxels.                                                                                                             |
| `points-1000` to `points-1000000`                  | 250 points per ring, from 4 to 4,000 rings. Separately, `dense-100000` has 40 rings of 2,500 points. The total matches `points-100000`.                                                                                                                            |
| `volume-128`, `volume-256`, `volume-512`           | Pad the same ellipsoid. Its occupied voxels, world position and output mesh stay fixed.                                                                                                                                                                            |
| `labels-1`, `labels-10`, `labels-50`, `labels-100` | Relabel the same 100 disconnected objects in a 96³ grid. The direct API requests all labels in one call. The worker processes each label in sequence and records the first label and the whole batch.                                                              |
| `geometry`                                         | Axial, sagittal, coronal and 30° oblique rings, uneven spacing and alternating winding. An anisotropic two-object mask includes a tunnel. Slice workers fill a known hole and island on a stack and a volume.                                                      |
| `edit`                                             | Move one of 40 registered contours, use the add-on to read the annotation store and rebuild the surface, cut the current slice and recut all 40 planes. Alternate between the edited and original geometry. The first timed edit follows an untimed initial build. |
| `mpr`                                              | Extract two labels, build bounding boxes, cut three orthogonal planes and an oblique plane, then consolidate both meshes on a common grid.                                                                                                                         |
| `transport-128`, `transport-256`                   | Real worker extraction, then a diagnostic worker using the same task manager and Comlink. Compare an empty round trip, cloning and transferring a 2 or 16 MiB buffer in both directions.                                                                           |
| `memory-256`, `memory-512`                         | Repeat the same direct extraction in an isolated browser, keep the module alive and measure memory before and after garbage collection.                                                                                                                            |

The volume and label sweeps measure three different paths. The native call
takes a full volume and one or more isovalues. The raw worker stress test
sends the full volume once per label. The public add-on
`computeSurfaceData` scans a cached Cornerstone volume for all requested
labels, crops each segment, calls the worker and caches geometry. Cache
setup, result validation and removal of output geometry are outside its
timer. The raw worker and add-on results must match for each label.

The diagnostic worker also records inbound dispatch, conversion and outbound
delivery on one clock using each realm's time origin. Its setup reports
module import and initialization. The real worker has already run in that
scenario, so these diagnostics may benefit from the browser cache. Only the
diagnostic echo transfer test sends its input without cloning. The
production add-on transfers private crops and packed contour coordinates.
The worker transfers its output buffers. It never detaches cached input
images or the annotations owned by the caller.

## How to read the numbers

- The first call of each operation is timed separately. Only the first task
  on a fresh worker pays worker startup. Direct initialization includes the
  local WASM load. Multiple operations on one input reuse the same module.
- Timing excludes fixture decoding, synthetic input generation, hashing and
  output checks. A worker call includes message delivery, execution and
  return. The edit timer includes both the first cut and the complete recut.
  `toFirstSlice` contains `surface` and `currentSlice`. Avoid adding them twice.
- Warm statistics include all samples, even slow ones. MAD is median
  absolute deviation. P95 uses nearest rank and requires 20 warm samples.
  Scenario duration also includes startup and validation.
- `wasmBytes` is linear memory capacity of the direct module. Worker and add-on rows
  omit that field. `jsBytes` is Chrome's main-page heap reading. The probe
  records its own worker capacity separately. These measures overlap and
  must not be summed.
- The diagnostic build samples `mallinfo().uordblks` at stage boundaries.
  `nativeBytes` is the highest observed allocation total. Allocations freed
  within one stage can escape observation.
- On macOS and Linux the memory runs use `ps` on Chrome's process IDs
  approximately every 100 ms. RSS includes browser overhead, can double
  count shared pages and can miss short peaks. If unavailable, the report
  includes an error instead of estimating RSS. A large retained WASM buffer
  alone does not establish a leak.

## Correctness before speed

Every warm output must match its first output for that input state. The
[reference manifest](./reference/fixtures.json) pins the eight original
input files and all 58 original outputs. The
[synthetic manifest](./reference/synthetic.json) contains SHA-256 digests
of the generated output summaries from frozen ICR with the Cornerstone
worker. See [reference provenance](./reference/README.md).

The geometry probes also compare an independently loaded ICR module.
They report area, enclosed volume for closed surfaces, connected components,
Euler characteristic, boundary and non-manifold edges, zero-area faces and
symmetric Hausdorff distance between **vertex sets**. The latter does not
measure continuous triangle-to-triangle distance. Mesh topology uses the
original vertex IDs. Mask comparisons require identical grids and use
per-label Dice. The analytic mask checks are independent of ICR.

The two-label round trip includes smoothing and resampling. Its Dice values
describe loss relative to the original masks. Exact agreement with the
frozen reconstructed mask is a separate check. Byte equality is the default
compatibility rule. If an intentional change reorders triangles or changes
geometry, review its effect explicitly before accepting new reference data.
