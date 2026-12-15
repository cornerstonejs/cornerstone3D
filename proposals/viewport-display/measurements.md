# Cornerstone 6.0 performance checks

Start with the [integrated build checks](./performance-integration.md) for the final local measurements of mask editing, four simultaneous panes, RTSTRUCT reconstruction and CPU reslicing. See [mobile rendering](./mobile.md) for Safari, Chrome and the embedded WebViews.

Local measurements on an Apple M4 Max. Timings in ms. Compare the same inputs on the same machine. The tests assert the output and observable behavior. They do not set portable frame budgets.

The preview, job and four-pane tables below describe the first display implementation. The [interactive segmentation study](./interactive-performance.md) measured the optimizations before the final integration and resize fixes.

## Preview and replay

Chrome 159.0.8154.59 in headless mode with SwiftShader. One sample per size using a 512 × 512 × 60 cached stack. `segmentation.editSegmentMask` creates a binary mask, validates it and shows a preview. The 48-voxel case exercises that entire API. An ordinary paint stroke uses the brush path. Each pair below gives the time to API completion and the total through an explicit render with a check of the actor input. Undo restores the preview. Reject clears it. Redo restores the committed values.

| Shape | Voxels | Show | Accept | Undo | Reject | Redo | Heap samples (MiB, start → highest) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stroke | 48 | 84 / 86 | 1 / 17 | 1 / 69 | 0 / 15 | 0 / 16 | 73 → 108 |
| contiguous | 157,286 | 91 / 97 | 8 / 17 | 1 / 68 | 0 / 17 | 1 / 17 | 74 → 112 |
| contiguous | 1,572,864 | 176 / 229 | 61 / 62 | 3 / 69 | 0 / 15 | 2 / 18 | 75 → 169 |
| scattered | 1,572,864 | 246 / 299 | 131 / 132 | 87 / 139 | 0 / 18 | 88 / 89 | 75 → 229 |
| contiguous | 6,291,456 | 685 / 707 | 210 / 211 | 9 / 66 | 0 / 19 | 8 / 17 | 76 → 317 |

On this machine the [reviewed branch](./review-decisions.md#prev-05) took 3,949 ms to show, 2,206 ms to accept and 2,557 ms to undo the large contiguous mask. That earlier run used separate instrumentation. A repeat on the updated code took 710 ms to show, 210 ms to accept and 8 ms to undo. During preparation, the two new runs yielded six frame callbacks each. The longest task through show was 68 ms on the first run and below the 50 ms reporting threshold on the second. The measured changes include sparse overlay reuse, moving the validated map into the draft, cooperative preparation and bulk writes to contiguous rows. Replay falls back to individual voxels when a later edit overlaps a run.

| Shape | Voxels | Frame callbacks during preparation | Longest task through show | Longest task overall |
| --- | ---: | ---: | ---: | ---: |
| stroke | 48 | 0 | 0 | 0 |
| contiguous | 157,286 | 0 | 0 | 0 |
| contiguous | 1,572,864 | 1 | 0 | 61 |
| scattered | 1,572,864 | 1 | 0 | 131 |
| contiguous | 6,291,456 | 6 | 0 | 210 |

Zero means Chrome's long-task observer reported no task of 50 ms or longer. In this initial implementation, accepting a large mask could still block input and every changed voxel needed an entry. Heap samples come from `performance.memory.usedJSHeapSize` during frames and after operations. They exclude GPU memory and can miss transient peaks. These synthetic fills and every-ninth-voxel predictions isolate the library. Measure process memory, real inference and interactive latency again in the downstream viewer.

## Labelmap job inputs

Median of seven runs after two warm-ups, same size and browser. A job returning no output isolates preparation and stale-write checks. Preparation includes creating the transferable binary mask. The first pass over a compatible source collects the mask and fingerprints the raw labels together. The final check still reads every live layer, including siblings.

| Layers | Before computation | After computation |
| ---: | ---: | ---: |
| 1 | 20.8 | 16.6 |
| 2 | 36.7 | 33.5 |
| 4 | 71 | 66.6 |

## Display queries and subscriptions

Node 24.18.0, Jest and jsdom. Two warm-ups and median of nine reads. The starting point here is the first pass of the new display API before the query and invalidation optimizations. The two layouts have 20,000 annotations in ten display sets. One layout reuses ten image references, the other uses a separate image for every annotation. The default matches 500. Switching to the dimension group alone matches all 20,000.

| Distinct images | Filter 500 | List 500 | Filter all | List all | Notifications for DG 10 and DG 20 |
| ---: | ---: | ---: | ---: | ---: | --- |
| 10 | 70.19 → 7.23 | 140.93 → 7.41 | 66.35 → 7.18 | 138.34 → 9.87 | [40, 40] → [40, 0] |
| 20000 | 70 → 18.01 | 146.73 → 16 | 80.17 → 18.95 | 162.85 → 21.14 | [40, 40] → [40, 0] |

A simulation sent 40 handle updates in DG 10. Only its subscription received those events. The display evaluation caches source matches within a pass and evaluates record predicates for each record. An application can still waste work by rebuilding an unrelated panel on each event.

A second check toggled 250 records in the layout with distinct images. Values are medians of three runs for individual writes and five for the combined calls. Combined data changes share one undo step. Visibility is presentation state.

| Action | Individual calls | Combined call |
| --- | ---: | ---: |
| Lock | 0.91 | 0.18 |
| Visibility | 2.69 | 1.04 |

## Optional labelmap smoothing

Chrome 159.0.8154.59, with SwiftShader for the VTK path. Each pane displays a 128 × 128 slice at 512 × 512. Four warm-ups, then 20 samples. Cells show median / p95 through rendering all panes. Painting modifies 64 labels. Keep smoothing opt-in, particularly on the CPU where recomputing coverage increases scroll and paint latency. A hardware GPU may differ substantially.

| Renderer | Panes | Action | Off | On |
| --- | ---: | --- | ---: | ---: |
| vtkFrame | 1 | redraw | 16.7 / 16.9 | 16.3 / 16.7 |
| vtkFrame | 1 | paint | 16.6 / 17 | 16.7 / 17.1 |
| vtkFrame | 1 | scroll | 16.5 / 17.3 | 16.7 / 17.1 |
| vtkFrame | 4 | redraw | 44.8 / 59.3 | 55.6 / 56.5 |
| vtkFrame | 4 | paint | 45.3 / 45.9 | 56.2 / 57.2 |
| vtkFrame | 4 | scroll | 49.4 / 51 | 58.5 / 60.4 |
| canvasFrame | 1 | redraw | 1.6 / 1.7 | 1.6 / 1.8 |
| canvasFrame | 1 | paint | 6.5 / 7.7 | 4.9 / 5.1 |
| canvasFrame | 1 | scroll | 7 / 8.4 | 9.7 / 10.7 |
| canvasFrame | 4 | redraw | 6.2 / 6.7 | 6.7 / 7.2 |
| canvasFrame | 4 | paint | 19.8 / 20.1 | 18.5 / 19.1 |
| canvasFrame | 4 | scroll | 24 / 25.8 | 36.6 / 39.4 |

## Reproduction

From the repository root with dependencies installed, built packages and desktop Chrome available, run the following commands separately. Omit `CS3D_TEST_CHROME` to use the Playwright browser defaults. Chrome's exposed garbage collection and precise heap flags are enabled only for the opt-in preview benchmark.

```sh
CS3D_DISPLAY_BENCH=1 pnpm exec jest --runInBand --coverage=false --runTestsByPath packages/tools/test/displayScale.jest.js
CS3D_TEST_CHROME=1 VITE_PREVIEW_BENCH=1 pnpm run test:vitest:browser previewCost --reporter=verbose --silent=false
CS3D_TEST_CHROME=1 VITE_SMOOTH_BENCH=1 pnpm run test:vitest:browser smoothEdges --reporter=verbose --silent=false
```

## PolySeg integration

I compared the integrated converters with the [optimized handoff](../../packages/polymorphic-segmentation/benchmarks/OPTIMIZATION.md). All 121 comparisons passed across the same 27 scenarios. The final build has the same converter WASM, launcher and worker hashes as the handoff. The median ratio of the reference time to the new time was 0.999. The runtime figures include the benchmark harness. The comparison reported a browser version change.

| Run | Chrome | Full run | Sampled peak RSS at 256³ | Sampled peak RSS at 512³ |
| --- | --- | ---: | ---: | ---: |
| Optimized handoff | 158.0.8127.108 | 48.34 s | 836 MiB | 915 MiB |
| Integrated | 159.0.8154.59 | 49.43 s | 835 MiB | 917 MiB |

RSS includes the Chrome process group and shared pages. The 100 ms sampling interval can miss short peaks. The padded cases have a small foreground. The [fixture and memory details](../../packages/polymorphic-segmentation/benchmarks/README.md) describe the other inputs.

```sh
pnpm --filter @cornerstonejs/polyseg-wasm test
pnpm --filter @cornerstonejs/polymorphic-segmentation run benchmark:test
bench=packages/polymorphic-segmentation/benchmarks
node "$bench/run.mjs" --full --compare "$bench/baseline/optimized.json.gz" --output /tmp/integrated-polyseg.json
```

## RTSTRUCT on three planes

The [MPR test](../../packages/tools/test/contourCutsMprNext_test.js) uses the geometry from the public OHIF RTSTRUCT fixture. It loads 2,265 contours in 31 segments into three real viewports. The synthetic image volume follows the CT grid of 512 × 512 × 262 with 0.68359375 × 0.68359375 × 1 mm spacing. The test publishes two volume updates and requests annotation renders while the workers run.

| Same instrumented harness | Surface conversions started | Unrelated segmentation data changes | Last plane completed |
| --- | ---: | ---: | ---: |
| Reviewed commit `2e0c94376` | 93 | 26 | 23,819 ms |
| Integrated | 31 | 0 | 3,315 ms |

Both runs cut surfaces 62 times, once per segment per reconstructed plane. The earlier run failed the assertion of one conversion per segment. Image loading was invalidating contours and restarting work. The current code keeps those contours separate from image annotation invalidation, uses one snapshot per operation and checks that a job is current before dispatch.

In a separate run of the checked-in fixture the last plane completed in 2,664 ms. All three panes had results, no segment failed and the worker produced 7,885 sections across all slices. Individual loop counts can change when a region owns its holes. Completion time starts immediately before adding the segmentation. It excludes network transfer, DICOM parsing, OHIF layout and React work. Recheck the [full viewer workflow](ohif-plan.md) separately before retiring the timeout.

Run with Chromium and a clean test cache. The RTSTRUCT JSON used here has SHA-256 `00726fb13640109b2c6c4fc8bde1dc7fc935d9377864d3d3b041923eefadcd25`. Normal test runs require no download.

```sh
mkdir -p node_modules/.cache
curl --fail --compressed --output node_modules/.cache/cs3d-rtstruct.json \
  'https://d14fa38qiwhyfd.cloudfront.net/dicomweb/studies/1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0/series/1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.268.0/metadata'
CS3D_RT_BENCH=1 KARMA_PACKAGE=tools KARMA_GREP='projects the OHIF RTSTRUCT' \
  pnpm exec karma start karma.conf.js --single-run --browsers ChromeHeadlessNoSandbox
```
