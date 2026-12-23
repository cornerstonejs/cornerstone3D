---
id: locking
title: Segment Locking
summary: Feature that prevents modification of specified segments, protecting completed segmentation work from accidental changes during editing
---

# Segment Locking

![](../../../assets/segment-locking.png)

Use the same commands for measurements, segmentations and segments.
A lock button changes the user lock. It affects every pane and participates
in undo. Use `setReadOnly` for a restriction controlled by the application.

```ts
import { context, segmentation, setReadOnly } from '@cornerstonejs/tools';

const target = { segmentationId, segmentIndex };
const view = context.forViewport(viewport);
const segment = segmentation.get(segmentationId)?.segment(segmentIndex);
segment?.lock();
console.log(view.inspect(target)?.locked);
segment?.unlock();

setReadOnly({ segmentationId }, true);
const result = view.check('paint', target);
if (!result.allowed) console.log(result.reason); // readOnly
setReadOnly({ segmentationId }, false);
```

A protected segmentation protects its segments and their contours.
Removing a read-only restriction keeps the user's own locks. To prevent
gestures only in one pane, use `view.configure({ editing: false })`.
See [editing and undo](../../../migration-guides/6x/for-agents/6-display-layer.md#keep-editing-simple).

## A locked segment keeps its voxels

No edit changes the voxels of a locked segment, on any layer: not the brush,
the eraser, the scissors, a prediction, or a call from your application. The
painted segment stops at the edge of the locked one.

Undo respects locks too. If the next step would change a locked segment, Undo
stops there and does not skip to an older step. Unlock the segment to go on.

## Choose which segments an edit may overwrite

`overwriteMode` decides what happens to the other segments under an edit:

| `overwriteMode`   | These lose voxels         | These keep their voxels    |
| ----------------- | ------------------------- | -------------------------- |
| `'all'` (default) | all unlocked segments     | locked segments            |
| `'visible'`       | visible unlocked segments | hidden and locked segments |
| `'none'`          | none                      | every other segment        |

A mask can also have labels that belong to no segment, for example when your
application imports it with only a part of the segment list. `'none'` keeps
those too. The other modes can replace them.

```ts
import { init } from '@cornerstonejs/tools';

init({
  segmentation: { overwriteMode: 'none' },
});
```

This holds for brushes, scissors, thresholds, predictions and
`segmentation.modifySegment`, which can also take a mode for one call.

To change the mode while the application runs, for example with an "Allow
overlap" button, set it again:

```ts
const allowed = segmentation.getOverwriteMode() === 'none';
segmentation.setOverwriteMode(allowed ? 'all' : 'none');
```

The new mode holds from the next edit. Whatever has begun keeps its mode: a
stroke in progress, a running calculation, and a preview until it is accepted
or rejected. The setting is no undo step, and Undo and Redo do not depend on it.

**The eraser follows it too.** With `'all'` it clears every unlocked segment
under it. With `'visible'` it leaves the hidden ones. With `'none'` it clears
only the selected segment.

## Overlapping segments

With `'none'`, a tumor painted inside the liver belongs to both segments. Remove
the tumor later and the liver is still whole. One labelmap image holds one
number for each voxel, so the library moves the painted segment to a labelmap
layer of its own when the overlap starts. The move belongs to the stroke: one
Undo takes back both.

You do not have to prepare anything. If you want the layer earlier, for example
because your application writes its mask images itself, ask for it:

```ts
const labelmapId = segmentation.helpers.moveSegmentToPrivateLabelmap(
  segmentationId,
  segmentIndex
);
```

- The call returns the ID of the layer that holds the segment, or `undefined`
  when the move is refused. A segment that is already alone stays where it is.
- Nothing changes on screen, so the move takes no press of Undo, and Redo keeps
  working. It belongs to the step before it.
- The call triggers `SEGMENTATION_DATA_MODIFIED`.

See [Edit segments](../../../migration-guides/6x/for-humans/10-edit-segments.md)
for examples with each mode.
