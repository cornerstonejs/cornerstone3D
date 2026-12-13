# Checking viewport display and editing

Start with the [two-pane example](../../packages/tools/examples/viewportDisplay)
and the [migration guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md).
Run `pnpm run example viewportDisplay` in Cornerstone3D. The example generates
its own data. Draw on the left at group 10. On the right, switch from 20 to 10
and back. Try sharing measurements across groups while masks remain separate.
Preview a stroke, make its owner read-only, reopen it and try accept and undo.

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
| Make a reading read-only during a drag. Reopen it and confirm a user lock survives. An undo group that touches protected data cannot partially run or edit a replacement. | [History](../../packages/core/test/utilities/guardedHistory.jest.js), [drawing lifecycle](../../tests/vitest-browser/drawingHistory.browser.test.ts), [undo and redo](../../tests/vitest-browser/undoRedoHistory.browser.test.ts) | `LabelMapSegLocking.spec.ts`, `UndoRedoMeasurements.spec.ts`, `UndoRedoSegmentation.spec.ts` |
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

Use Node 24 and the package manager from each repository. Install dependencies
in both checkouts first. Use a disposable viewer install for the local link.
The following commands assume the sibling checkout is named `Viewers`.

```sh
# Cornerstone3D
pnpm run build:esm
pnpm run test:display-api
pnpm exec jest --maxWorkers=4
pnpm run lint
pnpm --filter @cornerstonejs/codemods run validate
pnpm run test:vitest:browser
KARMA_PACKAGE=tools pnpm exec karma start karma.conf.js --single-run
KARMA_PACKAGE=core pnpm exec karma start karma.conf.js --single-run
pnpm exec karma start karma.decoders.conf.js --single-run
PLAYWRIGHT_REBUILD_PACKAGES=core,tools,dicomImageLoader,polymorphic-segmentation,adapters,ai,labelmap-interpolation pnpm exec playwright test --project=chromium --update-snapshots=none
node scripts/link-ohif-cornerstone-node-modules.mjs ../Viewers
```

The browser suites need installed browsers and WebGL. The WebGPU tests also
need a WebGPU adapter. When running headless, check that the chosen browser
exposes an adapter. Set `CHROME_BIN` for Karma to choose a particular browser.

```sh
# OHIF/Viewers, with the testdata submodule at the checked-in revision
pnpm run build
pnpm run compiler:coverage:ci
pnpm run lint:compiler:ci
pnpm exec jest --maxWorkers=4
TEST_ENV=true pnpm exec playwright test --project=chromium --update-snapshots=none
```

Run the history model separately. It retains the original input spellings and
uses its own data buffers. The browser tests exercise the real stores, tools,
rendering engines and event handlers.

```sh
# From proposals/viewport-display in Cornerstone3D
node undo-model-v36/run.ts
INDEPENDENT_LOCKS=0 node undo-model-v36/run.ts
SEARCH37D=1 node undo-model-v36/run.ts
```

## Evidence and limits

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
