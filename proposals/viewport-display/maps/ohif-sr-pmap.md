# Map: OHIF's SR viewport and PMAP viewport, and what an ordinary pane needs to replace them

Key: `ohif-sr-pmap`. It covers the owner's decisions of 11 December on Q9 (both viewports give way to an ordinary pane), Q8 (the three failing SR specs are fixed in this build), the SR point's look, 3D points placed by scope, and the plane of a loaded measurement. Items are numbered **OSP-n**. It follows the form of `ohif-segmentation.md`, whose OHIF-11 to OHIF-13 (the plan's OH25, OH27, OH28) are the model.

**What was read and what was run.** Read on 11 December 2026: OHIF `feat/cornerstone3d-6` at `db5a0c3e53` (clean, built against the link at Cornerstone3D `323a2a0f7`), and Cornerstone3D `feat/slice-first-step-1` at `ebf87e893`. OHIF master was read at three refs: the checkout `/Users/alireza/dev/Viewers` at `7142ef5172` (3.14.0-beta.56, pins Cornerstone3D 5.12.0); tag `v3.14.0-beta.86` (`f75c0218f8`, the base of the 6.0 branch, pins 5.17.1); and `6fe59945a0` (3.14.0-beta.101, the `Viewers-base` worktree, pins 5.18.3). "5.x" below means OHIF master at beta.86 or beta.101 on Cornerstone3D 5.x; where beta.56 differs, the text says so. Cornerstone3D 5.x was read at `origin/main`.

Runs: headless Chromium (playwright-core) against the 6.0 OHIF dev server on port 3355, which answered; it was not started or stopped here. Script `sr-round/probe-sr.js`, outputs `sr-round/run-*.json` (section 9). No 5.x server answered (ports 3000, 3001, 3005, 3300, 3330, 3335, 3336, 3340, 3341, 3345, 3350, 3354, 3356, 3360 and 5173 checked; only 3355 is an OHIF server), so nothing of 5.x was run here. A 5.x statement is "read", or it is a record of a run made by an earlier lane: lane O16 (26 November, `record/lanes/O16/STATUS.md`) and task O13b (OHIF log M107). No PMAP study is in the test data or in any spec, so nothing of PMAP was run.

Short paths, all in the OHIF repository:

| Short | Path |
|---|---|
| `sr/` | `extensions/cornerstone-dicom-sr/src/` |
| `pm/` | `extensions/cornerstone-dicom-pmap/src/` |
| `mt/` | `extensions/measurement-tracking/src/` |
| `cs/` | `extensions/cornerstone/src/` |
| `def/` | `extensions/default/src/` |
| `SOP` | `sr/getSopClassHandlerModule.ts` (876 lines) |
| `HSR` | `sr/utils/hydrateStructuredReport.ts` (443) |
| `SRV` | `sr/components/OHIFCornerstoneSRMeasurementViewport.tsx` (280) |
| `DSD` | `sr/tools/DICOMSRDisplayTool.ts` (410) |
| `TMC` | `mt/contexts/TrackedMeasurementsContext/TrackedMeasurementsContext.tsx` (406) |
| `machine` | `mt/contexts/TrackedMeasurementsContext/measurementTrackingMachine.js` (549) |
| `PMV` | `pm/viewports/OHIFCornerstonePMAPViewport.tsx` (140) |
| `PSOP` | `pm/getSopClassHandlerModule.ts` (271) |
| `cmd` | `cs/commandsModule.ts` |
| `CVS` | `cs/services/ViewportService/CornerstoneViewportService.ts` |

## 1. Today

### 1.1 Which modes list the two viewports

The grid picks a pane's component by the `SOPClassHandlerId` of the pane's first display set (`platform/app/src/components/ViewportGrid.tsx:320-359`). Read on the branch; the mode files are the same on master beta.86 and beta.101 apart from build files (read).

| Mode (route) | SR handlers | SR viewport `dicom-sr` | PMAP handler | PMAP viewport `dicom-pmap` | Tracking context |
|---|---|---|---|---|---|
| longitudinal (`viewer`) | both, from basic (`modes/basic/src/index.tsx:93-104`) | for both handlers, from basic's list after the tracked viewport (`modes/longitudinal/src/index.ts:28-47`) | yes | yes | yes |
| basic (`basic`) | both | both (`modes/basic/src/index.tsx:279-298`) | yes | yes | no: the tracking extension is not one of basic's dependencies, so on a fresh page it is not registered |
| basic-test (`basic-test`) | both | both (`modes/basic-test-mode/src/index.ts:157-182`) | no (its layout entry is dead) | listed | yes |
| usAnnotation | both | for the 2D handler only; a 3D SR goes to the tracked cornerstone viewport (`modes/usAnnotation/src/index.ts:316-346`) | yes | yes | yes |
| basic-dev | the 2D handler only, whose SOP classes include Comprehensive 3D SR | not listed, so an SR shows "Viewport Not Supported Yet" | no | no | no |
| segmentation, tmtv, preclinical-4d | none | none | none | none | no: an SR or PMAP series gets no display set |
| microscopy | its own microscopy SR handler and viewport, not this extension | none | none | none | no |

The `SRToolGroup` is made by basic, basic-test and usAnnotation (`initSRToolGroup` in `modes/basic/src/initToolGroups.ts:99-166`, `modes/basic-test-mode/src/initToolGroups.ts:83-145`, `modes/usAnnotation/src/initToolGroups.js:102-168`). Basic exposes it as the customization key `toolGroupAdditions.SRToolGroup` (`modes/basic/src/index.tsx:333`). The toolbar lists it in `toolGroupIds` (`cs/customizations/toolbarButtonsCustomization.ts:21`, `segmentationToolbarCustomization.ts:13`).

### 1.2 Every way an SR reaches a pane

- **Double click on the thumbnail.** The default callback puts the display set into the active pane through `hangingProtocolService.getViewportsRequireUpdate` (`def/customizations/studyBrowserCustomization.ts:63-94`). The tracking extension replaces it at mode entry (`mt/index.tsx:48-55`): it does nothing when `measurementTrackingMode` is `'simplified'` and measurements are dirty (`mt/customizations/studyBrowserCustomization.ts:9-62`), and after the double click it sends `CHECK_DIRTY` for an SR or ANN (`mt/panels/PanelStudyBrowserTracking/PanelStudyBrowserTracking.tsx:23-32`). Run (branch): the pane becomes the SR viewport, tool group `SRToolGroup`.
- **Drag and drop on a pane.** `customOnDropHandler` (tracking: handled, so nothing happens, when simplified and dirty), else the same update (`ViewportGrid.tsx:152-166`); then `VIEWPORT_ONDROP_HANDLED` sends `CHECK_DIRTY` (read).
- **URL.** `initialSeriesInstanceUID` or `initialSOPInstanceUID` makes the default protocol's `isDisplaySetFromUrl` rule (weight 20) pick the SR (`def/getHangingProtocolModule.js:49-70`, `platform/app/src/routes/Mode/defaultRouteInit.ts:106-116`). Run (branch): the SR viewport at load, with the prompt.
- **Hanging protocol.** No registered protocol names an SR. `@ohif/sr` ("SR Key Images", `sr/getHangingProtocolModule.ts`) is exported as `srProtocol` (`sr/index.tsx:75`) but the extension has no `getHangingProtocolModule`, so it is never registered (read). The default protocol prefers display sets with images.
- **After Save.** The tracking panel's save sends `SAVE_REPORT` with `isBackupSave: true` (`mt/panels/PanelMeasurementTableTracking.tsx:59-65`); on success the machine runs `showStructuredReportDisplaySetInActiveViewport` (`machine:259-262`, `TMC:138-148`), which puts the newest display set, the saved SR, into the active pane (read).
- **Simplified mode with dirty measurements.** `promptHasDirtyAnnotations`, then `clearAllMeasurements`, `clearDisplaySetHydratedState` and `updatedViewports`, which put the SR into the pane (`machine:353-374`, `TMC:185-195`) (read).
- **Mode entry** sets `isHydrated = false` on every SR display set, so an SR can be loaded again in the next mode (`sr/onModeEnter.tsx`) (read).
- The layout selector tests protocol presets against an SR pane's first measurement's display set (`cs/customizations/layoutSelectorCustomization.ts:43-50`) (read).

### 1.3 The SR display set

- **Handlers** `dicom-sr` (Basic Text, Enhanced, Comprehensive, Comprehensive 3D, X-Ray Radiation Dose SR) and `dicom-sr-3d` (Comprehensive 3D SR), both with split-rule name `structuredReport` (`SOP:41-47, 441-462`). The newest instance of the series is the one shown (`SOP:113-189`); a saved report appended to the series moves it (`addInstances`, `SOP:65-82`).
- **A measurement report or text.** `isImagingMeasurementReport` needs concept 126000 and a `ContentSequence`; a report flagged as one with no content is a text SR and its display set carries `MISSING_REPORT_CONTENT` (`SOP:144-162`).
- **`load()`** (`SOP:197-283`): fetches bulk data once, parses measurements (`_getMeasurements`, TID 1410 and non-geometric), sets `isRehydratable` (`sr/utils/isRehydratable.ts`: at least one measurement has an adapter whose tool type OHIF maps), `isHydrated = false`, `isLoaded = true`. It then walks the active display sets in sorted order, study first, and subscribes to `DISPLAY_SETS_ADDED` for display sets that come later. That subscription is made on every load and never removed (read).
- **Matching** (`_checkIfCanAddMeasurementsToDisplaySet`, `SOP:291-399`): derived display sets are skipped. In a Comprehensive 3D SR, a `SCOORD3D` measurement takes the first display set of its frame of reference in the walk. A `SCOORD` measurement takes the display set that holds its referenced image and frame. The `onBeforeSRAddMeasurement` customization can rewrite each measurement (`SOP:351-361`; default identity, `cs/customizations/miscCustomization.ts:14-16`). A `SCOORD3D` inside a non-3D SR class finds no image and is never shown (read).

### 1.4 The display items (before the user says Yes)

`addSRAnnotation` (`sr/utils/addSRAnnotation.ts`) makes one annotation per matched measurement:

- tool `DICOMSRDisplay`, always (line 51); UID = the SR's `TrackingUniqueIdentifier` (106); `isPreview: true` (109), an OHIF field that Cornerstone never reads (grep of `packages/core` and `packages/tools`), which makes OHIF's measurement service skip it (`platform/core/src/services/MeasurementService/MeasurementService.ts:610-619`). Run (branch): the log says "Measurement is preview, skipping..." and there are 0 records, so the panel has no rows before Yes.
- metadata: the frame of reference (the image's, or the SCOORD3D's), `referencedImageId`, OHIF's own `displaySetInstanceUID` (118, not read by Cornerstone), and for SCOORD3D a `planeRestriction` of the first point only, with no in-plane vector (84-90), whatever the graphic type.
- data: `renderableData` per graphic type (`sr/utils/getRenderableData.ts`; CIRCLE and ELLIPSE need an image, 40-45 and 101-106; an oblique ellipse is not drawn, 146), the labels.
- `measurement.viewReference` for the first position of the pane (95-99).
- added with `annotation.state.addAnnotation(SRAnnotation)` and no element (142).

**Two loads at once add every item twice.** `SRV` calls `load()` from two effects (`SRV:178-203`), and `_load` has no guard for a load in flight. Run (branch): 4 `DICOMSRDisplay` annotations for 2 measurements in the basic route and in the URL route; 2 when the viewer route's tracking context loaded the SR first. A load after Untrack (`clearDisplaySetHydratedState` sets `isLoaded = false`, `TMC:170-184`) adds them again (read). Today the store keeps a second copy under the same UID (C48). In 6.0 an add of a UID that is already stored throws (R7, AN3).

### 1.5 The SR viewport

`OHIFCornerstoneSRViewport` shows the text view when `isImagingMeasurementReport` is false, else `SRV` (`sr/components/OHIFCornerstoneSRViewport.tsx:7-16`). `SRV`:

- **Which series.** The display set of measurement 0 only, computed once when the SR loads (`SRV:63-103, 236-278`). Nothing re-picks it later, so a pane whose first measurement has no display set yet stays empty (read).
- **Mount.** `OHIFCornerstoneViewport` with `displaySets: [that display set]`, `toolGroupId: 'SRToolGroup'`, `viewportType: 'stack'`, `positionIds: null`, and the protocol's other options (`SRV:120-146`). `isJumpToMeasurementDisabled` is passed but `OHIFCornerstoneViewport` never reads it (dead, also on 5.x; read).
- **Position.** `setPositionPresentation` with measurement 0's view reference (`SRV:85-91`). Run (branch): the 2D SR opens on image 57 of 76, the Length's image; the 3D SR opens on image 0.
- **Which items it draws.** Per pane, the SR's `TrackingUniqueIdentifier`s and an active index 0 (`sr/tools/modules/dicomSRModule.js`); `DSD` draws only items in that list (`DSD:62-71`). A pane where nobody set the list draws nothing.
- **A KO display set.** The first time, it registers a client-made display set of the referenced images (Modality `KO`, a composite stack, hidden from thumbnails) as `displaySet.keyImageDisplaySet` (`SRV:245-251`, `sr/utils/createReferencedImageDisplaySet.ts`). Nothing reads it (read). Run (branch): "Annotation KO 4701", 2 images. It is exported (`sr/index.tsx:75`), and like every OHIF display set it is put in Cornerstone's display set registry (`platform/core/src/services/DisplaySetService/displaySetStore.ts:72-79`).
- **Clean-up** on `DISPLAY_SETS_REMOVED` compares a field that grid panes do not have, so it never fires (`SRV:152-169`; read; same in `PMV:89-106`).

### 1.6 The tool group and the dashed look

- **Tools.** Active: WindowLevel, Pan, Zoom, StackScroll. Passive: the SR tool instances (basic and usAnnotation: SRLength, SRArrowAnnotate, SRBidirectional, SREllipticalROI, SRCircleROI, SRPlanarFreehandROI, SRRectangleROI; basic-test: the first five) and WindowLevelRegion. Enabled: DICOMSRDisplay. The toolbar skips a tool the group lacks (`cmd:1247-1275`), so measurement tools do nothing in the SR pane (read).
- **The SR tool instances** are registered in `sr/init.ts:29-45` (SRLength, SRBidirectional, SREllipticalROI, SRCircleROI, SRArrowAnnotate, SRAngle, SRPlanarFreehandROI, SRPoint, SRRectangleROI, SRCobbAngle). No stock code makes an annotation with any of these tool names: the display path always uses DICOMSRDisplay and the loader uses the adapter's tool type (read). OHIF maps `SRPoint` and `SRRectangleROI` to records (`cs/initMeasurementService.ts:176-190`) and exports them as Probe and RectangleROI (`sr/utils/getFilteredCornerstoneToolState.ts:5-8`). They are for an app that renames tool types in `onBeforeSRHydration` (`HSR:102-109`), added in beta.75 (commit `e37528521b`, #6335). SRPoint is in no tool group, so even then it draws only where the app adds it.
- **Dashed.** `annotation.config.style.setToolGroupToolStyles('SRToolGroup', { … lineDash: '4,4' })` for 11 tool names (`sr/init.ts:47-64`). `DSD` reads `getStyle`, then spreads the tool group style over it (`DSD:94-110`), so the tool group level wins over the annotation level.
- **What is dashed.** Lines and polylines only. Run (branch): the Length line `4,4`; the rectangle polyline `4,4` (ScoordRectangle pins `stroke-dasharray="4,4"`); the text link line `2,3` (the link's own default). An ellipse or circle is never dashed and is always green, width 2, because `drawEllipse` passes `(options = {})` (`packages/tools/src/drawingSvg/drawEllipse.ts:26`, the same in 5.x; read and run). A POINT is an arrow with no dash (`DSD:222-280`).
- **Colour.** The active measurement (measurement 0) is green, `rgb(0, 255, 0)`; the others take the style colour (`DSD:100-103`). The arrows do not move the green mark. Run (branch): on image 58 the ellipse's link line is yellow.
- **Text.** `DSD:26-38, 394-410`. Run (branch): ": 46.58 mm", "Area: : 1064.02 mm2", "363698007: Lung structure" (the SNOMED code of the finding site as the label). Same code on 5.x (read).
- **A second dashed look, from tracking.** In the tracked viewport, a pane whose series is not tracked gets `setViewportToolStyles(viewportId, { global: { lineDash: '4,4' } })`, and a tracked one `ReferenceLines` dashed and `global` solid (`mt/viewports/TrackedCornerstoneViewport.tsx:95-122`). So in the longitudinal mode every measurement in a pane of an untracked series is dashed (read).

### 1.7 The arrows, the badge and the prompt

- **Arrows** (`cs/components/NavigationComponent/NavigationComponent.tsx`). Shown when the pane holds an SR display set, a tracked series or a segmentation, and only when `trackedMeasurementsService` exists (`cs/getToolbarModule.tsx:120-170`). In the SR pane they step the SR's measurements with wrap-around and call `setViewReference({ referencedImageId: measurement.imageId })` (`NavigationComponent.tsx:46-65`). Run (branch): 2D SR, image 57 to 58; 3D SR, no move. After Yes they step the tracked measurements of the pane's series with `jumpToMeasurement` (67-71). There is no counter: `ViewportActionArrows` draws two arrows (`platform/ui-next/src/components/Viewport/ViewportActionArrows.tsx`). Run (branch, basic on a fresh page): no arrows.
- **Badge** (`cs/components/ModalityLoadBadge/ModalityLoadBadge.tsx`). "SR" with an icon: untracked (loadable, nothing tracked), locked (loadable while any series is tracked: "This structured report is currently read-only because you are tracking measurements in another viewport."), alert (not loadable: "This structured report is not compatible with this application."). The tooltip of a loadable SR says "Click LOAD to restore measurements." but no LOAD button is drawn for an SR (131-144). Hidden once `isHydrated`. Run (branch): badge "SR" before Yes, none after.
- **Prompt** (`TMC:305-374`, `machine`, `cs/utils/promptHydrationDialog.ts`). When the active pane's first display set is an SR of either handler, the context loads it. If it is loadable and not hydrated: with `appConfig.disableConfirmationPrompts`, `HYDRATE_SR` loads it at once and no dialog shows; else `PROMPT_HYDRATE_SR`, which the machine takes in `idle` unless the SR's series was refused before (`machine:66-71, 537-539`), and in `tracking` only in simplified mode, after clearing all measurements (`machine:172-176`). The dialog asks only when `measurementTrackingMode` is `'standard'`, the default (`platform/app/src/appInit.js:52`; `promptHydrationDialog.ts:81-82`); in `'simplified'` or `'none'` it loads at once. Text "Do you want to continue tracking measurements for this study?" (`def/customizations/notificationCustomization.ts:13`), buttons No and Yes (`data-cy` `no-hydrate-btn`, `yes-hydrate-btn`), Enter is Yes, a click outside is No (149-195).
- **Yes.** `hydrateSecondaryDisplaySet`'s SR branch (`cmd:428-449`) runs the loader, stores a position for the first referenced series' display sets and puts the first one into the active pane. The machine then tracks the study and every series the loader returned, runs `jumpToSameImageInActiveViewport` (the last tracked measurement's display set, at its image, `TMC:103-137`) and marks the report clean. Run (branch, 2D): the pane shows the CT on image 57 in the `default` tool group, the Length solid with handles and "46.6 mm", 2 records ("Label1", "Label2"), the series tracked, no badge. Run (branch, 3D): the pane shows t2_tse_sag on image 18 with the warning "The initialViewReference of the mount is not viewable", no point drawn on any image, 2 Probe records.
- **No.** The machine goes to `idle` and adds the SR's series to `ignoredSRSeriesForHydration` (`machine:295-298, 446-451`). The pane keeps the dashed view. Run (branch): an arrow click counted as a click outside, the prompt closed, and the reopened SR asked nothing.
- **Tracking off** (basic on a fresh page). Run (branch): the SR viewport with the badge, no prompt, no LOAD, no arrows. The SR cannot be loaded there. Same code on 5.x (read).

### 1.8 Clicks, reopen, and other content

- **A click on a display item** does nothing: `isPointNearTool` and `getHandleNearImagePoint` return null (`DSD:42-43`), so no select, drag, menu or delete (read).
- **Reopen after Yes.** Run (branch): the SR viewport comes back with the dashed "as stored" drawing, no badge, arrows, no prompt; the 2 loaded records stay and are not drawn in that pane, because their tools are not in `SRToolGroup`. `SRHydrationThenReload` pins that the count stays.
- **Text SRs.** `OHIFCornerstoneSRTextViewport` and `OHIFCornerstoneSRContainer` render the content tree as text: numbered containers, "Concept: value" lines, continuous text, a finding as preformatted text (read). The jest test pins an X-Ray Radiation Dose SR as text.
- **Several series or frames of reference.** Each measurement keeps its own display set, but the pane shows measurement 0's series only and the arrows' `setViewReference({ referencedImageId })` cannot leave it (read). After Yes the tracked series are every 2D measurement's series plus one per frame of reference, and the pane takes the first. Measurements from several studies only warn (`HSR:134-136, 165-168`).
- **Images with no frame of reference** (X-ray, ultrasound). The display item and the loaded measurement have `FrameOfReferenceUID: undefined` and are stored under the key `'undefined'`. 5.x: a stack of such images reads that key and draws them (read; cut-decisions item 2). Branch: the viewport reads its made-up name and draws nothing, before and after Yes (read; AN8 brings it back).
- **3D points only.** The SR pane is a stack, so no point is drawn on any image. Run (branch): a sweep of all 19 images drew nothing. 5.x: the `scoord3dProbePreHydration` baseline shows none, and lane O16 recorded "probes on 0 images on both sides".

### 1.9 The loader (`HSR`)

- Two callers: the tracking machine's `hydrateStructuredReport` service (`mt/contexts/TrackedMeasurementsContext/hydrateStructuredReport.tsx`) and `hydrateSecondaryDisplaySet` (`cmd:428-449`, through the SR extension's command `hydrateStructuredReport`, `sr/commandsModule.ts:112-117`).
- `MeasurementReport.generateToolState` (the adapters) from the SR instance and a map of `SOPInstanceUID:frame` to image id built from the display path's matches (`HSR:77-100`); `onBeforeSRHydration` can rewrite the result (102-109); only tool types with an OHIF mapping are kept (111-119).
- Per frame of reference of the 3D measurements, a display set: the one the display path recorded (`getReferencedDisplaySet`, 343-369, commit `1653f6df00`), else `chooseDisplaySet` (the only one, else the first reconstructable one in sorted order, 321-335). Its series joins the returned `SeriesInstanceUIDs`.
- `getReferenceData` (175-199): an image gives `referencedImageId` and the image's frame of reference. No image gives `getReferenceData3D` (375-403): `cameraFocalPoint` = the centre of up to three points (`chooseCameraView`, 409-421), `viewPlaneNormal` and `viewUp` null, `volumeId` = `<scheme>:<display set UID>` (398), the frame of reference, and `updatePlaneRestriction(points)`.
- Per measurement (201-256): `updatePlaneRestriction(points, metadata)` for every measurement, also one with an image (218); label, finding and finding sites; `measurementService.addRawMeasurement` (235-241), whose listener adds the annotation to the manager and pushes a create step (`cs/initMeasurementService.ts:474-541`); the `updateMeasurement` command with the finding code (243-246); under `panelMeasurement.disableEditing` (default `false`, `miscCustomization.ts:13`) a lock per measurement (248-250). Then `isHydrated = true` (258).
- The adapter gives a loaded measurement a new UID (`DicomMetaDictionary.uid()`, `packages/adapters/src/adapters/Cornerstone3D/MeasurementReport.ts:352, 388`), so a loaded annotation never shares a UID with its display item (read; run: different UIDs).
- Run (branch, 3D SR): two Probe annotations with `FrameOfReferenceUID`, `volumeId` `cornerstoneStreamingImageVolume:<uid>`, `cameraFocalPoint`, null normal and up, and a `planeRestriction` with no in-plane vector. 5.x writes the bare display set UID as `volumeId` (read: `HSR:398` at beta.86 and beta.101).
- **The record's series.** For a measurement with no image, a mapping such as `Probe.toMeasurement` asks `getSOPInstanceAttributes` (`cs/utils/measurementServiceMappings/utils/getSOPInstanceAttributes.js:3-55`): the display set whose uid the `volumeId` contains, else the first display set in cache order whose instance has the frame of reference. Its `displaySetInstanceUID` is the first display set of that series. After Yes the arrows step only the records whose `referenceSeriesUID` is the pane's series (`cs/hooks/useMeasurementTracking.ts:25-39`) (read).

### 1.10 3D points after Yes, on the branch and on 5.x

- **Panes drawn from their volume.** Run (branch): in MPR of the series the loader picked, and in MPR of another series of the same frame of reference (t2_tse_tra), each point is drawn in all three orientations on the slice through it, with "(151, 173, 5) 291" and "(209, 186, 14) 145". 5.x: every volume viewport of the frame of reference draws it in any orientation through its point (read: `filterAnnotationsWithinSlice` and `isPlaneViewable` at `origin/main`).
- **A pane drawn from its images** never draws a point. The filter of such a pane asks the viewport about the current slice (`packages/tools/src/utilities/planar/filterAnnotationsForDisplay.ts:69`), and a reference with a point and no image is not on it. Run (branch): no point on any of 19 images. 5.x: a `StackViewport` answers such a reference only with `asVolume` (read), so it is never drawn on a stack either.
- **Jump and arrows from that pane.** Run (branch): with the loaded metadata, `isReferenceViewable(…, { withNavigation: true })` is false and the pane does not move (M107). With only the frame of reference and the point it is false too. With the frame of reference, the point and the plane restriction, and no `volumeId`, it is true and the pane lands on the nearest image (images 13 and 11, 1.7 mm away), but still draws nothing. 5.x: OHIF makes the pane a volume viewport at acquisition orientation and the point shows (recorded by lane O16 and by M107 on master; read in `CVS:799-810`, which picks `'volume'` when the reference names a volume).

### 1.11 The PMAP path

- **Display set** (`PSOP:16-143`). SOP class 1.2.840.10008.5.1.4.1.1.30, handler `dicom-pmap` (split-rule name `parametricMap`). Modality `PMAP`, UID `pmap.<guid>`, `isReconstructable: true`, `isDerivedDisplaySet: true`, `supportsWindowLevel: true`. With no `ReferencedSeriesSequence` it logs an error and makes no display set (76-79). `getReferenceDisplaySet()` is the first display set of the referenced series and throws when there is none (88-108); `getReferencedVolumeId()` is `<scheme>:<that UID>` (112-125). The thumbnail has no image (`platform/core/src/utils/thumbnailNoImageModalities.ts`).
- **Load** (`PSOP:161-252`). One volume load object per PMAP (168-187). It needs the referenced volume in the cache, else it throws "Referenced Volume is missing for the PMAP, and stack viewport PMAP is not supported yet" (213-220). The adapter's `ParametricMap.generateToolState` gives the values; a derived volume of the referenced volume holds them multiplied by 100 (232-243); its `voiLut` comes from their range (244-247). Then `isLoaded`, and `segmentationService` broadcasts `SEGMENTATION_LOADING_COMPLETE` with `{ pmapDisplaySet }` (189-199). The branch also writes `displaySet.volumeId` (249).
- **The viewport** (`PMV`). One display set only (12-14). It mounts `OHIFCornerstoneViewport` with `[referenced, PMAP]` (76), `viewportType: 'volume'`, the pane's orientation, id and presentation ids, and nothing else of the protocol, so the pane is in the `default` tool group with no sync groups (77-82). The PMAP's options (47-64): colour map `rainbow_2` with the opacity mapping 0→0, 0.25→0.25, 0.5→0.5, 0.75→0.75, 0.9→0.99, and the window centre 50, width 100. `Viewport.mapDisplaySetOptions` reads an `options` key (`cs/services/ViewportService/Viewport.ts:410-416`). A loading indicator "Loading Parametric Map..." stays until the PMAP's `SEGMENTATION_LOADING_COMPLETE` (24-40, 125-132). The notice, a warning titled "Parametric Map", "The values are multiplied by 100 in the viewport for better visibility", is shown at every render of the component, not once (66-70) (read).
- **The cache** loads a PMAP's display set but makes no volume of it (`cs/services/CornerstoneCacheService/CornerstoneCacheService.ts:252-300`).
- **Double click and drop** put `[PMAP]` into the pane, so the grid mounts `PMV` (read).
- **The data overlay menu.** PMAP is not in `DERIVED_OVERLAY_MODALITIES` (`cs/utils/isDisplaySetOverlayable.ts:7`), so it is offered as a foreground when the pane's background is a valid volume, and added through `addDisplaySetAsLayer` (`def/commandsModule.ts:73-144`) with `hsv` at 0.9 opacity (`def/utils/layerConfigurationUtils.ts:28-40, 80-150`), not with its own look. Its load needs its own referenced volume in the cache, so it works only over its own series in a volume pane (read; not run).
- **5.x** is the same except: the colour map took the mapping as `opacity` (5.x accepts a list there), and no `displaySet.volumeId` (read: diff of `6fe59945a0` to `db5a0c3e53`).

### 1.12 Tests that touch SR or PMAP

Playwright (`tests/`), all on master beta.86 too. "Fails" means the O13b run on the branch (OHIF log M107 and its summary: 251 passed, 6 failed, 4 skipped); none was run here.

| Spec, test | Study | Pins | Branch |
|---|---|---|---|
| `SRHydration` (1) | `…7695.4007.3244…3543`, CT + 2D SR | picture before Yes; Yes; 2 rows, "Label1"; Length 46.6 mm in the panel and the SVG; picture after; jump picture | passes |
| `ScoordRectangle` test 1 | `…113654…5369722`, CT + Comprehensive 3D SR of SCOORD rectangles | before Yes, one SVG polyline with `stroke-dasharray` `4,4`; picture; Yes; 8 "Lesion" rows with their lines ("276 mm²", "Max: 598 HU", "Lung structure", "S: 3 I: 20"…); jump picture | passes |
| `ScoordRectangle` test 2 | same | after Yes: picture; rows; RectangleROI stats (area 276, max 598, CT, HU) and its 5 SVG lines | passes |
| `Scoord3dProbe` test 1 (line 27) | `…7310.5101.8604…7922`, MR + 3D SR of 2 points | picture before Yes; Yes; rows; overlay "t2_tse_sag"; picture after; 2 rows "Lesion" with "Peripheral zone of the prostate" and no secondary line; jump picture; Probe index [151, 173, 5], value 291 | **fails** (M107: the jump picture differs in 80% of its pixels) |
| `Scoord3dProbe` test 2 | same | Yes; picture after a zoom (master's shows no point); 2 rows | passes |
| `SRHydrationArrowNavigation` test 1 (line 11) | same | Yes; Home; the next arrow selects row 1 and an SVG circle with its text is drawn; the previous arrow selects row 0 | **fails** (M107: nothing drawn) |
| `SRHydrationArrowNavigation` test 2 (line 59) | same | a row click draws the annotation; both arrows visible; next and previous select rows 1 and 0 with an annotation drawn | **fails** (M107) |
| `SRHydrationThenReload` (1) | same | Yes; click row 1; double-click the SR again; the row count stays | passes |

No Playwright spec opens a PMAP, saves a report and checks the SR pane, uses tracking off, or opens a text SR.

Jest. All pass on the branch (O13b: 183 suites; recorded, not run here).

| File | Tests | Pins |
|---|---|---|
| `sr/getSopClassHandlerModule.test.ts` | 5 | the walk skips a hydrated SEG's and a client SEG's display set; skips an unknown image id; places a measurement on its source image; an X-Ray Radiation Dose SR is a text SR (`dicom-sr`) |
| `sr/utils/hydrateStructuredReport.test.ts` (6.0 only) | 2 | a loaded SCOORD3D point **names the display set's volume** by `<scheme>:<uid>`, with its frame of reference, focal point and restriction point; a display set's own loader scheme |
| `sr/utils/getFilteredCornerstoneToolState.test.ts` | 1 | SRPoint and SRRectangleROI export as Probe and RectangleROI |
| `sr/utils/generateReport.test.ts` | 3 | the writer names of a saved SR |
| `cs/utils/promptHydrationDialog.test.ts` | 25 (6 about SR) | SR asks only in standard mode; Cancel; the SR message key and dialog id; a null result |
| `cs/hooks/useViewportRendering.test.ts` (6.0 only) | 1 of 7 | a pane showing an SR's images follows the pane's source |
| `cs/utils/getShownDisplaySetId.test.ts` (6.0 only) | 1 of 3 | an SR is not a display set the viewport shows |
| `cs/services/CornerstoneCacheService/CornerstoneCacheService.test.ts` (6.0 only) | 1 of 21 | a PMAP's volume, made by its load, is kept when its series grows |
| `def/hangingprotocols/hpMNGrid.test.ts` | 1 of 7 | the MN grid never places an SR |
| `platform/core/src/services/DisplaySetService/DisplaySetService.test.ts`, `platform/ui-next/…/Thumbnail.test.ts`, `def/utils/dicomWriter.test.ts` | | SR display sets in the split rules, an SR thumbnail, an SR's DICOM write |

The measurement-tracking extension and the PMAP extension have no jest tests.

### 1.13 What 5.x and the branch share, and where they differ

Same on master beta.86 and beta.101 and the branch (read, `git diff`): the SR viewport components, `NavigationComponent`, `ModalityLoadBadge`, `TrackingStatus`, `promptHydrationDialog`, the tracking context and machine, `addSRAnnotation`, `dicomSRModule`, `isRehydratable`, the modes' routing and `SRToolGroup`, `sr/init.ts` (beta.56 lacks SRPoint and SRRectangleROI's text lines, added in beta.75), `PMV` apart from one key.

Differences, OHIF side (read): `HSR:398` (`volumeId` with the loader scheme; 5.x the bare UID); `DSD:73-77` (the actors check of the planar viewport); `TrackedCornerstoneViewport` listens to `DISPLAY_SETS_CHANGED` in place of `VOLUME_VIEWPORT_NEW_VOLUME`; the tracking extension unsubscribes at mode exit; `PMV`'s `opacityMapping`; `PSOP:249`; the new jest test of `HSR`.

Differences, Cornerstone side, that change what the SR shows: a 3D point is not reached from a pane drawn from its images (M107; run); an SR on an image with no frame of reference is not drawn (read; AN8); a drawn Length leaks to other orientations through its first point on 5.10 to 5.29 and the branch (cut-decisions, run by `length-on-other-plane-check`), which is not how a loaded Length behaves (it follows all its points).

### 1.14 The list rule R83 holds the design to

What a user gets from the two viewports today, the same on 5.x unless the row says so, and the item that keeps it.

| What the user gets | From | Kept by |
|---|---|---|
| A double click, a drop, a URL, or a Save puts the SR's measurements on the series they name | §1.2 | OSP-4 (the routing); the paths themselves are unchanged |
| The measurements before Yes, dashed (lines and polylines), the first one green, with the SR's own text | `DSD`, `sr/init.ts:47-64` | OSP-4 (collection style, `DSD` in the ordinary tool groups) |
| An SR OHIF cannot load still draws its shapes, with the alert badge | `DSD`, `ModalityLoadBadge` | OSP-4, question 2 |
| The badge "SR" with the untracked, locked or alert icon and its tooltip | `ModalityLoadBadge.tsx` | unchanged, if the SR stays the pane's first display set (OSP-4) |
| The arrows step the measurements (2D: by image), with wrap-around | `NavigationComponent.tsx:46-65` | unchanged (OSP-6) |
| The prompt, Enter for Yes, a click outside for No, no second prompt after No, no prompt while tracking in standard mode, no dialog in simplified or none mode or with `disableConfirmationPrompts` | `TMC`, `machine`, `promptHydrationDialog.ts` | unchanged (OSP-5) |
| Yes loads the measurements, tracks their series, and the pane shows the referenced series at the last measurement's image | `cmd:428-449`, `TMC:103-137` | OSP-5 |
| No drawing in the SR pane; window, pan, zoom and scroll work | `SRToolGroup`, `cmd:1247-1275` | the `'view'` map and OH28's toolbar half (OSP-4) |
| 3D points after Yes in every volume pane of the frame of reference, and the jump to them | §1.10 | OSP-3 with DP10; the branch loses the jump today (M107) |
| X-ray and ultrasound SR measurements drawn | §1.8 | AN8; lost on the branch today |
| Text SRs shown as text | `OHIFCornerstoneSRTextViewport.tsx` | question 1 |
| Measurements on display sets that arrive later | `SOP:268-282` | OSP-2 keeps the subscription, made once |
| `onBeforeSRAddMeasurement`, `onBeforeSRHydration`, `panelMeasurement.disableEditing`, `measurementTrackingMode`, `disableConfirmationPrompts` | §1.3, §1.7, §1.9 | unchanged |
| The PMAP in `rainbow_2` with its opacity mapping and the window 50/100, over its series, as a volume | `PMV:47-85` | OSP-8 |
| "Loading Parametric Map..." until the map is loaded | `PMV:24-40, 125-132` | OSP-8 |
| The notice "The values are multiplied by 100 in the viewport for better visibility" | `PMV:66-70` | OSP-8 (once per open) |
| A PMAP keeps the pane's orientation and position | `PMV:77-82` | OSP-8 |

## 2. Already there

**In the plan** (`implementation-plan.md`):

- OH5 (W14): step 1 (the SR export by UID), step 14 (`updatePlaneRestriction` only when the measurement names no image, `HSR:218`), and the typed `isLocked` literal of `addSRAnnotation.ts` (AN6).
- OH9 (W23, on L3): step 2, the loader's add through `addAnnotations([annotation], { collectionId })`, with no create step.
- OH21 (W42): step 21, `SRPointTool` drops `isAnnotationVisible` (`sr/tools/SRPointTool.ts:69`).
- OH22 (W41): step 20, navigation asks `explain`. Its row still says `SRHydrationArrowNavigation` stays a named failure while #110 is blocked. Q8 overturns that.
- OH26 (W43, on L5's third move): step 4, R52. The loader passes `collectionId: displaySetInstanceUID`, locks the collection once after both loops, puts the SR's collection on the page list, and `clearDisplaySetHydratedState` leaves an SR alone while its collection holds items.
- OH25, OH27, OH28 (W39, W55, W57): the SEG and RTSTRUCT open in an ordinary pane, the pane maps, Yes, and the removals. The SR and PMAP items here reuse them.
- AN7 (W25): `annotation.config.style.setCollectionStyles(collectionId, style)`, order annotation, collection, viewport, tool group, default.
- AN8 (W31, reaches OHIF on L4's third move): records on images with no frame of reference, tested for both OHIF adds, the display path's included.
- R50: the SR display path keeps one `addAnnotation` per measurement (cut item 10, the batch, stays cut).
- §8.3 step 12: "nothing to build (`1653f6df00` does it); OH1 pins it".
- §8.5 and §1 lines 130-131: the three SR specs as named failures (M107, #110 blocked). Overturned by Q8.
- §12.3 comment 2 and Q9's text: "PMAP keeps its own viewport", "Recommended: no". Overturned by Q9.
- `cut-decisions.md`, Q9 first half: "OHIF's `dicom-sr` viewport, its `SRToolGroup` and its SR display tools go". See risk 6 and question 2: the display tool is still needed by R83.

**In the proposal** (`viewport-display-proposal.md`):

- §2.5 rule 2 and its table row "A measurement given as 3D points only, such as an SR `SCOORD3D` with no series picked | every viewport of its frame of reference". This is the owner's idea of 11 December.
- §2.5, line 2130, and §5.5 step 12, line 5626, describe the loader writing a `volumeId`, so that with the default scope the point is hidden on the other series of its frame of reference "where today every viewport drawn from a volume draws it", and step 12 suggests writing `metadata.displaySetId` to make the tie last. Both contradict decision 5, and the first is an R83 loss. The proposal update should say the loader names no series for a point.
- §2.11, the plane table: "names an image and has no view, such as a 2D SR measurement | the plane of that image"; "has a restriction built from its points, such as an SR `SCOORD3D` | what its points pin"; and "An item saved as 3D points comes back following its points ... this proposal does not change it". This is what a loaded 3D Length does (question 5).
- §5.5 steps 1, 2, 4, 12, 13, 14, 21, 22, and the 8.2 rows 6139, 6242, 6266, 6280; §6.2's row on adding 10,000 measurements.
- 8.1 row 61, the SEG and RTSTRUCT open in an ordinary pane whose map names the read `'view'`. Nothing in 8.1 names the SR viewport or PMAP.

**Reusable today:**

- `DSD` already reads `getStyle` per annotation, so a collection style can reach it once the tool-group spread goes.
- `addSRAnnotation` already adds with no element, the 6.0 form; it can carry a `collectionId`.
- The prompt, the badge and the arrows key on the pane's first display set being an SR; if the ordinary pane keeps the SR as its first display set, as OH27 keeps the SEG, they need no change.
- Run (branch): a pane drawn from its images already navigates to a 3D point given the frame of reference, the point and the plane restriction with no `volumeId`. So FX28 (#110) is not needed for the navigation half once OHIF stops writing the `volumeId`.
- DP5 builds the position check with "each answer the same drawn from images and drawn from the volume", and DP10 (W34) wires it. That is the drawing half of M107.
- OHIF's own key `metadata.displaySetInstanceUID` is already written by the display path and is read by nobody in Cornerstone.

## 3. Work items

No item needs a new Cornerstone name. The library items they lean on are DP5 and DP10 (the position check), DP7 and DP13 (`getShown` and scope), AN3 (R7), AN7 (the collection style), AN8, GT5 (`collections.setLocked`), and the SEG round's OH25, OH26, OH27 and OH28.

| id | what changes | decisions and refs | files touched | size | needs first | unblocks | how it is verified | public API change |
|---|---|---|---|---|---|---|---|---|
| OSP-1 | **Pins, written first.** New jest only, so it runs beside anything. Each 6.0 assertion is `test.failing`, tagged with the item that flips it:<br>• two SR loads at once add each display item once (OSP-2; today twice, run)<br>• a load after Untrack adds no second copy (OSP-2)<br>• a loaded SCOORD3D point names no volume, no `displaySetId`, and keeps its frame of reference, focal point and a restriction from all its points (OSP-3; flips the 6.0 test "names the volume of the display set by its volume id")<br>• a 3D display item's restriction is built from all its points (OSP-3)<br>• the record of a loaded point names the series the display path recorded, also when the annotation is mapped again with no `volumeId` (OSP-3)<br>• `DSD` draws a collection's items with the collection's `lineDash`, and a tool group style does not override it (OSP-4)<br>• a PMAP opened in a pane mounts `[referenced, PMAP]` as volumes with `rainbow_2`, the opacity mapping and the window 50/100, shows the loading text until its load ends, and shows the notice once (OSP-8)<br>Green pins that must stay green: the SR arrows step a 2D SR by image and move nothing for a 3D SR; No puts the SR's series on the ignore list; Enter is Yes and a click outside is No; text SRs render as text.<br>One Playwright spec as `test.fixme`: `SROpenInOrdinaryPane` (MPR layout, double click an SR: the active pane keeps its layout and shows the referenced series with dashed lines, the badge, the arrows and the prompt). | Q8, Q9, decisions 5 and 8 | new `sr/**/*.pins.test.ts`, `pm/**/*.pins.test.ts` (the PMAP extension has no jest config: one is added, as the SR one has); new `tests/SROpenInOrdinaryPane.spec.ts` | M | nothing (today's link) | every item below | on today's code the green pins pass and each failing pin fails for the reason it names | no |
| OSP-2 | **The display path adds each measurement once.** `_load` keeps one promise per display set while it runs; the `DISPLAY_SETS_ADDED` subscription is made once and dropped at mode exit; `_checkIfCanAddMeasurementsToDisplaySet` skips a measurement whose annotation is in the store; `SRV`'s two effects load once; a reload after Untrack (`isLoaded = false`) removes the SR's old display items first. | R7 (an add of a stored UID throws), C48 | `SOP` (197-283, 291-399), `SRV` (178-203), `sr/onModeEnter.tsx` or the extension's mode exit, `TMC` (170-184) | S | nothing | AN3 reaching OHIF on L3: without this the basic route, the URL route and a reload after Untrack throw in the display path and show no SR, where 5.x shows it (R83) | OSP-1's two pins flip; `SRHydrationThenReload`, `ScoordRectangle`; the basic route by hand | no |
| OSP-3 | **3D points placed by scope (decision 5).** The loader writes for a point with no image: the frame of reference, `cameraFocalPoint`, and the restriction from all its points; no `volumeId`, no `viewPlaneNormal` or `viewUp`, no `displaySetId`. It still chooses one display set per frame of reference, for the returned series (tracking) and for OHIF's own `metadata.displaySetInstanceUID`. `getSOPInstanceAttributes` reads that key when there is no image and no `volumeId`, then the same chooser as the loader (one shared function, not cache order). The 3D display item takes `updatePlaneRestriction` of all its points. The jump keeps choosing a series only in `findUpdateableViewportConfiguration`, when no pane can navigate. | decisions 5, 6 (Q8); proposal §2.5 rule 2 and its row | `HSR` (141-169, 375-421), `sr/utils/addSRAnnotation.ts` (84-90), `cs/utils/measurementServiceMappings/utils/getSOPInstanceAttributes.js`, `HSR`'s test (flipped) | M | OH5 (same file, line 218); for the pictures, DP10 on the link (L5) | the three failing specs; M107 leaves `BASE.md`; FX28 (#110) is dropped | OSP-1's three point pins flip. Before DP10 reaches OHIF: points still drawn in MPR of any series of the frame of reference (as the run), and a jump from a pane drawn from its images lands on the nearest image. After DP10: `Scoord3dProbe` ×2 and `SRHydrationArrowNavigation` ×2 pass, with the picture and index changes of question 4; new spec `SR3DPointAcrossSeries` (the run's case: MPR of t2_tse_sag, then of t2_tse_tra, a point in each orientation) | no (the metadata of a loaded point changes) |
| OSP-4 | **A measurement SR opens in an ordinary pane** (the OH27 model).<br>• The modes route `dicom-sr` and `dicom-sr-3d` to the image viewport (`cornerstone.viewport`, the tracked one in longitudinal, basic-test and usAnnotation); basic-dev gets the route too. A text SR keeps its text view (question 1).<br>• The open hook of OH27 takes display sets whose first entry is a measurement SR: it keeps the SR first (so the badge, the arrows, the prompt and the layout selector work unchanged), mounts the display set of measurement 0 as today, keeps `viewportType: 'stack'` as the SR viewport does, and gives the pane measurement 0's position.<br>• The pane's map is `{ [srId]: 'view' }`, written by OH25's pane-map module, which learns SR reads; `srId` is the SR's display set UID, as OH26 has it.<br>• The display path adds with `{ collectionId: srId }`; `setCollectionStyles(srId, { lineDash: '4,4' })` while the read is not on the page list.<br>• `DSD` is enabled in the ordinary tool groups of those modes (`default`, `mpr`); `SRPoint` and `SRRectangleROI` passive there; `DSD` reads styles only through `getStyle` (the tool-group spread at 94-110 goes); it no longer filters by `dicomSRModule`'s list, since `display` already gives the pane only `srId`'s items; the green mark stays OHIF's, keyed by viewport id.<br>• `DSD.renderPoint` handles a point with no image (today `worldToImageCoords(null, …)` throws there).<br>• Drawing tools are off in that pane, as in OH28's toolbar half (the map names no `'edit'`). | Q9 first half; decisions 1, 3, 8, 9; 8.1 row 61 (the SEG model) | 4 mode files and 3 `initToolGroups` files; `cs/Viewport/OHIFCornerstoneViewport.tsx` or OH27's hook; OH25's `cs/utils/segmentationPaneMaps.ts`; `sr/utils/addSRAnnotation.ts`; `sr/init.ts`; `DSD`; `sr/tools/modules/dicomSRModule.js` | L | OH27 (the open hook), OH25, OH26; on the link: AN7, DP7, DP13 (DP10 for 3D items in panes drawn from images), AN8 | OSP-5, OSP-6, OSP-7 | `ScoordRectangle` keeps its `4,4` polyline; `SRHydration`, `Scoord3dProbe` and `ScoordRectangle` pictures re-baselined with each one listed (S6); OSP-1's style pin flips; the fixme spec flips; by hand: an SR double-clicked into an MPR pane, in basic and in longitudinal | yes: the SR handlers route to the image viewport; `DICOMSRDisplay` joins the ordinary tool groups |
| OSP-5 | **Yes and No in the ordinary pane.** Yes (`hydrateSecondaryDisplaySet`'s SR branch, and the machine's `HYDRATE_SR` path): the SR's display items are removed one by one with no step (never `collections.remove(srId)`, which empties the page's undo list); then the loader runs into `srId` (OH26: collection, page list, lock after both loops); then the collection style is cleared; the pane's display set goes back to the referenced series, as today. No: as today; the pane keeps `srId` as `'view'`. `isHydrated` stays OHIF's flag on its display set. OH26's rule for `clearDisplaySetHydratedState` counts loaded records, not the collection's contents (the display items are in it). | Q9; decisions 8, 9; the undo decisions (removing one read empties the list; a lock without `recordHistory` is no step) | `cmd` (428-449), `mt/contexts/TrackedMeasurementsContext/hydrateStructuredReport.tsx`, `HSR`, `TMC` (170-184) | M | OSP-4; OH26; on the link: GT5 | nothing | jest of the order (display items removed before the lock, no step pushed, the page list holds `srId` as `'edit'`); the five SR specs; Ctrl+Z after Yes undoes nothing of the SR | no |
| OSP-6 | **The arrows in the ordinary pane.** Unchanged code when the SR stays the pane's first display set. Optional: a 3D measurement steps by its view reference (frame of reference, point, restriction), which the run shows a pane can reach. No counter, as today. | R83 list item "arrows" | `cs/components/NavigationComponent/NavigationComponent.tsx` (46-65) | S | OSP-4; OSP-3 for the 3D half | nothing | OSP-1's arrow pins; `SRHydrationArrowNavigation` | no |
| OSP-7 | **What goes.** `SRV`, the measurement half of `OHIFCornerstoneSRViewport` (or the whole module, by question 1), `createReferencedImageDisplaySet` and its KO display set, the unregistered `srProtocol`, `SRToolGroup` (three `initSRToolGroup`s, `toolGroupAdditions.SRToolGroup`, two toolbar `toolGroupIds`, `setToolGroupToolStyles('SRToolGroup', …)`), the dead `isJumpToMeasurementDisabled`. What stays: `DSD`, `SRPointTool` (decision 4), the SR tool instances, `dicomSRModule`'s green mark, the text view. Docs: OHIF's migration page and the customization docs. | Q9; decision 4 | the files named; `sr/index.tsx` (exports); `platform/docs/docs/migration-guide/3p13-to-3p14/cornerstone3d-6.md` (lines 135, 411, 494 name the SR viewport) | M | OSP-4, OSP-5 | OH32's removal check | tsc; a grep for `SRToolGroup` and `dicom-sr.viewportModule`; the SR specs | yes: `SRToolGroup`, `toolGroupAdditions.SRToolGroup`, the exports `createReferencedImageDisplaySet` and `srProtocol`, and `viewportModule.dicom-sr` (removed, or kept for text SRs) |
| OSP-8 | **A PMAP opens in an ordinary pane** (decision 2; Cornerstone unchanged). The modes route `dicom-pmap` to the image viewport (basic, longitudinal through basic, usAnnotation; basic-test's dead entry goes). OH27's open hook takes display sets whose first entry is a PMAP: mounts `[referenced, PMAP]` with `viewportType: 'volume'` and today's options (`rainbow_2`, the opacity mapping, the window 50/100), kept in OHIF code; shows "Loading Parametric Map..." until the PMAP's `SEGMENTATION_LOADING_COMPLETE`; shows the notice once per open. `PMV` and the PMAP viewport module go. | Q9 second half; decision 2 | 3 mode files; OH27's hook; `pm/index.tsx`; `PMV` (deleted); a jest config for `pm/` | S | OH27 | nothing | OSP-1's PMAP pin flips; by hand on a PMAP study (none in the test data: see risk 16) | yes: `viewportModule.dicom-pmap` removed |
| OSP-9 | **The PMAP from the data overlay menu** (optional, question 7): the layer takes the PMAP's own options in place of `hsv` at 0.9. | question 7 | `def/utils/layerConfigurationUtils.ts` (28-40, 80-150) | S | OSP-8 | nothing | jest of `configureViewportForLayerAddition` with a PMAP | no |

## 4. Order inside the area

| Wave | The link must hold | Items | Why they do not collide |
|---|---|---|---|
| 0 | today's link (`323a2a0f7`) | OSP-1 ‖ OSP-2 | OSP-1 adds test files only; OSP-2 edits `SOP`, `SRV` and `TMC`'s clear |
| 1 | after OH5 (W14) | OSP-3 | `HSR` and the mapping utility; OH5 edits `HSR:218` first |
| 2 | L7 with OH27 and OH26 in OHIF (after W55) | OSP-4 ‖ OSP-8; then OSP-5 ‖ OSP-6; then OSP-7; OSP-9 any time after OSP-8 | OSP-4 and OSP-8 share OH27's hook: one at a time inside it, or OSP-8 after OSP-4; OSP-5 is `cmd` and the loader, OSP-6 one component |

- **OSP-2 must reach OHIF before L3** (the head of W22, which brings AN3 and its throw on a stored UID). It needs no library change.
- **OSP-3's code can land on L1 or L2**; its pictures and the three specs turn green only once DP10 is in OHIF (L5, the head of W34). Until then the base's three named failures stay, but for a new reason: drawing, not navigation.
- **Sessions:** about five OHIF sessions: OSP-1 with OSP-2; OSP-3; OSP-4 with OSP-6; OSP-5 with OSP-7; OSP-8 with OSP-9. They fit after OH27 and OH28 in the plan's OHIF lane, before OH32.

## 5. Hot files

| File | Items here | Other areas | Note |
|---|---|---|---|
| `HSR` | OSP-3, OSP-5 | OH5 (218), OH9, OH26 (235-250) | one item at a time; OH5 first |
| `SOP` | OSP-2 | none seen | |
| `cmd` | OSP-5 (428-449) | many (the measurements and segmentation maps) | the SR branch only |
| `cs/Viewport/OHIFCornerstoneViewport.tsx` or OH27's open hook | OSP-4, OSP-8 | OH27, INTE-17, INTE-19 | the hook is shared by SEG, RTSTRUCT, SR and PMAP |
| OH25's `cs/utils/segmentationPaneMaps.ts` | OSP-4 | OH25, OH28 | it learns SR reads |
| `DSD`, `sr/init.ts`, `sr/utils/addSRAnnotation.ts` | OSP-3, OSP-4, OSP-7 | OH5 (AN6 literal), OH21 (`SRPointTool`) | |
| the mode files and `initToolGroups` | OSP-4, OSP-7, OSP-8 | OH27 (4 mode files) | |
| `TMC` | OSP-2, OSP-5 | OH26 (170-184), OM-2 (C42 at 154) | |

## 6. Hidden blockers and risks

1. **The display path throws once AN3 is in OHIF.** Two loads at once, or a load after Untrack, add each display item a second time under its `TrackingUniqueIdentifier` (run: 4 items for 2 measurements). R7 makes that add throw, and nothing catches it in `_checkIfCanAddMeasurementsToDisplaySet`, so the SR shows nothing. OSP-2 before L3. *Sure.*
2. **The record of a loaded point must keep its series without a `volumeId`.** Today the record's series comes from the `volumeId`. Without it, `getSOPInstanceAttributes` takes the first display set in cache order with the frame of reference, which need not be the pane's series, and then the arrows after Yes skip the points (`useMeasurementTracking.ts:33-35`). OSP-3 reads OHIF's own `displaySetInstanceUID` and one shared chooser. *Fairly sure.*
3. **The Probe's index text changes.** A point drawn in a pane drawn from its images shows the image's index, (i, j, 0), as `Probe.spec.ts` expects on a stack ([312, 154, 0]); master's `Scoord3dProbe` expects [151, 173, 5], from a volume pane. The value stays the pixel's. The jump picture changes too. Question 4. *Fairly sure (read).*
4. **`DSD` overrides the style order.** It spreads the tool group style after `getStyle` (`DSD:94-110`), so a tool group style would beat the collection's dashed look. OSP-4. *Sure.*
5. **`DSD` filters by `dicomSRModule`'s list.** In a pane where nobody set the list, it draws nothing (`DSD:62-71`). OSP-4. *Sure.*
6. **The display tool cannot go.** It is the only thing that draws an SR OHIF cannot load (the alert badge), and the only one that draws the SR's stored values and its POINT arrows. The decisions file's "its SR display tools go" would lose these (R83). Question 2. *Sure.*
7. **Text SRs need a home.** A non-TID-1500 SR (Basic Text, X-Ray dose) is shown as text by the SR viewport. A Cornerstone pane cannot show text. Question 1. *Sure.*
8. **`DSD.renderPoint` throws for a point with no image.** It calls `worldToImageCoords(referencedImageId, point)` with `null` (`DSD:252`; `packages/core/src/utilities/worldToImageCoords.ts:21-23` throws). The SR viewport never reaches it because a stack never passes a 3D item; an ordinary pane drawn from its volume, or any pane after DP10, would. OSP-4. *Sure (read).*
9. **A 3D display item leaks like the drawn Length.** Its restriction is the first point only, with no direction (`addSRAnnotation.ts:84-90`). Harmless for a POINT; a 3D polyline or ellipse would show in every orientation through its first point once a pane passes it. OSP-3. *Fairly sure.*
10. **Yes must not unload the read.** `collections.remove(srId)` empties the page's undo list (decided 11 December). OSP-5 removes the display items one by one with no step, before the lock (a locked collection refuses removes). *Sure.*
11. **OH26's Untrack rule meets the display items.** "Leave an SR alone while its collection still holds items" is always true once the display items are in `srId`. OSP-5 counts loaded records. *Fairly sure.*
12. **Tracking off is not an edge case.** On a fresh page of the basic route the tracking extension is not registered: no prompt, no LOAD, no arrows (run). The design must not assume `trackedMeasurementsService`. *Sure.*
13. **A pane drawn from its images lists a point it does not draw until DP10** (the plan's section 3 limit). Between OSP-3 and L5, `getShown` and the jump agree but nothing is drawn there. *Sure.*
14. **3D SRs in usAnnotation already go to an ordinary tracked pane** (`modes/usAnnotation/src/index.ts:318-325`). What that pane does with an SR first display set was not run (no US 3D SR in the test data). *Unknown.*
15. **The KO display set is in Cornerstone's registry.** It holds the SR's referenced images, so scope can count it as a series of those images (rule 5). It goes with OSP-7. *Fairly sure; harmless.*
16. **PMAP has no test study.** Nothing of PMAP can be run; R83's PMAP list is checked by jest and by hand only, unless a PMAP study is added to the test data. *Sure.*
17. **The PMAP pane today drops the pane's tool group and sync groups.** An ordinary pane would keep them, so a PMAP opened in an MPR layout would stay in the `mpr` tool group and its sync groups. Not worse, but different. *Fairly sure.*
18. **Two items name the same open hook.** OSP-4 and OSP-8 extend OH27's hook; OH27 is L at W55 already. *Sure.*
19. **The reasons given for R50 do not hold.** The measurements map's risk 8 says the SR display path's `ANNOTATION_ADDED` brings OHIF its SRPoint and SRRectangleROI records. It does not: the display path adds only `DICOMSRDisplay` items, all `isPreview`, which the service skips (read and run: 0 records). R50's outcome, one add per item, costs nothing and can stay. *Sure.*

## 7. Questions for the owner

One point each; the recommended answer first.

1. **Text SRs.** An SR that is not a measurement report (for example a Basic Text SR or an X-ray dose report) is shown today as a text document in the SR viewport. An ordinary pane cannot show text. Keep the SR viewport for text SRs only? Recommended: yes. Example: `viewportModule.dicom-sr` stays and renders only `OHIFCornerstoneSRTextViewport`; a measurement SR goes to the ordinary pane.
2. **The SR display tool.** Keep OHIF's `DICOMSRDisplayTool`, which draws an SR's stored shapes dashed before Yes, and is the only way to see an SR whose measurements OHIF cannot load? Recommended: yes. Example: an SR from another vendor with an alert badge still shows its polylines in the pane.
3. **A loaded SR point.** Today a loaded point is a Probe: a circle with the pixel value (run). `SRPointTool`'s cross with the label is used only when an app renames the tool type in `onBeforeSRHydration`. Decision 4 keeps `SRPointTool`. Keep today's look for stock OHIF, a circle with its value? Recommended: yes. A no makes OHIF load every SR point as `SRPoint`, and `Scoord3dProbe`'s expected lines change.
4. **The index after a jump to a 3D point.** With points placed by scope, the jump lands on the nearest image of the pane drawn from its images, and the Probe shows "(151, 173, 0) 291" where 5.x shows "(151, 173, 5) 291" in a volume pane. Accept the new index and the new jump picture? Recommended: yes.
5. **A loaded Length of two 3D points.** Decision 7 says a drawn measurement shows only on its own plane. A Length saved as 3D points has no plane in the SR. The proposal shows it on every plane that contains its line, within half a slice of its point, as 5.x does: an axial left-right Length shows on that axial slice and on the coronal slice through it, and on no sagittal slice. Keep that? Recommended: yes, because the SR stores no plane. The same holds for a Length drawn on an MPR plane, saved and loaded again.
6. **Reopening a loaded SR.** Today the SR viewport then shows the dashed "as stored" copy, and the loaded measurements are not drawn in that pane (run). In an ordinary pane the reopened SR shows the loaded measurements, solid. Is that change fine? Recommended: yes.
7. **A PMAP from the data overlay menu.** Today it is added as a layer in `hsv` at 0.9 opacity, not with its `rainbow_2` look, window and opacity mapping. Give it its own look there too? Recommended: yes (OSP-9, no new name).
8. **Names.** This round proposes no new name in Cornerstone and none in OHIF. It removes OHIF names: `viewportModule.dicom-pmap`, the tool group id `SRToolGroup` with the customization key `toolGroupAdditions.SRToolGroup`, the exports `createReferencedImageDisplaySet` and `srProtocol`, and `viewportModule.dicom-sr` unless question 1 keeps it. Remove them? Recommended: yes.

## 8. What could be cut or deferred

- **OSP-6's 3D half.** Cost: the arrows of an SR pane do not move to a 3D point, as today.
- **OSP-9.** Cost: a PMAP added from the overlay menu keeps `hsv` at 0.9, as today.
- **The PMAP notice once per open.** Cost: none against 5.x; it is shown at every render today.
- **The `drawEllipse` fix** (not an item here). Cost: SR ellipses stay solid and green before Yes, as in 5.x.
- **Not cuttable:** OSP-2 (R7 would make the display path throw), OSP-3 (Q8: the three specs; and the proposal's `volumeId` hides points on the other series, an R83 loss), OSP-4 and OSP-5 (Q9), OSP-8 (Q9).

## 9. The runs of this round

All on the branch's dev server (`db5a0c3e53`, link `323a2a0f7`), headless Chromium, `sr-round/probe-sr.js <study> <route> <url-extra> <steps>`; summaries with `python3 -I sr-round/summarize.py <file>`.

| File | Study, route | What it showed |
|---|---|---|
| `run-3dsr-viewer.json`, `run-3dsr-yes.json` | 3D SR, `viewer` | SR viewport on t2_tse_sag in `SRToolGroup`, 2 display items with a point restriction and no vector, badge, arrows, prompt; no point on any image; after Yes, t2_tse_sag on image 18, 2 Probe records, nothing drawn, jump not viewable |
| `run-3dsr-novolume.json`, `run-3dsr-navigate.json` | 3D SR, `viewer` | with no `volumeId` and with the restriction, the pane drawn from its images is viewable with navigation and lands on images 13 and 11, the nearest; nothing drawn |
| `run-3dsr-mpr-same.json`, `run-3dsr-mpr-other.json` | 3D SR, `viewer` | after Yes, MPR of t2_tse_sag and of t2_tse_tra draw each point in all three orientations |
| `run-2dsr-no.json`, `run-2dsr-dump.json`, `run-2dsr-dismiss.json` | CT + 2D SR, `viewer` | dashed Length `4,4`, ellipse solid green, text quirks; an arrow click closes the prompt as No and the SR is not asked again |
| `run-2dsr-yes.json`, `run-2dsr-reopen.json` | CT + 2D SR, `viewer` | Yes: CT on image 57, Length solid, 2 records, tracked; reopen: dashed "as stored" copy, no badge |
| `run-2dsr-basic.json` | CT + 2D SR, `basic` | no prompt, no arrows, badge only; 4 display items for 2 measurements |
| `run-2dsr-url.json` | CT + 2D SR, `viewer` with `initialSeriesInstanceUID` | SR viewport at load with the prompt; 4 display items; the KO display set |
| `run-rect.json` | CT + rectangle SR, `viewer` | 8 dashed polylines on images 12 to 19, the green one on the first measurement |
