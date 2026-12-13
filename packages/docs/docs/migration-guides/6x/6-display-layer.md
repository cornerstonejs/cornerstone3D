---
id: viewport-display
title: Measurements, segmentations and viewport display
summary: Set scope, choose a collection, compare two phases of one volume and move 5.x panels and tools to display.
---

# Measurements, segmentations and viewport display

A length drawn in phase 10 should follow you to another pane showing phase 10.
A second pane showing phase 20 should stay clear. You can get that behavior
by setting the phase **on each viewport**. You do not have to copy the volume,
register overlays in both panes or handle scroll events to hide the length.

```ts
import { display, annotation, segmentation, Enums } from '@cornerstonejs/tools';

leftViewport.setViewState({ dimensionGroupNumber: 10 });
rightViewport.setViewState({ dimensionGroupNumber: 20 });
leftViewport.render();
rightViewport.render();

const left = display.forViewport(leftViewport);
const right = display.forViewport(rightViewport);
```

Use a loaded dynamic volume that has at least 20 groups. Group numbers start
at 1. A pane with no choice follows the volume. Setting the volume's group
is still useful for synchronized panes. A fixed planar or 3D view can show
a different group. The displayed group determines sampling, painting and
statistics. Undo follows the original pixels even if you scroll away.

When the rendering engine and viewport IDs are all you have, use
`display.forViewport({ renderingEngineId, viewportId })`. Two engines can
have the same viewport ID. Obtain a new binding after a viewport is disabled
and recreated. A lookup by viewport ID alone returns `undefined` if two engines
have that ID. Pass both IDs to `getEnabledElementByIds(viewportId, renderingEngineId)`
and `ToolGroupManager.getToolGroupForViewport(viewportId, renderingEngineId)`.
A single tool group can include panes with the same ID in different engines.

## Choose what travels between panes

Start with the defaults. To let the right pane compare measurements from
other phases of the same series, change one line.

```ts
right.update({ scope: { measurement: ['displaySet'] } });
```

| Kind | Default scope keys | Result |
| --- | --- | --- |
| `measurement` | `['displaySet', 'dimensionGroup']` | Follow the source display set and phase. |
| `contour` | `['dimensionGroup']` | Check each segmentation contour at its own phase. |
| `labelmap` | `['dimensionGroup']` | Show a phase-specific mask at its phase. A shared mask can be shown across phases. |

All configured keys have to match the same source in a fusion. A static
source does not supply a phase. The frame of reference and spatial checks
still apply when the list is empty. A length on a different slice can
belong in the panel while it is outside the image. A contour used for a
measurement follows `measurement`. A contour that belongs to a segment
follows `contour`.

```ts
// Require the same source for a segmentation as well.
left.update({
  scope: {
    labelmap: ['displaySet', 'dimensionGroup'],
    contour: ['displaySet', 'dimensionGroup'],
  },
});

// Give the right pane the inherited measurement scope again.
right.update({ scope: { measurement: null } });
```

On import, keep the image reference and frame of reference. When a loader
changes, two image IDs with the same underlying URI still match. An old
display set ID alone cannot identify a series after the registry is cleared.
The registry indexes the frames when the viewport reads the display set.
If you replace IDs in place without changing the length of the array,
register the display set again with `displaySetRegistry.add`.
A point with only a frame of reference can appear on any series in that
frame. Images without a real frame of reference match by source, even if
the viewport gives them a different local ID.
Supply `metadata.displaySetId` and `metadata.dimensionGroupNumber` on
a measurement or contour when known. A mask for one phase can declare
`source: { displaySetId, dimensionGroupNumber: 10 }`. Leave out the
group for a static mask shared across phases. A dynamic labelmap can
hold separate pixels for each group it covers. For a mask that covers
groups 10 and 20 of a registered 20-group study, keep the original
references. The mask is absent on group 11. Selecting 20 reads that
group's pixels, even if this is only the second group in the mask.

Widening a scope changes which findings you see. It does not duplicate or resample their data.

### Add an application key

For example, let a measurement follow the study visit across registered
series. Supply a stable value for each known display set. A resolver sees
source identifiers on both the finding and the viewport.

```ts
const visits = new Map([['ct-a', 'baseline'], ['pet-a', 'baseline'], ['ct-b', 'week-6']]);
const removeVisit = display.addScopeKey('visit', ({ displaySetId }) =>
  displaySetId ? visits.get(displaySetId) : undefined
);
right.update({ scope: { measurement: ['visit', 'dimensionGroup'] } });

// When closing this comparison, release the key after its last use.
right.update({ scope: { measurement: null } });
removeVisit();
```

`undefined` means that the key supplies no constraint on the finding,
or that no source in the pane has this information. In a fusion with
known values, a source missing the value cannot match a known finding
by itself. If unknown data must stay apart, return explicit IDs for it.
An unregistered key in a new setting throws. Removing a key still in use
makes the affected match fail.

For a custom key that compares cardiac phases across two series,
use `displaySetId` and `dimensionGroupNumber` together. Group 10 on one
cine and group 12 on another can both mean end systole. For a dynamic
labelmap the callback receives the group that the pane will draw.
A mask shared across the entire cine has no group.

## One collection is enough for most applications

Every finding has a collection. New work goes into `default` automatically.
No collection setup or `drawTo` is needed for a single reader.
For independent readings you can choose who can edit in each pane.

```ts
left.set({ collections: { alice: 'edit', bob: 'view' } });
right.set({ collections: { alice: 'view', bob: 'edit' } });

const uid = annotation.state.addAnnotation(lengthRecord, { viewport: leftViewport });
if (uid) {
  console.log(left.inspect({ annotationUID: uid })?.collectionId); // alice
}
```

- `edit` allows changes from this pane. `view` shows the findings but refuses
  edits here. `hidden` excludes them. Unlisted collections are hidden unless
  you supply a fallback such as `'*': 'view'`. Include `default` in the map
  to keep showing earlier work.
- A collection map replaces the previous map. With several editable
  destinations, set `drawTo`. An editable `default` takes precedence when
  there is no usable preference. With no unambiguous destination,
  `view.drawTo` is `undefined` and `view.check('create')` explains why.
- Existing findings keep their owner. New contours on an existing segment
  belong to its segmentation. A display scope and the drawing destination
  serve separate purposes.
- For a detached import use `{ collectionId: 'alice' }`. For user gestures
  pass the viewport so the pane's rules apply. Tool state such as a
  crosshair does not belong to a reader.

```ts
left.update({ collections: { alice: 'edit', bob: 'edit' }, drawTo: 'bob' });
if (left.check('create').allowed) {
  console.log(left.drawTo); // bob
}
```

## Add the data once

In 5.x applications commonly added a segmentation and attached a
representation to each viewport. In 6.0, register the data once. Each
compatible 2D viewport displays its chosen representation automatically.
A 3D pane displays surface data by default. Select `'Surface'` to convert
a static labelmap or contours with the add-on, or `'Labelmap'` to draw a
volume texture. A mask with a separate layer per phase needs `'Labelmap'`.
A 3D pane has no slice on which to draw contour lines.

This example uses derived labelmap images for the referenced source images.

```ts
const liver = { segmentationId: 'liver' };
const lesion = { ...liver, segmentIndex: 2 };

segmentation.addSegmentations([{
  ...liver,
  collectionId: 'alice',
  segments: { 2: { label: 'Lesion', color: [38, 219, 180] } },
  activeSegmentIndex: 2,
  representation: {
    type: Enums.SegmentationRepresentations.Labelmap,
    data: { imageIds: labelmapImageIds, referencedImageIds: sourceImageIds },
  },
}]);

left.update({ activeSegmentationId: 'liver' });
left.setStyle('Labelmap', { fillAlpha: 0.35 });
left.setStyle(lesion, { color: [225, 98, 60] });
right.setVisible(lesion, false);
```

Use `segmentation.addSegment` to create a row, `segmentation.updateSegment`
for a label or a stored color, and
`segmentation.segmentIndex.setActiveSegmentIndex(id, index)` to select a
segment. A selected index need not have pixels yet. Do not use the segment
index as a voxel value. Overlapping segments may use different labelmaps
and label values.

```ts
segmentation.updateSegment(lesion, { label: 'Lesion A' }, {
  viewport: leftViewport, recordHistory: true,
});
left.setRepresentation(liver, 'Labelmap');
left.setStyle({ toolName: 'Length' }, { color: 'cyan', lineWidth: 2 });
left.setHighlight(lesion, { fillAlpha: 0.8 });
left.setHighlight(lesion, null);
```

`setRepresentation` picks the representation for a segmentation. It must
be available or computable by the installed add-on. Edit the source
representation. A derived view, such as a surface made from a labelmap,
cannot be painted. A single active segmentation is selected per pane.
Use `renderInactiveSegmentations: false` when a pane should draw only the
active labelmap or contour.

### Measure and export the selected phase

Pass the viewport through to the operation. A viewport can show group 20
while the volume's default remains group 10. In a layered mask, two
different segments can even have the same stored voxel value. Choose a
public segment index and let the library find the layer and voxel value.

```ts
import { utilities as tools } from '@cornerstonejs/tools';
import { adaptersRT } from '@cornerstonejs/adapters';

const mask = segmentation.state.getSegmentation(liver.segmentationId);
if (mask) {
  const result = await tools.segmentation.contourAndFindLargestBidirectional(
    mask,
    { viewport: rightViewport, segmentIndex: 2 }
  );
  if (result) {
    console.log(result.referencedImageId, result.maxMajor);
  }
  const sets = await tools.contours.generateContourSetsFromLabelmap({
    segmentation: mask,
    viewport: rightViewport,
    segmentIndices: [2],
  });
  if (sets.length) {
    const report = await adaptersRT.Cornerstone3D.RTSS.generateRTSSFromLabelmap(
      mask,
      { viewport: rightViewport }
    );
    console.log(report.ROIContourSequence);
  }
}
```

Use `segmentation` in the contour options. The old `segmentations`
field held one object. Omit `segmentIndices` to extract contours for
every non-empty segment. A labelmap export writes all non-empty segments
in the chosen phase. Hiding a segment leaves it in the export.

For a segmentation that may come from contours or a labelmap, use
`await adaptersRT.Cornerstone3D.RTSS.generateRTSSFromRepresentation(mask, { viewport })`.
It chooses the source representation. For stored contours, it preserves
the whole contour set and the image reference of each contour, including
when the pane has a different slice or phase. For labelmaps, `viewport`
chooses the phase as above. Both paths accept a `metadataProvider` with
a `get` method and use it for the header and image references.

For standalone threshold regions, pass the annotations first. The example
uses rectangles from one reading in the right pane. It includes regions
on other slices of that reading. A closed eye only hides a region on screen.

```ts
const regions = right.list('measurement')
  .filter(row => row.collectionId === 'alice')
  .map(row => annotation.state.getAnnotation(row.target.annotationUID))
  .filter((region): region is NonNullable<typeof region> =>
    region?.metadata?.toolName === 'RectangleROIStartEndThreshold'
  );
if (regions.length) {
  const report = adaptersRT.Cornerstone3D.RTSS.generateRTSSFromAnnotations(regions);
  console.log(report.ROIContourSequence);
}
```

The adapter also accepts `RectangleROIThreshold` and
`CircleROIStartEndThreshold`. For an explicit list of stored segmentation
contours use `generateRTSSFromAnnotations(contours, { segmentation: mask })`.
Each contour must belong to that mask. The old positional form
`generateRTSSFromAnnotations(mask, contours, options)` is gone.

## Build a panel from the same decisions as the renderer

```ts
function refresh() {
  for (const row of right.list('measurement')) {
    const record = annotation.state.getAnnotation(row.target.annotationUID);
    console.log(record?.metadata?.toolName, row.eye, row.wouldDraw, row.reason);
  }
}

refresh();
const unsubscribe = right.subscribe(refresh);
// On unmount
unsubscribe();
```

| Question | Call or field |
| --- | --- |
| What is stored, even in other collections? | `display.list()` or `annotation.state.getAnnotations({ collectionId: 'alice' })` |
| What belongs in this pane? | `right.list('measurement')`, `right.list('contour')`, `right.list('segmentation')` or `right.list('segment')` |
| Why is a stored item absent? | `right.inspect(target)` gives `eligible` and `reason`, or `undefined` for a missing target. |
| Is the item's own eye open? | `eye`. Closing a parent's eye leaves each child's choice intact. |
| Do the presentation rules show it? | `visible` includes ancestor eyes, inactive settings and representation checks. |
| Is a measurement on the current slice with a tool that can draw it? | `wouldDraw`, `position` and `reason` |
| Can the user paint here? | `left.check('paint', lesion)` |

```ts
const result = left.check('paint', lesion);
if (!result.allowed) {
  console.log(result.reason);
}
```

A panel can use `check` to disable a command. Each edit checks again,
including when a worker finishes. `display.check` checks the stored target
without a viewport. Use `view.check` for decisions in a pane.

## Set defaults, save a layout and reset a pane

Use `display` for shared settings and `display.forViewport(viewport)` for
local settings. `set` replaces settings at that level. `update` patches
the fields you supply. `null` resumes inheritance. An empty key list
removes scope keys, and an empty collection map hides all collections.

```ts
display.setStyle({ toolName: '*' }, { lineWidth: 2 });
display.setVisible(lesion, true);
right.setVisible(lesion, null);
const layout = right.snapshot();
right.set({});
right.set(layout);
```

`snapshot()` saves local overrides. `snapshot('effective')` includes inherited
settings. They exclude data, highlights, drafts and access restrictions.
To persist measurements, use `annotation.state.save({ collectionId: 'alice' })`
and `annotation.state.restore(snapshot)`. Restore replaces the measurements
matching the saved query. Segmentation data, including its contours, has
its own import and export path. An ordered or overlapping application list
can store annotation UIDs and use `view.setVisible(targets, visible)`.

## Keep editing simple

```ts
// A user clicks the lock button. This action participates in undo.
display.setLocked(lesion, true);
display.setLocked(lesion, false);

// The application opens a signed report.
display.setReadOnly(liver, true);
// When the application allows editing again
display.setReadOnly(liver, false);
```

Either restriction protects the target and its children. An application
can mark a whole reading read-only with `{ collectionId: 'alice' }`.
Opening it for editing preserves the user's locks. An undo or redo that
would change read-only data waits at that step. Once editing reopens, the
same history can continue. Showing a collection in `view` mode in one pane
does not block other panes. Enforce permissions in your own application
and storage layer.

Use `utilities.HistoryMemo.DefaultHistoryMemo` from core for the shared
timeline. `undo(3)` and `redo(3)` apply up to three presses, including
points in an unfinished drawing. Each returns `true` if anything moved
and stops on the first refusal. Check `canUndo` and `canRedo` for the
button states. Pair every `startGroupRecording()` with `endGroupRecording()`
in a `finally` block. The group becomes one undo step when its outermost
call ends. Undo and redo wait while the group is open.

## Preview without changing stored pixels

A preview is a separate draft. A draft can erase and can paint a real
segment numbered 255. Export, statistics and conversion see committed
pixels. To run an operation on a single segment, edit a binary mask. A
worker can take ownership of the supplied copy.

```ts
await segmentation.editSegmentMask(
  lesion,
  ({ mask, dimensions, signal }) => smoothMask(mask, dimensions, signal),
  { viewport: leftViewport, preview: true }
);

if (left.preview.pending) {
  if (accepted) {
    left.preview.accept();
  } else {
    left.preview.reject();
  }
}
```

Return a mask of the same length with values 0 and 1, or `undefined` to
cancel. A preview needs a viewport. Accept rechecks access, ownership and
the target and makes one undoable edit. Reject discards the draft.
For a direct edit, omit `preview` and set `recordHistory: true` if the user
should be able to undo it.

For cleanup, give `utilities.segmentation.IslandRemoval` a separate
binary mask of the prediction. This keeps earlier brush strokes out of
the operation. The low-level helper writes to its input. Its default
fill uses the requested `segmentIndex` and skips occupied voxels.
No label needs to be reserved for a draft.

Use `left.cancel()` for Escape. Before replacing pane contents, call
`left.cancel({ all: true })`. To cancel work on one reading across panes
use `display.cancel({ collectionId: 'alice' })`. Only at the end of its
lifetime, `display.unload({ collectionId: 'alice' })` removes all of that
reading, including protected data, and clears the shared undo history.
The viewport's collection configuration survives a reload.

## Connect navigation and input

Wait for `utilities.jumpToSlice` or `utilities.scroll` from
`@cornerstonejs/core` when loading another stack image. The requested
index changes immediately. The load can end in failure, and a newer jump
can supersede it. A viewport can still show the previous pixels while
its status is `LOADING` or `LOAD_FAILED`. In either case a drawing
check returns `{ allowed: false, reason: 'imageUnavailable' }`.
Retry the same index or navigate to a different image. Use `NEW_IMAGE`
to follow the actual source and `IMAGE_RENDERED` to follow drawing.

Pressing on a moving pane pauses playback before the drawing starts.
This includes playback in a linked pane or in a shared dynamic volume.
Pan, zoom and window level keep playing. When you write a synchronizer
that changes slice position, set `synchronizesPosition: true` in its options.
Listen for `utilities.cine.Events.CLIP_STOPPED` from the tools package on
the playing viewport's element to update your play button.

For a custom key binding, give a drawing first use of Backspace or Delete.
This keeps the key from deleting a selected finding during a drag.
A tool action receives the first keydown by default. Set `repeat: true`
for an action such as moving one slice at a time.

```ts
function deleteSelected(event: KeyboardEvent, annotationUID: string) {
  if (event.repeat || annotation.state.handleBackspace()) {
    return;
  }
  annotation.state.removeAnnotation(annotationUID, {
    viewport: leftViewport,
    recordHistory: true,
  });
}
```

Use `annotation.state.setSliceRange(uid, { start, end }, { viewport })`
on a rectangle or circle threshold ROI. Pass either boundary or both
as world points or coordinates along the ROI axis. The range and its
handles move together in one undo step. The updated contour planes and
image references are ready for export as soon as the call returns, including
after undo or redo. Keep the source loaded to resolve new image references.
Saved annotations no longer keep
`metadata.enabledElement`. A user can close the original viewport. Pass
the viewport that initiated the edit. If you need a compatible pane for
navigation, `tools.getViewportForAnnotation(record)` returns a viewport
or `undefined`.

### Custom tools

- Extend `AnnotationDisplayTool` to draw findings, including linked text.
  Extend `AnnotationTool` for interactive geometry. In a custom tool,
  call `this.createMemo(element, record)` before editing and
  `this.doneEditMemo()` after the final change. For application edits
  use `annotation.state.updateAnnotationData` or
  `annotation.state.removeAnnotation` with `recordHistory: true`.
  The static `createAnnotationMemo` returns a pending step. A caller
  using it directly must check the result and push the memo to
  `utilities.HistoryMemo.DefaultHistoryMemo` from core only if
  `memo.commitMemo?.()` returns true.
- `cancelActiveManipulations(element)` keeps the last geometry of a simple
  measurement. Use `view.cancel()` to discard an unfinished drawing.
  For a new arrow or label, `getTextCallback(reply, detail)` receives
  `detail.signal`. Close the dialog when it aborts. A late reply cannot
  create a finding after cancellation.
- Draw temporary guides with `static annotationKind = 'toolState' as const`.
  Use `static viewportLocal = true` for guides tied to one pane.
  The AI package exports `MarkerIncludeTool`, `MarkerExcludeTool` and
  `BoxPromptTool` for that purpose. Prompts belong to their pending mask.

## Run the migration and verify it

Run [the codemod](./4-upgrade-step-by-step.md#the-codemod) and inspect
the [API map](./3-api-map.md#display-measurement-and-segmentation-apis).
The step rewrites recognized literal calls and reports cases it cannot
resolve. Review these decisions even when the code compiles.

1. Bind a panel to a live viewport. Replace viewport-ID-only calls and
   lists of attached representations. Verify the view after a layout change.
2. Decide whether each old lock was a user action or an application rule.
   Check undo after closing and reopening a report.
3. Move old annotation manager saves to measurement snapshots. Check a
   restore with two readers in the same frame of reference.
4. Move preview accept and reject to the originating view. Export before
   and after accepting and confirm that only committed pixels are saved.
5. Run `pnpm run example viewportDisplay` from the repository. Draw a length
   on the left at 10, move the right pane from 20 to 10, then back to 20.
   Check eyes, painting, undo and the cross-phase measurement control.
