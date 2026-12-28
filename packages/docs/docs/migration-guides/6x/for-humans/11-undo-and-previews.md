---
id: undo-and-previews
title: Undo and previews
summary: One list of steps holds strokes, predictions, decisions, contours and measurements. Undo takes them back in the order in which the user saw them.
---

# Undo and previews

## What held 5.x back

In 5.x each tool kept its own undo steps. Deleting or clearing a segment could
be undone only if your code had asked for it, and a change by your own code
needed a step that you built yourself. A user who pressed Ctrl+Z could not
tell what would happen.

In 6.0 there is one list of steps for the whole viewer. What the user saw
last goes first, whatever made it.

![A brush stroke, a prediction and Accept are three steps. The first Undo opens the preview again, the second removes the prediction, and the third removes the stroke. Redo goes the other way without running the model.](./diagrams/undo-timeline.svg)

```ts
const history = utilities.HistoryMemo.DefaultHistoryMemo;

history.undo();
history.redo();
```

Update your buttons when the answer can have changed:

```ts
eventTarget.addEventListener(CoreEnums.Events.UNDO_STATE_CHANGED, () => {
  undoButton.disabled = !history.canUndo;
  redoButton.disabled = !history.canRedo;
});
```

Shortcuts are up to you. `hotkeys.bind(viewerElement)` gives the usual ones:
Ctrl or Cmd+Z, Redo, Enter to accept and Escape to cancel.

## What takes a step

| Action                                                                    | Steps                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------ |
| A stroke, an eraser, a scissors cut                                       | One, with everything it took from other segments |
| A brush click that accepts its own preview                                | One                                              |
| `modifySegment`, or a whole group with `modifySegments`                   | One                                              |
| A prediction that shows as a preview, touched or not                      | One                                              |
| Accept, or Reject                                                         | One                                              |
| Add, delete, copy, clear, rename or recolor a segment                     | One                                              |
| A contour command, with the slices that interpolation filled in           | One                                              |
| Moving the pointer, a calculation that shows nothing, a cancelled request | None                                             |
| Loading with `addSegmentations` or `updateSegmentations`                  | None                                             |

**Segment calls always record.** 5.x had a `recordHistory` option on some of
them. Remove it:

```ts title="5.x"
// Undo works only because of the option
segmentation.removeSegment('organs', 3, { recordHistory: true });
```

```ts
// Always one step
segmentation.removeSegment('organs', 3);
```

These calls carry out a wish of the user. Do not load a file with them, or the
user can undo a part of the import. Load everything at once instead:

```ts
// Rows, labels and colors of a file: no step
segmentation.addSegmentations([
  {
    segmentationId: 'organs',
    segments: { 1: { label: 'Liver', color: [165, 110, 200] } },
    representation,
  },
]);
```

**Annotation calls record when you ask.** Applications use the same calls to
load a report and to carry out a wish of the user, and only you know which
one it is. This holds for `addAnnotation`, `addAnnotations`,
`updateAnnotationData`, `removeAnnotation`, `copyAnnotations` and
`setAnnotationLabel`.

```ts
// From a report: no step
annotation.state.addAnnotation(record);

// The user pressed Delete: one step
annotation.state.removeAnnotation(annotationUID, { recordHistory: true });
```

What the user draws with a tool is always a step.

## Show a proposal first

A preview shows a result in every matching viewport without storing it.
Measurements and exports do not see it.

```ts
await segmentation.modifySegment(
  tumor,
  'set',
  ({ mask, dimensions, signal }) => runModel(mask, dimensions, signal),
  { viewport, preview: true }
);
```

```ts
// The buttons of the user
acceptButton.onclick = () => segmentation.getPreview(viewport)?.accept();
rejectButton.onclick = () => segmentation.getPreview(viewport)?.reject();
```

- **What you see is what Accept stores.** The preview also shows what the
  other segments will lose.
- **The user can correct it** with a preview brush. Each correction is a step.
  A new prediction replaces an untouched one, but never the user's work: it
  is refused with the reason `maskPending`.
- **Undo of Accept opens the preview again,** with the corrections. The model
  does not run again.
- **Get the preview anew each time.** After an Undo, a Redo, a lock or an
  unlock, call `getPreview(viewport)` again. An old object does nothing.

### Locks and previews

A lock can come or go while a preview is open. The panes follow at once, and
Accept stores exactly what they show.

- **A result from a model or from your code** keeps the part under the lock in
  mind. Unlock the segment and that part shows again, also after Undo of an
  Accept that could store only a part.
- **A brush stroke** leaves out what is locked while the user draws. That part
  does not come back later.
- If a lock covers everything, Accept returns `false` and the preview stays
  open.

## When Undo does something else than you expect

- **It stops at a locked segment.** If a step would change a locked or
  read-only segment, Undo returns `false`. It does not skip to an older step,
  because that would mix up the order. Unlock the segment to go on.
- **It keeps newer writes of your code.** If you wrote some of the same voxels
  directly after the stroke, Undo takes back the rest of the stroke. If you
  replaced all of it, the step is gone and the press goes to the next one.
- **It ends with the data.** After `unload`, or when your application gives a
  mask other images, the steps that belong to the old data are removed.
- **The list has an end.** It holds 50 steps, and an untouched prediction
  counts as one. If your application predicts on every scroll, give it more
  room at startup. Setting the size clears the list.

```ts
utilities.HistoryMemo.DefaultHistoryMemo.size = 200;
```

More steps keep more memory: a step holds the voxels it changed.

## Your own actions in the same list

Push a memo for a change that only your application knows, such as a report
field. Change your data in `restoreMemo`, and tell your listeners in
`onRestored`, which runs when the whole step is back.

```ts
const before = report.status;
report.status = 'reviewed';
history.push({
  id: 'report-status',
  operationType: 'report',
  restoreMemo: (undo) => {
    report.status = undo ? before : 'reviewed';
  },
  onRestored: () => refreshReport(),
});
```

To tie several changes to one press, record them as a group:

```ts
history.startGroupRecording();
try {
  annotation.get(annotationUID)?.lock();
  liver.lock();
} finally {
  history.endGroupRecording();
}
```

While a group is open, Undo is off, so always close it in `finally`. Do not
wait for a model inside a group. Use
[`modifySegments`](./10-edit-segments.md#change-several-segments-together)
for several segments of one result.
