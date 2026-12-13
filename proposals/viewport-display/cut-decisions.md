# The cuts, one by one: the owner's decisions

> **6.0 update** — Read the [current design](design.md) and [implementation and verification plan](verification.md) first. The original draft below is retained for its workflow analysis and test cases. Its public names, lock ownership rules, in-place preview storage and schedule have been superseded.

Started 11 December 2026. The owner goes through the cuts of section 11.1 of `implementation-plan.md` one at a time. Each answer is written here first. The plan file is changed once, at the end of the walk, and its round order is checked again then.

## Decided

### 1. A collection level of annotation style: back in 6.0

Decided 11 December. The owner's words: "yeah i think we need it lets add to the plan and lets not remove tool group yet but i def want this".

What was agreed:

- Annotation style gets a fifth level, the collection, between the annotation level and the viewport level.
- The level takes one plain style per collection, with the shape of the annotation level (`AnnotationStyle`). The call is `annotation.config.style.setCollectionStyles(collectionId, style)`. This replaces the proposal's `setCollectionToolStyles(collectionId, styles)`, which took a style per tool and a `global` one (`ToolStyleConfig`).
- The other four levels stay as they are: annotation, viewport, tool group, default. The tool group level is not removed ("not yet").

To do at the end of the walk:

- Plan: ANNO-10 returns as a package, one small session, after ANNO-6 (a record's `collectionId`). Rule R61 is reversed. The places that name the cut: lines 31, 1172, 1467, 1529 and 1875; section 5.7 gets the package; then the edges, the round table and the counts.
- Proposal: six places name `setCollectionToolStyles` and the `ToolStyleConfig` shape (team copy lines 874, 897, 2352, 4612, 5933, 6252). Line 5972, "a style for one collection in one viewport" left for later, stays true. The proposal files are shared with the original conversation, so they were not edited from this fork.
- Slides: check for the old name.

Facts behind it, read in the code at `ebf87e893` and in OHIF at `db5a0c3e53`:

- Four levels today, asked per property in this order: annotation, viewport, tool group, default (`ToolStyle.ts`). Levels 2 to 4 each hold a style per tool and a `global` one.
- OHIF uses all four: annotation (`commandsModule.ts:845`, a finding's style), viewport (`TrackedCornerstoneViewport.tsx:97-120`, dashed when the series is not tracked), tool group (`cornerstone-dicom-sr/src/init.ts:51`, dashed SR tools; `DICOMSRDisplayTool.ts:94` reads it), default (`initCornerstoneTools.js:129`, font size and line width).
- Cornerstone uses two: annotation (`segmentContourAction.ts:134`) and tool group (`packages/ai/src/MarkerLabelmapTool.ts:185`).

### 2. Annotations on images with no frame of reference: back in 6.0

Decided 11 December. The owner's words: "yes no regre?sition bring it back not sure how to do it though, maybe frame of reference is image id?".

What was agreed:

- No regression against 5.x: a measurement that OHIF loads from an SR on an X-ray or an ultrasound image is drawn in 6.0.
- How: the proposal's rule of section 3.1, which is the owner's idea inside the store. An annotation that names an image and no frame of reference is filed by its image id. A viewport of such images gets back the annotations whose image it holds. An annotation with neither a frame of reference nor an image is refused.
- The viewport's own made-up name stays as it is (`noFrameOfReference-<count>-<SHA-256>`, one name for the whole set of images). It is not replaced by the image id: one viewport shows several such images under one name, a volume of them too, and the branch's test `noFrameOfReferenceNext_test.js` pins that. If the owner wants the viewport's name changed as well, that is a separate, larger change.

To do at the end of the walk:

- Plan: ANNO-12 returns (one medium session, after ANNO-6), with rule 9's half of DISP-10 in `getShown`. Rule R8 is reversed. Section 11.4's row for ANNO-12 goes: the two tests-first rows (proposal 6574, 6575) become rows that must turn green, and §5.4 item 5 is a 6.0 change again. A test for OHIF's exact call (an add with no element and `FrameOfReferenceUID: undefined`) is written first. Lines 31 and 1173 say "as today"; that was true of the 6.0 branch only.
- Proposal: nothing to change; this is its own rule.

Facts behind it, read in the code (not run in a viewer):

- OHIF: `hydrateStructuredReport.ts:187-198` takes `FrameOfReferenceUID` from the instance, which an X-ray lacks; `initMeasurementService.ts:534` adds with `annotationManager.addAnnotation(newAnnotation)` and no group key.
- Store, the same code in 5.x and on the branch: `groupKey = groupKey || FrameOfReferenceUID`, so the key is `'undefined'`.
- 5.x: `StackViewport.getFrameOfReferenceUID()` returns `undefined` for such an image, so `getAnnotations(toolName, element)` reads the same key, and the measurement is drawn.
- The 6.0 branch: `PlanarViewReferenceController.resolveFrameOfReferenceUID` returns the made-up name, so the read finds nothing.

### 3. A 3D viewport with a dimension group of its own: back in 6.0

Decided 11 December. I recommended leaving it cut; the owner wants it. The owner's words: "the cornerstone 6 should be so that I can have side-by-side viewport for like 4d and then each of them are their own dimension group and then if they go to a mip also it should be able to have them as separate dimension group I think we need to copy the volume or something but I'll let you have it but yeah I want that too".

What was agreed:

- A 3D viewport holds a dimension group of its own, as a planar viewport does on the branch today. A MIP can stay on group 20 while the other panes follow the volume.
- How is left to the build. No copy of the volume is needed: a 4D volume already holds the voxels of every group (`getDimensionGroupVoxelManager`), and what a viewport owns is the texture of the group it shows. The planar path does this today (`planarDimensionGroup.ts`, `VtkGpuVolumeSliceRenderPath.ts:432-441` sets `rendering.dimensionGroupNumber`, and `provisionStrategies` hands it to the texture provider). The 3D path gets the same three pieces: `dimensionGroupNumber` in its view state, kept by `setViewReference`; its view reference read through `getShownDimensionGroupNumber`; and `VtkVolume3DRenderPath.ts` setting `rendering.dimensionGroupNumber` and provisioning again.

To do at the end of the walk:

- Plan: DIME-11 returns (one medium session, about 250 lines, after DIME-8). Rule R62 is reversed. §4.15's MIP and rule 11 in 3D apply again.
- Proposal: nothing to change; this is its own text (§3.4 core item 2, §4.15).

A consequence for a later decision: Q4 of section 13.1 recommended moving "each viewport shows and paints the dimension group it shows of a 4D Labelmap" to 6.1. With panes side by side on different groups as a 6.0 goal, a pane on group 20 would show the Labelmap of the volume's group. My recommendation for Q4 is now to keep it in 6.0. Not decided yet.

### 4. A stack of a 4D series that reports its dimension group: first "stays cut", then back in 6.0

This answer was overturned the same day by the independent check (see "The independent check" below): the cut is a regression for a single-slice cine shown as a stack, so DIME-10 comes back. What follows is the first answer, kept for the record; its last bullet is wrong.

11 December. The owner did not ask for it: "I'm not sure what is this. Who asked for this one? A viewport that just stack all the dimension groups... I think we already have it, just double check it that the 4D viewports also do the slice rendering as what we are proposing in the new". No agreed or proposed row asks for it; it is a "to build" line of the proposal's own (§3.4 core item 3, an internal row of §5.3).

The check the owner asked for, at `ebf87e893`:

- A 4D series in a planar viewport is drawn from its volume, one dimension group at a time. `isVolumeBackedDataSet` (`PlanarRenderPathDecisionService.ts`) sends a data set whose volume is a 4D volume of the cache to the volume path, with this reason in its comment: on the frame path it would show the images of every dimension group one after the other.
- Its slice is computed slice first, on the CPU, with no 3D texture: `decideSliceOnCpu` has no exception for a 4D volume, and both CPU slice paths read the voxels of the group the viewport shows (`getDimensionGroupVolume`, `VtkCpuSliceRenderPath.ts:687`, `CanvasCpuSliceRenderPath.ts:724`). As for any volume, a slab beyond the CPU limit mounts the 3D texture.
- Run: `packages/core/test/planarViewportDimensionGroup.jest.js`, 14 of 14 pass, on the GPU and the CPU backend. It mounts viewports of one 4D volume with slice first on, puts two on groups 3 and 17, and checks that each draws its own group and its own slab on the CPU while the volume stays on group 1.
- The long stack is left only when an app hands a viewport the images of a 4D series and no 4D volume exists for them. OHIF never does (`CornerstoneViewportService.ts:1246` passes no image list for a 4D display set).

(Superseded: rule R79 is reversed and DIME-10 comes back. The check of the volume path above still holds, and the independent check confirmed it.)

### 5. A derived Labelmap kept per image grid: stays cut

Decided 11 December. The owner's words: "no don't wanna have separate resolutions one is enough". I read the "no" as no to the feature: one conversion, on the grid of the first viewport that asks, as in 5.x. The converted Labelmap is read-only in 6.0.

Nothing to change in the plan: rule R27 stands. This is more than a deferral: the owner does not want a conversion per grid, so the proposal's sentence "A derived labelmap is kept per image grid" (§3.2, team copy line 3102) and its 8.2 row "Derived representations" should say one conversion. Noted for the proposal; not edited from this fork.

### 6. A renderer for a segmentation's own contours: stays cut

Decided 11 December, after the clinical view (the findings are at the end of this file). The owner's words: "ok leave out".

The freehand contour tool keeps drawing a segmentation's own contours, and the display layer keeps adding it to every viewport that shows contours. Nothing to change in the plan: rule R29 stands.

One thing to carry into the build, from the clinical view: OHIF hides measurements in a downloaded image by disabling tools, and keeps RT contours only through `PlanarFreehandContourSegmentationTool.isAnnotation = false`. OH23 already edits `CornerstoneViewportDownloadForm.tsx`; hiding measurements there through `display` would stop contours depending on a tool's mode. Not decided; a note for OH23's brief.

## The owner's rule for the rest

11 December, in answer to item 7: "I don't want any regression so if the cut cause any regression we should have it back if not then I think it's fine".

So a cut that makes 6.0 worse than released 5.x comes back, and a cut that loses nothing 5.x has stays, with no question each time. Items 7 to 11 are settled by that rule, from my reading of both versions. An independent check of every "stays cut" answer, and of the plan's later cut points, was started the same day; its result is added below when it returns.

### 7. RTSTRUCT export of contours that name no image: back in 6.0

A regression, read in both versions. 5.x: the viewport that first draws an imported set gives each contour its closest image (`handleContourSegmentation.ts:68`, `origin/main`), and the export reads the patient and the study from the first contour's image (`RTSS.ts`, `_initializeDataset(segmentations, annotations[0].metadata, options)`). 6.0 as proposed: contours are imported inside `addSegmentations` from their points, with an image only when the app passes one, so the export of such a set has no image to read.

To do at the end: CONT-17 returns (small; adapters only; after CONT-5 and CONT-6). Rules R80 and the second half of R31 are reversed.

### 8. A tool switch that ends the drag, in full: stays cut

Not a regression. 5.x: the old tool finishes the drag (`BrushTool.onSetToolPassive` is the same code on `origin/main` and on the branch). 6.0 with the cut: the same, and one drag is one undo step. Rule R20 stands.

### 9. Four early bug fixes on code that is replaced later: stays cut

Not a regression. C1, C14, C15 and C66 are bugs of 5.x too, and 6.0 fixes them inside the packages that rewrite that code (AN3, HS5, LW8). Only an earlier beta goes without them. Rule R44 stands.

### 10. OHIF's SR display adding in one batch: stays cut

Not a regression: the cut keeps today's call, one `addAnnotation` per measurement. Rule R50 stands.

### 11. The overlay menu's remove with no segmentation id; a toast for every refusal reason: stay cut

Not a regression, from my reading. The five messages Cornerstone sends as `ERROR_EVENT` are the same five in 5.x and on the branch (`ClickSegmentTool.ts:173`, `labelmapDisplay.ts:238`, `BrushTool.ts:256`, `LabelmapBaseTool.ts:419`, `getStrategyData.ts:51`), and OHIF shows them from one listener (`cornerstone/src/init.tsx:323`). The plan replaces only the brush's, and OHIF keeps showing it with today's message (R81). The toasts that are cut belong to refusals that 5.x does not have.

## The independent check (11 December)

Five reviewers read 5.x (`origin/main`, 5.28.1) against the plan and tried to break each "not a regression" answer, and each later cut point. A second reviewer re-read all ten things they flagged, six at once and four (C4, D2, D3, E4) during the plan update. All ten stood. Full findings with files and lines: `scratch/audit3-findings.txt` (and `workflow3-result.json`). Nothing was run; all of it is read from code and from the plan's rows.

By the owner's rule, what makes 6.0 worse than 5.x goes back in, with no further question.

### It overturned item 4: the stack of a 4D series comes back

My answer for item 4 was wrong in two places. I wrote that a measurement there shows on its own image only, and that OHIF never draws a 4D series from its images. Both are false.

- The case: a single-slice cine, such as a cardiac cine MR (one position, 25 trigger times). It splits into one dimension group per trigger time, and one image per group cannot be a volume, so OHIF keeps the pane a stack (`OHIFCornerstoneViewport.tsx:81-83` makes a pane a volume only for a 4D display set that is also reconstructable; `makeImageSetDisplaySet.ts:71-93`). OHIF master does the same.
- 5.x: a Length drawn on the image of group 5 is drawn on that image only (`StackViewport.isReferenceViewable`, `filterAnnotationsForDisplay.ts:62-85`). The same holds for a contour of a contour segmentation.
- 6.0 with the cut: the proposal's position check keeps an item to its image only among the images of its own dimension group, and lets the `dimensionGroup` key decide at another group. A stack that reports no group gives that key nothing to compare, and every image of the cine is at the same position, so the Length is drawn on every group. The plan's own row hedged this with "unless"; the hedge does not hold (display-scope map, DISP-9).
- A second case, read from the plan only: a Labelmap over every image of the cine is a 4D Labelmap, and a pane with no group would draw no group of it. 5.x draws it image by image.
- The line I cited for "OHIF never does" (`CornerstoneViewportService.ts:1246`) is in `_getCameraPositionGroupMembers`, not in the mount.

To do: DIME-10 returns (one medium session, about 300 lines; after DIME-6, DIME-8 and the metadata index from an image to its dimension group). Rule R79 is reversed. Its tests, written first: on a three-group single-slice cine shown as a stack, a Length on group 1 is not drawn on groups 2 and 3, and a Labelmap over all three images is drawn on each. Its known risk stays with it: the group test turns on for every stack of a 4D series, and the stack Labelmap image matching asks it (dimension-groups map, risk 9).

### It confirmed item 7 and widened it

The export fallback alone does not restore 5.x:

- `AnnotationToPointData.ts:11` (adapters) throws for a contour with no image, before `RTSS.ts` is reached.
- 5.x wrote each contour's closest image into its `ContourImageSequence`; the fallback as written writes none.
- OHIF is affected too, which I had denied: an RTSTRUCT whose contours leave out the optional `ContourImageSequence` loads in both versions, and OHIF passes an image only where the RTSTRUCT names one (`loadRTStruct.js:270`). In 5.x it can be saved or downloaded; in 6.0 with the cut the export throws. Rule R31's "OHIF always passes images" is not quite true.

To do, as one widened CONT-17:
1. At import, a contour with no image takes the closest image, on its plane, among the segmentation's `referencedImageIds`, when the app gave that list (CONT-5 adds the field).
2. At export, the study comes from the first contour that names an image, else from `referencedImageIds`; a contour that still has no image is written with no `ContourImageSequence`, and nothing throws for it.
3. OHIF passes the referenced display set's image ids as `referencedImageIds` when it loads an RTSTRUCT (with OH11 and OHIF-17).
4. The migration guide says an app that imports contours with no images passes `referencedImageIds` to keep its export.

### It confirmed the other answers

- Item 5 (one conversion) and item 6 (the tool draws the contours): not regressions. Two tests go into SG9's brief from item 6: a pane that joins its tool group after its RTSTRUCT is listed still draws the contours, and a pane with no tool group that lists a contour segmentation still draws its Labelmaps (today `_addPlanarFreeHandToolIfAbsent` throws there and stops the pane's whole segmentation render).
- Items 8, 9, 10 and the overlay menu's remove: not regressions.
- Item 11, the toasts: one gap. OHIF's ClickSegment tool extends `GrowCutBaseTool`. A click with it in a pane that has no segmentation shows a toast in 5.x. LW9 puts the gate into `GrowCutBaseTool`, and if that answers `'noTarget'` the toast is gone, because only a brush's `'noTarget'` got one. To do, with no new package: OH10's listener shows every `'noTarget'`, whichever tool fired it; LW9's brief says what `GrowCutBaseTool` does with no active segmentation and has the line "in OHIF, a ClickSegment press with no segmentation still shows a toast"; LW2 keeps the messages of `LabelmapBaseTool` and `getStrategyData` or turns them into a `'noTarget'` that OHIF shows. The plan's sentence "OHIF uses none of these tools" is wrong and is corrected wherever it stands, and LW9 gets a row in section 4.2.

### It settled Q4 and Q5

- Q4, the 4D Labelmap per viewport (DIME-12 to DIME-15): stays in 6.0. Moving it would be a regression for an app that jumps with `setViewReference`: in 5.x that call moves the volume and the 4D Labelmap with it, so image, mask and brush agree; in 6.0 it gives the group to that pane alone, and without these packages the pane shows group 20 under the mask of the volume's group and the brush paints a group the user does not see.
- Q5, the grow-cut tools on the writer (GL-13): stays in 6.0, as the plan recommended. Cutting it would leave a segment that grow-cut paints at a new index with no entry and no binding, because LW6 stops `setActiveSegmentIndex` creating them: not listed, not lockable, not removable. In 5.x it is all three.

### It narrowed five of the ten cut points

A cut point is work that goes only if the build runs late. These five would be regressions as written, so the part named here can never go:

| Point | What must stay | Second reader |
|---|---|---|
| CP1 | N on the last slice still accepts the mask, as 5.x does (sequence 162 restated that way); and either the decode is asked again when the AI is pointed back, or N scrolls and carries while a first mask waits | upheld |
| CP10 | "an accept keeps the voxels it decided" (GL-17). The synchronizer hold (GL-20) is kept too, on the safe side | upheld for the decided voxels; the second reader says the hold could go with no loss against 5.x, so that part is the owner's to release if CP10 is ever taken |
| CP4 | a slim PV10: the marker mask moves into the new preview store, so that Enter, Esc, Clear Markers and N's accept reach it, a scroll keeps it, and the prediction rules do not apply to it | upheld |
| CP5 | IX6, the spline's undo one node at a time: 5.x does this today (a step per click, `SplineROITool.ts:577-613`). Only IX7, the livewire's, may go | upheld; the second reader notes two parts of IX6 go beyond 5.x (its own Backspace and Delete, a listener fix), and the plan keeps IX6 whole all the same |
| CP9 | the removal half of OH28: Remove from Viewport and a deleted SEG take the SEG off the page list, and `isHydrated` follows the list; and the SEG and RT viewport files get an owner (OH20 or OH24) | upheld |

The other five: CP3 is safe. CP6 is safe, with a note for HS5 and HS6 that an edit step keeps 5.x's restore, read at undo time, with no comparison of data. CP7 is not worse than 5.x but weakens the agreed item 37, so it stays the owner's decision, and the test "a segment hidden in one viewport draws no cut there" moves into the kept part of CO9. CP8 is safe; its OHIF line is reworded (the first Ctrl+Z after a copy is used up by the add-segment step). CP0 adds work and cuts none.

## The walk's result

| # | Cut | Result |
|---|---|---|
| 1 | Collection level of annotation style | back in 6.0, plain form |
| 2 | Annotations on images with no frame of reference | back in 6.0 (a regression) |
| 3 | A 3D viewport with a dimension group of its own | back in 6.0 (the owner wants it) |
| 4 | A stack of a 4D series that reports its dimension group | back in 6.0 (a regression, found by the independent check; my first answer was wrong) |
| 5 | A derived Labelmap per image grid | stays cut; the owner does not want it at all |
| 6 | A renderer for a segmentation's own contours | stays cut |
| 7 | RTSTRUCT export of contours that name no image | back in 6.0 (a regression) |
| 8 | A tool switch that ends the drag, in full | stays cut |
| 9 | Four early bug fixes on code replaced later | stays cut |
| 10 | OHIF's SR display adding in one batch | stays cut |
| 11 | The overlay menu's remove; a toast for every refusal reason | stay cut |

Item 6, the clinical view, read in the code (not run):

- Shown or not: a tool-drawn contour depends on the tool's mode in each viewport. OHIF's download dialog turns "show annotations" off by disabling every tool whose class has `isAnnotation !== false` (`CornerstoneViewportDownloadForm.tsx:249-258`), and keeps RT contours in the capture with one patch, `PlanarFreehandContourSegmentationTool.isAnnotation = false` (`initCornerstoneTools.js:62`). The spline and livewire contour segmentation tools are not in that list.
- Changed by accident: a press on a contour's line starts an edit whenever its tool is active or passive, whatever tool holds the button (`mouseDown.ts:70-147`, `PlanarFreehandROITool.toolSelectedCallback`). A locked segment stops it today, and a `'view'` collection in 6.0. The proposal's renderer keeps the tool in every viewport for editing, so this is the same either way.
- Looks right: the tools' draw code carries holes, open contours, the dash of a generated contour, the locked style and spline outlines built at draw (contours map, risk 4). A renderer redoes all of it.
- Speed with a large RTSTRUCT: not measured either way.

Also open from before the walk: the base branch (build on `feat/slice-first-step-1` at `ebf87e893`, not on `beta`), and the other eight decisions of section 13.1.

## The plan update (11 December)

`implementation-plan.md` now says all of the above. The copy from before is `implementation-plan.before-cuts-walk.md`; the plan's own list of the changes is its Appendix F.

- Size: 185 packages (152 in Cornerstone, 33 in the OHIF lane), 63 waves at three agents, 93 at two. Before: 180 and 61.
- The five packages that came back: AN7 (collection style, W25), AN8 (images with no frame of reference, W28), DY6 (a stack of a 4D series reports its group), DY11 (a 3D viewport's own group, W57), CO10 (contours with no image: import, export, guide line, W39). OH11 passes `referencedImageIds`.
- New rule R83: no cut and no cut point may make 6.0 worse than released 5.x.
- How it was made: one writer applied the decisions and reran the schedule check (`scratch/sched/sim6.py` over `packages7.txt`); two readers attacked the result and found 18 problems; a second writer fixed all 18. My own table check (`scratch/verify_plan7.py`) then found: 185 packages, each in one wave and one row of 4.1; 522 needs, all to earlier waves; no cycle; no wave over three packages or with two OHIF packages; 0 problems. The same check reproduces the old numbers on the copy from before.
- One gap inside the build that the readers found and the plan now names (section 8.2): from CO7 (W32) to CO10 (W39), an RTSTRUCT whose contours name no image cannot be exported. It closes before the release.
- After the update I corrected five sentences that credited the owner with decisions the owner did not make (CP5, CP10, Q4, Q5, and "your first answer" on item 4). They now say "by your rule (R83)", or that the answer was the plan's.

Still to do, outside the plan: the proposal says `setCollectionToolStyles` in six places and "a derived labelmap is kept per image grid" in one, and its word "today" means the 6.0 branch. The proposal files belong to the original conversation and were not edited from this fork.

## The plan's other decisions (section 13.1)

### Q2. The base: settled, yes

11 December. The owner's words: "It seems like this branch is actually a head, right? So I guess we should do that".

Build on `feat/slice-first-step-1` at `ebf87e893`, one branch per repository, nothing pushed. Compared on the remote that day:

- `origin/beta` is `399b742cb`, the 6.0.0-beta.2 bump of 22 November. Its six commits that the branch lacks are two merges of this branch, three version bumps and the release commit: 25 files, all version numbers.
- The branch has 60 commits that beta lacks (24 November to 1 December): 415 source files, about 29,600 lines added and 13,000 removed, 21 breaking commits. Among them: the final names (`displaySetId`, `displaySetRegistry`), the mount with no mode, the dimension group per planar viewport, the render plan and the CPU slab, and about 25 fixes the OHIF upgrade found.
- OHIF's link sits on `323a2a0f7`, a commit beta does not have.

### Still open

Q3 (a names gate in place of a freeze now), then Q1 (go), then Q6 to Q9, which can wait until their last moments. Q4 and Q5 are settled by rule R83.

## Undo is global (11 December)

The owner's words, after asking what `collections.undo` does and who asked for it: "I don't think it actually makes any sense. The under should be global, like whatever the pain is. So I would like to have it just undo of the global. I don't care if the last thing was on the pain B. That would cut scope, right?"

What this decides:

- One undo list for the page, as in 5.x. No undo history per collection.
- Ctrl+Z undoes the newest thing on the page, whichever pane is active and whatever that pane's record says about the step's collection.
- This moves two agreed rows of the proposal's section 8.1: "Each collection has its own undo history" and "A reader's Ctrl+Z or Ctrl+Y only ever touches that reader's own work".

What it does not decide yet (being checked on a copy of the model, `undo-model-v33`, and by two readers):

- What a lock does to the one list. The proposal's rule for the page history is that a step on something locked is held, and so are the older steps behind it. With one list that holds the whole page until the unlock.
- Where the call lives and what it is named, once it has nothing to do with collections. The simplest answer would be the call of 5.x, `DefaultHistoryMemo.undo()`, with the 6.0 rules behind it.
- The rules that spoke of "another reader": the reach of Enter, Esc and Ctrl+Z over previews and markers, and the jobs.
- What happens to the steps of a collection that is removed or unloaded.
- How many of the model's 305 sequences change, and what the plan saves.

Nothing in the plan file is changed for this yet.

### The lock is an action on the list (decided 11 December)

The owner's words, on a locked step at the top of the one list: "it makes sense to me that it jumps that it actually unlocks, right? The action is locked and then undo of that action is unlocked, no? ... the second one, the view only pane also makes sense because the action is... So we need to think about it, about what's the undo on this action."

My reading: every action on the page has its own undo, and Ctrl+Z walks back through them in order. A lock the user makes is such an action, and its undo is the unlock. So: Length, brush stroke, lock segment 1, then Ctrl+Z unlocks, Ctrl+Z again takes back the stroke, and again the Length. The proposal has no such step today (no lock call records one; `setSegmentIndexLocked(segmentationId, segmentIndex, locked)` and `setAnnotationLocked(annotationUID, locked)` take no option).

What follows, not yet confirmed by the owner:

- The three lock calls can record a step when the user makes the lock: a segment, a measurement, a collection.
- A lock that code sets with no step (a loaded SR, an app that signs off a read) can still leave a locked step on top. For that leftover case the agreed rule stays: undo stops there until the unlock.
- Nothing else has to become an action for the list to work: the eye, a rename, a recolour, the active segment, a removed read. None of them blocks an undo; a step whose target changed or is gone changes nothing, by the agreed rule.
- The check that is running (`undo-model-v33`) was started with "stop at a locked step". The lock step is added on top when it returns.

Confirmed by the owner the same day: "Yes a lock is a undoable action by the user for anything segment measurement whole collection yeah I think that if the app sets is globally it should be not yeah because I understand that we need to have record history or not so that's fine".

So, decided:

- A lock or an unlock that the user makes is a step on the one undo list, for a segment, a measurement and a whole collection. Its undo is the opposite. The lock calls record it only when asked, with `recordHistory`, as the panel utilities do.
- A lock that an app sets without `recordHistory` is not a step. A step under such a lock is not applied, and undo stops there until the unlock: the agreed rule, kept for this case only.

### Q3. Names: settled, all names are final before the build starts

11 December. Asked as "Can the build start before every new function name is final?". The owner's words: "I don't want to start and rename again, just we need to finalize all the names first".

So the plan's names gate (S1, section 12.2: each name freezes in the wave before its first OHIF caller) is replaced: every new or changed public name of 6.0 is confirmed by the owner before the go. The walk goes group by group:

| # | Group | State |
|---|---|---|
| 1 | The `display` calls (14) | final, with one rename: `display.getViewportIds(id)` becomes `display.getViewportIdsWith(id)` (the owner: "yes with that rename, next group") |
| 2 | The words an app writes into a display record (fields, modes, scope words) | asked |
| 2b | The words an app reads back (`getShown` lists, `explain` answers) | not asked |
| 3 | The `collections` calls, without undo | not asked |
| 4 | The undo calls, now that undo is global | waits for the check on `undo-model-v33` |
| 5 | The annotation calls | not asked (`setCollectionStyles` is settled) |
| 6 | The segmentation calls and fields | not asked |
| 7 | Events and refusal reasons | not asked |
| 8 | Core's additions and options | not asked |
| 9 | Names removed or renamed from 5.x | not asked |

To do in the plan after the walk: Q3 and S1 rewritten, section 12.2's freeze column dropped, and a names step before step 0.

### Names: final as the proposal has them, except what the owner raised

11 December, on group 2 of the names walk. The owner's words: "Yeah, everything is final, I don't know why you're asking me again, just was there anything that I asked you to revisit for the words?"

So the walk group by group stops. Every name of the proposal is final as written, with the renames already made at the owner's word:

- `collections.getItems` became `collections.getContents`.
- `setCollectionToolStyles(collectionId, styles)` became `setCollectionStyles(collectionId, style)`.
- `display.getViewportIds(id)` became `display.getViewportIdsWith(id)`.

What the owner did raise about names and is still open:

| What | The owner's words | State |
|---|---|---|
| `annotation.state.copyAnnotations` | "maybe this should be through collections api?" (review comment 6) | stays where it is (asked 11 December as "Should the copy call stay where it is?", answer "yes"): data calls stay with their data, and `collections` only lists, locks and removes a collection |
| `collections.undo` and its family | "what is collection redo and undo" (review comment 8) | undo is global now; where the call lives waits for the check on `undo-model-v33` |
| the group key of the annotation manager | "do we need to deprecate this group key then?" (review comment 7) | answered by an agreed row: it is removed in 6.0 with custom annotation managers, not deprecated; to tell the owner |
| `'itemLocked'` and `itemValue` | "i thought we removed the items? no?" (which renamed `getItems`); asked again on 11 December, answer "yes" | renamed: the refusal reason `'itemLocked'` becomes `'locked'`, and `itemValue` in the answer of `display.explain` becomes `value` |

Not about names, and still open from the review page: the label "Today" (comment 3), "not clear if it is about today or after 6.0" (comment 5), "useless remove" (comment 2), SR and PMAP (comment 4, Q9), and the owner's reply on comment 5: "what does it mean it never draws contours are we sure about this?".

## The check of the global undo (11 December)

Three agents: one ran the rule on a copy of the model, one attacked it against the agreed rows and 5.x, one measured the scope. Findings in full: `scratch/undo5-findings.txt` and `workflow5-result.json`. The model copy is `~/cs6-api-backup/overlays/vdp/undo-model-v33`, with the switch `GLOBALUNDO37` (on by default).

What I ran myself afterwards: v33 with the switch on gives 1158 of 1160; with `GLOBALUNDO37=0` it gives 1160 of 1160; version 32 is untouched at 1160 of 1160; only `collections.ts` and `run.ts` differ between the two folders.

### The rule holds

- Right after the switch, 66 of 1,160 checks changed, in 35 of 305 sequences. All of them are the per-reader behaviour the owner dropped: undo by pane, undo by collection, a group in parts, a marker reached only from its own pane.
- 64 are restated. Two wait for a decision (sequence 16): what removing one read does to its steps in the one list.
- Nothing about drawings, previews, jobs, groups or the review pane needs a new rule.

### The honest size

- In the build: about one session saved. HS2 goes from large to medium, HS3 from large to medium, OH12 from medium to small. The package count stays 185, the longest chain 25, the rounds 63.
- One-time rework: about four sessions. The model (mostly done in v33), about 47 places of the proposal, the plan and maps, the slides.
- So it is not a saving in time. What it buys: the undo call of 5.x unchanged, behaviour like 5.x, a group such as "clear measurements" is one undo again, OHIF's buttons need no active pane, and four risks of the history map go (R55 and R56 retire).

### Taken as following from the owner's rule and from R83, with no question

- A restore moves the viewport its step names, as 5.x does. OHIF's own steps name the active pane's element. Without this, undoing a delete from OHIF's panel would scroll no view, which is worse than 5.x. Plan rule R49 goes.
- A held undo or redo fires one `CHANGE_REFUSED` that names the item, also on a direct call, so an app can say why Ctrl+Z stopped.
- Wording of agreed rows that the rule forces: the marker clause of rows 6032 and 6042, the reader sentences of 6035 and 6049, "the newest thing the caller did" in 6022, "in the target collection's history" in 6003, and two triggers of 6053 (a viewport's record, the active viewport).
- Ctrl+Z reaches every drawing, preview stroke, prediction and marker on the page, newest first. Enter, Esc and N keep the reach the proposal gives them; in OHIF's first step every pane edits everything, so nothing differs there.

### Still to ask the owner, one at a time

1. Where the call lives. The check recommends the call of 5.x, `DefaultHistoryMemo.undo()` and `redo()`, with the library hooked into core: OHIF's two call sites do not change, an app on 5.x changes nothing, and the seven `collections` undo calls go. Core then also answers `canUndo` and `canRedo` through the hook, fires `UNDO_STATE_CHANGED`, and fires the refusal.
2. What removing one read does to the undo list: empty the whole list (no new code; OHIF only unloads at mode exit), or take only that read's steps out (one internal core method). Leaving them is not an option: Ctrl+Z would bring back an annotation of the read that was unloaded.

Then on the model: the lock as a step, the unload rule, and the call's home, attacked before anything goes back into the proposal.

### Where the undo call lives: decided, the call of 5.x

11 December. Asked as "Should undo stay the call OHIF makes today?" The owner: "yes".

- Undo and redo are `utilities.HistoryMemo.DefaultHistoryMemo.undo()` and `redo()`, as in 5.x. OHIF's two call sites do not change, and an app on 5.x changes nothing.
- The seven calls of the proposal go: `collections.undo`, `redo`, `canUndo`, `canRedo`, `push`, `startGroupRecording`, `endGroupRecording`. An app pushes and groups on `DefaultHistoryMemo`, as in 5.x.
- The tools library hooks into core's history, so a direct call honours the locks, takes back a node of a drawing and a step of a preview first, and stops while a button is held. Core also asks the hook for `canUndo` and `canRedo`, fires `UNDO_STATE_CHANGED`, and a held undo fires one `CHANGE_REFUSED`.
- This answers the owner's review comment 8, "what is collection redo and undo": there is none.

### Removing one read empties the undo list: decided

11 December. Asked as "When an app removes one read from the page, should the whole undo list be emptied?" The owner: "yes".

- `collections.remove(collectionId)` empties the page's undo list, as `removeAll` does. No new code in core.
- Known cost, accepted: an app that removes one read in the middle of a session loses undo for everything else. OHIF only removes reads when a mode exits.
- Taking out only that read's steps can be added later without a break.
- This settles the two checks of sequence 16 that waited in `undo-model-v33`.

## Where things stand after 11 December

Everything above, in one list, for whoever updates the model, the plan and the proposal:

1. Base: `feat/slice-first-step-1` at `ebf87e893`.
2. Rule R83: no cut and no cut point may make 6.0 worse than released 5.x.
3. Back in 6.0: AN7, AN8, DY6, DY11, CO10 (already in the plan).
4. Undo is one list for the page. The pane does not limit what Ctrl+Z undoes. No history per collection, no undo by collection, a group is one step.
5. The undo call is the call of 5.x, `DefaultHistoryMemo.undo()` and `redo()`. The seven `collections` undo calls are gone. The tools library hooks into core, also for `canUndo` and `canRedo`; core fires `UNDO_STATE_CHANGED`; a held undo fires one `CHANGE_REFUSED` that names the item.
6. A lock or unlock that the user makes is a step, for a segment, a measurement and a collection, recorded when the lock call is given `recordHistory`. Its undo is the opposite. A lock set without `recordHistory` is not a step, and undo stops at a step under it until the unlock.
7. `collections.remove(collectionId)` empties the undo list.
8. A restore moves the viewport its step names, as in 5.x; OHIF's own steps name the active pane when it shows the measurement's frame of reference, else the first pane that does. Rule R49 goes.
9. Names: final as the proposal has them, before the build starts (no names gate). Renames: `collections.getItems` to `getContents`; `setCollectionToolStyles(collectionId, styles)` to `setCollectionStyles(collectionId, style)`; `display.getViewportIds(id)` to `display.getViewportIdsWith(id)`; the refusal reason `'itemLocked'` to `'locked'`; `itemValue` in the answer of `display.explain` to `value`. `annotation.state.copyAnnotations` stays where it is. The group key of the annotation manager is removed in 6.0, not deprecated.
10. Still the owner's: the go (Q1), and Q6 to Q9.

### Q7. Deleting public calls: only what is sure to lose nothing

11 December. Asked as "Should 6.0 delete six public calls that nothing uses any more?" The owner: "yes if we are sure they won't cause regression".

I then read each one in 5.x (`origin/main`), in its examples, docs and tests, and in both OHIF branches. Only one is sure:

| Call | In 5.x | Result |
|---|---|---|
| `utilities.segmentation.thresholdSegmentationByRange` | Dead for every input. For volumes of the same size it tests `segVoxelManager.getAtIndex[i]`, which indexes a function and is never equal to a segment index, so it writes nothing. For volumes of different sizes it calls `segScalarDataLength.getAtIndex(i)` on a number, which throws. No caller in the library, the examples, the docs or OHIF. | deleted in 6.0; the guide names `thresholdVolumeByRange` |
| `BrushTool.interpolate`, the strategy's `interpolate`, `StrategyCallbacks.Interpolate` | No composition of the library defines the callback, so with the library's own strategies it does nothing. An outside app that wrote its own brush composition with an interpolate step would still be called. OHIF uses the labelmap-interpolation package. | kept: not sure |
| `HistoryMemo.replaceCurrentMemo` | Works. One library caller (`applyContourStroke.ts:213`), which goes with HS10. An outside app can call it. | kept |
| `ViewReferenceSpecifier.forceInPlaneVectors` | Works: `updatePlaneRestriction.ts:97` reads it. The library never passes it; an app can. | kept, as the proposal has it (`keepViewPlane` wins over it) |
| `store.state.isMultiPartToolActive` | Works: three input handlers read it, and nothing in the library sets it, so it is a switch for an outside tool. | kept: the handlers keep reading it |
| polySeg's `createAndAddContourSegmentationsFromClippedSurfaces` | Exported; called by the contour display. | keeps the proposal's name (names are final as the proposal has them); its return changes as the proposal says |
| `utilities.contours.updateContourPolyline` | Works, with no replacement. | kept public, and it asks the locks, as the proposal says |

Keeping the five costs almost nothing; the plan itself said the deletions "save no work".

To apply in the plan after the update that is running: Q7 settled this way, section 12.4 rewritten, and the rows of HS10, DY1, LW3, GT7, PV3, CO1, CO8 and IX4 that mention a deletion.

### Q9, first half. OHIF's SR viewport: replaced by an ordinary pane in 6.0

11 December. Asked as "Should OHIF's special SR viewport be replaced by an ordinary pane in 6.0?" I recommended no. The owner: "yes should be". This follows the owner's review comment 4 ("i think we can also use it for SR and PMAP too right?") and the SEG round, where the view-only collection replaced the SEG and RTSTRUCT viewports.

What it means, to be worked out in a round of its own before it goes into the plan (as the SEG round was):

- Double-clicking an SR opens an ordinary pane that shows the SR's referenced series, with the SR's measurements as a view-only collection. OHIF's SR viewport component goes. (Superseded by the SR design: the `dicom-sr` module, `SRToolGroup` and the SR display tool stay, by rule R83; only the special viewport component and the tool group's dashed style go.)
- By rule R83 nothing the SR viewport does today may be lost: the dashed look of measurements not yet loaded, the arrows that step through the measurements, the prompt to load them, measurements on a volume with no image (3D points), and whatever else the round finds. The dashed look can use the collection style (`setCollectionStyles`).
- It is OHIF work, at least one more session; the round sizes it. The SR specs are the weakest part of OHIF's base (three fail today; tickets #99 and #110, Q8).

Not started: the round runs after the plan update that is in progress.

### Q9, second half. OHIF's PMAP viewport: replaced by an ordinary pane in 6.0

11 December. Asked as "Should OHIF's special PMAP viewport also be replaced by an ordinary pane?" The owner: "yes".

- A parametric map is an image, drawn as a colour layer over its series, so `display` is not involved and Cornerstone does not change.
- OHIF's `OHIFCornerstonePMAPViewport.tsx` is a wrapper of 140 lines: it mounts an ordinary viewport with the referenced series and the PMAP (colour map `rainbow_2`, an opacity mapping, a window of 50/100), a loading indicator, and one notice ("The values are multiplied by 100 in the viewport for better visibility"). All of that is kept in the ordinary pane (R83).
- Small OHIF-only work; it can share the step that makes a double click show a SEG's referenced series. Sized with the SR round.

### Q8. The three failing SR tests: fixed in this build

11 December. Asked as "Should this build fix the three failing SR tests?" The owner: "yes we should fix the sccord3d probe not sure if we can use the scope to have that natively supported and get rid of the scoord3d probe?"

- Decided: the fix is part of the build, and `Scoord3dProbe` and `SRHydrationArrowNavigation` (twice) must pass again before 6.0. Ticket #110 is no longer parked. The tests exist on OHIF master and passed on the 6.0 branch until 27 November (OHIF's migration log, M107).
- The owner's idea, for the SR round: let the scope place a 3D SR point natively. The proposal already has the rule (section 2.5, rule 2: "An item with no series shows across its frame of reference", and its table row for "an SR `SCOORD3D` with no series picked"). What stands in the way is OHIF: its loader picks a series for a 3D point and writes that display set's `volumeId` into it (`getReferenceData3D`, `chooseDisplaySet` and `chooseCameraView` in `hydrateStructuredReport.ts`), which makes the point an item of that one series (rule 7) and is why it is not shown in a pane drawn from the images. If OHIF stores the point with its frame of reference and its position only, it shows in every pane of that frame of reference, on the slice it lies on, as 5.x shows it in every volume pane.
- What would go: OHIF's choice of a series at load, and with it the cause of the three failures. What would stay: a choice of series only when the user jumps to a point and no pane shows its frame of reference; and OHIF's own record of which series the SR referenced, for its panel and its tracking.
- Decided (asked as "Should a loaded SR point keep its own look?", the owner: "yes"): a loaded SR point keeps its look. (Superseded the same evening: the look it has in stock OHIF is a Probe, a circle with its position and value, not a cross; see "The SR and PMAP round".)
- Background to that question: OHIF's `SRPointTool` (a sub-type of Cornerstone's `ProbeTool`, about 100 lines) draws a cross with the label only; an ordinary Probe draws a dot with the image's value.

### Q6. A drawn measurement and its plane: asked, and my claim about 5.x was doubted

11 December. I asked "Should a drawn measurement show only on the plane it was drawn on?" and said that in 5.x a Length drawn on an axial slice is also drawn in a sagittal pane that lands on a plane containing it. The owner: "Are you sure about this? Because a lens set in Axial does not show up in Sagittal ... I don't think we have support for this right now".

I was not sure. I had read it and never run it, and I had also described it wrongly. What the 5.x code says (5.10.0 and later, read only):

1. `AnnotationDisplayTool.createAnnotation` stores `viewport.getViewReference({ points: [worldPos] })`: one point, the first click.
2. `updatePlaneRestriction` clears both in-plane directions for one point (upstream PR #2893, commit `cd7f2799d`, 9 September 2026, first in 5.10.0; pinned by `core/test/updatePlaneRestriction.jest.js`, "a single point").
3. `LengthTool.renderAnnotation` filters through `filterAnnotationsForDisplay`, and for a volume viewport `filterAnnotationsWithinSlice` lets an annotation through when its plane restriction has no direction, then tests the slice against the restriction's point.

Read that way, the Length would pass in a pane of ANY orientation whose slice passes through its first clicked point, not only on a plane that contains the whole line. Whether that is what the screen shows is not known: nothing was run, and a tool or OHIF may filter again.

Being settled by a run (workflow `length-on-other-plane-check`, files under `scratch/keepplane/`): real functions and, where possible, real viewports, for 5.x and for the 6.0 branch.

Whatever the run says, the owner's expectation is clear: a Length drawn on axial does not show up on sagittal. That is what `keepViewPlane` gives. Not recorded as decided until the owner says so.

Decided the same day, asked as "In 6.0, a drawn measurement shows only on the plane it was drawn on. Is that what you want?" The owner: "Yeah, I mean if it's a measurement, I mean if you have segmentation it will draw on the other viewports that allow it to draw. But if it's a measurement, all of our measurements are 2D measurements, we don't have a 3D measurement. I mean we have a projection like rectangle start and end, but that's gonna fake in 3D. But most of the other measurements that we have are only that, because what is a length tool in sagittal even? That's like a dot, right? I don't think any other medical imaging viewer does that".

So:

- A measurement is a 2D thing: it is drawn only on the plane it was drawn on. `keepViewPlane` goes in as the proposal has it (DY1). A segmentation is different: it draws in every viewport that may show it.
- The start/end rectangle tools keep their range of slices, as the proposal has them.
- If the run shows that 5.x since 5.10.0 lets a Length through in a pane of another orientation, that is a fault of 5.x, not behaviour to keep, and 6.0 closes it. Whether to tell the author of PR #2893 waits for the run.
- For the SR round: a measurement loaded from an SR as 3D points has no plane of its own; the proposal lets it follow its points. A single point lies in every plane through it, which is right for a point. A loaded Length of two 3D points is the case to look at with the owner's sentence in mind.

### The proposal files: updated from this conversation, as the last step before development

11 December. Asked as "May I update the proposal files from this conversation?" The owner: "Yeah, you can update the proposal but put it at the last thing before we start the development".

- The proposal (the working draft, the team copy, their pages and the slides) is updated here, once, after everything else is settled and before the build starts.
- Until then every change to the proposal is collected in this file. The update also applies the owner's own review comments on the page (`review/comments.json`): remove "Nothing in the library was run for this proposal" (comment 2), say which version "Today" means (comment 3), write the summary's behaviour changes as "5.x: ... 6.0: ..." (comment 5), and answer the reply on comment 5.
- Open from the review page, not yet answered: "what does it mean it never draws contours are we sure about this?" (on the summary's sentence that a 3D viewport never draws contours). To be checked against 5.x by a run or a careful read before it is answered; I have not verified it.

### The order from here

1. Results of the three jobs that are running: the model with the undo decisions and the second plan update; the run that settles whether 5.x draws a Length on another plane.
2. The design round for SR and PMAP in ordinary panes, with the owner's idea for 3D points, then its place in the plan.
3. The plan's remaining edits (Q7's outcome, Q8, Q9, the measurement's plane), checked again.
4. The answer on contours in a 3D viewport.
5. The proposal update, with a review of it.
6. The owner's go.

### The run on the Length and other planes: 5.x has the leak since 5.10.0

11 December, workflow `length-on-other-plane-check`; files under `scratch/keepplane/`; result in `workflow7-result.json`. I ran its Length tests again myself: 5.29.5 passes 4 of 4 (drawn on the other plane), 5.9.1 fails the same 4 (not drawn), the 6.0 branch passes 4 of 4 (drawn); the repository still shows only the owner's one edit.

What ran: real viewport classes (three legacy `VolumeViewport`s in 5.x, three `PlanarViewport`s on the branch), a Length drawn through the tools' real event flow, the real `filterAnnotationsForDisplay`, and the real `LengthTool.renderAnnotation` into the SVG layer of a test page. Not run: a browser, pixels, the DOM mouse listeners, and anything in OHIF.

What it shows:

- 5.10.0 to 5.29.5, and the 6.0 branch: a Length drawn on an axial slice is also drawn in a sagittal and in a coronal pane, on the one slice that passes within half a slice of its FIRST clicked point. It is the whole Length projected onto that plane, with its text box and true length. A Length drawn straight left to right shows in sagittal as a text box with a line of no length. One slice away it is gone.
- 5.9.1 and older: not drawn. So the owner is right about what they have seen: the local OHIF at `/Users/alireza/dev/Viewers` has Cornerstone 5.6.12 installed (and in its built `dist`), although its `package.json` pins 5.12.0. That was checked with grep, not run.
- The cause is PR #2893 (commit `cd7f2799d`, 9 September 2026, first in 5.10.0): `Viewport.getViewReference` now hands the whole reference to `updatePlaneRestriction`, which clears both in-plane directions for one point. Before it, the cleared directions went into a nested object and the outer restriction kept the camera's two.
- The same for Bidirectional, Angle, EllipticalROI, CircleROI and ArrowAnnotate (run), and by reading for the other tools that go through `createAnnotation(evt)`. Not affected (run): Probe, RectangleROI, KeyImage, VideoRedaction, which keep the camera's two directions.
- OHIF adds no second filter (read). OHIF upstream master pins 5.12.0, so a build of it with its pinned version would show this.
- A side finding: `isReferenceViewable` answers no for that sagittal pane while the display filter draws there, so jump to measurement does not pick it.

Also: `origin/main` moved during the evening by the harness's own background fetch (reflog, 13:10), from 5.28.1 (`833c0d7f6`) to 5.29.5 (`7a6af7983`). The regression check of the morning read 5.28.1; this run used 5.29.5, 5.10.0 and 5.9.1.

For 6.0 nothing changes: the owner decided a measurement is drawn only on the plane it was drawn on, and DY1's `keepViewPlane` does that. Open: whether the owner wants the same fix in 5.x now, and whether to tell the author of PR #2893.

### A place to try the Length case, and a browser run of it

11 December. The owner: "Tell me where to go to try this in OHIF right now."

- Started for this: the dev server of the OHIF 6.0 checkout (`/Users/alireza/dev/Viewers-cs3d-6`, `db5a0c3e53`), on port 3355, bound to every address, as a background job of this conversation (it ends by itself after two hours; log `scratch/try/ohif6-dev.log`). Command: `TEST_ENV=true APP_CONFIG=config/e2e.js OHIF_PORT=3355 OHIF_OPEN=false pnpm --filter @ohif/app exec rsbuild dev --config ../../rsbuild.config.ts`, with the wrapper `scratch/try/bin/pnpm`. Nothing was installed and the checkout is untouched.
- Link: `http://10.0.0.87:3355/viewer/ohif?StudyInstanceUIDs=1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785` (answers 200 from the Dell).
- Run in a real browser (headless Chromium, `scratch/try/probe.js`): MPR, a Length drawn on the axial pane ("54.4 mm"). The sagittal pane drew nothing before; moved to the plane through the Length's first point it drew the Length with its text, and so did the coronal pane; one slice away it was gone. So on the 6.0 branch the leak is now seen in OHIF itself, not only in a test harness.
- The public demos do not help: `viewer.ohif.org` carries the call from before PR #2893 (its script passes `target.planeRestriction`), so it does not have the leak; for `viewer-dev.ohif.org` I could not find the code in the scripts I downloaded. The owner's local OHIF master has Cornerstone 5.6.12 installed, so it does not have it either.

### The leak of PR #2893: fixed in 6.0 only, for now

11 December. Asked as "Should the leak also be fixed in 5.x, as its own small pull request?" after the owner asked which PR added it (#2893, Bill Wallace, 9 September 2026, first in 5.10.0) and whether it is a bug and what other apps do (MITK keeps a measurement on its plane; 3D Slicer shows where a line crosses a slice; nothing found that projects a line onto a slice through its first point). The owner: "lets fix it in 6.x for now".

- No pull request for 5.x for now. 6.0 closes it with `keepViewPlane` (DY1), as already planned.
- I contact nobody about the PR; telling its author is the owner's.

### A lock ends redo, like any new action: decided

11 December. Asked as "After you lock something, should redo be gone, as after any other new action?" The owner: "yes lock is a action".

- A lock or unlock made with `recordHistory` is a push, and a push ends redo. In 5.x a lock is no step, so there Ctrl+Y after a lock still brings back what was undone; in 6.0 it does not. Named in the guide and in §5.4. (The plan's S15, answer (a).)
- By the same words, OHIF's own lock icons, for a segment and for a measurement, pass `recordHistory`: a lock the user makes in the panel is a step. (The plan's S12, answer (a). The model's sequences 81, 126 and 149 lock with no step and are restated.)

### Six small edge cases of the undo decisions: the recommended answer taken, not asked

Told to the owner on 11 December as "six small edge cases... I'm taking the recommended answer for each"; the owner did not object. None changes what an OHIF user sees in OHIF's first step. They stay listed in the plan's section 13.2 so that the owner can still change one:

| Plan | Case | Answer taken |
|---|---|---|
| S13 | A lock call with `recordHistory` on an item that already has that state | no step, no event, redo stays |
| S14 | A user's lock step inside a read that an app later locks with no step | the lock step is not held by the read's lock; the read's own steps are |
| S16 | Other readers' preview steps when `collections.remove` empties the undo list | kept |
| S17 | What `DefaultHistoryMemo.undo()` and `redo()` return | `true` when something moved, `false` otherwise (5.x returns nothing, and no 5.x caller reads it) |
| S18 | A background job that ends while an app's group is open | it waits for the group's end and lands as its own step |
| S19 | How far OHIF's Backspace reaches when it deletes | the collections the pane edits |

Not asked and still at their stages in the plan, with the plan's recommendation: S9 (how a job notices its segmentation changed: the fingerprint, which keeps the agreed rows) and S11 (the 3D texture of a hidden Labelmap is freed).

Coming, after a check against 5.x: S10, what a 3D viewport and a pane drawn from images draw by default for a segmentation, together with the owner's review question on "never draws contours".

## The undo decisions on the model, and the second plan update (11 December, evening)

Workflow `undo-round-two-and-plan`; result in `workflow6-result.json`. What I ran myself afterwards: `undo-model-v34` gives 1212 of 1212 by default (the 1,160 old checks and 52 new ones in 12 new sequences, 495 to 506); with `UNDO37B=0` it gives 1158 of 1160, as version 33; with `UNDO37B=0 GLOBALUNDO37=0` it gives 1160 of 1160, as version 32. The plan's tables: `scratch/verify_plan7.py` prints 187 packages, 63 waves, 530 needs, no problem. The plan page is rebuilt.

- The plan: 187 packages (153 in Cornerstone, 34 in the OHIF lane), 63 waves, 94 at two agents; the copy from before is `implementation-plan.before-undo-round.md`; its Appendix G lists the changes. Two packages are new: HS12 (the lock calls take `recordHistory`) and OH33 (OHIF's lock icons pass it). Two readers found 20 problems in the update and a second writer fixed them.
- The attack on the decisions found nothing that breaks them. It added rules, now in the plan (R84 and around it):
  - Only a lock that code set holds an undo step. A lock the undo list set (a lock step, or Ctrl+Z or Ctrl+Y of one) holds none, so Ctrl+Z is never stuck at a lock the user made.
  - A lock step lists no item and names no collection, so no lock holds it, including the one it takes back; it applies only while its item is there and the lock is as the step left it.
  - `undoIf` stays a plain pop for code: it skips the hook. `undo()` and `redo()` are Ctrl+Z and Ctrl+Y.
  - A step an app pushes on `DefaultHistoryMemo` keeps its lock check: the hook reads its `collectionId` and `changes`.
  - OHIF's own step names the active pane when that pane shows the measurement's frame of reference, else the first pane that does, as 5.x searches. Without this, an undo of a panel delete could scroll no view.
  - OHIF's record of a measurement follows the library's lock event, or a click on the eye would lock again what Ctrl+Z unlocked.
  - A preview step goes first only when it is newer than the next step of the list, held or not.
- Open for the owner, listed in the plan's section 13: Q10 (the public names the plan adds that the proposal does not have, to confirm before the build), and two cases of a lock at a sign-off (S20, S21).
- Still to apply to the plan, in one pass with the SR and PMAP round: S12 and S15 as decided, the six edge cases, Q7, Q8, both halves of Q9, and the measurement's plane.

## What a 3D viewport draws for a segmentation: the check (11 December, evening)

Workflow `segmentation-in-3d-check`; result in `workflow8-result.json`; files under `scratch/seg3d/`. The 5.x library (5.29.5) and the 6.0 branch were RUN under jest with real viewport classes (the add-on's worker conversions were a stand-in; no pixels). OHIF on the 6.0 branch was RUN in a browser against the dev server. OHIF on 5.x was READ. The proposal's two defaults are not built, so what they would do is READ.

The owner's review question, "what does it mean it never draws contours are we sure about this?":

- In 6.0 as proposed, and on the branch already: a 3D viewport draws no contour lines. Contour data reaches 3D only as a surface.
- In 5.x a 3D viewport can draw contour lines, by accident: only for contours imported from a set, only while the 3D camera looks exactly along their normal (a turn of 3 degrees removes all of them), and then every contour of the set at once. When the 3D viewport is the first to draw the set, it stamps its own normal on the contours and the axial pane then draws none. OHIF users never see lines in 3D: its 3D camera is coronal and its 3D tool group only rotates, zooms and pans.
- OHIF on 5.x and on the branch show the same pictures. A SEG or a Labelmap is a surface in every 3D layout. An RTSTRUCT is a surface in "3D four up" and "MPR + 3D", and is NOT visible in "3D only", "3D main" and "3D primary" (seen in the browser on the branch: the 3D pane holds only a Contour representation and draws nothing).

What the proposal's two defaults (P1: a 3D viewport draws surfaces only unless a representation setting says otherwise; P2: a pane drawn from its images draws a surface as its cut) would change:

- For OHIF, with its planned step that gives every 3D pane `representation: Surface`: the same pictures as today, and the RTSTRUCT becomes visible in "3D only", "3D main" and "3D primary". Better than 5.x. Without that step nothing would be drawn in 3D, so the step is required, not optional.
- For another app: the type it passed at the add moves into the record's `representation`. Four pictures of 5.x would go, and by rule R83 each needs the owner's word:
  1. Contour data drawn as a volume-rendered Labelmap in 3D (type Labelmap with the add-on). The branch does it today. P1 says contour data only as a surface.
  2. Contour lines over a 3D view, in the accidental case above.
  3. A whole, unclipped surface drawn on a pane that shows images (5.x mounts the mesh with no clipping plane). P2 draws only its cut.
  4. Surface data drawn as a Labelmap in 3D with the add-on. The proposal does not say.
- Also found: the plan's example for S10 ("a SEG on a 3D viewport shows its surface ... unless the record sets representation") disagrees with the proposal's table, where a Labelmap in 3D is not drawn without a setting. To correct in the plan.

To ask the owner, one at a time, after the names: whether `representation: Labelmap` in 3D keeps drawing contour and surface data as a Labelmap (covers 1 and 4; my recommendation: keep, the branch already does it); whether the accidental contour lines in 3D may go (2; recommendation: yes); whether a surface on a pane of images becomes its cut (3).

## The SR and PMAP round (11 December, evening)

Workflow `sr-pmap-round`: a map (`maps/ohif-sr-pmap.md`), a design (`sr-round/design.md`, with `design.before-repair.md`), two attacks (17 problems, all held and all repaired), result in `workflow9-result.json`. The map's author drove the 6.0 OHIF in a browser while the server on 3355 was up (the `run-*.json` files in `sr-round/`); the attackers only read, because the server had stopped.

A correction of what I told the owner. I said a loaded SR point is drawn as a small cross with its label, by OHIF's `SRPointTool`, and asked whether it should keep that look; the owner said yes. That was wrong. Run on the branch: in stock OHIF a loaded SR point is a Probe, a small circle with its voxel index and pixel value. `SRPointTool` is registered, but no stock code makes an `SRPoint`; it appears only if an app renames tool types in `onBeforeSRHydration`. The owner's yes was to "nothing changes on screen", so the question has to be put again with the right picture.

The design in short:

- An SR still enters through OHIF's `dicom-sr` module, which tells a text SR from a measurement SR. A measurement SR opens in an ordinary pane. Its stored measurements are one collection, shown as `'view'`, dashed through `setCollectionStyles`; the pane also lists the page's reads as `'view'`, so a loaded SEG still shows under them as in 5.x. `SRToolGroup` stays (window on the left button, drawing tools off), and only its dashed tool-group style goes. Arrows, badge and prompt move to the ordinary pane.
- A 3D point is stored with its frame of reference, its position and a plane restriction from its points, and no volume; the scope places it (the owner's idea). OHIF keeps its own record of the series for its panel and tracking.
- A PMAP opens in an ordinary pane as a colour layer with its colour map, opacity mapping, window, loading text and notice; `dicom-pmap` stays as the entry and renders the ordinary viewport.
- Every open of an SR, SEG, RTSTRUCT or PMAP first does what Esc does.
- Cornerstone gets no new name: only EF3, the port of a released 5.x fix of the Probe's voxel index.
- Packages: EF3 (small, library), OH34 (pins and loader fixes), OH35 (3D points by scope), OH36 (the SR in an ordinary pane), OH37 (the PMAP in an ordinary pane); OH9, OH22, OH26, OH27 change. With them the plan would be 192 packages and 65 waves.
- Four differences from 5.x that the design names: the Probe's count for a 3D point reads (151, 173, 13) where master reads (151, 173, 5), the same voxel; a row click replaces an SR or SEG pane; the PMAP pane's tool group in MPR; a locked report that Ctrl+Z does not bring back.

Found on the way (map, run unless said): two SR loads at once add each display item twice, which the plan's R7 would turn into a throw (OH34 fixes it before then); the dashed look covers lines and polylines only, ellipses are solid; on a fresh page of the basic route an SR cannot be loaded at all; the proposal's own text keeps OHIF's `volumeId` on a loaded 3D point, which would hide it on other series (the owner's idea removes that); `/Users/alireza/dev/Viewers` is at beta.56, older than the 6.0 branch's base.

For the owner, from the design:

1. A Length saved in a report as two 3D points has no image and no plane. Loaded, should it show on every view whose plane contains the whole line? Recommended yes (5.x in volume views, read).
2. After a report is loaded, should a marked point keep looking as it does: a small circle with its pixel position and value? Recommended yes. (The corrected question.)
3. and 4. settled by rule R83, not asked: at the end of a reading a measurement the user locked is removed with the others, as in 5.x; right after Yes, Ctrl+Z takes back the loaded measurements one at a time, as in 5.x (except for a report locked under `disableEditing`, which gets no steps).

## Answers of the evening of 11 December, after the three checks

### Q10. The six names the plan adds: final as written

Asked as "Are these six new names fine as they are?" The owner: "yes, next question". Final: `collections.cancel({ viewportId })`, `segmentation.hasPreview()`, `utilities.getViewportDimensionGroup(...)`, polySeg's `convertPolylinesToSurface`, `Memo.segments`, and `ctrlKey`, `shiftKey`, `altKey`, `metaKey` and `repeat` on the key events (with `ToolAction.repeat`).

### A Length loaded as two 3D points: nothing new, one test

The owner asked whether OHIF or Cornerstone supports it today. What I read (not run): the Length adapter can save as 3D points (`is3DMeasurement`), the report reader loads them and builds the plane restriction from the points (`processSCOORD3DGroup`), the same in 5.x and on the branch, and OHIF saves a measurement with no image in its 3D group; the only test of the 3D path is `Scoord3dProbe`, a point. Asked as "Keep today's behaviour for a Length loaded as two 3D points, and just add a test for it?" The owner: "agree nothing new just no regression".

- Nothing is designed for it. The SR work adds one test that saves and loads such a Length and pins what happens. A fault it shows goes to the owner then.

### Taken from the same words, not asked again

"Nothing new, just no regression" also settles two points that were waiting:

- A loaded SR point keeps the look it has today in stock OHIF: a Probe, a small circle with its pixel position and value. (My earlier question about a cross rested on a wrong fact; the owner's yes there was to "nothing changes on screen".)
- `representation: Labelmap` in a 3D viewport keeps drawing contour data and surface data as a Labelmap through the add-on, as 5.x and the branch do. The proposal's sentence "contour data only as a surface" is narrowed to the default, when nothing is set.

### Contour lines over a 3D view: they go in 6.0

Asked as "May the contour lines that 5.x sometimes draws over a 3D view go away in 6.0?" The owner: "Yes". 6.0 never draws contour lines in a 3D viewport; contour data shows there as a surface. The 5.x picture was a fault (only with the camera exactly along the contours' normal, the whole set at once, and it could blank the axial pane), and the branch already draws none.

### A surface on a 2D pane: its cut, always

I asked this badly, as a difference between a "stack viewport" and a "volume viewport". The owner: "we don't have any more stacked view ... Everything is a 2D rendering in Cornerstone 6 now." So there is one rule for the one 2D viewport of 6.0: a segmentation drawn as Surface on a 2D pane shows its cut on the slice, whether the pane draws from its images or from its volume. The 5.x `StackViewport` picture, the whole unclipped mesh over an image, does not come back. Drawing surface data as Contour through the add-on is separate and stays; the branch already does it for a pane drawn from images, where 5.x drew nothing.

Lesson for how to ask: never frame a 6.0 question with 5.x's stack and volume viewports. 6.0 has one 2D viewport.

### An app's lock wins over the user's lock step

Asked as "If an app locks a read at sign-off, can the user's Ctrl+Z still unlock it?" The owner: "no".

- The plan's S21, answer (b): when an app locks, with no `recordHistory`, something the user had locked with a step, the lock counts as the app's from then on. The user's lock step changes nothing afterwards, and the read's steps wait until the app unlocks.
- By the same principle I take S20, answer (b): after the user's recorded unlock of an app's lock is undone, the lock is the app's again and holds the read's steps. This narrows the plan's rule R84 ("only a lock that code set holds a step"): a lock that code set stays code's when Ctrl+Z puts it back.
- Neither has run on a model yet. Both go onto a copy of `undo-model-v34` (with sequences 81, 126 and 149 restated for S12) before the proposal is updated.

## The third plan update (11 December, about 20:00)

Workflow `plan-third-update`; result in `workflow10-result.json`. The plan now holds this evening's answers and the SR and PMAP design: 192 packages (154 in Cornerstone, 38 in the OHIF lane), 65 waves, 97 at two agents; the copy from before is `implementation-plan.before-third-update.md`; its Appendix H lists the changes. Two readers found 18 problems; the repair fixed them and, while there, applied the answers given during the run (the six names, the Length as 3D points, the 3D viewport points, the app's lock). My table check prints 192 packages, 65 waves, 549 needs, no problem, and the page is rebuilt.

Open in the plan after it: the go (Q1); four small differences from 5.x that the SR design names (S27 to S30); the staged ones (S5 to S9, S11, the cut points).

Of those four, taken without asking: S30, the PMAP pane keeps the pane's own tool group, so in MPR it keeps its crosshairs, where 5.x's PMAP viewport dropped to the default group; nothing is lost. To settle by a run, not by asking: S27, the Probe's label after a jump to a 3D point (workflow `model-v35-and-probe-label`). To ask the owner: S28 and S29.

Started: `undo-model-v35` with the last lock rules (S12 restated, S20 and S21 with answer (b), the three "stuck" cases), and an attack on it.

## The lock rules on the model, and the Probe's label run on 5.x (11 December, night)

Workflow `model-v35-and-probe-label`; result in `workflow11-result.json`. I ran `undo-model-v35` myself: 1260 of 1260 by default, 1212 of 1212 with `LOCKS37C=0`. No test server was left running.

### S27, the Probe's label: settled by a run, 6.0 shows what 5.x shows

Run on OHIF master `6fe59945a0` with Cornerstone 5.18.3 (served from `/Users/alireza/dev/Viewers-base`; `/Users/alireza/dev/Viewers` cannot be served, its installed packages are older than its source): after Yes and a click on the point's row the label reads (151, 173, 5) 291, and the second point (166, 197, 7) 291, as the test expects. It is the same voxel as the 6.0 pane's place 13: the two sides count the same 19 images in opposite directions. By rule R83, 6.0 shows 5.x's label. One small rule in the Probe does it: for an annotation that names no image, the third number is the image's place in the order a volume of the pane's images would take. OHIF and its test do not change. Not asked.

### The lock rules: one hole found, one rule closes it

`undo-model-v35` holds the lock decisions (S12, S20 and S21 with answer (b), the three "stuck" cases). The attack on it found one hole: when code changes a lock and changes it back, the step's test "the lock is as I left it" is fooled, so Ctrl+Y could lift an app's new sign-off, and Ctrl+Z could bring back a lock the app had already lifted and then stay stuck. One rule closes both and is the owner's "an app's lock wins" made general: any lock call with no `recordHistory` ends the undo list's older lock steps on that lock. Run in memory by the attacker: every check but one stays as it was. It also found that stock OHIF would turn the user's own measurement lock into an app's lock at the next click on the eye (the eye's write-back locks with no `recordHistory`); OHIF's fix is to write the lock back only when it differs, and then with `recordHistory`. Both go into `undo-model-v36` and into the plan's fourth update (workflow `model-v36-and-plan-fourth-update`, running).

### S29. A row click while the only pane shows an SR: as 5.x

Asked as "When you click a measurement's row and the only pane on screen is showing an SR, what should happen?" I recommended the 6.0 design's behaviour. The owner: "No regression from 5 which means no for sr".

- The report stays in the pane, and the pane moves to the measurement's image, as 5.x does. The SR design's fallback, which put the measurement's series into the pane in place of the report, is dropped. The same for a SEG pane before Yes: it keeps the SEG and moves, as 5.x's SEG viewport does.
- OH22 and OH36 change accordingly; the SR design's section on the jump fallback is to be rewritten before it is built.

### S28. Ctrl+Z after Untrack All or a Save under `disableEditing`: as 5.x, by the same words

Not asked: "no regression from 5" settles it. In 5.x Ctrl+Z after Untrack All or a Save brings back the user's own measurements and the report's, the report's still locked. 6.0 does the same. The SR design had left the report's measurements without a step, because a step under a lock that code set would stop Ctrl+Z. How OHIF records that removal so that its undo puts the locked measurements back without getting held has to be worked out on the model before it is built; it is OHIF's own lock and OHIF's own step, so it may record both the unlock and the lock with `recordHistory` inside its group.

So the working rule for anything the SR and PMAP design calls "a difference from 5.x": it is not accepted unless the owner says so. Two were accepted because nothing is lost (the PMAP pane keeps its tool group; the Probe's label is made the same as 5.x).

## The final lock rules and the fourth plan update (11 December, late)

Workflow `model-v36-and-plan-fourth-update`; result in `workflow12-result.json`. What I ran myself: `undo-model-v36` gives 1287 of 1287 by default and 1260 of 1260 with `LOCKS37D=0` (as version 35). The plan's table check prints 192 packages, 65 waves, 549 needs, no problem; the page is rebuilt. The copy of the plan from before is `implementation-plan.before-fourth-update.md`.

- The model now has the rule that closes the hole: every lock call of code ends the undo list's older lock steps on that lock. Its writer also searched every order of up to six operations (the user's lock and unlock, the app's lock and unlock, an edit, Ctrl+Z, Ctrl+Y) on a measurement, a segment and a read: 137,256 orders, none with a problem. Run on version 35's rules the same search finds the holes, so it can find them.
- One point came out of it, settled by rule R83 and not asked: a lock call on an annotation that is not in the store. In 5.x the UID goes on the lock list, so the annotation arrives, or comes back after an undo, locked. The plan keeps that (its S31, option (b), the default by R83); it still has to run on a model, which is K7's work in the first wave.
- The plan holds the answers given during the run where the reader found them in this file. It lists as open only: the go; S31 if the owner prefers the other answer; two "only if K7 cannot match 5.x" cases for a report locked under `disableEditing`; the staged ones.

## Pushing, and the OHIF remote (11 December, late)

The owner, while the proposal update was running: "At the end push all the branches we are working on along with proposal and plan and anything we have created as final artifact to upstream branches and give me a prompt i give another agent to analyze your proposal and work and give us feedback". Asked where the documents go and whether the decisions file, which quotes the owner word for word, may be public: "yes it is fine push to final repo. btw i don't want you to work on sedgih/viewer i want you to work on ohif/viewers and same branch forget about my own".

- At the end, the final documents are committed into `feat/slice-first-step-1` of Cornerstone, in one folder, and pushed to `cornerstonejs/cornerstone3D`: the proposal with its page and slides, the plan with its page, this decisions file as it is, the SR and PMAP design, the area maps, and the undo model. Scratch files, backups, old drafts and agent logs stay out. The owner's uncommitted edit in `packages/tools/examples/mprFromStack/index.ts` is not touched.
- OHIF: the working branch is `feat/cornerstone3d-6` on `OHIF/Viewers`, not on the fork `sedghi/Viewers`. Read on the remote: `OHIF/Viewers` has it at `f373e4ca6` (27 November); the local branch is one commit ahead (`db5a0c3e53`), a fast-forward. At the end that one commit is pushed there. The plan's OHIF lane works on that remote from then on.
- Then: a prompt for another agent to review the proposal and the work.

## The proposal update (night of 11 to 12 December)

Workflow `proposal-update`, 16 agents; result in `workflow13-result.json`; working files in `~/cs6-api-backup/overlays/vdp/proposal-update/` (backups of the document, its page, the deck and draft 37 in `backup/`; the change list; the wording sheet `canon.md`).

- The team copy `viewport-display-proposal.md` is now the document of record: 7,963 lines, about 188,000 words (it was 7,598 lines). It was split into ten parts, rewritten by eight writers from a change list of about 360 entries, joined, reviewed three ways (against this file, for agreement between sections, for the rules of writing and the owner's page comments: 61 problems) and repaired (all 61). The page is rebuilt, and so is the owner's review page.
- My own checks afterwards: none of the old names is left (the seven `collections` undo calls, `setCollectionToolStyles`, `getViewportIds(`, `'itemLocked'`, `itemValue`, `getItems`), no "time point", no "as today"; "stack viewport" and "volume viewport" stand only where 5.x is described; the model's numbers read 326 sequences and 1,287 checks, as `undo-model-v36` gives them.
- The slide deck has 28 slides (one new, for SR and PMAP). Its reader found 17 problems after the last writer; they were fixed in a separate pass (below).
- Not done by it: draft 37 (the copy with history) was not updated; the team copy replaces it.
- Three things it left for the owner: whether `Segmentation.activeSegmentIndex` and the `dimensionGroupNumber` option of `utilities.getVolumeViewReferenceId` are final names; the name of a new `IslandRemoval` option; and whether 6.0 may remove `LabelmapBaseTool.previewData`, `hasPreviewData()` and `shouldResolvePreviewRequests()`.
- Two rules taken under R83 have not run on the model: the restore that gives the step's dimension group to the volume, and the SEG open that calls `collections.cancel`. The document says so in its model section.

