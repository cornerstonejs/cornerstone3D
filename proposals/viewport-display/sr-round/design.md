# SR and PMAP in an ordinary pane: the design

> **6.0 update** — Read the [current design](../design.md) and [implementation and verification plan](../verification.md) first. The original draft below is retained for its workflow analysis and test cases. Its public names, lock ownership rules, in-place preview storage and schedule have been superseded.

11 December 2026, repaired the same day after two readers (section 9; the version before is `design.before-repair.md`). Base: Cornerstone3D `feat/slice-first-step-1` at `ebf87e893`; OHIF `feat/cornerstone3d-6` at `db5a0c3e53`, whose dev server on port 3355 runs that checkout on the link `323a2a0f7`. It follows the owner's decisions of 11 December (Q7, Q8, both halves of Q9, the point's look, the measurement's plane, R83, the one undo list and the lock as a step) and the SEG round (agreed row 6050 of the proposal, the plan's OH25, OH27, OH28).

**Words.** "5.x" means OHIF master at `v3.14.0-beta.86` and at `6fe59945a0` (beta.101) on Cornerstone3D 5.x (`origin/main`, 5.29.5), as the map `maps/ohif-sr-pmap.md` read it. "The branch" means OHIF and Cornerstone3D as above. Each claim about 5.x or the branch says how it is known:

- **(read)**: read in the code, not run.
- **(run, map)**: run by the map round in a browser against the dev server, files `sr-round/run-*.json`.
- **(run, here)**: run in this round, `sr-round/probe-index.js`, output `sr-round/run-3dsr-index.json`.
- **(run, sched)**: the plan's schedule check `scratch/sched/sim6.py`, run in the repair over `sr-round/sched/packages-sr-c.txt`, output `sr-round/sched/run-c.txt`.

**Today** means 5.x and the branch alike. The SR viewport's measurement file, the arrows, the tracking machine and its context are the same files in both (read: a `diff` of the four files between `6fe59945a0` and `db5a0c3e53`). Where the two differ, the sentence names the one it means.

No PMAP study is in the test data, so nothing of PMAP was run.

**New names: none.** The ids this design uses exist already: a display set's `displaySetInstanceUID` and an SR instance's `SOPInstanceUID`. OHIF loses no public name either: `SRToolGroup`, its key `toolGroupAdditions.SRToolGroup` and the viewport module `dicom-pmap` stay, by R83 and Q7 (section 5), and so do `dicom-seg`, `dicom-rt` and `cornerstone.overlayViewportTools`, which OH27 meant to remove (section 8). What goes is code: the PMAP viewport component and most of the SR viewport's component.

## 1. In ten lines

1. **SR, before.** A double click on an SR swaps the pane for OHIF's SR viewport: a stack of the SR's first measured series, in a tool group of its own (`SRToolGroup`), with the SR's shapes dashed.
2. **SR, after.** The pane mounts the same series at the same image, still in `SRToolGroup`, so window/level stays on the left button (R83). The SR's shapes are a view-only collection of that pane, dashed by their collection style. The pane also shows, view-only, what the page lists, so a loaded SEG still shows there, as in 5.x.
3. The SR badge, the two arrows and the question "Do you want to continue tracking measurements for this study?" look and act as today. They never lived in the SR viewport.
4. Yes works as today: rows in the panel, the series tracked, the pane back on its series, and the measurements solid in every pane. No leaves the pane as it is. Opening the SR again after Yes shows the dashed shapes as the SR stores them, as today.
5. Untrack All, Save and a second report in simplified mode remove a loaded report's measurements, also a locked one, and the report can be loaded again, as in 5.x.
6. An SR that holds only text, such as a dose report, still shows as text.
7. 3D points from an SR show after Yes in every pane of their frame of reference, also in a pane drawn from its images. A click on the row moves the pane to the point. The three failing SR tests pass again.
8. **PMAP, before.** A double click swaps the pane for OHIF's PMAP viewport. It drops the pane's tool group and sync groups, and shows its notice at every render.
9. **PMAP, after.** The ordinary viewport shows the series with the map over it: `rainbow_2`, the same opacity mapping, window 50/100, "Loading Parametric Map..." until the map is ready, and the notice once. The pane leaves its sync groups while the map is first, and it is never the tracked viewport, both as today.
10. Cornerstone gets no new design and no new name, and takes one released 5.x fix that the branch lacks (EF3). OHIF does the rest in four packages and changes to OH22, OH26, OH27 and OH32. The build ends at W65 instead of W63 (run, sched).

## 2. The SR in an ordinary pane

### 2.1 Two collections for each SR

Today an SR puts two different sets of annotations into the store (read; run, map):

- the **display items** that the SR viewport draws dashed, one per measurement, with tool `DICOMSRDisplay`;
- the **loaded measurements** that Yes makes (Length, Probe, and so on), with new UIDs from the adapter.

5.x shows them in different places: the display items only in the SR viewport, the loaded measurements only in ordinary panes. Reopened after Yes, the SR viewport shows the dashed display items and not the loaded measurements (run, map: `run-2dsr-reopen.json`). Two collections keep exactly that, and Yes then needs no removal and no style change:

| Collection | Its id | What it holds | Made | Shown |
|---|---|---|---|---|
| **the stored copy** | the SOP Instance UID of the instance the display set shows, `srDisplaySet.instance.SOPInstanceUID` | one display item per measurement, drawn by OHIF's `DICOMSRDisplayTool` from what the SR stores | when the SR display set loads, by today's display path | only in a pane whose first display set is this SR, as `'view'` |
| **the read** | the SR display set's `displaySetInstanceUID` (as OH26 and §5.5 step 4 of the proposal have it) | the loaded measurements | at Yes | from Yes on, on the page list as `'edit'`; locked under `panelMeasurement.disableEditing`. An SR pane names it `'view'`, but `SRToolGroup` has none of its tools, so it is not drawn there, as in 5.x |

The stored copy is named by the instance, not by the display set. A report saved into the same series makes the display set show the newest instance and sets `isLoaded = false`, so the next open loads it (`addInstances`, read). Its stored copy is then a new collection, and the old shapes show nowhere. 5.x gets the same result from a per-pane list of tracking ids (`dicomSRModule`, read). The id is read from `instance`, because `addInstances` moves `instance` and leaves the display set's own `SOPInstanceUID` field as it was (read).

### 2.2 The open, step by step

1. **The grid keeps `[SR]` as the pane's display sets**, as today, for a double click, a drop, the URL, a Save and the simplified-mode path (read). Every mode keeps its SR routes as they are: the SR extension's `dicom-sr` viewport module, except that usAnnotation sends a 3D SR to its tracked pane (read; the same in 5.x). A text SR shares the `dicom-sr` handler with measurement SRs, and only that module tells the two kinds apart.
2. **`OHIFCornerstoneSRViewport` still tells a text SR from a measurement SR** (`isImagingMeasurementReport`). A text SR keeps its text view, unchanged against 5.x.
3. **A measurement SR mounts the series as today.** The measurement branch, `OHIFCornerstoneSRMeasurementViewport.tsx`, is cut from 280 lines to the open. It loads the SR once, waits for the display set of measurement 0, and renders the ordinary viewport with today's options:

   ```tsx
   <OHIFCornerstoneViewport
     {...props}
     displaySets={[referencedDisplaySet]}
     viewportOptions={{ ...viewportOptions, toolGroupId: 'SRToolGroup', viewportType: 'stack', positionIds: null }}
   />
   ```

   The mount is today's (read): a stack of measurement 0's series, in `SRToolGroup`, with the pane's sync groups. As today, the branch stores measurement 0's view reference as the pane's position (`setPositionPresentation`), and when the element is enabled it sets the green mark of measurement 0 (`setTrackingUniqueIdentifiersForElement(element, ids, 0)`). What goes is the KO display set call, the second load effect, the dead `DISPLAY_SETS_REMOVED` clean-up and the dead `isJumpToMeasurementDisabled` (section 5).
4. **The display path adds the stored copy** (`_load`, then `addSRAnnotation`), with one add per measurement (R50 stays) and no undo step, as today:

   ```ts
   annotation.config.style.setCollectionStyles(storedId, { lineDash: '4,4' });
   annotation.state.addAnnotation(displayItem, { collectionId: storedId });
   ```

   `storedId` is `srDisplaySet.instance.SOPInstanceUID`. The style call runs once for each SR instance. A display item's UID becomes `${storedId}.${TrackingUniqueIdentifier}`, not the bare tracking id. Two reports that follow the same finding share its tracking id, which is what TID 1500 intends. In 5.x both copies are kept under one UID (read). In 6.0 one store holds each UID once, and a second add of a UID throws (R7). No reader looks a display item up by its tracking id (read: grep of OHIF).

   An item whose UID is stored already is not added again, and only the add is skipped: inside `addSRAnnotation`, after `measurement.viewReference` is set. `_checkIfCanAddMeasurementsToDisplaySet` still fills every field of the measurement: `loaded`, `imageId`, `displaySetInstanceUID`, `ReferencedSOPInstanceUID` and `frameNumber`. This matters when a report is opened again after the reset of section 2.6: `_load` parses the same instance into new measurement objects, which find their items stored and still get their image, so the pane finds measurement 0's series, the arrows step to images, and Yes builds its image map from `measurement.imageId`, as in 5.x (read). Skipping the whole measurement would leave those fields unset (OH34).
5. **OH25's pane-map module writes the pane's record:**

   ```ts
   const page = display.store.getState().defaults.collections;
   const pageAsView = Object.fromEntries(Object.keys(page).map(id => [id, 'view']));
   display.setViewport(viewportId, { collections: { ...pageAsView, [storedId]: 'view' } });
   ```

   This adds one rule to the four rules of §5.5 step 7: "a pane whose first display set is a measurement SR names that SR's stored copy and every collection the page lists, all as `'view'`". As for a SEG, the module writes at mount and again when the page list changes, and reads the grid's display sets. `scope` and `representation` follow the page. The page's list names no `'*'`, so the stored copies of other SRs stay hidden.

   The pane then draws what 5.x draws there (read):
   - the SR's stored copy, dashed;
   - a SEG the user said Yes to, and a Labelmap the user drew on that series. 5.x adds both to the SR pane: the restore scan of `getViewportPresentations` takes every hydrated segmentation that `isDisplaySetOverlayable` allows over the mounted series, a SEG always over the series it references, and the protocol's `hydrateseg` sync group, which the SR pane keeps, copies new ones (read). 6.0 also draws an RTSTRUCT's Contour there; 5.x adds it but draws nothing, because `SRToolGroup` has no contour tool (read). The segmentation panel lists them while the pane is active, as in 5.x (SR is not one of the panel's excluded modalities, `useViewportSegmentations.ts:9`, read), and the arrows step their segments, as in 5.x (`NavigationComponent.tsx:37`, read);
   - none of the user's measurements and none of the loaded ones. They are named `'view'`, but `SRToolGroup` has none of their tools, so `explain` answers `reason: 'tool'`, as 5.x draws none of them there (read; run, map for the loaded ones: `run-2dsr-reopen.json`).

   5.x's Add Segmentation in the SR pane makes no labelmap: `createSegmentationForViewport` takes the grid's first display set, the SR, which has no `imageIds`, so `createAndCacheDerivedImages` throws (read, not run; `createSegmentationForViewport.ts:51`). So Create New Segmentation off in that pane (OH28) loses nothing against 5.x.

**How the shapes get the dashed look.** `DICOMSRDisplayTool` reads `getStyle`, whose order is annotation, collection, viewport, tool group, default (AN7). Two of its habits go:

- it no longer spreads the tool group style after `getStyle` (`DSD:94-110`), which would beat the collection;
- it no longer filters by the pane list of `dicomSRModule` (`DSD:62-71`), because `display` already gives the pane only this SR's stored copy. The list stays only for the green mark.

`SRToolGroup`'s own dashed style (`setToolGroupToolStyles('SRToolGroup', …)`, `sr/init.ts:47-64`) goes: the collection style carries the dash, as decision 8 allows. What is dashed stays as in 5.x (read; run, map): lines and polylines `4,4`; an ellipse or a circle solid, green, width 2, because `drawEllipse` ignores its options in 5.x as well; a point drawn as an arrow with no dash; measurement 0 green.

**How the shapes are kept from being edited.**

- `SRToolGroup` has no drawing tool, as in 5.x, so the toolbar turns the drawing tools off while the SR pane is active (read: `evaluate.cornerstoneTool` disables a button whose tool the pane's tool group lacks, and `setToolActive` leaves such a group alone; the same in 5.x and on the branch). The record names no `'edit'` either.
- `DICOMSRDisplayTool` offers no hit and no handle (`DSD:42-43`), as in 5.x (read).
- The display items have no OHIF record (`isPreview`), so no row, menu or delete of the panel reaches them (run, map: 0 records).
- No other pane and not the page list names the stored copy.

No lock is set. Nothing would use it.

6. **The open first does what Esc does for the pane,** as the SEG open does (agreed row 6050): the unsaved preview is dropped and a drawing in progress is cancelled, with no step. The SR open changes the pane's component, because the `dicom-sr` module stays as the switch for text SRs, so the old element is released before any SR code runs; by the proposal's rule for a viewport that leaves the page, its preview would be settled as a step and its drawing ended. So `OHIFCornerstoneViewport`, in its clean-up and before it releases the element, does Esc for its pane when the pane's new first display set is an SR, a SEG, an RTSTRUCT or a PMAP (OH36). Until OH29 that is today's two halves of OHIF's Esc: the preview's reject (`rejectPreview`, which reaches every tool group) and `cancelActiveManipulations` with the pane's own element, since today's `cancelMeasurement` takes the active pane's and a drop need not land on the active pane (read: `commandsModule.ts:329-334, 2113-2153`, `ViewportGrid.tsx:152-169`). From OH29 it is OHIF's Esc with the pane's viewport id. The same clean-up serves an open that changes the component in longitudinal and usAnnotation, whose image pane is the tracked viewport (section 4, OH27). Where the pane keeps its component, the open step runs Esc itself (OH27, OH37).
7. **A point with no image can be drawn.** `DICOMSRDisplayTool.renderPoint` calls `worldToImageCoords(null, …)` for a 3D point, which throws (`DSD:252`, `worldToImageCoords.ts:21-23`, read). The annotation renderer calls each tool with no catch, so the pane's SVG layer stops at that tool (`AnnotationRenderingEngine.ts:198-218`, read). The SR pane is a stack, so today it never reaches it; from DP10 (L5's first move), the position check passes a 3D point on the nearest image of that stack. When the item names no image, the arrow's tail is drawn a fixed distance away on the canvas. This is OH34's, so it reaches OHIF long before DP10.

**Tool groups.** `SRToolGroup` stays in basic, basic-test-mode and usAnnotation (longitudinal takes basic's), with `DICOMSRDisplay` enabled, unchanged against 5.x. It keeps window/level on the left button in the SR pane whatever tool the other panes use, as 5.x does (read: `setToolActive` returns for a tool group that lacks the tool). In usAnnotation it is the only left-button window there: that mode's `default` puts `UltrasoundAnnotation` on the left button and keeps `WindowLevel` passive (read, the same in 5.x and on the branch). `SRPointTool` stays registered (decision 4).

### 2.3 Where the arrows, the badge and the question live

They stay where they are, because they never lived in the SR viewport (read):

| Part | Where it is | What it reads |
|---|---|---|
| The two arrows | `NavigationComponent`, a corner of every pane (`cs/getToolbarModule.tsx:120-170`). For an SR it steps one measurement at a time, with wrap-around, by `setViewReference({ referencedImageId })` (`NavigationComponent.tsx:46-65`). When the pane shows a segmentation, it steps that segmentation's segments instead (`NavigationComponent.tsx:37`). | the grid's display sets of the pane, and the pane's segmentations |
| The SR badge | `ModalityLoadBadge`, a corner of every pane | the grid's display sets of the pane |
| The question | the tracking context, which watches the active pane (`TMC:305-374`) | the active pane's first display set in the grid |

All three read the grid, where the SR stays first until Yes. None of them changes, against 5.x. On a fresh page of the basic route, the tracking extension is not registered. There the pane shows the badge with no question, no LOAD and no arrows, and the SR cannot be loaded (run, map), as in 5.x (read). That stays.

### 2.4 The answers, as in the SEG round

The page lists the reads it shows. A pane opens a read as `'view'`. Yes changes what the page lists.

| The user | What OHIF does | Against 5.x |
|---|---|---|
| says Yes | The loader unlocks its read if it is locked (2.6), then adds each measurement to it with no undo step: `addRawMeasurement(source, type, { annotation, collectionId: srId }, …)` (OH9, OH26; question 4 asks about the step). It puts the read on the page list with OH20's helper, `display.setDefaults({ collections: { ...page, [srId]: 'edit' } })`. Under `panelMeasurement.disableEditing` it locks the read once, after both loops, `collections.setLocked(srId, true)`, with no `recordHistory`. Then, as today, OHIF puts the series back into the pane (`hydrateSecondaryDisplaySet` at `cmd:428-449`, or the machine's `jumpToSameImageInActiveViewport`), and the pane follows the page. | same rows, tracking and picture. The stored copy stays in the store, shown nowhere, as 5.x keeps its display items (run, map). Ctrl+Z right after Yes differs: question 4. |
| says No | nothing in `display`. The machine adds the SR's series to its ignore list, as today. | same |
| presses Enter, or clicks outside | Yes, or No | same |
| works in `'simplified'` or `'none'` mode, or with `disableConfirmationPrompts` | the SR loads with no dialog | same |
| opens the SR again after Yes | the pane names the stored copy and the page's list `'view'`: dashed shapes, arrows, no badge, no question. The read is named but not drawn, because `SRToolGroup` has none of its tools. | same (run, map: `run-2dsr-reopen.json`) |

### 2.5 Tracking

Unchanged against 5.x. The machine tracks the study and the series that the loader returns, and marks the report clean. A pane of an untracked series keeps the dashed viewport style of the tracked viewport (`TrackedCornerstoneViewport.tsx:95-122`). The collection style of the stored copy sits above the viewport style (AN7), so the stored copy is dashed in any pane. For a 3D point, the returned series comes from the one chooser of section 3. A PMAP pane is never a tracked viewport (section 4).

### 2.6 A second SR, the end of a reading, a layout change, a removal

- **A second SR on the same pane.** The grid's display sets become `[SR2]`. The pane names SR2's stored copy instead, and SR1's stored copy shows nowhere. The question follows the machine's rules, as today: in standard mode, while a series is tracked, there is no question and the badge shows the "locked" icon.
- **Two SRs on two panes.** Each pane names its own stored copy, so the two can be compared, as today.
- **The end of a reading.** In 5.x every tracking action that removes measurements removes a loaded report's measurements too, locked or not, because `removeAnnotation` asks no lock (read, `annotationState.ts:214` at `origin/main`). In 6.0 the measurement service asks the lock (§5.5 step 8), so a report locked under `panelMeasurement.disableEditing` would stay through every one of them (read):
  - Save, with the report saved into its own series (the dialog preselects it, `findPredecessorImageId`), then Yes on the saved report: the read keeps its id and its lock, every add is refused, and the user sees the old measurements without the Length just saved.
  - simplified mode, a second report opened: the first report's measurements stay beside the second's, and the next Save writes both into one report.
  - Untrack All ("delete all measurements?") leaves them and their rows.

  So OH26 does three things, all in OHIF:
  1. **OHIF's lock of a read stops the user, not OHIF's own tracking.** Before each removal that OHIF's tracking or OHIF's clear makes (the clears of Untrack All, of Save, before a load in simplified mode and after the unsaved-measurements prompt; the discard of a series no longer tracked; the removals of Untrack Series; the user's clear; §5.5 step 8 lists them), OHIF unlocks each read it locked, with no step: `collections.setLocked(srId, false)`. The removal records no undo step for that read's measurements, and OHIF locks the read again, with no step, if it still holds items (Untrack Series of one of two series). So the removal takes what 5.x takes, and what stays stays locked, as in 5.x. No step is recorded for the read because a step under a lock set with no step stops Ctrl+Z (decided 11 December): once the report is loaded again and locked, a step that puts back its old measurements would hold the page's undo there for good. Section 6 names what this costs.
  2. **The reset of the SR's flags stays as in 5.x** (`clearDisplaySetHydratedState`, every loaded SR but the one named). The proposal's "leave an SR alone while its read holds items" goes. Untrack All runs the reset before its clear, and Untrack Series before its removals (read: `UNTRACK_ALL`'s action order, `measurementTrackingMachine.js:132-141`, and `PanelStudyBrowserTracking.tsx:49-56`, which sends `UNTRACK_SERIES` before it removes; the same in 5.x). So the rule saw items that were about to go, and the report could never be loaded again, where 5.x loads it again and shows its badge again (read).
  3. **The loader unlocks its read before it adds,** and locks it after both loops, both with no step, so a report can always be loaded again, as in 5.x. A read that still holds items, after Untrack Series of one of two series, gets them a second time, under new UIDs, as 5.x does (read: the adapter makes a new UID for each loaded measurement, `MeasurementReport.ts:358, 394` at `origin/main`).

  A measurement the user locked from its row is question 3.
- **A layout change.** The record's `collections` is not saved (the SEG round's rule). A pane that mounts with the SR first gets its map again from the grid, and the open puts it back on measurement 0, as today. The layout selector still tests protocols against measurement 0's display set (read), so MPR from an SR pane shows the series without the SR, as today.
- **Removal.**
  - Taking the SR out of the pane: the pane follows the page.
  - Untrack or a clear: these reach the read through the measurement service, as step 8 and OH26 have it, with OH26's unlock first (above). The user's delete of one row is refused while the read is locked, as `disableEditing` intends. None of them reaches the stored copy, as in 5.x.
  - Mode exit: `collections.removeAll()` (§5.5 step 8) removes both collections. The display set service also drops its display sets at mode exit (read: `DisplaySetService.onModeExit`), so the next mode makes new ones, and its display path adds the stored copy again.
  - The `DISPLAY_SETS_REMOVED` clean-up of the SR viewport never fires today (read). It goes with the old mount.
- **Two loads at once, or a load after Untrack.** Today these add each display item twice (run, map: 4 items for 2 measurements). From L3 on, R7 turns that into a throw, and the SR would show nothing. OH34 makes `_load` keep one promise per display set while it runs, makes its `DISPLAY_SETS_ADDED` subscription once per display set, and skips only the add of an item whose UID is stored (2.2, step 4). It must reach OHIF before L3.

## 3. 3D points and other measurements with no image

### 3.1 What OHIF stores (decision 5)

The loader stops writing a series into a point. For a loaded measurement that names no image, `getReferenceData3D` writes:

| Field | Value | Who reads it |
|---|---|---|
| `FrameOfReferenceUID` | the SR's | Cornerstone: the frame check and scope |
| `planeRestriction` | `updatePlaneRestriction(points, metadata)` over all its points: one point pins no direction, two pin one, three or more pin the plane | Cornerstone: the plane and depth test, the viewable check |
| `cameraFocalPoint` | the centre of up to three points, as today | Cornerstone: navigation |
| `displaySetInstanceUID` | the display set that the SR's display path recorded for that frame of reference, else `chooseDisplaySet`'s pick | OHIF only: its record. Cornerstone never reads this key (read: grep of core, tools and metadata). |

It writes no `volumeId`, no `displaySetId`, no `viewPlaneNormal` and no `viewUp`. Today it writes `volumeId` = `<scheme>:<display set UID>` (`HSR:398`; run, map), and 5.x writes the bare display set UID (read).

The stored copy's display item of a 3D measurement takes the same restriction from all its points. Today it takes the first point with no direction, whatever its shape (`addSRAnnotation.ts:84-90`, read). With that, a 3D polyline would show in every plane through its first point.

### 3.2 What scope then shows

The point has no series, so it shows in every pane of its frame of reference whose collections show its read (proposal §2.5, rule 2, and its table row "a measurement given as 3D points only"). The position check decides the slice:

- a point shows on the slice through it, in any orientation;
- two points show on every plane that contains their line;
- three or more points show on their plane.

In a pane drawn from its volume this works on the link from L2 (DP7, DP13). In a pane drawn from its images it needs DP10 (L5, first move). Before DP10, `getShown` lists a point that such a pane does not draw: the limit of the plan's section 3.

5.x draws such a point in every volume pane of its frame of reference, in any orientation, on the slice through it (read: `filterAnnotationsWithinSlice` and `isPlaneViewable` at `origin/main`; lane O16 recorded it on master). It never draws it on a stack (read). The branch draws it in MPR of the loaded series and of another series of the frame of reference (run, map: t2_tse_sag and t2_tse_tra), and never in a pane drawn from its images (run, map). So 6.0 shows the point everywhere 5.x does, and also in panes drawn from images.

### 3.3 What replaces `chooseDisplaySet` and `chooseCameraView`

- **`chooseCameraView`** keeps only what it computes: the focal point. It never used its display set (read: its first argument is `_ds`). The null `viewPlaneNormal` and `viewUp` are no longer written.
- **`chooseDisplaySet`** stays as the fallback of the one chooser that exists today, `getReferencedDisplaySet` (`HSR:343-369`). Its answer now feeds OHIF only:
  - the loader's returned series, so tracking follows them;
  - OHIF's key `displaySetInstanceUID` on the point.

  `getSOPInstanceAttributes` reads that key when the point names no image and no `volumeId`, before its last fallback. That fallback is the first display set in cache order (`getSOPInstanceAttributes.js:22-24`, read), which need not be the pane's series. With the key, the record's series is the chooser's answer. The panel, tracking and the arrows after Yes, which step only the records of the pane's series (`useMeasurementTracking.ts:25-39`, read), then agree with the loader.
- **The one remaining choice of a series** is the jump's fallback, `findUpdateableViewportConfiguration` (`CVS:744-788`). It runs only when no pane can be moved to the point. It mounts the record's display set in a pane, as today. Its code is unchanged against the branch; only its input comes from OHIF's key instead of a `volumeId`.

### 3.4 How the three failing tests pass

The study is `…7310.5101.8604…7922`: MR with a 3D SR of two points.

- **The jump.** A click on the row runs `findNavigationCompatibleViewportId`. With the frame of reference, the focal point and the restriction, and no `volumeId`, the active pane drawn from its images is viewable with navigation and lands on the nearest image (run, map: images 13 and 11, 1.7 mm away). With today's `volumeId` it is not viewable, and the pane does not move (run, map; OHIF log M107). So FX28 (ticket #110) is not needed.
- **The drawing.** DP10's position check draws the Probe on that image. The Probe computes its statistics at render, and those fill its text and the row's value line.
- **The value needs one 5.x fix (EF3).** I asked the branch's Probe tool for its statistics in the pane drawn from images, at the image nearest each point (run, here). Results:
  - The first point at image 13 gives index `[151, 173, 13]`; the second at image 11 gives `[166, 197, 11]`.
  - Both give no value. `_calculateCachedStats` overwrites the third index with the image's place in the stack, then reads the voxel with it, from data that holds one image (read).
  - With no value, `defaultGetTextLines` returns nothing, so the circle would be drawn with no text and the row would have no value line (read).
  - The map's question 4 expected `(151, 173, 0)`. That was a read; the run gives 13.

  The bug affects every Probe on a stack image other than the first, not only SR points. 5.x fixed it in `ad00cdf38` (#2968, "read ProbeTool value on stack images other than the first", with a karma test). That fix is in released 5.x from 5.29.2, after the branch's base `eee712024` (read: `git log`). So today the branch is worse than released 5.x here. OHIF's `Probe.spec.ts` does not notice, because it probes image 0. EF3 ports the fix.
- **`Scoord3dProbe`, test 1.** With OH35, DP10 and EF3 it passes with one changed number and one new picture:
  - The index becomes `[151, 173, 13]` where the spec expects master's `[151, 173, 5]`. A pane drawn from images reports the image's place in the stack, as every Probe on a stack does in 5.x (read). The two numbers fit one voxel if 5.x's volume counts the 19 images the other way (18 − 13 = 5); that was not run on 5.x.
  - The value is the voxel's, read with the image's own index, as in 5.x. The spec expects 291. Not run: it needs EF3.
  - The new expected index and the new jump picture go to the owner's list of changed pictures (S6), with the reason.
- **`SRHydrationArrowNavigation`, both tests.** After Yes, the pane shows t2_tse_sag, which is the records' series by the chooser. The arrows step the two Probe records, and each jump lands as above. DP10 draws the circle, and with EF3 its text. No spec changes.
- **`Scoord3dProbe`, test 2** passes today and stays green. After Yes the pane opens on image 18 (run, map), where no point lies, so its picture still shows none, as master's does.

The 6.0-only jest test "a loaded SCOORD3D point names the display set's volume" flips to "names no volume, keeps its frame of reference, focal point, restriction and OHIF's key".

### 3.5 A loaded Length of two 3D points (decision 7)

A measurement is a 2D thing (decision 7). A measurement that names an image takes the plane of its image (OH5, §5.5 step 14). So a Length drawn on an image of an axial series is saved with that image, and loaded it stays on that image's plane: it is not the case here. A Length drawn on a reformatted view names no image (proposal §2.11), so the report stores it as two 3D points (read: the 5.x adapters store a measurement with no image as SCOORD3D, `LabelData.ts:140` at `origin/main`), and the SR stores no plane. The design lets it follow its points, as the proposal's §2.11 does: it shows on every plane that contains its line, through its first point. A left-right Length drawn on the axial MPR view of the sagittal t2_tse_sag, saved, then loaded, shows on that axial slice and on the coronal slice through it. It never shows on a sagittal slice, where it would be a dot. 5.x does the same in volume panes: its filter tests each direction of the restriction against the pane's normal (read: `filterAnnotationsWithinSlice.ts:41-66` at `origin/main`). Whether that is the wanted rule is question 1.

### 3.6 Other measurements with no image

- **A 3D polyline, ellipse or polygon** follows its points, as above. An oblique one shows only in a pane whose plane contains it; a jump to it turns a pane to that plane (`WITH_ORIENTATION`), as today (read).
- **Measurements on images with no frame of reference** (X-ray, ultrasound) name an image. AN8 places them by their image. The branch draws neither the stored copy nor the loaded ones today; 5.x draws both (read). This round adds nothing.
- **A 3D measurement whose frame of reference no display set has** gets no record: `getSOPInstanceAttributes` throws, today and in 5.x (read). Unchanged against 5.x.

## 4. The PMAP in an ordinary pane

Display is not involved (decision 2). OHIF writes no record, no collection and no style. Cornerstone does not change.

1. **The route.** Each mode's PMAP entry names `cornerstone.viewport` instead of `dicom-pmap`: basic (so longitudinal too), basic-test-mode (a dead entry: that mode has no PMAP handler) and usAnnotation, as OH27 does for the SEG and RTSTRUCT entries. The PMAP handler does not join the image pane's handlers. In longitudinal and usAnnotation the image pane is the tracked viewport (longitudinal copies basic's first entry into it, `longitudinal/src/index.ts:38-46`, read). That viewport decides tracking from its first display set, so over a PMAP, whose own series is never tracked, it would draw every measurement dashed and send `SET_DIRTY` and `TRACK_SERIES` for drawings made there (read: `TrackedCornerstoneViewport.tsx:26-41, 94-122, 150-160`). 5.x's PMAP viewport wraps the plain viewport (read), so its pane does neither, and the ordinary viewport keeps that.
2. **The module stays.** `@ohif/extension-cornerstone-dicom-pmap.viewportModule.dicom-pmap` stays registered, with the ordinary viewport as its component. The viewer layout resolves every entry of a mode and throws for a module it does not know (read: `ViewerLayout/index.tsx:90-99, 149`), so with the module gone a site's own mode that lists it, for example one built from basic's exported `dicomPmap`, would open no study at all. That keeps a public name by Q7 ("only what is sure to lose nothing"); the plan's "no aliases" gives way to R83 here. Only `OHIFCornerstonePMAPViewport.tsx` goes.
3. **The open.** OH27's open step in `OHIFCornerstoneViewport` gets a PMAP case. It first does what Esc does for the pane, as the SEG case does (2.2, step 6). Then a pane whose first display set is a PMAP mounts the referenced series and the map:

   ```tsx
   displaySets={[referencedDisplaySet, pmapDisplaySet]}
   viewportOptions={{ ...viewportOptions, viewportType: 'volume' }}
   displaySetOptions={[{}, pmapDisplaySetOptions]}
   ```

   `pmapDisplaySetOptions` is today's object, moved from `PMV:47-64`:
   - `colormap: { name: 'rainbow_2', opacityMapping: [0→0, 0.25→0.25, 0.5→0.5, 0.75→0.75, 0.9→0.99] }`;
   - `voi: { windowCenter: 50, windowWidth: 100 }`.

   The case is keyed by `Modality === 'PMAP'`, as `CornerstoneCacheService` already keys it (read). The pane keeps its orientation, its ids and its tool group. It leaves its sync groups while the PMAP is first and joins them again after, as OH27's SEG case does, and as 5.x's PMAP viewport passes no `syncGroups` (read). 5.x's PMAP viewport passes no `toolGroupId` either, so its pane lands in `default` (read: `Viewport.ts:262-270` at `6fe59945a0`); 6.0 keeps the pane's own, which differs only in MPR (section 6).
4. **The loading indicator.** "Loading Parametric Map..." stays until `SEGMENTATION_LOADING_COMPLETE` names this PMAP (`evt.pmapDisplaySet`). The open step's loading bar of a SEG listens to the same service.
5. **The notice.** "Parametric Map: The values are multiplied by 100 in the viewport for better visibility" shows once each time a pane opens a PMAP. Today it shows at every render of the component (`PMV:66-70`, read).
6. **No referenced series.** The step runs `missingReferenceDisplaySetHandler`, as for a SEG. Today `getReferenceDisplaySet()` throws (`PSOP:88-108`, read).

**What it shares with the SEG step:**

- a derived display set first in the pane;
- Esc first;
- the mount of `[its referenced series, it]`;
- the loading bar from `SEGMENTATION_LOADING_COMPLETE`;
- the missing-series handler;
- leaving the sync groups while it is first.

**What it does not share:** a collection, a map, a question and a Yes.

In basic the PMAP pane keeps its component, as the SEG pane does. In longitudinal and usAnnotation the open changes the component (the tracked viewport gives way to the ordinary one), as 5.x's does, and the clean-up of 2.2, step 6 does the Esc.

The data overlay menu still adds a PMAP as a layer in `hsv` at opacity 0.9 (read), as in 5.x. This round does not change it.

## 5. What goes

| Kind | Goes | Stays |
|---|---|---|
| Files | `pm/viewports/OHIFCornerstonePMAPViewport.tsx` (140 lines); from `OHIFCornerstoneSRMeasurementViewport.tsx`: the KO display set call, the second load effect, the dead `DISPLAY_SETS_REMOVED` clean-up and the dead `isJumpToMeasurementDisabled` (about 150 of 280 lines) | the open of section 2.2 in the same file; the text view (`OHIFCornerstoneSRTextViewport`, `OHIFCornerstoneSRContainer`) |
| Tools | none | `DICOMSRDisplayTool` (R83: it alone draws an SR that OHIF cannot load, with the alert badge, and the stored values); `SRPointTool` (decision 4); the SR tool instances in `sr/init.ts` |
| Tool groups | only `SRToolGroup`'s dashed tool-group style (`sr/init.ts:47-64`); the collection style carries the dash | `SRToolGroup` in the three modes, its key `toolGroupAdditions.SRToolGroup`, and its place in the toolbar's `toolGroupIds` (R83) |
| Viewport modules | none | `…cornerstone-dicom-sr.viewportModule.dicom-sr`: where a text SR is told from a measurement SR, which share one SOP class handler (read); `…cornerstone-dicom-pmap.viewportModule.dicom-pmap`, now with the ordinary viewport as its component (Q7) |
| Commands | none | `hydrateStructuredReport`, `hydrateSecondaryDisplaySet` |
| Exports | none | `createReferencedImageDisplaySet` and `srProtocol`, now unused, as Q7 keeps unused public calls |
| Mode lists | the `dicom-pmap` namespace of the PMAP entry in basic (so longitudinal too), basic-test-mode and usAnnotation, which now names `cornerstone.viewport` | the SR entries of every mode; usAnnotation's route of a 3D SR to its tracked pane (read: the same in 5.x; not run); basic-dev, segmentation, tmtv and preclinical-4d, which have no SR or PMAP route |
| Docs | OHIF's migration page (`cornerstone3d-6.md`, lines 135, 411, 494) and the customization page | |

The decisions file says that OHIF's `dicom-sr` viewport, its `SRToolGroup` and its SR display tools go (Q9, first half, "What it means"). Three parts of that stay, by R83 ("a cut that makes 6.0 worse than released 5.x comes back, with no question"):

- **`DICOMSRDisplayTool`.** It alone draws the shapes of an SR that OHIF cannot load, and the values the SR stores.
- **The `dicom-sr` module, as a switch.** It is where a text SR is told from a measurement SR.
- **`SRToolGroup`, without its dashed style.** In 5.x the SR pane keeps window/level on the left button whatever tool the other panes use, and the toolbar turns the drawing tools off while it is active (read). In usAnnotation, without it, a left drag in the SR pane would do nothing at all (2.2). The SEG pane keeps its own tool group for the same reason (OH27, section 8).

What made it a special viewport goes: its own draw filter, its tool-group dash and its KO display set. The SR's shapes are a view-only collection of the pane.

## 6. Nothing is lost

| What a user gets in 5.x | How the design keeps it | The test that proves it |
|---|---|---|
| A double click, a drop, a URL or a Save puts the SR's shapes on their series | the grid keeps `[SR]`; the SR module mounts measurement 0's series (2.2) | `SRHydration`, `ScoordRectangle`, `Scoord3dProbe`; new `SROpenInOrdinaryPane` (MPR layout) |
| The shapes before Yes: lines and polylines dashed `4,4`, measurement 0 green, the SR's own text | the stored copy, `setCollectionStyles(storedId, { lineDash: '4,4' })`, `DICOMSRDisplayTool` in `SRToolGroup`, the green mark kept (2.2) | `ScoordRectangle` test 1 (its `4,4` polyline); OH34's pins (collection style not beaten by a tool group style) |
| Ellipses and circles solid green, points as undashed arrows | the tool's code, unchanged against 5.x (read) | OH34's pin of the SVG of `run-2dsr-dump.json` |
| An SR that OHIF cannot load still draws its shapes, with the alert badge | the display path does not depend on loadability; the tool stays | jest of the display path with an unmapped tool type |
| The badge, its three icons and tooltips | the grid keeps the SR first (2.3) | `SRHydration` (badge before Yes, none after); jest of `ModalityLoadBadge` |
| The arrows step the measurements with wrap-around (2D: image 57 to 58; 3D: no move), or the segments of a segmentation the pane shows | code unchanged against 5.x; reads the grid (2.3) | OH34's arrow pins; `SROpenInOrdinaryPane` |
| The question, Enter for Yes, outside for No, no second question after No, none while tracking in standard mode, none in simplified or none mode or with `disableConfirmationPrompts` | the tracking context and machine, unchanged against 5.x (2.3, 2.4) | `promptHydrationDialog.test.ts` (6 SR tests); OH34's pins |
| Yes loads, tracks, and the pane shows the series at the last measurement's image | today's Yes, plus the read and the page list (2.4) | `SRHydration`, `ScoordRectangle` test 2, `SRHydrationThenReload` |
| In the SR pane nothing can be drawn or changed; window/level on the left button whatever tool is picked elsewhere, also in usAnnotation; pan, zoom and scroll work; the drawing buttons are off while it is active | `SRToolGroup` kept (2.2, section 5); no pen in the record; the tool's null hit test | OH34's green pin of the left button; OH36's jest; usAnnotation by hand |
| A loaded SEG and the user's own Labelmaps show under the SR's shapes in the SR pane, and the segmentation panel lists them there | the SR rule names the page's list `'view'` (2.2) | OH36's pin |
| Reopened after Yes: the dashed copy, arrows, no badge, no question; the loaded measurements not drawn there | the two collections; `SRToolGroup` has none of the read's tools (2.1, 2.4) | new pin in OH36 from `run-2dsr-reopen.json`; `SRHydrationThenReload` (the count stays) |
| A report opened again after a clear shows its series and loads with its images | only the add of a stored item is skipped (2.2, step 4) | OH34's pin |
| Untrack All, Save and a second report in simplified mode remove a loaded report's measurements, locked or not; the report loads again, and its badge shows again | OH26's unlock, the reset as in 5.x, the loader's unlock (2.6) | OH26's pins |
| A click on a shape does nothing | the tool's null hit test; no record | OH34's pin |
| A row click goes to the measurement, also when only SR panes are open | the SR pane names the read `'view'`, so the jump's fallback takes it (the second difference below) | a jump pin in OH36 with a 1x1 SR pane |
| Several series: the pane shows measurement 0's series, and the arrows stay on it | the same open | jest of the open |
| Measurements on display sets that arrive later | the `DISPLAY_SETS_ADDED` subscription, made once (OH34) | `getSopClassHandlerModule.test.ts` |
| 3D points after Yes in every volume pane of the frame of reference, and the jump to them | scope with no series; the jump without a `volumeId` (section 3) | `Scoord3dProbe` ×2, `SRHydrationArrowNavigation` ×2; new `SR3DPointAcrossSeries` (MPR of t2_tse_sag, then of t2_tse_tra) |
| A loaded point shows the Probe's index and value | scope, DP10 and EF3; the index is the pane's own count (3.4) | `Scoord3dProbe` with `[151, 173, 13]` and 291 |
| A Probe on any image of a stack shows its index and value (released 5.x from 5.29.2; the branch shows no text on images other than the first, run here) | EF3, the port of `ad00cdf38` (3.4) | the port's karma test `ProbeTool_test.js`; `Scoord3dProbe`; `SRHydrationArrowNavigation` (the text is visible) |
| A loaded Length of two 3D points shows on every plane that contains its line | follows its points (3.5) | jest of the position check with a two-point restriction; question 1 |
| X-ray and ultrasound SR measurements drawn | AN8 (lost on the branch today, read) | AN8's tests for both OHIF adds |
| A text SR shown as text | the `dicom-sr` module keeps its text branch | `getSopClassHandlerModule.test.ts` (an X-Ray Radiation Dose SR is a text SR); jest of the router |
| Tracking off on the basic route: badge only, no load | unchanged against 5.x (2.3) | none today; by hand, as in the map round |
| `onBeforeSRAddMeasurement`, `onBeforeSRHydration`, `panelMeasurement.disableEditing`, `measurementTrackingMode`, `disableConfirmationPrompts` | call sites unchanged against 5.x | the existing SR jest tests |
| The second dashed look of tracking (an untracked pane dashed) | unchanged against 5.x; the collection level sits above it | `SRHydration` pictures |
| The PMAP in `rainbow_2` with its opacity mapping and window 50/100, over its series, as a volume | the PMAP case of the open step (section 4) | OH37's jest of the mount; by hand on a PMAP study: none is in the test data |
| "Loading Parametric Map..." until the map is ready | the same event (section 4) | OH37's jest |
| The notice | once per open (section 4) | OH37's jest |
| The PMAP pane keeps the pane's orientation and position | the pane's own options (section 4) | OH37's jest; `CornerstoneCacheService.test.ts` (the PMAP's volume kept) |
| The PMAP pane follows no sync group; in longitudinal and usAnnotation it draws measurements solid and sends no tracking event | out of the sync groups while the PMAP is first; the PMAP entry names `cornerstone.viewport` (section 4) | OH37's jest |
| A site's own mode that lists `dicom-pmap`, `dicom-seg` or `dicom-rt` opens studies | the three modules stay (section 4, OH27) | OH37's jest; OH32's check |

Four differences from 5.x follow from what is decided. They are written here so that none is silent; questions 3 and 4 hold two more, which need the owner.

- **One count in a Probe label.** A jump to a 3D point now shows the image's place in the stack, `[151, 173, 13]`, against 5.x's `[151, 173, 5]`. The two fit the same voxel (3.4; not run on 5.x). The picture goes on the owner's list of changed pictures (S6).
- **A row click with no pane to move.** OH22's jump takes a pane only when `explain` says it shows the measurement, and an SR pane never does: `SRToolGroup` has none of its tools. When no other pane can show it, the jump's fallback takes the SR pane, which is not skipped because its map names the read `'view'`, and puts the measurement's series there in place of the SR; the measurement then shows solid. 5.x moves the SR pane to the measurement's image and keeps the SR there (read: `findNavigationCompatibleViewportId` takes the active pane when the check accepts it), where a loaded measurement shows only as the SR's dashed copy and one of the user's own not at all. A SEG pane before Yes goes the same way with OH22's change; 5.x moves the SEG viewport to the measurement's image and keeps the SEG.
- **The PMAP pane's tool group.** It keeps the pane's own: in MPR it stays in `mpr`, with its crosshairs. 5.x's PMAP viewport passes no tool group, so its pane is in `default` (read). In a stack pane both are `default`.
- **A locked report and Ctrl+Z.** Under `panelMeasurement.disableEditing`, a tracking removal or OHIF's clear records no step for the locked report's measurements (2.6). So Ctrl+Z after Untrack All or a Save brings back the user's own measurements and not the report's; the report is loaded again from its thumbnail. 5.x brings both back, the report's still locked (read: its lock stays with the UID through a removal and a restore, `annotationLocking.ts` and `annotationRemovedListener.ts` at `origin/main`). It follows from the decided rule that a step under a lock set with no step stops Ctrl+Z, together with the proposal's lock of the whole report (§5.5 step 4). Question 4 shows it to you with the load's side.

## 7. Does Cornerstone change?

There is no new design and no new name. There is one change, EF3: the port of a released 5.x fix that the branch lacks (`ad00cdf38`, #2968).

- **What it does.** `ProbeTool._calculateCachedStats` reads the voxel with the image's own index, kept before the third index becomes the image's place in the stack. That is 8 lines and the 5.x karma test.
- **Why OHIF cannot do it alone.** The statistics are computed inside the library's tool at every render, and OHIF's `Probe` mapping only reads them. A Probe subclass in OHIF would leave every other app with the fault. It would also be a workaround of a Cornerstone gap, which the plan's lane rules forbid (§8.4).
- **R83.** Without EF3, 6.0 is worse than released 5.x for every Probe on a stack image other than the first, SR or not.
- **Its file is hot.** `ProbeTool.ts` is one of the plan's hydrate tools (AN2, DY1, DY2, AN6) and of the 15 tool files of the statistics key (DY4, AN6); DY4 later rewrites the same `_calculateCachedStats` and keeps EF3's index. EF3 carries both hot tags (section 8).

Everything else this design calls is planned already:

| Call or rule | Package |
|---|---|
| `addAnnotation(…, { collectionId })` | AN2, AN4 |
| R7: an add of a stored UID throws | AN3 |
| `annotation.config.style.setCollectionStyles` | AN7 |
| a measurement on an image with no frame of reference | AN8 |
| `display.setViewport`, `setDefaults` | DP3 |
| scope, with rule 2 (an item with no series shows across its frame of reference) | DP7, DP13 |
| the position check | DP5, DP10 |
| `display.explain` for measurements, with its tool check | DP9 |
| `collections.setLocked` | GT5 |
| a lock call with `recordHistory` as a step (only if question 3 is answered yes) | HS12 |
| `collections.removeAll` | CL1 |

The navigation that M107 lacked already works on the branch once OHIF writes no `volumeId` (run, map). So FX28 (ticket #110) is dropped. Nothing app-specific enters the library: no "hydrated", "tracked", "accepted", "stored" or "hidden" flag. OHIF's own keys on its records, `isPreview` and `displaySetInstanceUID`, are read by no Cornerstone code (read: grep of `packages/core`, `packages/tools`, `packages/metadata`).

**For the proposal update at the end** (to collect in `cut-decisions.md`, not to edit now):

- §2.5 at line 2130 and §5.5 step 12 at line 5626 say the loader writes a `volumeId`. With the default scope that hides a point on the other series of its frame of reference, an R83 loss. They should say the loader names no series for a point.
- §5.5 step 4 should name the SR's two collections. Its last paragraph changes: the reset after Untrack All stays as in 5.x; before OHIF's tracking removals and OHIF's clear, OHIF unlocks the reads it locked, with no step, records no step for their measurements, and locks again a read that still holds items; the loader unlocks its read before it adds. "Within a mode, OHIF does not offer a second load of an SR whose collection is locked" and "it leaves an SR alone while the SR's collection still holds items" go.
- §5.5 step 7 gets the SR rule of the pane maps. Its "What OHIF deletes" keeps the SEG and RT tool group, `cornerstone.overlayViewportTools` and the module names `dicom-seg` and `dicom-rt` (R83, Q7). §5.4 item 99 (agreed) says the pane "keeps its component and its tool group": by R83 the tool group part goes, because 5.x keeps window/level on the left button there (read). Item 99 and the row at line 5436 ("the pane keeps its component") hold only where the mode's image pane is the ordinary viewport; an SR always changes the component.
- §5.5 step 20 and its 8.2 row: the jump's fallback does not skip a pane whose map comes from its first display set (OH22, section 8).
- 8.1 should get a row for the SR and PMAP open, beside row 6050, with Esc first.
- 8.2's rows "A loaded SR in OHIF … with no created step per measurement" and step 8's `clearMeasurements` follow the owner's answers to questions 4 and 3.

## 8. Packages for the plan

In the form of §5.17. "Link" names the move that holds the package's library needs (§8.1 of the plan). EF3 is a library package; it sits in §5.4, beside EF1 and EF2. Waves are those of the run below (run, sched).

| Id | Holds | Owns | Needs | Verified by | Size | Link | OHIF API |
|---|---|---|---|---|---|---|---|
| EF3 | **A Probe reads its value on any image of a stack**: the port of 5.x `ad00cdf38` (#2968), by R83; no map owned it | `t/tools/annotation/ProbeTool.ts` (`_calculateCachedStats`, about 8 lines; hot: the hydrate tools and the statistics-key tools); `packages/tools/test/ProbeTool_test.js` (from the 5.x commit) | K1 | The 5.x karma test passes on the branch; on today's branch it fails (run, here: no value at images 13 and 11) | S | an M1 library fix at W13, so it reaches OHIF with L1 | public: none (behaviour, as 5.x from 5.29.2) |
| OH34 | **SR pins first, then one add per display item, and a point with no image drawn.** Jest pins of today's behaviour, each named with the package that turns it into the 6.0 assertion (§7.1 of the plan): the open's record, the stored copy dashed by its collection and not beaten by a tool group style, reopen after Yes, two loads at once, a load after Untrack, a report opened again after a reset, the 3D point's metadata, the PMAP route, mount, loading text and notice. Green pins: the arrows (2D by image, 3D no move), No's ignore list, Enter and outside click, text SRs, window/level on the left button of the SR pane. Playwright `SROpenInOrdinaryPane` as `fixme`. The fix: `_load` keeps one promise per display set while it runs; one `DISPLAY_SETS_ADDED` subscription per display set, dropped at mode exit; a display item's UID is `${instance.SOPInstanceUID}.${TrackingUniqueIdentifier}`; inside `addSRAnnotation`, after `measurement.viewReference` is set, only the add of a UID already stored is skipped, and `_checkIfCanAddMeasurementsToDisplaySet` still fills every field of the measurement; the SR pane's two load effects become one; `renderPoint` draws a point with no image with its arrow tail a fixed distance away on the canvas (moved here from OH36, because DP10 reaches OHIF about ten waves before OH36). | `sr/getSopClassHandlerModule.ts` (197-283, 291-399) and its test; `sr/utils/addSRAnnotation.ts` (95-142); `sr/components/OHIFCornerstoneSRMeasurementViewport.tsx` (178-203); `sr/tools/DICOMSRDisplayTool.ts` (`renderPoint`, 222-273); `sr/index.tsx` (mode exit); new `sr/**/*.pins.test.ts`, `pm/**/*.pins.test.ts` and a jest config for `pm/`; new `tests/SROpenInOrdinaryPane.spec.ts` | K1, K2; OH2 | On today's code the pins pass. Two loads give 2 items for 2 measurements (run, map: 4 today). In simplified mode with prompts: SR1 loaded, SR2 opened, SR1 opened again: measurement 0's series shows, and Yes loads with image ids. A 3D point's item on a stack image draws an arrow and throws nothing (today it throws). `SRHydration`, `ScoordRectangle`, `SRHydrationThenReload`. | M | L1 (W16); before L3, which brings AN3's throw, and before DP10 reaches OHIF | no |
| OH35 | **3D points placed by scope** (decision 5; Q8; §5.5 step 12 restated). The loader's no-image branch writes the four fields of 3.1 and no `volumeId`, `viewPlaneNormal` or `viewUp`. `getReferencedDisplaySet` stays the one chooser and feeds the returned series and OHIF's key. `getSOPInstanceAttributes` reads the key before its cache-order fallback. The display item of a 3D measurement takes the restriction from all its points. | `HSR` (141-169, 343-421) and its 6.0 test (flipped); `addSRAnnotation.ts` (84-90); `cs/utils/measurementServiceMappings/utils/getSOPInstanceAttributes.js`; `tests/Scoord3dProbe.spec.ts` (the expected index); new `tests/SR3DPointAcrossSeries.spec.ts` | OH5 (same file, line 218), OH34 | OH34's three point pins flip. Before DP10: points drawn in MPR of any series of the frame of reference, and the jump from a pane drawn from images lands on the nearest image. From L5's first move, with EF3 on the link: `Scoord3dProbe` ×2 and `SRHydrationArrowNavigation` ×2 pass, with the index `[151, 173, 13]` and the new jump picture listed for S6; M107 leaves `BASE.md`. | M | L1 (W18, beside DP13 and DP9), so it lands before L2; its specs turn green at L5's first move (DP10, DY6) | no (a loaded point's metadata names no volume) |
| OH36 | **A measurement SR opens in an ordinary pane** (Q9, first half): the open of 2.2, today's mount in `SRToolGroup`; the stored copy's collection and style; the SR rule in the pane-map module (the stored copy and the page's list, all `'view'`); the tool's two changes (no tool group spread, no list filter); `SRToolGroup`'s dashed style out of `sr/init.ts`; Esc first: `OHIFCornerstoneViewport`, in its clean-up and before it releases the element, does Esc for its pane when the pane's new first display set is an SR, SEG, RTSTRUCT or PMAP, with today's `rejectPreview` and `cancelActiveManipulations` on the pane's own element until OH29, then with OHIF's Esc and the pane's viewport id; OHIF's migration page | `sr/components/OHIFCornerstoneSRMeasurementViewport.tsx`, `sr/utils/addSRAnnotation.ts`, `sr/getSopClassHandlerModule.ts` (the style call), `sr/tools/DICOMSRDisplayTool.ts`, `sr/init.ts`; OH25's `cs/utils/segmentationPaneMaps.ts`; `cs/Viewport/OHIFCornerstoneViewport.tsx` (the clean-up); the docs page | OH25, OH26, OH34, OH35 | OH34's open, style and reopen pins flip; `SROpenInOrdinaryPane` turns on; `ScoordRectangle` keeps `4,4`; with Length picked, a left drag in the SR pane changes the window and the Length button is off (as 5.x); a SEG loaded with Yes, then the SR opened on its series: the SEG shows under the dashed shapes and the panel lists it; a preview stroke and a spline in progress in a pane, then an SR opened there: both dropped, with no step; `SRHydration`, `ScoordRectangle` and `Scoord3dProbe` pictures re-baselined only where they change, each listed (S6) | M | L5, third move, after OH26 (W45); AN7 since L4, DP7 and DP13 since L2, DP10 since L5's first move | no |
| OH37 | **A PMAP opens in an ordinary pane** (Q9, second half): the PMAP entries of basic, basic-test-mode and usAnnotation name `cornerstone.viewport`; the module `dicom-pmap` stays, with the ordinary viewport as its component; the PMAP case of OH27's open step (Esc first; `[referenced, PMAP]`; out of the sync groups while the PMAP is first); the indicator, the notice once, the missing-series handler; PMV out | `cs/Viewport/OHIFCornerstoneViewport.tsx` (OH27's open step); `pm/index.tsx`; `pm/viewports/OHIFCornerstonePMAPViewport.tsx` (deleted); 3 mode files | OH27, OH36 (its clean-up does the Esc where the component changes) | OH34's PMAP pins flip; in longitudinal the PMAP pane is the ordinary viewport and draws a tracked Length solid; a mode that lists `dicom-pmap` opens a study; the pane leaves its sync groups while the PMAP is first and joins them after; `CornerstoneCacheService.test.ts` stays green; by hand on a PMAP study | S | L7, third move, after OH27 (W60) | no: `dicom-pmap` stays |

**Existing packages that change:**

- **OH1.** Its pin of §8.3 step 12 ("the loader picks one display set per frame of reference") is restated: the pick feeds OHIF's record and the tracked series, and no `volumeId` is written. OH35 flips it.
- **OH9.** If the owner answers yes to question 4, its `RAW_MEASUREMENT_ADDED` listener keeps today's create step for each loaded measurement, unless `panelMeasurement.disableEditing` is set.
- **OH22.** The line "`SRHydrationArrowNavigation` stays a named failure while #110 is blocked" goes. The three SR specs leave the named failures once OH35 and DP10 are both in OHIF (L5's first move). OH22 then verifies them with its jump. Its fallback does not skip a pane whose map comes from its first display set: the fallback puts the measurement's series first there, so the pane-map module rewrites the map, and the collections answer changes too, which §5.5 step 20 assumes it does not. The SR pane does not need this (it names the read), but a SEG pane before Yes does: in a 1x1 layout a row click would otherwise change no pane, where 5.x moves the SEG viewport to the measurement (read).
- **OH25.** Its module takes one more rule, the SR's, written by OH36.
- **OH26.** Its rules change as 2.6 says: before OHIF's tracking removals and OHIF's clear, OHIF unlocks the reads it locked, with no step, records no step for their measurements, and locks again a read that still holds items; the reset of the SR's flags stays as in 5.x, and "leave an SR alone while its collection holds items" goes; the loader unlocks its read before it adds. It also owns `TrackedMeasurementsContext.tsx` (the clear and discard actions), `PanelStudyBrowserTracking.tsx` (Untrack Series) and the memo lines of the clear and remove listeners in `initMeasurementService.ts`. Its pins gain the readers' cases: under `disableEditing`, Save then Yes shows the saved Length; in simplified mode with prompts and `disableEditing`, a second report removes the first one's measurements, and the next Save writes one report; Untrack All removes a locked report's measurements and rows; after Untrack All the report loads again in simplified mode, and in standard mode its badge shows again; after Untrack Series of one of two series the other series' measurements stay locked and the report loads again; after Untrack All, the report loaded again, then Ctrl+Z, the undo is not held. Its page-list add uses OH20's helper. Size S becomes M.
- **OH27.** By R83 and Q7 it keeps the SEG pane's tool group and `cornerstone.overlayViewportTools` (5.x puts window/level on the left button there, read), and keeps the module names `dicom-seg` and `dicom-rt`, with the ordinary viewport as their component. Its open step is written so that a PMAP case can join (OH37). In longitudinal and usAnnotation its SEG open changes the pane's component (the image pane is the tracked viewport, the SEG entry the ordinary one), so OH36's clean-up does its Esc there. OH36 lands first (W45 against W56); no need is written from OH27 to OH36, because it would lengthen the critical chain from 25 to 26 sessions (run, sched). If OH36 runs late, OH27 brings the clean-up itself. The SEG map's "PMAP keeps its viewport" goes. Its "OHIF API" becomes "none removed".
- **OH28.** No change. In the SR pane the drawing buttons are off by `SRToolGroup`, as in 5.x, and its "no `'edit'`" rule agrees.
- **OH32.** It needs OH34 to OH37. No name of this round is removed; its check confirms that `dicom-sr`, `dicom-pmap`, `dicom-seg` and `dicom-rt` still resolve.
- **Plan text.**
  - FX28 (#110) is dropped.
  - §8.3 step 12 says "OH35".
  - §8.5 says the three specs are named failures until L5's first move.
  - §12.3 comment 2 and Q9's "PMAP keeps its own viewport" are overturned.
  - R50 stays: one add per display item. Its reason in the measurements map is wrong: the display path makes no records (run, map: 0 records).
  - The wave table, §4.3's tail, §8.1's link moves and §4.4's rows for the hydrate tools and the statistics-key tools (EF3 at W13) follow the run below.

**Order** (run, sched). The run is `sim6.py` over `packages8.txt` with EF3 (hot tags `HYD` and `TOOLS15`), OH34 to OH37 with the needs of the table above, and OH32 needing the four (`sr-round/sched/packages-sr-c.txt`):

- 192 packages (154 library, 38 OHIF lane), 65 waves (was 63), 3 idle slots, 15 link moves, critical path 25, as in the plan's run. At two agents, 97 waves (was 94).
- EF3 at W13, beside OH3 and PV12; DP3 moves to W14. No other editor of `ProbeTool.ts` shares its wave.
- OH34 at W16 and OH35 at W18 (beside DP13 and DP9), both on L1. OH35 lands before L2 (the head of W18, taken at W19), so the M2 head has no hidden 3D point. If OH35 runs long past L2, the M2 head names a gap in §8.2: DP13's scope reads today's `volumeId`, so after an MPR of t2_tse_sag has cached its volume, the 3D point is hidden in an MPR of t2_tse_tra.
- OH36 at W45, after OH26 (W42). OH37 at W60, after OH27 (W56).
- What moves, against the plan's `sched8.json`: 51 packages stay where they were, all of W1 to W12 among them; 99 run one wave later, 27 two, and 7 three (OH7, HS3, HS5, DY4, GT8, IX6, MP4); AN6 and AN7 run three waves earlier (W21, W22) and OH26 one (W42). L1 and L2 stay; the later link moves come one wave later or more (L3 at the head of W23, for OH9 at W24). The end moves two waves, to W65. Milestone ends: M1 W17, M2 W20, M3 W32, M4 W35, M5 W45, M6 W49, M7 W64, M8 W65.
- One gap of the plan's §8.2 moves with it: HS3 now runs at W21, after L2, so "a lock made in OHIF's panel holds Ctrl+Z" opens at L3 (the head of W23) and closes with OH33 (W31), inside M3. It is no longer open at the M2 head.

These are four OHIF sessions, in the OHIF lane, before OH32, and one small library session.

## 9. What the two readers found

Seventeen points. Each was read in the code named; "right" means the design is repaired for it.

| # | Point | Verdict | Where it is repaired |
|---|---|---|---|
| 1 | the SR pane hid the segmentations 5.x shows there | right (read), except one claim: 5.x's Add Segmentation from the SR pane throws, it makes no labelmap (read) | 2.2 step 5: the SR pane names the page's list `'view'`; with `SRToolGroup` that draws the segmentations and no measurement, as 5.x, so no question is needed |
| 2 | a clear left a locked report: reload failed, measurements stayed or doubled | right (read). One more case found in the repair: a step of the removal would be held for good once the report is locked again | 2.6 and OH26: OHIF unlocks first and records no step for the locked report; the cost is in section 6 and question 4; the user's own lock is question 3 |
| 3 | the "holds items" rule ran before the clear | right (read: the action order, the same in 5.x) | 2.6: the reset stays as in 5.x; the rule goes; the loader unlocks before it adds |
| 4 | a row click did nothing with only SR panes open | right for the design as it was | the SR pane names the read, so the fallback takes it; OH22's fallback also takes a SEG pane; the remaining change is in section 6 |
| 5 | in longitudinal and usAnnotation the PMAP went to the tracked viewport | right (read) | section 4: the PMAP entry names `cornerstone.viewport` |
| 6 | usAnnotation's SR pane had no left-button window at all | right (read; the same in 5.x and on the branch) | `SRToolGroup` stays (with 10) |
| 7 | where a stored item is skipped was not said | right (read) | 2.2 step 4 and OH34: only the add is skipped; a pin is added |
| 8 | removing `dicom-pmap` breaks a site's mode | right (read: the layout throws) | section 4: the module stays (Q7); OH27 keeps `dicom-seg` and `dicom-rt` by the same rule |
| 9 | Ctrl+Z right after Yes no longer takes back the loaded measurements | right; it needs the owner | question 4; OH9 follows the answer |
| 10 | question 3 recommended a loss that R83 forbids | right: R83 brings a loss back with no question | the old question 3 is gone; `SRToolGroup` stays; OH27 keeps the SEG pane's tool group |
| 11 | the fix for a point with no image landed after DP10 | right (read) | `renderPoint` moves into OH34 |
| 12 | the order used full waves; EF3 edits a hot file | right (read; run, sched) | EF3 tagged; the new run ends at W65; OH35 lands at W18, before L2 |
| 13 | the SR, PMAP and SEG opens had three outcomes | right | 2.2 step 6: Esc first for every open, in the open step or in the clean-up where the component changes; until OH29 with today's two halves of Esc and the pane's own element |
| 14 | OH36 relied on OH28's toolbar half | right for the design as it was | gone with `SRToolGroup` kept: its buttons are off by the tool group, as 5.x |
| 15 | the PMAP pane's tool group and sync groups were not in section 6 | right (read) | section 4: the pane leaves its sync groups while the PMAP is first; its tool group is in section 6 |
| 16 | question 2 quoted master's label | right | question 2 gives 6.0's label and the new picture |
| 17 | question 1's example was not a 3D Length | right | question 1 and 3.5 use the axial MPR view of t2_tse_sag |

## 10. Questions for the owner

Four. None names a new thing.

**1. A Length saved in a report as two 3D points has no image and no plane of its own. When it is loaded, should it show on every view whose plane contains the whole line?**

- **Example:** a left-right Length drawn on the axial MPR view of the sagittal t2_tse_sag names no image, so the report stores it as two 3D points. Loaded, it shows on that axial slice and on the coronal slice through it. It never shows on a sagittal slice, where it would be a dot. A Length drawn on an image of an axial series is different: it is stored with its image and, loaded, stays on that image's plane.
- **Yes means:** as 5.x in volume views (read, not run) and as the proposal. Nothing to build.
- **No means:** OHIF must guess a plane the report does not hold, for example the plane of the series the row is listed under. For this Length that is t2_tse_sag's sagittal plane, where it would be a dot.
- **Recommended:** yes.

**2. After a report is loaded, should a marked point keep looking like today: a small circle with its pixel position and value?**

- **Background:** on 11 December you chose "keep its own look", with the cross and label of OHIF's `SRPointTool` in mind. In standard OHIF a loaded point is drawn as a probe: a circle with its position and value (run, map; read in 5.x). The cross is used only when a site renames the tool type in `onBeforeSRHydration`, and the design keeps it for such sites.
- **Example:** the prostate report in the test data has two points named "Lesion". On master, after a click on the first row, the label reads "(151, 173, 5) 291" (the test's expectation). In 6.0 it reads "(151, 173, 13) 291": the same voxel, counted as the image's place in the stack (not run on 5.x), and the jump picture changes (S6). The 291 is expected, not run: it needs EF3.
- **Yes means:** the look of 5.x, with that one changed count, and the `Scoord3dProbe` test keeps its value check.
- **No means:** every loaded point becomes a cross with its label only, its value is no longer drawn beside it, and that test's checks change.
- **Recommended:** yes.

**3. When a reading ends (Untrack All, Save, or another report opened in simplified mode), should a measurement the user locked be removed with the others, as in 5.x?**

- **Example:** the user locks a Length with its row's lock icon, then saves the report. In 5.x the save clears every measurement, the locked Length too, and loading the saved report brings it back once (read). In 6.0 as the proposal has it, a clear leaves a locked measurement, so the Length stays, and loading the saved report adds it a second time. Untrack All ("delete all measurements?") also leaves it, with its row.
- **Yes means:** before those removals OHIF unlocks such a measurement too, and records the unlock and the removal as one undo step, so it goes as in 5.x and one Ctrl+Z brings it back locked, as in 5.x. OHIF's two group commands then count how deep they are, so the clear's own group joins that step; nothing new in Cornerstone.
- **No means:** a lock keeps a measurement through the end of a reading. The user unlocks it to remove it, and a saved report that holds it shows it twice when loaded again.
- **Recommended:** yes (R83: the doubled measurement after a reload is a loss against 5.x).

**4. Right after Yes, should Ctrl+Z take back the loaded measurements one at a time, as in 5.x?**

- **Example:** the user draws a Length in one pane, opens a report of three measurements in another and says Yes, then presses Ctrl+Z. In 5.x the third loaded measurement goes, and Ctrl+Y brings it back (read: the `RAW_MEASUREMENT_ADDED` listener pushes a create step for each). In 6.0 as the proposal has it, a load is no step, so Ctrl+Z takes back the Length drawn before.
- **Yes means:** the loader pushes today's step for each measurement it adds (OH9). A report locked under `panelMeasurement.disableEditing` gets no steps in either answer, neither at the load nor when Untrack All or a Save removes it (2.6), because a step under a lock set with no step stops Ctrl+Z (decided 11 December). There Ctrl+Z after Yes takes back the Length, where 5.x removes a loaded measurement, and Ctrl+Z after Untrack All does not bring the report back, where 5.x does (section 6).
- **No means:** a load is never a step, as the proposal's proposed row says (8.2, "A loaded SR in OHIF").
- **Recommended:** yes (R83), with the locked report as the one difference left.
