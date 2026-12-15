# Checking viewport display and editing

Start with the [integrated measurements](performance-integration.md)
for the final reslicer, PolySeg, mask and Canvas results. The
[mobile rendering checks](mobile.md) include iOS, iPadOS, Android,
[recovery after a graphics process exit](mobile.md#when-the-browser-loses-a-graphics-context)
and the final desktop tests. The counts below describe the earlier
viewport implementation.

Start with the [two-pane example](../../packages/tools/examples/viewportDisplay)
and the [migration guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md).
Run `pnpm run example viewportDisplay` in Cornerstone3D. The example generates
its own data. Draw on the left at group 10. On the right, switch from 20 to 10
and back. Try sharing measurements across groups while masks remain separate.
Preview a stroke, make its owner read-only, reopen it and try accept and undo.

## Cornerstone3D results

**15 December 2026 · Local implementation on `viewport-display`**

These results cover the revised Cornerstone code and its consumers in
the repository. The [OHIF audit](ohif-plan.md) used an unchanged viewer.
The [earlier viewer results](#viewer-screenshot-review) below belong to
different builds. No OHIF screenshot was updated in this pass.

| Suite | Passed | Expected failures | Skipped | TODO | Unexpected failures |
| --- | ---: | ---: | ---: | ---: | ---: |
| Jest, 430 suites | 5,849 | 0 | 0 | 1 | 0 |
| Karma, core | 1,170 | 0 | 0 | 0 | 0 |
| Karma, tools | 495 | 0 | 0 | 0 | 0 |
| Karma, decoders | 18 | 0 | 0 | 0 | 0 |
| Vitest browser, 23 files | 255 | 2 | 0 | 0 | 0 |
| Playwright, Chromium | 306 | 0 | 0 | 0 | 0 |

The [two expected failures](../../tests/vitest-browser/viewStateSerialization.browser.test.ts)
were present before the display changes. Raw JSON retains more precision
in the view reference than the six-decimal comparison expects. Restoring
the same camera twice can emit a second `CAMERA_MODIFIED` event. The
[adapter TODO](../../packages/adapters/test/segSourceFrameRoundTrip.jest.js)
is SEG export from secondary capture with no source plane. The other
source mapping and SEG round-trip cases ran. No test in these totals
relied on a retry, a new skip or a wider pixel tolerance.

A separate clean install reproduced the Jest result. The first additional
CPU run printed eight passing cases and stalled during teardown. I stopped
that runner and repeated the eight cases plus six stack checks with one
worker. All 14 passed and the process exited normally. These overlap the
306 Playwright cases and are counted separately.

| Other check | Result |
| --- | --- |
| Build and packaging | The frozen install, workspace build and all 11 package checks passed in a clean source copy. All 3,834 ESM files matched the working build byte for byte. Packaging ran separately on Node 24.18.0 and 26.15.0, including native imports and type resolution for packed modules. The project keeps the development manifest versions until release. |
| Type checks | Core, tools, adapters, polymorphic segmentation and examples passed their TypeScript checks. The [strict API check](../../packages/tools/test/types/check-display.mjs) compiled 31 guide examples and rejected invalid targets, styles and calls. Both state import checks passed. |
| Lint and docs | Oxlint reported no errors and 222 warnings. The docs build included 225 live examples, API pages, Markdown, LLM files and redirects. Docusaurus reported no broken links or anchors. Older API comments, image size extraction and legacy pages still produced warnings. |
| Migration | All 11 codemod workflows validated. The CLI passed six tests and the registry passed 598 fixture executions, including repeated runs. A separate install of the packed CLI produced the same dry-run and applied diff. A second application made no changes and kept eight manual items. |
| PolySeg | Nine WASM tests and 29 benchmark harness tests passed. All 121 comparisons across 27 scenarios agreed with the optimized baseline. See [speed, memory and RTSTRUCT](measurements.md#polyseg-integration). |
| OHIF plan | The code samples compiled against the built declarations. Two separate Chrome probes exercised them in real Cornerstone viewports. They covered private review, late panes, reader isolation, layer removal and restore, and stale dialog results. These probes do not start OHIF. |

See [the migration results](../../v6-ohif-codemod-dry-run.md) before
running the codemods on a viewer. Some edits require application
decisions. Comparing declarations on the reviewed OHIF branch identified
[77 additional diagnostics](ohif-plan.md#what-the-audit-found) across
application and test code. There is no claim of downstream build parity.

### Test inventory

The [inventory](../../v6-test-parity.tsv) has 2,060 rows. It records
where a test went separately from changes in its expected behavior.
The source comparison identified 600 new or changed declarations between
the common ancestor and 5.29.5. Of those, 546 retained their file and
test name and 54 have a replacement under another name. All 60 missing
names from the reviewed 6.0 commit also have links to executable cases.
The wider comparison includes older retired viewport APIs. Of 437 file
and title pairs missing from 5.29.5, 313 have a named replacement.
For the development base, 140 of 147 have a named replacement. A renamed
test, a matching title or a retirement note alone cannot establish
behavioral equivalence. See the [36 post-fork changes reviewed](review-decisions.md#post-fork-inventory)
and the [consumer results](review-decisions.md#consumer-results).

### Rendering and baseline changes

The final Playwright run used 223 built examples as its input, with
snapshot updates and retries disabled. The changed image references
are limited to these cases.

| Case | Evidence for the image |
| --- | --- |
| [3D transfer function](../../packages/core/test/groundTruth/legacy3D_callback_ct.png) | The old reference was flat gray. The revised image shows the CT pattern. Intensity and alpha checks passed. Independent renders gave identical bytes. |
| [Overlapping labels](../../tests/genericViewport/genericLabelmapOverlapPlayground.spec.ts) | The active label changes 1,453 and 920 pixels in the first two panes. The other two panes stay identical. Two renders matched. The normal reference is unchanged. |
| [Absolute rotation](../../tests/genericViewport/genericStackAPI.spec.ts) | At 150° the GPU matches the original image. Seven of 262,144 CPU pixels differed by more than 25 gray levels. A dedicated CPU reference preserves the original GPU comparison. Both paths verify the center in world coordinates. |
| [Rendering pipeline](../../tests/renderingPipeline.spec.ts) | The two texture policies produced identical axial and sagittal images. Both now check signed CT samples and ROI statistics as well as pixels. The CPU stack uses an existing matching reset reference. These checks replace five unused references. |
| [Spline styles](../../tests/splineContourSegmentationTools.spec.ts) | A separate reference checks unfilled dashed contours. The test also checks all three SVG paths and the return to solid lines. |

The [stack position example](../../tests/stackPosition.spec.ts) now applies
the chosen rotation with the display area. Its two rotation assertions
pass as ordinary tests. The original VoxelManager and handle-selection
skips also run, including wrapped corners and short contours. The public
export snapshot records the API changes separately from rendering.

### Revisions and environment

- The Cornerstone starting point was `2e0c943760a6a34e2c1da32dee1bcdf16dc828ee`.
  The local verification archive contains a file manifest, case list,
  package checks and diagnostic deltas. Its `source.sha256` manifest hashes
  to `76d3fefd9a93d882eec8e4ba26efe318b15f170f7e1227934611d59cbece8202`. It covers 5,341 files in the working tree, excluding
  ignored output, deleted paths and `proposals/`. The proposal documents
  can change independently of this fingerprint.
- OHIF was `93198eedff374cb37d266e21901ba070ecea145d` throughout the audit.
  The released comparison used `7a6af79837f5eb727e8326e4f4199b2d121bae14`
  and the published 5.29.5 packages. The [dry runs](../../v6-ohif-codemod-dry-run.md)
  identify their own OHIF inputs.
- macOS arm64, Node 24.18.0, pnpm 12.8.1, TypeScript 5.5.4, vtk.js 38.2.20,
  Jest 30.2.0, Vitest 4.1.10, Playwright 1.59.1 and codemod 1.18.7.
  The `pnpm-lock.yaml` SHA-256 is
  `8f2ef7addf332ac132440ae0dedf22b28484b694a5bd8dbe13aa10c089e7a3df`.
- Karma used Chromium headless shell 141.0.7390.37 with SwiftShader.
  Vitest used Chrome 159.0.8154.59 with software WebGPU. GrowCut ran.
  Playwright launched that Chrome through the Chromium project with
  the repository's EGL flag. The tests exercised CPU and GPU rendering.
  These runs do not measure a workstation's native GPU performance.
- Examples and tests used repository fixtures and generated data.
  The additional RTSTRUCT check used the geometry described in
  [measurements](measurements.md#rtstruct-on-three-planes), SHA-256
  `00726fb13640109b2c6c4fc8bde1dc7fc935d9377864d3d3b041923eefadcd25`.


## What to check

The links open Cornerstone3D tests. The last column names files in OHIF/Viewers. For duplicate file names, the prefix identifies the extension.
These are starting points for a change. Some checks require several tests.

| Scenario | Cornerstone3D | OHIF |
| --- | --- | --- |
| Use the library without setup. An ordinary drawing belongs to the built-in default collection. Switching to a single editable reading routes the next drawing there. | [Display rules](../../packages/tools/test/display.jest.js), [mounted viewport](../../tests/vitest-browser/viewportDisplay.browser.test.ts) | `ViewportReadings.test.ts` |
| In a fusion, require one source to satisfy all scope keys. Try a missing custom key, two engines with the same pane ID and a display set populated after registration. | [Scope and identity](../../packages/tools/test/display.jest.js), [frame index](../../packages/metadata/src/displayset/displaySetRegistry.test.ts) | `CornerstoneViewportService.test.ts`, `measurementTarget.test.ts` |
| Show group 10 and group 20 of the same volume. Paint one phase, switch the other pane to that phase, then undo. Repeat with a fixed 3D projection and a mask containing only those two groups. | [Browser](../../tests/vitest-browser/dimensionGroupDisplay.browser.test.ts), [textures](../../packages/core/test/volumeDimensionGroupStrategy.jest.js), [labelmap](../../packages/tools/src/stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume.spec.ts) | `createSegmentationForViewport.test.ts`, `viewReferenceDimensionGroup.test.ts` |
| Change the scope of a measurement independently of its slice and orientation. Check stacks with no frame of reference and a report restored from a point in patient coordinates. | [References](../../packages/core/test/genericViewportReferenceCompatibility.jest.js), [measurement targets](../../packages/tools/test/measurementTargets.jest.js), [no frame of reference](../../packages/tools/test/noFrameOfReferenceNext_test.js) | `hydrateStructuredReport.test.ts`, `Scoord3dProbe.spec.ts` |
| Save a layout, reuse a pane, and ensure it cannot expose another reading. Closing a parent eye preserves each child eye. One subscription follows the effective result. | [Settings and inspection](../../packages/tools/test/display.jest.js), [mounted viewport](../../tests/vitest-browser/viewportDisplay.browser.test.ts) | `SegmentationService.test.ts`, `ViewportReadings.test.ts`, `useSegmentationPresentationStore.test.ts` |
| Make a reading read-only during a drag. Reopen it and confirm a user lock survives. An undo step that touches protected data cannot partially run or edit a replacement. | [History](../../packages/core/test/utilities/guardedHistory.jest.js), [drawing lifecycle](../../tests/vitest-browser/drawingHistory.browser.test.ts), [undo and redo](../../tests/vitest-browser/undoRedoHistory.browser.test.ts) | `LabelMapSegLocking.spec.ts`, `UndoRedoMeasurements.spec.ts`, `UndoRedoSegmentation.spec.ts` |
| Preview paint and erase next to a real segment 255. Check committed data, accept and undo, reject and cancel. Verify one Escape acts on only one interaction. | [Drafts](../../packages/tools/test/displayPreview.jest.js), [keys](../../tests/vitest-browser/viewportDisplay.browser.test.ts), [example](../../tests/vitest-browser/viewportDisplayExample.browser.test.ts) | `cornerstone-dicom-seg/commandsModule.test.ts` |
| Return a worker result after its input or owner changed. Check binary prediction cleanup, including occupied islands. The result must preserve protected labels. | [Mask editing](../../packages/tools/test/editSegmentMask.jest.js), [slice commits](../../packages/tools/test/utilities/segmentation/commitSliceMasksToLabelmap.jest.js), [island removal](../../packages/tools/test/utilities/segmentation/islandRemoval.jest.js) | `thresholdCommands.test.ts` |
| Change a threshold ROI range, undo and redo, and export before rendering. Restore after closing the drawing pane. Check source images and shape after decoding the RT structure set. | [Phase and slice range](../../tests/vitest-browser/dimensionGroupDisplay.browser.test.ts), [RT round trip](../../packages/adapters/test/contourSource.jest.js) | `thresholdCommands.test.ts` |
| Filter contours before conversion. Check MPR intersections, copy, lock and delete. Converted geometry keeps its source and cannot leak a hidden contour. | [Cuts](../../packages/tools/src/tools/displayTools/Contour/contourCuts.spec.ts), [surface creation](../../packages/polymorphic-segmentation/src/Surface/createAndCacheSurfacesFromRaw.test.ts), [contour source](../../packages/adapters/test/contourSource.jest.js) | `ContourSegmentDuplicate.spec.ts`, `ContourSegmentationCrudInteractions.spec.ts`, `RTHydrationFromMPRKeepsPaneOrientation.spec.ts` |
| Round-trip a SEG with reordered slices or a multiframe source. Check the referenced frame and the chosen export pane, including when the user closes the eye. | [SEG round trip](../../packages/adapters/test/segSourceFrameRoundTrip.jest.js), [frame mapping](../../packages/adapters/test/sourceImageFrameMapping.jest.js) | `cornerstone-dicom-seg/commandsModule.test.ts`, `SegmentationService.test.ts` |
| Restore a report with its measurements, units, tracking and revision. Navigate to an eligible pane and use the ordinary probe for a 3D point. | [Units](../../packages/adapters/test/restoreUnits.jest.js), [Probe](../../packages/adapters/test/Probe.jest.js), [key images](../../packages/adapters/test/KeyImage.jest.js) | `cornerstone-dicom-sr/getSopClassHandlerModule.test.ts`, `initMeasurementService.test.ts`, `SRHydration.spec.ts`, `Scoord3dProbe.spec.ts` |
| Open data from another series, hydrate it in a multi-pane layout, and remove it. Check the original sources and orientations. Try a cached parametric map too. | [Overlay compatibility](../../packages/tools/src/stateManagement/segmentation/helpers/isSegmentationOverlayCompatible.spec.ts), [render lifecycle](../../packages/tools/src/stateManagement/segmentation/SegmentationRenderingEngine.spec.ts) | `cornerstone-dicom-pmap/getSopClassHandlerModule.test.ts`, `hydrateSecondaryDisplaySet.test.ts`, `MultipleSegmentationDataOverlays.spec.ts`, `SEGHydrationFrom3DFourUp.spec.ts` |
| Keep ordered lists independent of ownership. Verify overlapping navigation, a blank arrow response, and working crop controls in the basic mode. | [Lists](../../packages/tools/test/annotationLists.jest.js), [crop planes](../../packages/tools/src/utilities/volumeCropping/setCropClippingPlanes.spec.ts) | `callInputDialog.test.ts`, `ArrowAnnotate.spec.ts`, `VolumeCropping.spec.ts` |
| Exercise the public declarations, migrate common calls twice, and locate calls that need the application to decide. | [Strict examples](../../packages/tools/test/types/check-display.mjs), [invalid targets](../../packages/tools/test/types/mixedDisplayTargets.ts), [removed APIs](../../packages/tools/test/removedNames.jest.js) | [Migration report](../../v6-ohif-codemod-dry-run.md) |

## Repeat the checks

Use Node 24 and the package manager pinned in the repository. From the
Cornerstone checkout, install the browser fixtures and set `CHROME_BIN`
to the desired Chromium headless shell for Karma. The following commands
show the checks without the local output redirects and report flags.

```sh
pnpm install --frozen-lockfile
pnpm run build
node scripts/validate-esm-packaging.mjs
pnpm run test:display-api
pnpm run test:example-types
for package in core tools adapters polymorphic-segmentation
do
  pnpm exec tsc -p "packages/$package/tsconfig.json" --rootDir . --noEmit
done
pnpm exec jest --maxWorkers=5 --silent
pnpm run lint
pnpm --filter @cornerstonejs/codemods run validate
pnpm --filter @cornerstonejs/polyseg-wasm run test
pnpm --filter @cornerstonejs/polymorphic-segmentation run benchmark:test
CS3D_TEST_CHROME=1 pnpm run test:vitest:browser
KARMA_PACKAGE=tools pnpm exec karma start karma.conf.js --single-run --browsers ChromeHeadlessNoSandbox
KARMA_PACKAGE=core pnpm exec karma start karma.conf.js --single-run --browsers ChromeHeadlessNoSandbox
KARMA_PACKAGE=decoders pnpm exec karma start karma.decoders.conf.js --single-run --browsers ChromeHeadlessNoSandbox
node utils/ExampleRunner/build-all-examples-cli.js --build --fromRoot --packages core,tools,dicomImageLoader,polymorphic-segmentation,adapters,ai,labelmap-interpolation
PLAYWRIGHT_SKIP_REBUILD=1 PLAYWRIGHT_VIDEO=off pnpm exec playwright test --project=chromium --workers=5 --retries=0 --update-snapshots=none
PLAYWRIGHT_FORCE_CPU_RENDERING=true PLAYWRIGHT_SKIP_REBUILD=1 PLAYWRIGHT_VIDEO=off pnpm exec playwright test --project=chromium --workers=1 --retries=0 --update-snapshots=none renderingPipeline.spec.ts splineContourSegmentationTools.spec.ts stackProperties.spec.ts
pnpm --filter docs run build:ci
```

Repeat `node scripts/validate-esm-packaging.mjs` with Node 26. The local
Playwright configuration served `.static-examples` through Python's
`http.server` on `127.0.0.1:3491`. It kept the repository's projects
and screenshot paths. The commands above use the standard server. Playwright exercised the
seven listed packages. The documentation build also included the other
two examples in the default build.
See the [performance notes](measurements.md#reproduction) for the
separate measurements and the [OHIF plan](ohif-plan.md) for viewer
checks to run after migration.

The packaging workflow runs the guide, example and PolySeg checks after the build.

Run the history model separately. It retains the original input spellings
and uses its own data buffers. The browser tests exercise the real
stores, tools, rendering engines and event handlers.

```sh
# From proposals/viewport-display in Cornerstone3D
node undo-model-v36/run.ts
INDEPENDENT_LOCKS=0 node undo-model-v36/run.ts
SEARCH37D=1 node undo-model-v36/run.ts
```

Both configurations passed 1,273 and 1,287 model checks respectively.
The search reported zero violations in 137,256 orders for each of three
targets. These are design checks and are excluded from the suite totals.


## Evidence and limits

**Earlier implementation only.** This section preserves the figures for
the review of Cornerstone `2e0c94376` and OHIF `93198eedff`. Use
[the new results](#cornerstone3d-results) for the current Cornerstone code.

The starting commits were Cornerstone3D `90fb19572d` and OHIF `db5a0c3e53`.
The released comparisons used Cornerstone3D 5.29.5 (`7a6af79837`) and the
viewer on 5.x (`18b95bc298`). The comparisons cover specific behaviors.
The [test inventory](../../v6-test-parity.tsv) records changes to existing
test names. It does not establish equivalence on its own.

- Cornerstone3D Jest passed 5,279 tests in 378 suites. Four tests were
  skipped. The open test for writing SEG without a source plane comes
  from the released 5.x suite. The clean development branch passed 4,874
  tests in 356 suites. The strict public API check compiles all 16
  TypeScript snippets in the guide and checks invalid combinations.
- The codemod registry passed 584 executions, including repeat runs.
  A dry run introduced no TypeScript diagnostics on the viewer's 6.0
  branch. The full automatic 5.x migration left 29 new diagnostics on
  the older branch. The [dry run](../../v6-ohif-codemod-dry-run.md)
  lists manual steps. The linked applications build, but whole-project
  TypeScript checks still report pre-existing errors.
- The browser suite passed 230 tests in 20 files with software WebGPU.
  Two existing expected failures cover camera state after JSON conversion
  and a camera event on an unchanged state. Karma passed 1,156 core,
  493 tools and 18 decoder tests in Chromium 141. On the newer system
  Chrome, five last-digit coefficient comparisons also failed on the
  clean core checkout.
- The full Cornerstone3D Chromium run reported 293 passes and five skips.
  Two stack rotation tests are marked as expected failures in that count.
  A focused rerun after the final threshold changes reported 76 passes
  and one existing skip. It covered fusion measurements, segment masks
  and contour tools.
- The viewer's linked Jest run passed 2,194 tests. Its one failed check
  expects major 6 for runtime plugins. The starting Cornerstone manifests
  still declare 5.19.4. The same check failed with the unmodified linked
  branches. All seven checks in that suite passed on the viewer's pinned
  6.0.0-beta.1 dependencies.
- Both documentation sites built with warnings about links, images or
  anchors outside the migration pages. The historical proposal and slides
  still show earlier names and rules.

### Viewer screenshot review

The OHIF Chromium suite ran in three groups. Across 267 cases, 259
passed, four were skipped and four differed from their reference images.
The four differences repeated on a focused run. No screenshots or
tolerances were changed.

A different group also failed two cropping cases that subsequently passed.
Those failures do not explain all six findings in the separate [OHIF review](review-decisions.md#ohif-01),
which also covered other cases, including the [RTSTRUCT timeout](review-decisions.md#perf-04).
Run identical fixtures on the same pair of builds before changing a viewer
baseline. The [OHIF plan](ohif-plan.md) lists the required comparisons.

| Case | What the checks established |
| --- | --- |
| `SEGHydrationFrom3DFourUp.spec.ts`, four panes and six panes | Both cases now keep the peers' existing sources and orientations. The accepted mask appears on compatible panes. Source, camera and mask assertions pass. The old images show the previous pane replacement behavior. |
| `Scoord3dProbe.spec.ts`, jump from the report | The clean build missed the target. The revised jump reaches the nearest acquired slice, stack index 13, and displays value 291 at volume index [151, 173, 5]. All 21,425 sampled gray pixels matched that source slice. The stored background is consistent with a blend of slices 12 and 13 plus a brightness offset. |
| `SEGDataOverlayForUnreferencedDisplaySetNoHydration.spec.ts` | Both the clean build and the patched viewer differ from the stored brightness. The two builds differ by at most one level per color channel on a scale of 0 to 255. |

The viewer checks use the checked-in imaging fixtures. They do not
establish parity for every acquisition or downstream application.

### History checks

The independent-lock model passed 1,273 checks. Replaying the earlier rules
passed 1,287. The search checked 137,256 orders for each of a measurement,
a segment and a collection. It found no protection or progress violation in
that search. The revised count excludes cases that transfer lock ownership
or put application reopening in user history.
