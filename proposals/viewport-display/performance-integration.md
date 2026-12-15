# Performance integration in Cornerstone3D 6.0

**15 December 2026 · Local `viewport-display` tree at `2e0c94376`**

The viewport, CPU reslicer, PolySeg and interactive segmentation work now
run together. The [mobile report](mobile.md) covers the same code. The
[OHIF plan](ohif-plan.md) is a separate migration. Viewers stayed at
`93198eedf` throughout this integration.

| Local comparison | Earlier | Integrated |
| --- | ---: | ---: |
| Preview of 6.3 million contiguous voxels | 697 ms | 18 ms |
| Highest sampled JavaScript heap in that edit | 317 MiB | 118 MiB |
| Four-pane Canvas scroll with smooth edges | 66.8 ms | 13 ms |
| RTSTRUCT complete in three views | 1,311 ms | 1,049 ms |
| Oblique stops that reached final resolution | 0 of 84 | 84 of 84 |

These are desktop Chrome measurements. The last row compares the original
reslicer with the integrated reslicer. The other rows compare the
viewport tree immediately before and after integration. [Android emulator
graphics hangs](mobile.md#two-pane-android-graphics-hangs) remain an open
issue. The same failure occurred in a page using only 2D canvases.

## What changed

| Area | Integration result |
| --- | --- |
| PolySeg | All 83 files in `packages/polyseg-wasm` already matched the native port, including C++, generated WASM and the SIMD code. In the full port, 166 of 189 paths matched byte for byte before integration. |
| CPU reslicer | Applied all 12 paths and verified each against the optimized source. The initial and final passes derive slab spacing from the same cut geometry. The optimized sampler retains the portable path when WebAssembly is unavailable. |
| Segmentation and rendering | Applied all 31 paths covering row storage for full masks, history, Canvas labelmaps, shared RTSTRUCT work, tests, benchmarks and migration guidance. The control build received only the instrumentation patch. |
| Interaction | CPU and GPU now agree at fractional pane widths. An aligned Canvas layer preserves exact voxel boundaries with the compact sampler and with an outline extending beyond the image. |

The 23 differing PolySeg paths were reviewed in five groups. Six examples
use `configure` and explicit collection modes. Three conversion and
annotation files preserve revision guards, transfer ownership and holes
on their parent contour. The public export snapshot reflects the new
API. Five migration and codemod files include the broader 6.0 migration.
The other eight files keep packaging checks, vtk.js 38.2.20, workspace
dependencies, the generated-file exclusion, example registration and
local linking compatible with the current tree. The later RTSTRUCT work
also replaced `polySegConverters.js` and its test with the versions
from the performance worktree. This leaves 164 of 189 files identical
to the original port, including all 83 files in the native package.

All 31 changes are present. In the final tree 24 files match the
performance worktree byte for byte. Two of the seven differences are
links from the [measurement notes](measurements.md) and
[earlier performance study](interactive-performance.md) to the final
results. We kept the newer
[boundary assertions](../../tests/vitest-browser/smoothEdges.browser.test.ts)
and [rendering guide](../../packages/docs/docs/migration-guides/6x/2-rendering-changes.md).
Two more files, `PlanarViewport.ts` and `CanvasFrameRenderPath.ts`, now
handle 2D canvas restoration. The Canvas sampler also restores the cached
labelmap image. These changes leave the resampling math and public API intact.

In the [Canvas sampler](../../packages/core/src/RenderingEngine/CanvasActor/canvasLabelmapLayer.ts),
the fast path bypassed a rounding correction in the general path. Applying
the same epsilon everywhere changed the weights on smooth boundaries.
The integrated code multiplies before dividing for whole-pixel spans
on axis-aligned views. It preserves the original transform for oblique
views, fractional spans and offsets between pixel centers and edges. A 64 × 64 checkerboard in an
809 × 809 canvas went from 1,617 incorrect labels to zero. The
[regression test](../../packages/core/test/canvasLabelmapLayerResize_test.js)
exercises a smaller instance with and without the outline.

The four-pane resize comparison exposed two additional cases. At 3× the
image was 411 pixels wide starting at x = 58.5. A computed width of
411.00000000000006 added 588 colored pixels across four panes, all in
column 469. At 2.625× the intended origin of 51 was stored as
51.000000000000014. The resulting boundary moved eight rendered pixels
in one pane. The correction recognizes integral spans with an origin at
a pixel edge or center to within machine precision. An intentional shift
of 0.000001 pixels still changes the selected voxel. We reproduced both
failures in tests before applying the corrections. The original failures
and the repeat comparisons are in the verification data.

**Graphics recovery.** We reproduced blank panes during Android testing.
The rendering engine now rebuilds lost 2D buffers and replaces stale
staging canvases on WebGL recovery. This applies to the CPU path too.
See the [control and recovery trials](mobile.md#when-the-browser-loses-a-graphics-context)
for what happened to open previews after a GPU process exit.

**Worker failures.** Two views requesting a cut of the same mesh in
the same turn can share a worker request. Each view receives its own
plane order and contours. When the worker fails,
`clipAndCacheSurfacesForViewport` rejects every participating promise.
A successful empty cut remains a valid result. Callers can retry.
[The tests](../../packages/polymorphic-segmentation/src/utilities/clipAndCacheSurfacesForViewport.test.ts)
check failure, retry, distinct topology and assignments.

## Measurements from the integrated tree

The tables show the comparison build → integrated build. Times are
milliseconds unless noted. For time and memory, lower is better.
The local machine was an Apple M4 Max with 64 GiB of RAM.
Desktop measurements ran separately from the mobile tests.

The CPU measurements use the handoff's original and refinement-only
runs as references. We repeated the integrated build with the same
recorded environment, Chrome 159.0.8154.59, data and sampling schedule.
The segmentation comparisons alternate run order on the same machine.
Both segmentation builds include the native PolySeg port. We compared
them using identical benchmark code. Most editing and rendering rows
are medians of three runs. Both 2.625× rows use the same single pair.

### CPU reslicing

The reslicer ran 98 cases over three rounds with 22,002 scheduled
observations. Across the 76 comparable CPU operations, 73 medians fell,
3 stayed the same and 0 rose. The median of the speed ratios was
2.22×. The number of operations above 16.67 ms at the median went
from 15 to 2. The two remaining cases were CT with a compound
angle and a 10 mm maximum intensity projection (17.22 ms), and an oblique
projection of the wide phantom (32.66 ms). The 95th percentile rose for
3 operations. All three were PET cases. The largest increase was 0.04 ms.

| CPU workload | Median (ms) | 95th percentile (ms) | Median ratio |
| --- | ---: | ---: | ---: |
| CT oblique | 1.93 → 0.62 | 2.09 → 0.71 | 3.11× |
| CT oblique MIP | 26.46 → 5.46 | 27.14 → 5.72 | 4.85× |
| PET oblique MIP | 0.94 → 0.57 | 1 → 0.69 | 1.63× |
| 1,024 × 1,024 × 224 phantom, oblique MIP | 221.81 → 32.66 | 225.63 → 34.74 | 6.79× |
| CT oblique MIP, 1,024² sampler | 65.88 → 12.77 | 67.41 → 13.12 | 5.16× |
| CT stop to 512² final view¹ | 166.98 → 133.22 | 183.94 → 134.12 | 1.25× |
| CT stop to 1,024² final view¹ | 216.68 → 150.12 | 250.12 → 166.82 | 1.44× |

¹ The original build never reached the final resolution in any of 84
oblique stops. For those two rows the reference includes only the
refinement fix. Both the corrected reference and the integrated build
reached all 84 stops, including 78 uncached views. MIPs use a 10 mm slab.
The last two rows include the wait after interaction stops. The other
rows measure the sampler itself.

### Editing a mask

The 512 × 512 × 60 volume was already cached. These rows used Chrome
with Metal. Preview time includes the first render event and the check
that the render input contains the expected label. It excludes physical
screen refresh. Accept, undo and redo measure the API calls. Undo
reopens the preview. The test rejects it before redo. Heap is the
highest observed JavaScript heap, including the starting allocation.
These numbers exclude GPU memory.

| Changed voxels | Preview rendered | Accept | Undo | Redo | Heap (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 48 in a patch | 92 → 19 | 2 → 1 | 1 → 1 | 0 → 1 | 108 → 108 |
| 157,286 contiguous | 103 → 18 | 8 → 1 | 1 → 1 | 1 → 1 | 112 → 109 |
| 1,572,864 contiguous | 194 → 18 | 63 → 3 | 3 → 2 | 2 → 2 | 166 → 112 |
| 1,572,864 scattered | 305 → 37 | 131 → 27 | 88 → 17 | 88 → 17 | 230 → 128 |
| 6,291,456 contiguous | 697 → 18 | 213 → 8 | 8 → 6 | 9 → 6 | 317 → 118 |

Two additional comparisons used the same 6,291,456-voxel mask. With
SwiftShader, the software renderer, median time to preview went from
721 to 201 ms. On the smaller 157,286-voxel mask it went from
204 to 206 ms. When the test waited for the initial software frame
to finish before starting the large edit, the median was
668 → 18 ms. Software rendering can still dominate the time a reader waits.

The background job test isolates input preparation and protection
against writes made outside the API. With one, two and four layers,
the combined medians were 37.4 → 8.9 ms, 70.9 → 11.8 ms, 138.3 → 23.9 ms, respectively.
Both checks for external writes still run.

### Rendering and reconstruction

The large fixture uses four 512 × 512 images in 768 CSS pixel panes.
The software run uses SwiftShader. The last two rows use one desktop
run with 128 × 128 images in 512 CSS pixel panes at a device pixel
ratio of 2.625. The WebGL scroll time rose slightly on this fixture
and on the larger software draw. A single run does not establish
a repeatable slowdown.

| Four panes | Redraw | Paint | Scroll | Scroll p95 |
| --- | ---: | ---: | ---: | ---: |
| Metal · Canvas · standard | 1.3 → 1.4 | 27.4 → 6.5 | 41.8 → 10.6 | 43.8 → 11.7 |
| Metal · Canvas · smooth | 1.3 → 1.2 | 52.5 → 9 | 66.8 → 13 | 70.5 → 14.5 |
| Metal · WebGL · smooth | 16.8 → 16.7 | 16.6 → 16.8 | 16.7 → 16.5 | 17.7 → 18 |
| Software · Canvas · smooth | 12.3 → 12 | 62.4 → 19.4 | 78.7 → 24 | 82.6 → 25 |
| Software · WebGL · smooth | 154.3 → 153 | 155.4 → 155.2 | 158.3 → 159.1 | 160.8 → 163.3 |
| 2.625× · Canvas · smooth | 1.6 → 1.2 | 191.5 → 24.1 | 212.5 → 25.2 | 228.7 → 28.1 |
| 2.625× · WebGL · smooth | 16.9 → 16.7 | 16.4 → 16.5 | 16.8 → 17.9 | 18.3 → 21.1 |

**One PolySeg worker handled 62 jobs.** The earlier version submitted
31 conversions, 62 bounding box requests and 62 cuts. The integrated
version submits 31 conversions and 31 cuts. Each cut handles the requested
planes together and returns the contours to each view in its own order.
Each production run started on a fresh page.

| Production bundle | Pairs | First contours in both MPR views | All three complete | Jobs on one worker |
| --- | ---: | ---: | ---: | ---: |
| Chrome | 5 | 256 → 251 | 1,311 → 1,049 | 155 → 62 |
| WebKit | 3 | 335 → 319 | 2,098 → 1,032 | 155 → 62 |

The [default pool size](../../packages/polymorphic-segmentation/src/registerPolySegWorker.ts#L42)
is one. We also counted actual workers in four separate Chrome page loads.
We tested each build with the browser reporting 16 and then 2 logical
processors. In both builds and both settings, the page created exactly one
`polySeg` worker and produced identical contour geometry. The override
changed the value reported to the application. It did not limit the
host CPU. Each additional worker requested by an application has its own
WASM memory.

### Native PolySeg

All 121 outputs across 27 scenarios matched the earlier optimized
reference. That first comparison used different browser versions.
We repeated both builds in Chrome 159.0.8154.59. All 121 comparisons
passed again. The median of 121 nonzero timing ratios was
1×. The native module hash was identical across these two builds.
This comparison checks that integration preserved the optimized port.

| Build | Full run (s) | 256³ RSS | 256³ WASM | 512³ RSS | 512³ WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| Comparison | 48.66 | 835 | 16 | 920 | 16 |
| Integrated | 49.6 | 836 | 16 | 919 | 16 |

Memory is in MiB. RSS measures the Chrome process group. It includes
browser overhead, can count shared pages twice and can miss peaks between
100 ms samples. WASM is the highest observed linear memory capacity for
the direct module. The padded memory cases contain a small foreground.
See [the benchmark guide](../../packages/polymorphic-segmentation/benchmarks/README.md)
for fixture and measurement details.

### Mobile layouts

In a separate comparison, [one fusion pane and a two-pane layout](mobile.md#one-or-two-panes-on-a-phone)
produced identical PET/CT fusion images on iPhone and Android. We
compared 252 pane captures across the two builds, including forced CPU
fallback. The following segmentation tests used a different input, a
synthetic 128 × 128 × 8 stack with an editable labelmap.

| Layout | Paired runs | Pane captures | Mask stages | RTSTRUCT pairs |
| --- | ---: | ---: | ---: | ---: |
| Phones, two panes | 5 | 300 | 90 | 0 |
| Tablets, four panes | 4 | 480 | 72 | 4 |
| Earlier four-pane phone diagnostics | 3 | 360 | 54 | 3 |

Each pair checked scrolling, preview, acceptance, undo, rejection, redo
and resize with WebGL, Canvas and the fallback without `OffscreenCanvas`
and `scheduler`. The tablet runs also checked RTSTRUCT in three planes.
The phone rows include Chrome and WebView on the Android emulator,
Safari and WKWebView on the iPhone simulator, and a complete Chrome
run after graphics recovery. The interrupted runs are recorded below.
Three additional two-pane Android WebGL pairs matched across
60 pane captures and 18 mask stages.

The [graphics recovery tests](mobile.md#when-the-browser-loses-a-graphics-context)
distinguish the browser losing a graphics context from the browser
itself being terminated. A browser tab that has exited cannot recover
through a viewport redraw.

## Correctness checks

Two Chromium screenshot tests initially failed. Restoring only the
old integer pane measurements in a comparison bundle made both pass.
After verifying the two label regions and the active outline, we updated
the [five affected reference images](mobile.md#why-five-desktop-reference-images-changed).
No tolerances or expected test outcomes changed. The 82 pixel difference
summaries for the renderer comparisons matched the earlier 306-test run.
These checks allow the existing differences between rendering backends.
The before and after comparisons of one backend use exact frame hashes.

| What was checked | Result |
| --- | --- |
| Final integration | Clean dependency install with the locked versions. All 11 packages passed validation on Node 24.18.0 and 26.15.0. All 3,850 ESM files matched the working build. A separate rebuild reproduced both native WASM binaries and the PolySeg JavaScript glue byte for byte. |
| Desktop | 5,903 Jest tests in 433 suites, 1,694 Karma tests, 261 browser tests and 306 Playwright cases passed. There was one TODO, one disabled decoder check and two existing expected browser failures. Each of two additional display scales passed 76 checks. Playwright used zero retries and had zero skips. |
| Upgrade path | All 31 TypeScript guide examples, 11 registry workflows and 598 codemod fixture executions passed. The docs built. All 607 local article links across eight 6.x migration pages resolved, including 543 section links. Existing warnings remain for API comments, image size extraction and HTML in three 2.x guides. |
| CPU output | Each of the optimized and portable samplers reproduced 6,660 reference buffers covering 2,406,785,457 pixels. All 910 RGBA frames matched. Separate numerical tests covered 339,819,976 samples, with zero byte or range differences. |
| Preview and history | For five masks, each of five steps compared the stored and displayed values at all 15,728,640 voxels in each build. An independent comparison included 500 masks with conflicting edits, covering 1,567,288 voxels. |
| Canvas | All 780 desktop pane captures matched. An independent check matched 2,064,600 pixels in 1,800 draws. A separate integer reference checked the label and opacity of all 23,519,575 pixels in 1,400 scenes, including axis flips, edge ties, outlines and small rounding errors. |
| RTSTRUCT | Both builds showed 13, 17 and 32 contours. All 5,486 cut records, 11,625,621 coordinate values and 3,892,856 connectivity entries matched. The additional plane test compared 33,839 planes across 1,200 stacks. |
| Interactive examples | The original example UI and cached input files ran against newly built bundles in an isolated copy. Chrome and WebKit each passed 20 cases, including linked navigation, editing and result export. A narrow Chrome window at 393 CSS pixels passed four additional cases. All 44 exported rows carried verified hashes. |
| Mobile | Each of the iPhone and iPad simulators and the Android emulator passed 1,954 tests with two expected failures and two skips. [Mobile coverage](mobile.md) separates full suites, embedded browsers, native gestures and checks of the fallback when WebGL or WebAssembly is unavailable. |

## What remains unverified

- Android Chrome on the default emulator graphics settings had
  [three graphics hangs](mobile.md#two-pane-android-graphics-hangs)
  across two extra trials with two panes. Both integrated frames
  redrew automatically after the process restarted. A standalone
  page with two visible 2D canvases also triggered graphics hangs.
  Check the same flows on physical hardware before release.
  The table includes the subsequent complete comparison. A separate
  system interruption required restarting the Android core tests.
- These are local measurements on one Mac and virtual devices. Older
  browsers, physical GPU drivers, memory pressure on a real phone and
  sustained use under thermal throttling remain release checks.
- OHIF stayed at `93198eedf`. The [viewer plan](ohif-plan.md) covers
  dependency alignment, migration and the remaining viewer tests. These
  library results cannot establish OHIF screen parity or end-to-end
  viewer performance.

## How to reproduce the comparison

Use the [measurement instructions](measurements.md#reproduction), the
[interactive commands](interactive-performance.md#reproduction) and the
[RTSTRUCT fixture](measurements.md#rtstruct-on-three-planes). Time the
two versions separately with the same browser and renderer. The exhaustive
preview verification runs separately from timing. Keep the benchmark
instrumentation on the comparison copy. The integrated tests already
include it. See [the earlier performance study](interactive-performance.md)
for the original handoff measurements and [the mobile smoke proposal](mobile.md#proposed-mobile-ci-smoke-test)
for the smaller check suitable for pull requests.
