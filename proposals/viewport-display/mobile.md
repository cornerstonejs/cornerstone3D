# Mobile rendering in Cornerstone3D 6.0

**15 December 2026 · Local verification of `viewport-display`**

The final mobile runs used the local `viewport-display` worktree at
`2e0c94376` with the viewport, PolySeg, CPU resampler and interactive
segmentation changes integrated. The browser test workspace matched
the target source and test files by SHA-256. See the
[performance integration](performance-integration.md) for the checks
on sampling, editing, Canvas rendering and RTSTRUCT cuts.

## One or two panes on a phone

Both layouts worked on iPhone 16 Simulator and the Android Pixel 9
emulator. The first showed a single PET/CT fusion image. The second
showed that fusion image with a separate CT pane below it. **Every
fusion pixel was identical with and without the CT pane** at each
corresponding step.

Each trial loaded the same CT (512 × 512 × 135) and PET (128 × 128 × 135)
data, verified their input hashes and started a new layout. We scrolled
three slices forward and back, first in the axial plane and then in the
coronal plane. We checked that the complete canvas was on screen, that
the PET overlay contained color, that the CT image was grayscale and
that the two panes followed the same slice. All 252 pane captures
matched the pre-integration build exactly.

| Browser | Canvas per pane | Default settings | `isMobile: true` | With WebGL blocked |
| --- | ---: | ---: | ---: | ---: |
| Android Chrome | 924 × 924 | 42 / 42 | 42 / 42 | 42 / 42 |
| iPhone Safari | 1,011 × 1,011 | 42 / 42 | 42 / 42 | 42 / 42 |

One separate comparison checked whether returning to the same location
recreated the very first frame. On the first coronal fusion slice with
WebGL, three pixels on Android and four on iPhone differed by one color
level on return. The world position was unchanged. The same pixels
changed in the earlier build and the integrated build, with one or two
panes. The Canvas fallback reproduced the first frame exactly.

For phone layouts, keep the routine checks to one and two panes. Use
desktop, iPad and Android tablets for four-pane comparisons and
three-plane reconstruction.
The earlier four-pane phone runs and six-pane engine tests below are
diagnostics for context loss and cleanup. These test sizes do not impose
a limit on the public viewport API.

On the iPad (A16) Simulator and a separate Android 16 tablet emulator
(2,560 × 1,600 pixels at 320 dpi), the four-pane comparison passed
in Safari, WKWebView, Chrome and Android WebView. All 480 pane
captures and 72 mask stages matched. The same RTSTRUCT produced
13, 17 and 32 contours in the three planes on each browser. The Android
tablet ran this comparison only. The full Android suite used the Pixel 9
profile.

## What ran

| Environment | Pixel ratio | Sampler buffers | RGBA frames | Completed refinements |
| --- | ---: | ---: | ---: | ---: |
| iPhone 16 Simulator, iOS 26.1, Safari | 3 | 414 | 247 | 79 |
| iPad (A16) Simulator, iPadOS 26.1, Safari | 2 | 414 | 247 | 79 |
| Pixel 9 profile, Android 16 emulator, Chrome 133 | 2.625 | 414 | 247 | 79 |
| iPhone 16 Simulator, iOS 26.1, WKWebView | 3 | 360 | 175 | 61 |
| Pixel 9 profile, Android 16 emulator, System WebView 133 | 2.625 | 360 | 175 | 61 |
| **Total** | | **1,962** | **1,091** | **359** |

The reference run used an iPhone 16e Simulator at the same pixel ratio and OS
version. The Apple runs here used Xcode 26.1. Chrome and System WebView both
reported 133.0.6943.137 on API 36. The host apps loaded local pages in an
embedded browser. The tests exercised Cornerstone directly. OHIF integration
has its own [audit and plan](ohif-plan.md).

Every environment ran the same 66 sampler and 19 viewport cases with the
WebAssembly SIMD path available and again with compilation denied by a
content security policy. The runs covered CT (512 × 512 × 135), PET
(128 × 128 × 135), fusion, labels and synthetic scalar volumes. They
included orthogonal and oblique views, thick slabs, motion and the final
high-resolution frame after motion stopped. The harness checked bytes
against the resampler project's reference hashes for each environment.
It also checked all six PolySeg conversions with and without SIMD.

Safari and WKWebView reported no support for linear filtering of
32-bit float textures on the Apple simulators. vtk.js 38.2.20 warns
when it sees a 32-bit float format without `OES_texture_float_linear`.
That warning alone does not tell us which filter was selected. Cornerstone
checks the capability separately and [preserves the float data](../../packages/docs/docs/migration-guides/6x/2-rendering-changes.md).
The PET and fusion outputs matched their references with that capability
unavailable. Check both paths on physical hardware before release.

The test with WebGL disabled starts twice on Android. A page that has
already seen a working GPU can retain its texture capabilities while
Chromium blocks new contexts. A fresh origin starts without them. We
compared sampled values with the matching input and filtering settings
and required the same displayed pixels in both cases.

In an initial Android test with WebAssembly blocked, one oblique scroll
capture at slice 90 matched the finished 924 × 924 frame instead of the
moving frame. All other samples agreed with the reference. A full repeat
of that case matched both frames. The performance archive preserves the
first capture, the reference and the repeat. No tolerance was changed.

## What a reader can do

The [two-pane example](../../packages/tools/examples/viewportDisplay) supplied
the synthetic study. XCUITest and Android input events drew a Length and a
brush stroke in a narrow layout. The harness changed groups, clicked controls
and checked the rendered canvases, SVG, preview and stored labels separately.

1. Draw in dimension group 10 while the second pane shows 20. Only the
   first pane shows the measurement. Switch the second pane to 10 and
   it shows the same measurement.
2. Paint a preview. Both panes show it. The stored mask still contains
   zero painted voxels. Read-only access blocks acceptance and keeps
   the preview available.
3. Accept, hide the mask in only the second pane and show it again.
   Undo restores the preview and the original stored pixels. Reject
   restores the picture from before the stroke.

The three browsers ran the same workflow twice with the preview open,
once on WebGL and once with the CPU canvas. They rotated to landscape
and back to portrait. The test checked that both measurements and masks
remained visible and compared all RGB values through a canvas signature
before and after the round trip. The number of stored voxels stayed zero
until acceptance.

In another run each browser left the app for the home screen with an
open brush preview. The test recorded the browser's own visibility
events, returned to the same page and verified both canvas signatures
and the number of SVG measurement lines. The preview survived on all
three devices. This tests a short switch between apps. Recovery from
operating system process termination needs a separate check.

The OS delivers intermediate touch positions for each swipe. The
exact path can vary between runs. For each gesture we compared every
visible mask pixel with the voxels that the gesture saved. The projected
footprint matched in both panes.

| Native gesture run | Pane width in pixels | Voxels saved | Painted pixels per pane | Incorrect pixels |
| --- | ---: | ---: | ---: | ---: |
| iPhone Safari · WebGL | 813 | 209 | 33,690 | 0 |
| iPhone Safari · Canvas | 813 | 209 | 33,690 | 0 |
| iPad Safari · WebGL | 821 | 194 | 31,843 | 0 |
| iPad Safari · Canvas | 821 | 194 | 31,843 | 0 |
| Android Chrome · WebGL | 809 | 177 | 28,222 | 0 |
| Android Chrome · Canvas | 809 | 177 | 28,222 | 0 |
| iPhone WKWebView | 997 | 173 | 41,937 | 0 |
| Android WebView · WebGL | 946 | 176 | 38,527 | 0 |
| Android WebView · Canvas | 946 | 174 | 38,092 | 0 |
| iPhone Safari · fallback | 813 | 209 | 33,690 | 0 |
| Android Chrome · fallback | 809 | 177 | 28,222 | 0 |

The fallback rows blocked both WebGL and WebAssembly. A separate
deterministic test fed each backend the same three sequences of 22
mouse moves on all three mobile browsers and desktop Chrome. It required
identical voxel indices, identical visible footprints and agreement
between preview and acceptance for each sequence.

## Problems reproduced and fixed

| Symptom | Change | Check |
| --- | --- | --- |
| Some Android panes stopped drawing as more engines opened. | Allocate a private WebGL context only when a pool slot draws. Release it when the engine is destroyed if the browser supports `WEBGL_lose_context`. | With three engines and six panes the first Android run updated two panes. All six updated after the fix. |
| Safari could leave a pane blank after many engine replacements. | On iPhone and iPad, ask WebKit once for the context back after one second if a window has freed a slot. Cancel that request on browser recovery or teardown. | [Restore timing tests](../../packages/core/test/webglContextRestore.jest.js) and the live engine replacement checks below. |
| An outlined labelmap could disappear on Android. | Both vtk.js mappers discard background fragments before the translucent pass writes its outputs. | The [shader tests](../../packages/core/test/vtkStreamingOpenGLImageMapper.jest.js) exercise the installed vtk.js templates. The browser tests count painted pixels. |
| A preview was missing or stale on a CPU slice. | Invalidate the sampled layer when the labelmap's render data changes. Remove that subscription on teardown. | The [example test](../../tests/vitest-browser/viewportDisplayExample.browser.test.ts) checks the preview before and after accept, hide, undo and reject. |
| An initial WebGL wait left a blank pane. | Automatic planar rendering uses a canvas until WebGL is available. | The same preview handle still works after the switch to WebGL. |
| Edges differed across the two halves of an iPad image or drifted on a fractional pixel ratio. | Resolve nearest-neighbor ties consistently and compute canvas label coordinates directly. | Check the complete edge and adjacent pixels at native density. |
| Video could hang or show the wrong frame when paused. | Prime inline playback on WebKit and handle a backward seek from the last frame on Android Chromium. | The [video suite](../../packages/core/test/videoViewportNext_test.js) checks the frame, event count and all RGBA channels against an independently presented frame. |
| A fast Length drag could end outside the image before statistics updated. | Check the final handles in the drawing viewport when `preventHandleOutsideImage` is enabled. | The [history test](../../tests/vitest-browser/drawingHistory.browser.test.ts) checks both the annotation store and undo. |
| A second PolySeg add-on could skip initialization. | Track initialization per add-on. | [Independent add-on instances](../../packages/tools/test/polySegInitialization.jest.js) initialize once each. |

### When the browser loses a graphics context

On the Android emulator we saw a blank pane in a four-pane test after
Chrome's GPU process exited. This happened twice before the recovery fix and once
with the older comparison build. In all three runs the first failing pane
was still transparent five seconds later. The emulator stayed up.
A CPU-rendered slice can also disappear when the browser loses the 2D
canvas used to present it.

The engine now listens for [2D canvas restoration](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/contextrestored_event)
and [checks for a lost context](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/isContextLost)
before reusing a rendered slice. It discards stale image and labelmap
buffers and redraws the current viewport. A restored WebGL surface gets
fresh staging canvases. Without that last step we could reject a
preview and still see it, even though the stored mask was correct.
[Browser tests](../../tests/vitest-browser/cpuResizeBlank.browser.test.ts)
cover loss of the output canvas independently of the labelmap.

We tested four panes with an open preview on desktop Chrome and Android
Chrome. We [restarted the GPU process](https://chromedevtools.github.io/devtools-protocol/tot/Browser/#method-crashGpuProcess)
in isolated test browsers. Five of six control runs still had four blank
panes at 5.5 seconds. We repeated the six runs with the fix, including
the fallback without `OffscreenCanvas` and `scheduler`. Six more trials
reset individual 2D output or labelmap buffers and dispatched restoration
events. In all **12 integrated trials** the four original frame hashes
matched at the 1.75, 3.5 and 5.5 second samples without user input. We
then checked acceptance, undo, rejection, redo and resize, including the
stored labels. These sample times describe local observations. They do
not guarantee a recovery time or cover termination of the browser tab.

### Two-pane Android graphics hangs

We also saw the failure with **two panes** on a fresh Pixel 9 emulator
using its default host graphics settings. The test used a synthetic
128 × 128 × 8 mask, with no PET or CT data. CPU and WebGL drawing both
passed. Then we deliberately hid `OffscreenCanvas` and `scheduler` from
the page to exercise the compatibility path in Chrome 133. The browser
reported three GPU process exits across two runs, including a repeat
that put the integrated build first.

| Build | First missed frame | 0.8 s after the miss | 2.5 s | 5 s |
| --- | --- | --- | --- | --- |
| Earlier | Undo, second pane | Blank | Blank | Blank |
| Integrated | Preview, first pane | Blank | Exact | Exact |
| Integrated, reverse order | Scroll, second pane | Blank | Exact | Exact |

Each row failed its immediate pixel check. The test then sampled the
same canvas without requesting a redraw. Exact means that the full
RGBA hash matched the same step of a successful run. The delay before
the graphics process exited is **additional** to the times in this table.
The recovery fix cannot draw a new frame while the browser is stalled.

Android recorded `EXIT_SELF` with status 2 for each affected process.
In the matching Chromium release, [status 2 denotes a hang](https://github.com/chromium/chromium/blob/133.0.6943.137/gpu/ipc/common/result_codes.h#L14).
[Chromium's GPU watchdog](https://github.com/chromium/chromium/blob/133.0.6943.137/gpu/ipc/service/gpu_watchdog_thread.cc#L695)
uses that status when a process stops making progress. After the
second exit, the test that forced WebGL waited through the two-minute
[availability check](../../packages/core/src/utilities/webglAvailability.ts).
It completed in 121.5 seconds. A later run on the same boot completed
all 60 pane captures and 18 mask checks. At that point Chrome reported
Vulkan disabled. The emulator also passed with Vulkan disabled at boot.

On another fresh emulator a standalone HTML page drew two visible
canvases. It used only 2D browser calls and had no Cornerstone, WebGL
or imaging data. Chrome initially reported Vulkan enabled. Two of
three runs stalled for 29.7 and 25.9 seconds during a draw and pixel
read. Both lost a context and Android recorded the same process exit.
One of those cases used `OffscreenCanvas`. This establishes that the
emulator can reproduce the failure independently of Cornerstone,
the number of fusion views and the choice of compatibility path.
It does not establish the exact driver fault or predict how physical
Android devices will behave. The verification archive includes the
standalone page and the failed samples.

### Replacing rendering engines

As a resource diagnostic the test kept six panes open across three rendering engines while
creating, rendering and destroying another 60 engines. It retained
references to the underlying WebGL contexts to expose leaks that garbage
collection could otherwise hide. Each destroyed engine released its
context. The test then changed the phase and required every persistent
pane to draw the new image with WebGL.

| Browser | Temporary engines | Released contexts | Evictions | Recoveries | Updated panes |
| --- | ---: | ---: | ---: | ---: | ---: |
| iPhone Safari | 60 | 60 | 3 | 3 | 6 |
| iPad Safari | 60 | 60 | 3 | 3 | 6 |
| Android Chrome | 60 | 60 | 0 | 0 | 6 |
| iPad Safari | 180 | 180 | 9 | 9 | 6 |

Three context losses in a run need three recoveries in the same engines
and slots. On the longer iPad run, nine eviction events involved the
same three slots. All nine recovered. The automatic fallback for a
planar viewport still applies if WebGL stays unavailable.

### A brush stroke on a fractional pane

On the iPad Simulator, a pane measured 410.265625 CSS pixels. WebGL
used the rounded layout width of 410. The CPU used the 821-pixel canvas
divided by the pixel ratio of 2, giving 410.5. With identical input,
WebGL painted 191 voxels and the CPU painted 192. Voxel (30, 26) was
the difference. Each renderer correctly displayed its own saved mask.
A screenshot check of either renderer alone would have missed the bug.

The [planar coordinate transform](../../packages/core/src/RenderingEngine/Viewports/Planar/PlanarResolvedView.ts)
now reads the fractional CSS size on both paths. The center of the 64 by
64 image maps to (31.5, 31.5) on both. Replaying the stroke produced the
same 191 voxels and 31,375 colored pixels on both paths. The
[two-pane test](../../tests/vitest-browser/viewportDisplayExample.browser.test.ts)
checks both directions of the transform before drawing.

### Pixel comparisons

In desktop Chrome at a pixel ratio of 2.625, a 384-pixel square in CSS
became a 1,008 by 1,008 drawing buffer. At that size a voxel boundary can
land exactly on a pixel center. Before the fix the CPU and GPU produced
880 different labels in the base mask, 1,073 in the smoothed fill and
2,140 in the outline. All three differences fell to zero on the fixed
fixture. The [edge test](../../tests/vitest-browser/smoothEdges.browser.test.ts)
also checks the corner voxel and adjacent pixels explicitly.

The mobile touch runs also exposed a special case at odd canvas sizes.
At width 809 the center pixel maps to a voxel coordinate of
`404.5 × (64 / 809)`. The product is just below 32 in JavaScript.
The CPU selected column 31 while the GPU selected 32. For an axis
aligned to device pixels, both the row sampler and the
general sampler now multiply before dividing. `(404.5 × 64) / 809`
gives exactly 32 and leaves smoothly weighted boundaries unbiased. A
[regression test](../../packages/core/test/canvasLabelmapLayerResize_test.js)
exercises the same tie with a 2 by 2 mask on a 49 by 49 canvas.

The production iPhone comparison caught an extra column of colored
pixels when the pane shrank from 176 × 176 to 176 × 137 CSS pixels.
In WebKit the calculated image span exceeded 411 device pixels by one
floating-point step. At the Android pixel ratio of 2.625, the calculated
origin was a fraction above 51. We now recover the intended size and
origin when a whole-pixel image spans pixel edges or centers and the
error is within machine precision. [The comparison](performance-integration.md#what-changed)
covers both cases, including intentional subpixel changes.

A separate check calculated the expected label at each pixel center
using integer image and canvas dimensions. Before the fix, both CPU
paths missed 1,160 pixels at 809 by 809. Every mismatch lay on a voxel
boundary. After the fix all 54,183,336 labels in 72 desktop frames
matched. The cases covered stack and volume inputs at device pixel ratios
of 1, 2, 2.625 and 3.

| Browser | Frames | Labels checked | Mismatches |
| --- | ---: | ---: | ---: |
| iPhone Safari | 12 | 11,928,328 | 0 |
| iPad Safari | 16 | 10,441,224 | 0 |
| Android Chrome | 12 | 10,261,844 | 0 |

Video checks compare all 12,288 RGBA values of a 64 by 48 frame with a
second video element at the requested presentation time. The browser
must present the exact same frame. The independent VP9 comparison with a
stored software decode allows a difference of four intensity levels for
color conversion. On WebKit the test can use the same frames encoded as
H.264. The video reference files stayed unchanged.

## Regression coverage

| Local run | Passed | Other results |
| --- | ---: | ---: |
| Jest, integrated worktree | 5,903 | 1 TODO |
| Desktop Karma, core / tools / decoders | 1,180 / 496 / 18 | 1 disabled decoder test |
| Desktop browser suite | 261 | 2 expected failures |
| Desktop density checks at 2 and 2.625 | 76 each | None |
| Desktop Playwright, Chromium | 306 | None |
| Each mobile browser, core / tools / decoders / browser | 1,180 / 496 / 18 / 260 | 2 expected failures and 2 skips |

Each mobile browser passed 1,954 tests. The embedded WebViews ran the
sampler, PolySeg and two-pane interaction checks. Their results are
separate from those browser suite counts. The density checks overlap
the desktop suite. The final runs had no unexpected failures. Earlier
test setup issues included interrupted local servers, an incorrect asset
path for PolySeg and timeouts under concurrent load. After correcting
the setup, we repeated the affected runs. Desktop Playwright used zero
retries and no screenshot updates.

- The [two known expected failures](../../tests/vitest-browser/viewStateSerialization.browser.test.ts)
  cover precision in the JSON view reference and a duplicate
  `CAMERA_MODIFIED` event on a repeated restore.
- The mobile browsers skipped a WebGPU-only check and the existing
  disabled deflated-transfer-syntax decoder case. The [adapter TODO](../../packages/adapters/test/segSourceFrameRoundTrip.jest.js)
  concerns SEG export from secondary capture without a source plane.
- The integrated source passed the workspace ESM build, core, tools
  and examples type checks, plus the strict public API checks covering
  31 guide examples. For the other packages, codemods and earlier
  baseline review, see [viewport verification](verification.md).

### Why five desktop reference images changed

Two Chromium tests use a three-column layout. A column can be
421⅓ CSS pixels wide. Reading the old integer width on the integrated
build reproduced both previous comparisons. Measuring the actual pane
width changed interpolation in all three [slice views](../../tests/genericViewport/genericLabelmapSliceRendering.spec.ts)
and in both [overlap views](../../tests/genericViewport/genericLabelmapOverlapPlayground.spec.ts).
We checked the images at the same output sizes and kept the existing
comparison tolerances. Both colored regions were present throughout.
Across all five images the red and green centers moved by less than half
a pixel per axis and their bounds changed by at most one pixel.
Switching the active segment changed 1,453 pixels in the stack and 920
in the axial pane. The other two panes were identical. We updated only
those five references, then ran the comparisons again with snapshot
writes disabled.

## Repeating the checks

Open the example with `pnpm run example viewportDisplay`. For a quick
desktop check of high-density coordinates, run the following from the
repository root after installing the pinned workspace dependencies.

```sh
CS3D_TEST_CHROME=1 CS3D_TEST_DPR=2 pnpm run test:vitest:browser genericStackApi smoothEdges viewportDisplayExample
CS3D_TEST_CHROME=1 CS3D_TEST_DPR=2.625 pnpm run test:vitest:browser genericStackApi smoothEdges viewportDisplayExample
```

These commands change pixel density in the desktop test browser. The mobile
runs above opened the same tests on the OS simulators and emulator using a
loopback launcher. Some older Karma fixtures set a fixed pixel ratio for
their stored images. The separate touch tests and frame comparisons read
the native backing-store size.

## Proposed mobile CI smoke test

Run **seven existing browser tests on three devices**. Use one required
status, `Mobile rendering`, after a short trial on pull requests. The
proposal leaves the existing CI workflows unchanged. Exercise one or
two panes on phones. Run the four-pane comparison on desktop, iPad and
Android tablets.

| Runner | Browser | What it catches |
| --- | --- | --- |
| macOS, one simulator at a time | Safari on iPhone, then Safari on iPad | Phone and tablet pixel densities, fractional pane widths and WebGL recovery |
| Linux, in parallel with macOS | Chrome on an accelerated Android emulator | Fractional pixel density, missing labelmaps and CPU fallback |

Reuse the two files from the existing Vitest browser suite.
[viewportDisplayExample](../../tests/vitest-browser/viewportDisplayExample.browser.test.ts)
has three tests. They check the coordinate transform, dimension groups,
measurement visibility, preview, read-only acceptance, undo, reject and
the transition from canvas to WebGL.
[smoothEdges](../../tests/vitest-browser/smoothEdges.browser.test.ts)
has four tests. They check the rendered labels on CPU and GPU for a stack
and a volume, including a one-voxel feature. Both files use synthetic
data. No DICOM server or OHIF build is needed.

**Measured locally on booted devices.** Each browser passed 7 of 7 in
a separate run. Vitest reported iPhone Safari 8.11 s, iPad Safari 7.28 s, Android Chrome 8.76 s.
These timings exclude device startup, installation and CI queue time.
The seven tests are already counted in each full browser suite.

To check that this small suite catches a real regression, we restored
only the old CSS width and height calculation in a test build. The CPU
and GPU tests both failed on the fractional pane in each mobile browser
and in desktop Chrome. All seven tests passed on each integrated build.
The check needs the fractional pane. A whole-number pane can pass with
either implementation.

**How to run it.** Use the repository's Node and pnpm versions. Run the
same test files on a local Vitest server in each job. The small browser
provider in the verification archive opens the URL with `simctl openurl`
on Apple and `adb reverse` plus Chrome on Android. Vitest receives the
results from the browser. Keep the Apple simulators sequential to reuse
one installation. Pin a tested Xcode and simulator pair from the
[macOS runner inventory](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md).
Use a pinned Android image with Chrome and [Linux runner acceleration](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
Use a fixed graphics configuration. For the host emulator tested
here, `-gpu host -feature -Vulkan` kept WebGL available and the full
test run completed without a graphics exit. Confirm the backend on
the Linux runner. Keep the synthetic Android job on loopback with
`adb reverse` once the image and tools are installed. Chrome exited during a local core run
while Google Play services was being replaced. We discarded that run
after 495 passes. The OS reported signal 9 for Chrome. This interruption
is separate from the GPU process exits above.

Check the actual runtime, pixel ratio and WebGL 2 capability before the
run. If a hosted Mac cannot supply WebGL 2 in Simulator, use an isolated
Mac with graphics support for that job.

**What should block a merge.** Start with a manual run on the candidate
branch and a known failing revision. Measure cold startup and reliability
before making the status required. Trigger the check for changes to
rendering, tools, loaders, the browser harness, build configuration or
dependencies. Skip device startup on docs-only changes. Report one result
per device and require all seven tests in each. Treat missing results, a
timeout or an unavailable required renderer as failures. Distinguish a
boot failure from a wrong pixel in the job summary. Save the failing
canvas, test name, browser version, pixel ratio and render plan. A blank
mask must fail even when the segmentation exists in state.

**What can wait.** Keep native swipes, rotation with an open preview,
background and resume, repeated engine replacement, WebViews and the
larger image comparisons in a scheduled run. Include a separate Android
tablet profile in this run so the phone job never needs a desktop layout. Check a physical iPhone,
iPad and Android device before a release. The smoke test uses scripted
browser input and cannot establish touch behavior or physical GPU support.

## Physical device check before release

Use the two-pane example on a phone or tablet with a trusted connection to
the example site. The data are synthetic. Check both orientations with the
onscreen controls visible. Keep a preview open while rotating, return to
portrait, accept it, undo it and discard it. The mask should track the same
anatomy through rotation, and the last step should leave the Length in
place. Background and reopen the browser during a second stroke. Record
the device, browser version, memory pressure warnings and any blank pane
or mismatch between the preview and saved labels.

## Limits

No physical device was available for this run. Physical GPU drivers, low
memory termination, thermal behavior, battery use and older browser
versions remain unverified. A forced GPU path and volume rendering in a
3D viewport require WebGL. The automatic canvas fallback applies to planar
views. Codec availability depends on the browser. The [migration
guide](../../packages/docs/docs/migration-guides/6x/2-rendering-changes.md)
describes the supported behavior.
