# Interactive segmentation performance in Cornerstone3D 6.0

For the final viewport build, see the [integrated measurements](performance-integration.md)
and [graphics recovery checks](mobile.md#when-the-browser-loses-a-graphics-context).
The results below describe the earlier optimization worktree.

This comparison starts from the local 6.0 integration with the earlier PolySeg and CPU reslicer work. Each pair uses identical inputs and test code. All times are **before → after in milliseconds** unless marked otherwise. Lower is better.

- The largest preview reached the renderer in **711 → 18 ms**. Its highest sampled JavaScript heap fell from 317 to 118 MiB.
- Four large Canvas panes with smooth outlines scrolled in **66.2 → 13.3 ms** per frame. The matching hardware WebGL result was 16.7 → 16.7 ms.
- In production Chrome the three RTSTRUCT panes completed in **1,300 → 1,031 ms**. The first visible contours in both reconstructed planes took 255 → 236 ms.

## Editing a segment mask

The test calls `segmentation.editSegmentMask` on a cached 512 × 512 × 60 volume. “Preview API” ends when the call returns. “Preview rendered” includes the image render and the first observation of the preview on the actor. Accept, undo and redo measure the calls. Undo reopens the preview. The test rejects it before redo. The heap column shows the highest sampled JavaScript heap, including the starting working set. It excludes GPU memory.

| Changed voxels      | Preview API | Preview rendered |   Accept |    Undo |    Redo | Heap (MiB) |
| ------------------- | ----------: | ---------------: | -------: | ------: | ------: | ---------: |
| 48 in a small patch |     90 → 13 |          92 → 18 |    1 → 1 |   1 → 1 |   1 → 1 |  108 → 108 |
| 157,286 adjacent    |     95 → 13 |          99 → 18 |    8 → 1 |   1 → 1 |   1 → 1 |  112 → 109 |
| 1,572,864 adjacent  |    190 → 12 |         203 → 18 |   62 → 3 |   3 → 2 |   2 → 2 |  166 → 112 |
| 1,572,864 scattered |    291 → 34 |         304 → 36 | 137 → 27 | 88 → 16 | 85 → 17 |  235 → 128 |
| 6,291,456 adjacent  |    690 → 12 |         711 → 18 |  214 → 8 |   9 → 6 |  10 → 6 |  317 → 118 |

The preview records a contiguous change as a row span and fragmented changes as two bits per voxel. It overlays the edits on the existing storage until acceptance. A sole writer with verified labels can apply its spans directly. Conflicting edits, protected voxels, other labelmap layers and storage without direct access keep their existing checks. A later write to a voxel takes precedence over replay. No public call site has to opt into the optimization.

A separate job returns no result to isolate the cost of preparing the mask and checking for external writes. Each round takes seven samples after two warm-ups. The combined figure is the median of the round totals.

| Layers |     Prepare | Check after computation |    Combined |
| ------ | ----------: | ----------------------: | ----------: |
| 1      |  20.3 → 4.6 |                16.9 → 4 |  37.2 → 8.6 |
| 2      |  37.3 → 7.7 |              33.5 → 3.8 | 70.8 → 11.5 |
| 4      | 70.4 → 14.4 |             67.1 → 10.6 |  137.5 → 25 |

## Four simultaneous viewports

Chrome used ANGLE Metal on an Apple M4 Max. The large fixture shows 512 × 512 source images at 768 CSS pixels per pane, with four different slice indices. Painting edits an 8 × 8 patch on one slice and renders all panes. Scrolling advances every pane. Standard and smooth outlines both use a one-pixel border.

| Four panes        |      Redraw |       Paint |      Scroll |  Scroll p95 |
| ----------------- | ----------: | ----------: | ----------: | ----------: |
| Canvas · standard |   1.3 → 1.4 |  26.8 → 6.3 | 37.5 → 10.4 |   39 → 11.1 |
| Canvas · smooth   |   1.3 → 1.3 |  51.7 → 9.2 | 66.2 → 13.3 | 67.6 → 14.2 |
| WebGL · standard  | 16.7 → 16.7 | 16.6 → 16.5 | 16.6 → 16.7 | 17.3 → 17.7 |
| WebGL · smooth    | 16.7 → 16.7 | 16.7 → 16.7 | 16.7 → 16.7 | 17.6 → 17.5 |

The small fixture displays 128 × 128 pixels at 512 CSS pixels per pane. All panes show the same slice.

| Four panes        |      Redraw |       Paint |      Scroll |  Scroll p95 |
| ----------------- | ----------: | ----------: | ----------: | ----------: |
| Canvas · standard |   1.4 → 1.4 |  12.7 → 3.8 |  19.8 → 6.1 |    22 → 7.1 |
| Canvas · smooth   |   1.2 → 1.2 |  26.4 → 5.5 |    32 → 7.6 |  34.8 → 8.4 |
| WebGL · standard  | 16.7 → 16.6 | 16.7 → 16.6 | 16.6 → 16.7 | 17.3 → 17.2 |
| WebGL · smooth    | 16.7 → 16.6 | 16.6 → 16.8 | 16.7 → 16.5 | 17.4 → 17.1 |

The same small fixture also ran once at a device pixel ratio of 2.625. All 60 complete pane images matched. Four smooth Canvas panes scrolled in 216.8 → 27.2 ms and the corresponding WebGL panes in 20.9 → 19.7 ms. This single pair checks fractional scaling on a desktop.

The Canvas renderer reuses its layer, skips redundant draws of unstyled replacements and handles axis-aligned samples in rows. At magnification, rows that share the same source neighbours can reuse the interior. The weights at edges are still computed at the exact pixel centre. Rotation, clipping and shear retain the general sampler. Hardware WebGL was already close to one refresh interval. A 60 Hz display has about 16.7 ms per frame. These measurements cannot guarantee a frame rate on other devices.

### Software rendering

SwiftShader runs WebGL on the CPU. These results use the large fixture.

| Four panes        |        Redraw |         Paint |        Scroll |    Scroll p95 |
| ----------------- | ------------: | ------------: | ------------: | ------------: |
| Canvas · standard |   13.8 → 12.1 |   38.2 → 17.1 |   55.3 → 21.1 |     63 → 24.3 |
| Canvas · smooth   |     13.7 → 12 |   63.7 → 19.4 |   79.4 → 23.7 |     85 → 25.4 |
| WebGL · standard  | 112.4 → 110.9 | 120.2 → 113.7 | 121.2 → 118.1 | 142.7 → 153.1 |
| WebGL · smooth    | 161.5 → 152.4 | 156.6 → 154.5 | 163.7 → 158.2 |   174.4 → 166 |

| Changed voxels      | Preview API | Preview rendered |   Accept |    Undo |    Redo | Heap (MiB) |
| ------------------- | ----------: | ---------------: | -------: | ------: | ------: | ---------: |
| 48 in a small patch |     91 → 13 |          93 → 15 |    1 → 1 |   1 → 1 |   0 → 0 |  111 → 111 |
| 157,286 adjacent    |     92 → 12 |        199 → 201 |    8 → 1 |   1 → 1 |   1 → 1 |  112 → 109 |
| 1,572,864 adjacent  |    177 → 12 |        224 → 199 |   62 → 3 |   3 → 2 |   2 → 2 |  169 → 112 |
| 1,572,864 scattered |    276 → 33 |        287 → 199 | 136 → 26 | 86 → 17 | 85 → 17 |  235 → 128 |
| 6,291,456 adjacent  |    678 → 11 |        699 → 199 |  211 → 8 |   8 → 5 |   9 → 5 |  317 → 118 |

With `VITE_PREVIEW_PRIME=1`, the first render and synchronous readback for the largest case took 295 → 297 ms. After that, this SwiftShader preview took 659 → 18 ms. The table above starts as soon as the actor is available, so work on the first frame can overlap preview computation. The separate initial render adds a readback and cannot be added to the table times.

## RTSTRUCT in three planes

The test uses a public RTSTRUCT fixture with 2,265 contours in 31 structures on a 512 × 512 × 262 grid. The axial plane uses the original contours. The other two planes use reconstructed sections. Timing starts when the segmentation is added, after reading the fixture. First visibility is the later of the two first annotation renders with a projected contour present in the viewport SVG. Completion uses the last viewport completion event. The full geometry check runs outside the timer.

| Browser and build            | First cut visible in both panes | All three complete |
| ---------------------------- | ------------------------------: | -----------------: |
| Chrome · production          |                       255 → 236 |      1,300 → 1,031 |
| WebKit · production          |                       306 → 288 |        2,041 → 999 |
| Chrome · Karma cold worker   |                       890 → 751 |      2,490 → 1,814 |
| Chrome · Karma worker loaded |                       258 → 216 |      1,737 → 1,267 |

The two reconstructed planes now share each mesh in the worker only when the same geometry is requested together. Each view keeps its plane order, normals and slice indices. The worker computes missing bounds from the supplied mesh and transfers all sections for each view. Worker calls fell from **155 to 62**. Surface conversions stayed at 31. Separate bounds calls fell from 62 to zero and cutting calls from 62 to 31. A cut outside the displayed slices no longer schedules an SVG redraw.

A failed cutting task now rejects the requests that shared it. Previously the helper could return an empty result on failure. The viewport can report the failure. Direct users of `clipAndCacheSurfacesForViewport` should handle a rejected promise and can retry the request. Public function signatures are unchanged.

The production numbers use fresh pages, five paired runs in Chrome and three in Playwright WebKit. Karma timings are single pairs. Loading the worker script excludes the development bundle startup cost. The first native conversion still initializes WASM. Compare builds within a row.

## Verification

- Both builds were checked against the expected stored and rendered values of all 15,728,640 voxels for each of five masks at five steps. This runs separately from the timing loop.
- All 780 desktop timing captures matched across two image sizes, one and four panes, smooth and standard outlines, painting, scrolling and redraw. One additional display scale of 2.625 is included in this count. Each capture hashes every RGBA byte of one pane.
- Every final RTSTRUCT SVG check passed. The panes showed 13, 17 and 32 contours. The full production digest matched across 5,486 cut records, 11,625,621 coordinate values and 3,892,856 connectivity entries. Karma independently compared the sorted raw cuts and generated 7,885 section annotations.
- A separate deterministic comparison covered 1,800 Canvas draws and bounds, 33,839 cutting planes in 1,200 stacks and 500 mask cases with conflicting edits.
- The iPhone 16 and iPad Air simulators ran Safari and WKWebView on iOS 26.1. An Android 16 emulator ran Chrome and WebView. All 720 pane captures, 108 mask stages and six complete geometry digests matched. The fallback case disabled `OffscreenCanvas` and `scheduler.yield`. These are functional checks on virtual devices. First display varied across sessions, including slower samples in Safari. Physical phones and tablets were not measured.

### Android graphics checks

Two additional Android Chrome runs on freshly booted emulators with host graphics showed an empty overlay during a scroll in the optimized build. Chrome reported a GPU process exit both times. A reverse-order pair passed. The original-only control completed three WebGL pages before a full emulator reboot on page four. The optimized-only control completed two Canvas and six WebGL pages, matching all 320 reference pane images. The reboot and the Chrome GPU exits are distinct failures. The cause of the GPU exits remains unresolved.

With the emulator set to SwiftShader, Chrome and WebView matched across 240 further pane captures and 36 mask stages. Nine extra WebGL pairs in alternating order across host graphics and SwiftShader matched across 360 pane captures. The two backends produced different WebGL pixels in both builds. We compare each build against the original on the same backend. Stored labels matched across backends.

The test also deliberately lost and restored WebGL contexts after scrolling and during a mask preview. All 64 restored pane images matched their images before the loss in desktop Chrome, WebKit and Android Chrome. Context restoration does not simulate a full GPU process restart.

## Reproduction

The desktop comparison used macOS 26.6.2, Chrome 159.0.8154.59, Node 24.18.0 and the source from the local 6.0 worktree. For mask and frame timing, run each build three times, alternating which goes first. Each frame timing case discards four warm-ups and records 20 samples through pixel readback from all panes. The tables show the median of the three medians and the median of the three 95th percentiles. Reuse the same local RTSTRUCT file and benchmark instrumentation on both builds.

```sh
export CS3D_TEST_CHROME=1
export CS3D_TEST_GPU=1
VITE_PREVIEW_BENCH=1 pnpm run test:vitest:browser previewCost --reporter=verbose --silent=false
VITE_PREVIEW_BENCH=1 VITE_VERIFY_PREVIEW=1 pnpm run test:vitest:browser previewCost --reporter=verbose --silent=false
VITE_SMOOTH_BENCH=1 pnpm run test:vitest:browser smoothEdges --reporter=verbose --silent=false
VITE_SMOOTH_BENCH=1 VITE_LARGE_LABELMAP_BENCH=1 pnpm run test:vitest:browser smoothEdges --reporter=verbose --silent=false
CS3D_RT_BENCH=1 KARMA_PACKAGE=tools KARMA_GREP='projects the OHIF RTSTRUCT' pnpm exec karma start karma.conf.js --single-run --browsers ChromeHeadlessNoSandbox
```

Use `CS3D_TEST_GPU=0` for SwiftShader, `VITE_PREVIEW_PRIME=1` for the open-viewport run, `CS3D_TEST_DPR=2.625` for the fractional scale check and `CS3D_RT_WARM=1` to load the Karma worker before timing. See the [fixture and cache instructions](./measurements.md#rtstruct-on-three-planes). The fixture SHA-256 was `00726fb13640109b2c6c4fc8bde1dc7fc935d9377864d3d3b041923eefadcd25`.
