# PolySeg performance and output equivalence

The optimized Cornerstone build matched **121 of 121 cases** against the
original port. Two complete runs took **48.34 s** and **44.23 s**. The
[pre-optimization run](./baseline/release.json.gz) took **457.97 s**.
These times include launching browsers and checking results. They exclude
bundling. The tests cover conversion and segmentation work inside
Cornerstone. They do not measure an external viewer, rendering or network
downloads.

[Rebuild the interactive report](./README.md#open-the-recorded-comparison)
to inspect all 121 rows, first calls, warm samples, memory, geometry and
browser checks. The raw [optimized run](./baseline/optimized.json.gz),
[repeat](./baseline/optimized-repeat.json.gz) and
[diagnostic run](./baseline/optimized-profile.json.gz) include the binary
identifiers and input metadata. The [original baseline](./RESULTS.md) and
the frozen ICR data remain available.

## Matched measurements

Measured on December 14, 2026 on an Apple M4 Max with 64 GiB memory,
macOS arm64, Chrome 158.0.8127.108 and Node 24.18.0. The development
worktree starts at `2e0c94376`. The package manifests still say 5.19.4.
Both sides used the same 27 inputs, 998 timed calls, sampling plan and
validation. Each input ran in a fresh browser. The table uses warm medians.
The speedup divides the original median by the first optimized median.
The repeat is an independent run. It never replaces a slower sample.

| Workload                                   | Before (ms) | After (ms) | Speedup | Repeat (ms) |
| ------------------------------------------ | ----------: | ---------: | ------: | ----------: |
| BODY · Contours → surface                  |   2,437.675 |     36.890 |   66.1× |      36.795 |
| BODY · Contours → labelmap via mesh        |   5,777.490 |     76.550 |   75.5× |      72.095 |
| BODY · Labelmap → surface                  |     280.170 |     85.040 |    3.3× |      80.575 |
| BODY · Surface → labelmap                  |   3,668.505 |     43.260 |   84.8× |      38.830 |
| BODY · Contours → ribbon                   |      90.180 |      6.170 |   14.6× |       5.855 |
| BODY · Ribbon → labelmap                   |   3,341.945 |     29.710 |  112.5× |      28.650 |
| BODY · Fill contours directly in worker    |  13,597.945 |     43.285 |  314.1× |      41.185 |
| 40 rings of 2,500 points → surface         |   4,784.880 |     10.755 |  444.9× |      10.115 |
| 4,000 rings of 250 points → surface        |  10,740.680 |     59.645 |  180.1× |      57.875 |
| Lungs · Two labels → surface               |     864.320 |    180.615 |    4.8× |     178.110 |
| 512³ · Padded ellipsoid → surface          |     237.175 |      6.250 |   37.9× |       5.765 |
| 512³ · Compute and cache surface in add-on |     123.910 |     10.975 |   11.3× |      10.160 |
| 100 labels · Combined surface              |     101.655 |      4.995 |   20.4× |       4.665 |
| 100 labels · Separate worker calls         |     197.905 |     35.175 |    5.6× |      32.110 |
| 100 labels · Compute and cache in add-on   |      31.475 |      6.045 |    5.2× |       5.695 |
| Edit → first cut                           |      56.285 |      3.183 |   17.7× |       2.710 |
| Edit → all cuts                            |      59.820 |      5.235 |   11.4× |       4.550 |
| MPR · Cut both surfaces                    |       1.070 |      0.635 |    1.7× |       0.620 |
| MPR · Merge surfaces into labelmap         |     112.120 |     13.355 |    8.4× |      12.420 |

The BODY fixture has 482 contours and 206,770 points. Direct worker fill
paints contours into the supplied grid. The native contour-to-labelmap
method triangulates first and computes its own grid. Compare each row with
its own baseline. For 100 labels, the direct call smooths the combined
mesh. The add-on produces an independent surface per segment and checks
the results against individual worker calls.

All 115 workloads that perform conversions, cuts, edits or related
computations improved in both runs. The other six tests measure standalone
browser messaging. In the first run the two empty echoes were faster. The
2 MiB transfer stayed at 0.053 ms. The 2 MiB and 16 MiB clone probes rose
from 0.597 to 0.640 ms and from 4.615 to 5.590 ms. The 16 MiB transfer
rose from 0.065 to 0.113 ms. For the same 16 MiB input the full worker
conversion fell from 35.910 to 5.592 ms. The reports retain all samples.

The first worker task on `Trans.dat`, including startup, fell from
170.265 to 19.845 ms. The edit benchmark also records 20 warm calls.
Time to first cut at the 95th percentile fell from 58.205 to 4.295 ms.
Some large inputs have only three warm calls, so small differences should
be interpreted with caution.

## Memory and transfer

| Measurement                                       | Original port | Optimized |
| ------------------------------------------------- | ------------: | --------: |
| WASM binary, bytes                                |     5,535,774 | 4,549,912 |
| 512³ padded mask, WASM capacity after conversion  |  1,229.75 MiB |    16 MiB |
| 512³ padded mask, sampled peak Chrome process RSS |     2,081 MiB |   915 MiB |

WASM capacity covers linear memory of the direct module. It excludes input
arrays held by JavaScript. The 512³ workload has a small foreground in a
128 MiB input. A dense mesh needs more memory. The process measurement
samples the Chrome process group every 100 ms and includes the browser,
shared pages and other allocations. Sampling can miss short peaks and
count shared memory more than once.

The add-on transfers its own crops and contour snapshots. It keeps the
original arrays attached. Small crops share bounded worker messages.
A multi-surface projection converts and consumes one temporary mask at
a time. Earlier segments still take precedence on overlapping voxels,
including segment zero.

## What changed

- Contour stitching reuses nearest-point searches in both directions.
  It bounds the dynamic program using legal paths and lower costs. It
  retains original tie breaking and seam order. Capping uses packed erosion.
- Labelmap extraction reads slabs, indexes all requested labels together
  and processes the intersecting regions with a one-voxel halo in absolute
  IJK coordinates. Fragmented inputs can use the dense VTK path.
- Mesh preparation builds adjacency in vertex order. Smoothing retains
  VTK's passband, 20 iterations, duplicate neighbour contributions and
  rounding. It remains the largest stage for the two-label lung case.
- A plane sweep visits only intersecting triangles. The rasterizer writes
  foreground spans directly. Slices requiring nontrivial loose-end repair
  use VTK. Open and irregular meshes can therefore see smaller speedups.
- The contour worker fills scanlines on aligned grids and indexes candidate
  edges on rotated grids. Both preserve the original edge tests, holes and
  preexisting labels. Worker dependencies load on demand.

## Browser support

The optional smoothing loop is 982 bytes inside the WASM binary. The
module uses one shared C++ implementation compiled twice. A failed SIMD
compile or link selects the scalar version for the rest of that instance.
No extra download, application flag, browser sniffing, shared-memory
requirement or special server configuration is needed.

A modern browser can still run on a CPU without required instructions.
[V8 on x86-64](https://github.com/v8/v8/blob/main/src/codegen/x64/assembler-x64.cc#L110-L115)
checks for SSE4.1. [WebKit on x86-64](https://github.com/WebKit/WebKit/blob/main/Source/JavaScriptCore/runtime/Options.cpp#L879-L880)
can disable WASM SIMD without AVX. For example, the
[IdeaPad 1 14IGL05](https://psref.lenovo.com/syspool/Sys/PDF/IdeaPad/IdeaPad_1_14IGL05/IdeaPad_1_14IGL05_Spec.html)
shipped with the [Celeron N4020](https://www.intel.com/content/www/us/en/products/sku/197310/intel-celeron-processor-n4020-4m-cache-up-to-2-80-ghz/specifications.html),
which supports SSE4.2 and lacks AVX. The same CPU can therefore satisfy
one engine's requirement and miss another's. PolySeg tries the actual
module once instead of inferring support from the computer's age.

### How much depends on SIMD?

The following runs measure the complete labelmap-to-surface call in Chrome,
including the smoothing loop. The two diagnostic runs check the active
code path. They are separate from the uninstrumented measurements above.

| Input                  | Original port (ms) | SIMD verified (ms) | SIMD blocked (ms) |
| ---------------------- | -----------------: | -----------------: | ----------------: |
| BODY                   |            280.170 |             84.305 |            99.340 |
| Lungs, two labels      |            864.320 |            182.790 |           215.295 |
| Padded ellipsoid, 512³ |            237.175 |              5.675 |             6.590 |
| 100 labels             |            101.655 |              4.755 |             5.395 |

Even without SIMD the BODY conversion was 2.8× faster than before. The
contour triangulation, rasterization, transfer and other improvements run
on both paths.

The [browser runs](./baseline/portability) each used 27 inputs and 998
timed calls. The probe observed 38 smoothing kernel initializations per
run across pages and workers. Each first run verified that the kernel
loaded. Each second run blocked linking to exercise the fallback. These
eight runs checked 7,984 calls on one M4 Max. The WebKit build here is
the engine distributed with Playwright.

| Browser or engine            | SIMD matches | Fallback matches |
| ---------------------------- | -----------: | ---------------: |
| Chrome 158.0.8127.108        |    121 / 121 |        121 / 121 |
| Edge 158.0.4370.61           |    121 / 121 |        121 / 121 |
| Firefox 148.0.2 (Playwright) |    121 / 121 |        121 / 121 |
| WebKit 26.4 (Playwright)     |    121 / 121 |        121 / 121 |

In a separate minified Vite app, the packed npm module also ran in
Chrome's main page and a worker without cross-origin isolation. With
normal compilation and with SIMD compilation rejected, all 12 conversions
matched ICR. Each instance tried to compile the optional kernel once.
Both paths used a single WASM asset.

A supplemental check launched the desktop Firefox 161.0.1 executable in
temporary profiles. Both modes passed 121 cases and 998 calls. Its main
page observed the expected path 18 times per run. The Firefox distributed
with Playwright was substantially slower here. Use the paired browser
results to check compatibility and avoid extrapolating its timings to
desktop Firefox or other hardware.

The x86-64 checks ran Node 24.18.0 for macOS and Linux under translation
on the same Mac. All 20 package and native comparison tests passed with
`--no-enable-avx` and again with `--no-enable-sse4-1` on each OS.
The former allowed SIMD and the latter took the scalar path. These tests
exercise CPU feature restrictions. They do not measure a physical Intel
or AMD laptop.

## Accuracy and limits

The original ICR 0.4.0 launcher, binary and expected hashes remain frozen.
The harness checks mesh coordinates and connectivity, labelmap bytes and
grid metadata. It validates each repetition. Geometry checks also compare
components, Euler characteristic, boundaries, degeneracy, area, volume
where defined, and vertex distances. Seven mesh cases had zero vertex
Hausdorff distance and matching topology. Both hole masks had zero
differing voxels.

Equivalence preserves limitations of the original algorithm. The six
contour geometry cases still have six raw boundary edges and two degenerate
faces. The anisotropic MPR round trip still has Dice scores of 0.976331
and 0.942149 against the starting labels. The optimized outputs match
the baseline in those cases. Matching the reference on these tests
cannot establish accuracy on every possible input.

The [native comparison tests](./native-equivalence.test.mjs) also cover
all 256 marching-cubes configurations, word boundaries, signed and floating
labels, repeated vertices, branching contours, keyholes, oblique planes,
open triangles and scalar fallback. The worker tests compare fills and
projections with the original per-voxel calculations, including rotated
grids and overlapping segments.

During development, separate stress tests made 8,226 native comparisons
against ICR, including 360 irregular or open meshes. These counts include
repeated configurations. Other focused checks covered 10,014 triangle
strip cases, 56,320 raster masks, 10,000 cap cases, 20,000 cuts, 16,000
frame scans and crops, 10,500 projections and 4,500 contour fills. These
one-off experiments supplement the checked-in tests.

The packaging workflow runs the built package tests and `benchmark:test`
on Node 24. These deterministic checks compare outputs and test the
fallback. No timing threshold runs in CI.

## Upstream and build

Fetched [PerkLab PolySeg](https://github.com/PerkLab/PolySeg/tree/7186d8bba27b7aefc67abfa019898d8079be8b78)
and [ICR PolySeg-WASM 0.4.0](https://bitbucket.org/icrimaginginformatics/polyseg-wasm/src/0fdf4f40e089f57e5ff9927a099a58465891ea90/).
The ICR import already contained the current PerkLab changes in the
26 shared converter files, with formatting and ribbon naming differences.
There was no newer PerkLab converter to merge. Checked the related
[Slicer labelmap implementation](https://github.com/Slicer/Slicer/blob/68c53a076dd5e7c30555b45ec7a344290510be2c/Libs/vtkSegmentationCore/vtkBinaryLabelmapToClosedSurfaceConversionRule.cxx)
and [SlicerRT contour implementation](https://github.com/SlicerRt/SlicerRT/blob/8f58cc62f8672f0fadcd1fc18b387ae3a24c01d2/DicomRtImportExport/ConversionRules/vtkPlanarContourToClosedSurfaceConversionRule.cxx).
The build keeps the pinned Kitware VTK/Emscripten image and uses link-time
optimization with floating-point contraction disabled. A fresh build in a
second directory produced byte-identical JS and WASM files. See the
[build instructions](../../polyseg-wasm/README.md) and
[third-party notices](../../polyseg-wasm/THIRD_PARTY_NOTICES.txt).

| Build         | WASM SHA-256                                                       |
| ------------- | ------------------------------------------------------------------ |
| Original port | `773044bc11ea721d0f10d377a0d35a1d70af8fed3a480af2e83bc1a2a1b95f8c` |
| Optimized     | `15e69d66f83f91e3ce75b92285fe52550efe334d57a5f9bf12e7e16e90d7c6f9` |
