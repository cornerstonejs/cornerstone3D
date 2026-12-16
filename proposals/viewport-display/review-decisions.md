# Viewport display decisions in Cornerstone3D 6.0

The [display guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md)
explains the public API. This file records why the assertions in the
[test inventory](../../v6-test-parity.tsv) changed.

## Viewport display

A planar viewport takes one or more registered display sets. It can show
the original acquisition, other planes and fusion without changing viewport
class. Image rendering and mask storage are independent. An editor maps a
world point into the selected mask. Each eligible view draws the result using
its own plane, phase and presentation. A mask must remain visible above a
PET overlay regardless of mount order.

The default annotation scope matches the display set and dimension group.
The default segmentation scope matches the dimension group. Geometry and
frame of reference checks still apply. A measurement on CT therefore appears
on CT and CT/PET fusion, while PET alone needs an explicit rule to compare
it. See [scope and phases](../../packages/docs/docs/migration-guides/6x/6-display-layer.md#choose-what-travels-between-panes).

A viewport can display one representation of a segmentation at a time.
Selecting it again is a no-op. An application can choose the same data in
two panes and set a different representation in each. A surface in a
different coordinate frame needs alignment before display.

## API-03

`context.forViewport(viewport)` controls scope, collection access, editing,
the destination for new data and the active segmentation. A pane selects
its sole eligible segmentation initially. The application chooses among
multiple candidates. Hiding a mask never transfers the target. The active
segment belongs to the segmentation.

`annotation.get(uid)` and `segmentation.get(id)` give live objects.
Use `item.display` to change the shared presentation and
`item.display.forViewport(viewport)` for a local change. Each style field
inherits independently. Reset a field to follow later shared changes.
Keep a segment's stored color for export even if a display override changes
its appearance. The [editing examples](../../tests/planarEditing.spec.ts)
check both viewports and both orders of adding PET and an editable mask.

## DISP-02 decision

A state query selects stored records, including hidden ones. Count the
returned array and use the same explicit query for a bulk removal.
Viewport lists, rendering and picking use viewport eligibility. Closing an
eye retains the row. An application can exclude an item from a particular
presentation through scope. See [panel and export queries](../../packages/docs/docs/migration-guides/6x/7-display-migration.md#count-and-export-the-stored-records).

## Lock API

A direct lock survives unlocking a parent. User locks are undoable.
Application protection applies across panes, while `editing: false` is local.
A synchronous `batch` validates the complete change before publishing it.
Keep presentation changes separate from undoable data changes.

## LOCK-04 decision

Locks and application protection apply to programmatic deletion and clearing.
Check the result before updating an application panel. Use `unload` to end
the lifetime of a standalone annotation, segmentation or collection.
That removes its data everywhere and prunes dependent history. An
independent edit to another collection must still be undoable.
[Deletion and cleanup](../../packages/docs/docs/migration-guides/6x/7-display-migration.md#delete-restore-or-close-a-study)
covers migration from 5.x.

## Imported annotation links and undo

A connected region owns its holes. An island inside a hole is a separate
region. Validate the whole legacy import before replacing links with owned
rings. Remove, restore, lock and undo the contour as a unit. An old undo
step cannot modify a new object that reuses an ID.
See [hole conversion](../../packages/docs/docs/migration-guides/6x/7-display-migration.md#convert-a-contour-with-holes).

## MIG-01

A retained function name can still change behavior. Compare the
[5.x contracts](../../packages/docs/docs/migration-guides/6x/7-display-migration.md#same-name-changed-behavior)
and run the migrated workflow. Restoring data restores its user locks.
A new viewport selects a single eligible segmentation. Choose the edit
target explicitly if several arrive together.

## MIG-02

Check the declared return type of each hydration method. Observe display
changes with `DISPLAY_MODIFIED` and completed segmentation renders with
`SEGMENTATION_RENDERED`. Projected cuts are transient. Check their status
with `segmentation.getContourCutsState`.

## MIG-06

Applications own import normalization, ordered lists and palette sharing.
Choose list wraparound explicitly. Use scoped queries for selective clearing
and export. For projected geometry, distinguish displayed cuts from an
independent computation. The [viewer migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md#keep-ordered-lists-and-shared-palettes-in-the-app)
shows the alternatives and their limits.

## TEST-02

A preview belongs to the segmentation. A second eligible pane can show
it. Reject must remove a real pending change without touching committed
pixels or a different tool's work. Accept creates one edit. Undo restores
the editable preview and prior pixels. Redo commits it again.
[Preview tests](../../packages/tools/test/displayPreview.jest.js) exercise this lifecycle.

## TEST-04

Record the revision and renderer for each run. Keep browser rendering,
CPU fallback, simulator checks and physical hardware results separate.
[Running the rendering tests](../../packages/docs/docs/contribute/karma-tests.md)
includes the optional three-plane RTSTRUCT benchmark.

## TEST-05

Each [inventory](../../v6-test-parity.tsv) row has separate location and
behavior fields. A moved test can still change its assertion. For changed
behavior, follow the note, replacement test and decision together. An old
test that exercised a retired class can instead cover the workflow on a
planar viewport. A retired assertion alone provides no coverage.

## Rendering dependency upgrade

Use the same vtk.js version across the workspace. Test decoded pixel values,
world positions and image comparisons before accepting a reference image.
The WebGL labelmap shader provides smooth edges on vtk.js 38.2.20.
The [Canvas sampler](../../packages/core/src/RenderingEngine/CanvasActor/sampleSmoothLabel.ts)
provides the same option without WebGL. Smoothing changes display only.

## REG-01 decision

The 6.0 line forked at 5.19.4. Preserve each applicable released workflow
through 5.29.6, including `getVOILUTState` and `renderToImageDataCPU`.
Signed 16-bit CT with a negative intercept can exceed the Int16 range.
Keep the full scaled range even if that needs Float32 and avoid widening
compact frames until a write requires it.
The [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md)
covers the changes required by generic viewports. The inventory below
connects each of the 36 changes through 5.29.5 and the 5.29.6 interaction fix
to the corresponding check.

| First release | 5.x change | Behavior or dependency to check in 6.0 | 6.0 implementation and check |
| --- | --- | --- | --- |
| 5.19.5 | [#3023](https://github.com/cornerstonejs/cornerstone3D/pull/3023) | Check the utilities Jest project and coverage for `toFiniteNumber`. | Utilities has its own Jest project. See [`toFiniteNumberDefault.jest.js`](../../packages/utils/test/toFiniteNumberDefault.jest.js). |
| 5.19.6 | [#3110](https://github.com/cornerstonejs/cornerstone3D/pull/3110) | Pin the SAM weight URLs to a specific revision. The reviewed URLs used `resolve/main`. | The encoder and decoder in [`MarkerLabelmapTool.ts`](../../packages/ai/src/MarkerLabelmapTool.ts) both pin b64d0347. Source check only. No model download. |
| 5.19.7 | [#3008](https://github.com/cornerstonejs/cornerstone3D/pull/3008) | Read a `voiLUTFunction` string as one value. | The loader preserves a single string and selects the first window. See [`createImageVOI.spec.ts`](../../packages/dicomImageLoader/src/__tests__/createImageVOI.spec.ts) and [`defaultVolumeVOI.jest.js`](../../packages/core/test/defaultVolumeVOI.jest.js). |
| 5.19.8 | [#3032](https://github.com/cornerstonejs/cornerstone3D/pull/3032) | Emit `VOI_MODIFIED` when the planar compatibility API changes VOI. | The compatibility controller retired. A planar appearance edit emits DISPLAY_SET_APPEARANCE_CHANGED. See [`planarPresentation_test.js`](../../packages/core/test/planarPresentation_test.js) and [`planarStackScrollVOIEvent_test.js`](../../packages/core/test/planarStackScrollVOIEvent_test.js). |
| 5.19.9 | [#3164](https://github.com/cornerstonejs/cornerstone3D/pull/3164) | Render a zero-width VOI window as a threshold. | The threshold applies to scalar and colormapped images. See [`voiRangeGuards.jest.js`](../../packages/core/test/utilities/voiRangeGuards.jest.js) and [`renderToImageDataCPU.jest.js`](../../packages/core/test/utilities/renderToImageDataCPU.jest.js). |
| 5.19.10 | [#3029](https://github.com/cornerstonejs/cornerstone3D/pull/3029) | Keep brush size correct when stretching the viewport. | Stretch-aware canvas radii remain in the brush strategy. See [`circularCursor.spec.ts`](../../packages/tools/src/tools/segmentation/strategies/compositions/__tests__/circularCursor.spec.ts). |
| 5.19.11 | [#2945](https://github.com/cornerstonejs/cornerstone3D/pull/2945) | Restore ROI measurement units from SR. | Adapters restore UCUM units for imported ROIs. See [`restoreUnits.jest.js`](../../packages/adapters/test/restoreUnits.jest.js). |
| 5.20.0 | [#2856](https://github.com/cornerstonejs/cornerstone3D/pull/2856) | Support VOI LUT Function and VOI LUT Sequence. | The generic frame, slice and 3D paths retain curves, per-layer defaults and resets. See [`planarVOILUTFunction.jest.js`](../../packages/core/test/planarVOILUTFunction.jest.js), [`volumeViewportVOILUTState.jest.js`](../../packages/core/test/volumeViewportVOILUTState.jest.js) and [`volumeVoiSigmoid.spec.ts`](../../tests/volumeVoiSigmoid.spec.ts). |
| 5.20.1 | [#3168](https://github.com/cornerstonejs/cornerstone3D/pull/3168) | Wait for the stack image before an end-to-end test interacts with it. | The wait now checks the mounted image in planar stack mode and the loaded volumes. See [`renderReadiness.spec.ts`](../../tests/renderReadiness.spec.ts) and [`genericViewportScale.spec.ts`](../../tests/genericViewport/genericViewportScale.spec.ts). |
| 5.20.2 | [#2707](https://github.com/cornerstonejs/cornerstone3D/pull/2707) | Preserve fractional pixel values with Float32 storage for non-integer rescale slopes. | The worker rejects a lossy integer target and allocates floats. See [`fractionalRescale.spec.ts`](../../packages/dicomImageLoader/src/__tests__/fractionalRescale.spec.ts) and [`volumeDataType.jest.js`](../../packages/core/test/volumeDataType.jest.js). |
| 5.20.3 | [#3058](https://github.com/cornerstonejs/cornerstone3D/pull/3058) | Restore volume ROI statistics and units from SR. | Imported statistics use the referenced image or volume target. See [`getCachedStats.jest.js`](../../packages/adapters/test/getCachedStats.jest.js) and [`metricHandler.jest.js`](../../packages/adapters/test/metricHandler.jest.js). |
| 5.21.0 | [#3037](https://github.com/cornerstonejs/cornerstone3D/pull/3037) | Support `blendMode` in generic 3D volume presentation. | The 3D appearance applies blendMode independently of a window. See the PET MIP case in [`volumeViewport3DNextView_test.js`](../../packages/core/test/volumeViewport3DNextView_test.js). |
| 5.21.1 | [#3139](https://github.com/cornerstonejs/cornerstone3D/pull/3139) | Restore point and series-level Key Image annotations from SR. | The adapter preserves point and series references. See [`KeyImage.jest.js`](../../packages/adapters/test/KeyImage.jest.js). |
| 5.21.2 | [#2936](https://github.com/cornerstonejs/cornerstone3D/pull/2936) | Preserve Length units in SR. | The adapter preserves a measurement unit in both directions. See [`Length.jest.js`](../../packages/adapters/test/Length.jest.js) and [`restoreUnits.jest.js`](../../packages/adapters/test/restoreUnits.jest.js). |
| 5.22.0 | [#3163](https://github.com/cornerstonejs/cornerstone3D/pull/3163) | Set an automatic GPU memory limit. | The shared GPU ledger and renderer profiles cover automatic and explicit budgets. See [`gpuMemoryLedger.jest.js`](../../packages/core/test/gpuMemoryLedger.jest.js) and [`gpuMemory.spec.ts`](../../tests/gpuMemory.spec.ts). |
| 5.22.1 | [#2847](https://github.com/cornerstonejs/cornerstone3D/pull/2847) | Keep all slices when merging sparse segmentation data. | Sparse frames survive the adapter merge. See [`compactMergeSegData.jest.js`](../../packages/adapters/test/compactMergeSegData.jest.js). |
| 5.23.0 | [#3181](https://github.com/cornerstonejs/cornerstone3D/pull/3181) | Allow a configurable margin for OrientationControllerTool. | The tool measures margins in the viewport. See [`OrientationControllerMargin.jest.js`](../../packages/tools/test/OrientationControllerMargin.jest.js). |
| 5.24.0 | [#3112](https://github.com/cornerstonejs/cornerstone3D/pull/3112) | Support disjoint segmentation mode in the volume cropping tool. | The original image and mask use independent clipping sets on MPR. See [disjoint cropping](../../tests/vitest-browser/disjointCrop.browser.test.ts). See [`setCropClippingPlanes.spec.ts`](../../packages/tools/src/utilities/volumeCropping/setCropClippingPlanes.spec.ts). |
| 5.25.0 | [#3167](https://github.com/cornerstonejs/cornerstone3D/pull/3167) | Handle GPU allocation failures and wait for WebGL availability. | The renderer waits for WebGL and recovers after context loss. See [context recovery](../../tests/vitest-browser/textureRecovery.browser.test.ts). See [`gpuMemoryFailures.jest.js`](../../packages/core/test/gpuMemoryFailures.jest.js), [`gpuMemoryCalibration.jest.js`](../../packages/core/test/gpuMemoryCalibration.jest.js) and [`renderingCapabilities.jest.js`](../../packages/core/test/renderingCapabilities.jest.js). |
| 5.26.0 | [#2922](https://github.com/cornerstonejs/cornerstone3D/pull/2922) | Check adaptive interactive level of detail and the target frame rate for 3D volumes. | 3D interaction adjusts quality to target a frame rate and restores quality on release. See the [interactive rendering check](../../tests/genericViewport/interactiveVolumeQuality.spec.ts). See [`volume3DTargetFps.jest.js`](../../packages/core/test/volume3DTargetFps.jest.js). |
| 5.27.0 | [#3019](https://github.com/cornerstonejs/cornerstone3D/pull/3019) | Migrate from dcmjs 0.52 to the 1.x packages and remove private tags from shared functional groups during SEG export. | Scoped dcmjs packages resolve at 1.1.0. See the serialized private/group tag check in [`segPrivateSharedGroup.jest.js`](../../packages/adapters/test/segPrivateSharedGroup.jest.js). |
| 5.27.1 | [#3166](https://github.com/cornerstonejs/cornerstone3D/pull/3166) | Pack 1-bit SEG frames continuously and read padded and legacy layouts. | The adapters pack continuously and accept the earlier layouts. See [`encodePixelData.jest.js`](../../packages/adapters/test/encodePixelData.jest.js). |
| 5.27.2 | [#3165](https://github.com/cornerstonejs/cornerstone3D/pull/3165) | Save and restore each SEG frame’s source frame. | The adapters preserve each source frame through export and import. See [`segSourceFrameRoundTrip.jest.js`](../../packages/adapters/test/segSourceFrameRoundTrip.jest.js). |
| 5.27.3 | [#3194](https://github.com/cornerstonejs/cornerstone3D/pull/3194) | Check the dependency security updates against the 6.0 dependency tree. | The 5.29.5 workspace overrides carry forward. Checked the resolved lock entries for ws, tar, websocket-driver, engine.io, cross-spawn and http-proxy-middleware. This is a version comparison. |
| 5.27.4 | [#3076](https://github.com/cornerstonejs/cornerstone3D/pull/3076) | Correct metadata split rules and support the optional `dtiByDirection` rule. | Metadata handles trimming and optional diffusion direction. See [`optionalRules.test.ts`](../../packages/metadata/src/displayset/optionalRules.test.ts), [`seriesContext.test.ts`](../../packages/metadata/src/displayset/seriesContext.test.ts) and [`compile.test.ts`](../../packages/metadata/src/safeFunctions/compile.test.ts). |
| 5.28.0 | [#3195](https://github.com/cornerstonejs/cornerstone3D/pull/3195) | Export `utilities.renderToImageDataCPU` for rendering without a canvas. | The core utility preserves the public name and RGBA output. See [`renderToImageDataCPU.jest.js`](../../packages/core/test/utilities/renderToImageDataCPU.jest.js) and the consumer checks below. |
| 5.28.1 | [#3218](https://github.com/cornerstonejs/cornerstone3D/pull/3218) | Use index coordinates and the correct scale for calibration. | Index-space handles and the scale apply to calibrated tools. See [`getCalibratedUnits.jest.js`](../../packages/tools/test/utilities/getCalibratedUnits.jest.js). |
| 5.29.0 | [#3190](https://github.com/cornerstonejs/cornerstone3D/pull/3190) | Expose `getVOILUTState` on stack and volume viewports. | Planar and 3D viewports accept the call. See [`stackViewport_gpu_render_test.js`](../../packages/core/test/stackViewport_gpu_render_test.js), [`volumeViewportVOILUTState.jest.js`](../../packages/core/test/volumeViewportVOILUTState.jest.js) and the consumer checks below. |
| 5.29.1 | [#3242](https://github.com/cornerstonejs/cornerstone3D/pull/3242) | Handle all contours being locked in SculptorTool. | An empty set of editable contours returns safely. See [`SculptorTool_test.js`](../../packages/tools/test/SculptorTool_test.js). |
| 5.29.2 | [#2981](https://github.com/cornerstonejs/cornerstone3D/pull/2981) | Ignore a zero source-to-patient distance when computing ERMF. | A zero distance does not enter the magnification factor. See [`getPixelSpacingInformation.jest.js`](../../packages/core/test/utilities/getPixelSpacingInformation.jest.js). |
| 5.29.2 | [#2968](https://github.com/cornerstonejs/cornerstone3D/pull/2968) | Read probe values beyond the first image in a stack. | A probe reads the selected stack frame. See [`ProbeTool_test.js`](../../packages/tools/test/ProbeTool_test.js). |
| 5.29.3 | [#3002](https://github.com/cornerstonejs/cornerstone3D/pull/3002) | Release the HTJ2K decoder after each decode. | Release on successful and failed decodes. See [`decodeHTJ2K.spec.ts`](../../packages/dicomImageLoader/src/__tests__/decodeHTJ2K.spec.ts). |
| 5.29.4 | [#3206](https://github.com/cornerstonejs/cornerstone3D/pull/3206) | Recompute SR ROI statistics only when incomplete. | Complete cached ROI values survive. See [`measurementTargets.jest.js`](../../packages/tools/test/measurementTargets.jest.js). |
| 5.29.4 | [#2935](https://github.com/cornerstonejs/cornerstone3D/pull/2935) | Keep MONOCHROME1 images inverted after reset. | A reset restores the default inversion. See the MONOCHROME1 cases in [`stackViewport_cpu_render_test.js`](../../packages/core/test/stackViewport_cpu_render_test.js) and [`stackViewport_gpu_render_test.js`](../../packages/core/test/stackViewport_gpu_render_test.js). |
| 5.29.5 | [#3084](https://github.com/cornerstonejs/cornerstone3D/pull/3084) | Include the end slice in threshold ROI projection points. | Circle and rectangle projections share the inclusive range. See [`RectangleROIStartEndProjection.jest.js`](../../packages/tools/test/RectangleROIStartEndProjection.jest.js) and [`rectangleROIThresholdStatisticsMIM.spec.ts`](../../tests/rectangleROIThresholdStatisticsMIM.spec.ts). |
| 5.29.5 | [#3249](https://github.com/cornerstonejs/cornerstone3D/pull/3249) | Update the libjxl and libjpeg-turbo 8-bit codecs. | The loader pins libjxl 1.2.0 and libjpeg-turbo-8bit 1.2.8. See [`decoders_test.ts`](../../packages/dicomImageLoader/test/decoders_test.ts) and [`dicomImageLoaderWADOURI.spec.ts`](../../tests/dicomImageLoaderWADOURI.spec.ts). |
| 5.29.6 | [#3261](https://github.com/cornerstonejs/cornerstone3D/pull/3261) | Start 3D interaction quality adjustment for a crop handle and restore quality on quick release. | [Mouse, touch, click, drag and teardown tests](../../packages/tools/test/utilities/armVolume3DInteraction.jest.js). |
