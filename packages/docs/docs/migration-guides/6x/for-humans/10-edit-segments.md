---
id: edit-segments
title: Edit segments from your application
summary: One call stores the result of an algorithm, a server or a model in a segment. It follows the same rules as the brush for overlap, locks, previews and undo.
---

# Edit segments from your application

## What held 5.x back

In 5.x your code wrote the voxels itself. It had to find the right mask
images, keep locked segments and neighbors intact, tell the viewports and
build its own undo step:

```ts title="5.x"
// Write each voxel, record undo, fire the event. Locks are up to you.
const memo = LabelmapMemo.createLabelmapMemo('organs', voxelManager);
for (const index of tumorVoxels) {
  memo.voxelManager.setAtIndex(index, 3);
}
if (memo.commitMemo()) DefaultHistoryMemo.push(memo);
triggerSegmentationDataModified('organs');
```

In 6.0 there is one editor. Tools and applications use it alike:

```ts
// Store a finished result in the tumor segment
async function storeTumor(result: Uint8Array) {
  const tumor = segmentation.get('organs')?.segment(3);
  if (!tumor) return false;
  return segmentation.modifySegment(tumor, 'set', { grid: ct, data: result });
}
```

Locks, overlap, layers, all viewports and undo are taken care of.

## Segmentation and segment

- A **segmentation** is what the user loads, hides or removes as a whole. For
  example, `organs`.
- A **segment** is one structure in it: liver (1), spleen (2), tumor (3).

An edit always names one segment. You pass the live object from
`segmentation.get(id)?.segment(index)`, not a pair of IDs. If somebody deletes
the segment, the object is refused, even when a new segment has the same
number by then. So a late result can never land in the wrong structure.

## Add, remove or set

| Operation  | Your segment                            | Other segments                                            |
| ---------- | --------------------------------------- | --------------------------------------------------------- |
| `'add'`    | Gains the marked voxels, keeps the rest | Can lose marked voxels, see [overlap](#overlap-and-locks) |
| `'remove'` | Loses the marked voxels                 | Stay as they are                                          |
| `'set'`    | Becomes exactly the given shape         | Can lose voxels inside the new shape                      |

```ts
await segmentation.modifySegment(liver, 'add', { grid: ct, data });
await segmentation.modifySegment(liver, 'remove', { grid: ct, data });
await segmentation.modifySegment(liver, 'set', { grid: ct, data });
```

`'remove'` does not bring back a label that an earlier edit replaced. Undo
does that.

## Say where the voxels are

Your input has two parts: the voxels, and the **grid** they belong to. The
library compares the grid with the mask, so a result for another series or
another resolution is rejected and not stored at a wrong place.

**A whole volume.** Pass the image volume, or an object with the same
`dimensions`, `origin`, `spacing` and `direction`. `data` has one value for
each voxel: 1 inside, 0 outside. Nothing else is allowed.

```ts
// x runs fastest, then y, then the slice
const [width, height, slices] = ct.dimensions;
const marks = new Uint8Array(width * height * slices);
marks[x + y * width + slice * width * height] = 1;

await segmentation.modifySegment(liver, 'add', { grid: ct, data: marks });
```

If your model works on a smaller grid, resample its result to the grid of the
mask first.

**One image, or a few.** Name the images. This also works for an X-ray and for
a series that is no regular volume. `data` then has the size of these images
only, one after the other.

```ts
// Replace the shape on this image. The other slices stay as they are.
await segmentation.modifySegment(liver, 'set', {
  grid: { imageIds: [imageId] },
  data: oneSlice,
});
```

**A small region.** Give `runs` in place of `data`: sorted pairs of a first
voxel and the voxel after the last one. `'add'` and `'remove'` take them.

```ts
// Voxels 120 to 139 and 632 to 651
await segmentation.modifySegment(liver, 'add', {
  grid: ct,
  runs: [120, 140, 632, 652],
});
```

**4D series.** Say which dimension group you mean: pass the `viewport` that
shows it, or `dimensionGroupNumber`. A list of `imageIds` names the group by
itself. Without any of these the edit is refused, so it never lands in the
wrong group.

## Overlap and locks

May a tumor take the voxels of the liver around it, or do both keep them?
`overwriteMode` decides.

![With the mode all, the tumor takes its voxels from the liver, and removing the tumor later leaves a hole. With the mode none, both segments keep the voxels, and removing the tumor later leaves the liver whole.](./diagrams/overwrite-modes.svg)

| `overwriteMode`   | Other segments that can lose voxels                  |
| ----------------- | ---------------------------------------------------- |
| `'all'` (default) | Every unlocked segment, hidden ones too              |
| `'visible'`       | Unlocked segments that show in the viewport you pass |
| `'none'`          | None. Segments can overlap                           |

```ts
// Keep the liver whole under the tumor, for this call only
await segmentation.modifySegment(
  tumor,
  'set',
  { grid: ct, data },
  { overwriteMode: 'none' }
);
```

Set the mode for the whole application, brushes included, at startup:

```ts
init({ segmentation: { overwriteMode: 'none' } });
```

Or let the user choose while the application runs:

```ts
segmentation.setOverwriteMode('none');
```

It holds from the next edit. A stroke in progress, a running calculation and an
open preview keep the mode that they began with.

**A locked segment keeps its voxels in every mode.** If your own segment is
locked, or every marked voxel is, the edit is refused.

A labelmap image holds one number for each voxel. When segments overlap, the
library moves one of them to a labelmap layer of its own. You see no
difference on the screen. If your application reads mask images itself, look
the [layer of the segment](../../../concepts/cornerstone-tools/segmentation/state.md#working-with-stored-data)
up again after an edit.

### Erase one segment, or all of them

These are two different wishes, so they are two different calls:

- **The eraser brush** clears what the user sees under it. It follows
  `overwriteMode`: with `'all'` it clears every unlocked segment, with
  `'visible'` it leaves hidden segments, and with `'none'` it clears only the
  selected segment.
- **`modifySegment` with `'remove'`** clears one segment, in every mode.

To clear several segments from your code, name each of them in a group.

## Change several segments together

A model often returns several organs at once. `modifySegments` checks all of
them before it writes the first voxel. If one input is wrong, nothing is
stored. The group is one undo step.

```ts
await segmentation.modifySegments(
  [
    { target: liver, operation: 'set', input: { grid: ct, data: liverMask } },
    { target: spleen, operation: 'set', input: { grid: ct, data: spleenMask } },
  ],
  { viewport, preview: true }
);
```

All targets belong to one segmentation and one dimension group. The edits
apply in order. If two of them claim a voxel, the later one gets it, unless
the mode is `'none'`.

With `preview: true` the user sees the whole group and accepts or rejects it
as one. See [Undo and previews](./11-undo-and-previews.md).

## Slow models and stale results

A model needs seconds. Meanwhile the user can paint, undo, press Escape or
close the study. A result that was made for the old voxels must not
overwrite the new ones.

```ts title="Avoid"
// The user paints while this runs, and the stroke is lost
const result = await runModel(mask);
await segmentation.modifySegment(tumor, 'set', { grid: ct, data: result });
```

Start the work **inside** the call. Pass a function, and the library watches
the mask while it runs:

```ts
const stored = await segmentation.modifySegment(
  tumor,
  'set',
  ({ mask, dimensions, signal }) => runModel(mask, dimensions, signal),
  { viewport, preview: true }
);
```

- `mask` is a private copy of the segment, 1 inside and 0 outside. You can
  change it or hand it to a worker.
- Return an image of the same size, or `undefined` to stop.
- If anybody changes the mask meanwhile, also another segment or another
  dimension group of it, the result is refused with the reason
  `changedWhileRunning`. Nothing is overwritten. Offer the user to run the
  model again.
- An image of the mask that has arrived with a mark in it by the end counts as
  such a change. Load the mask completely before you start work on it.
- In a 4D series, pass `dimensionGroupNumber` too. Without it the edit follows
  the viewport, so the result is refused when the user goes to another group.
- `signal` aborts when the edit is cancelled, with
  `context.forViewport(viewport).cancel()` or with Escape if you use
  [`hotkeys.bind`](./6-annotations-and-segmentations.md#active-editing-listing-and-previews).
  Give it to `fetch` or to your worker, so the work stops too.

If your code calls `floodFill3dSliceLazy`, the fill stops reading images as
soon as `isCancelled` returns `true`. Discard the result of a cancelled fill
because it may contain only part of the region.

A second argument gives the voxels that other segments hold. For example, grow
a tumor only into free voxels:

```ts
await segmentation.modifySegment(tumor, 'add', async (input, otherSegments) => {
  const taken = otherSegments();
  const grown = await runModel(input.mask, input.dimensions, input.signal);
  return grown.map((value, i) => (taken[i] ? 0 : value));
});
```

## Read the answer

| Answer              | Meaning                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `true`              | Stored, or the preview shows                                                              |
| `false`             | Nothing changed, or the edit was cancelled or refused                                     |
| The promise rejects | The input is wrong: another grid, a value that is not 0 or 1, no viewport for `'visible'` |

Nothing is written in the last two cases. If you registered an interpolation
worker of your own, it gets the whole grid, and every value of its answer must be
0 or 1, also under other segments. Before, a wrong value there was ignored.

To tell the user why an edit was refused, listen once for the whole viewer:

```ts
function onRefused(event: Types.EventTypes.ChangeRefusedEventType) {
  const { reason } = event.detail;
  if (reason === 'locked') showMessage('Unlock the segment first');
  if (reason === 'changedWhileRunning') showMessage('Run the model again');
}
eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, onRefused);
```

The reason `representation` means that the segment is no labelmap, or that the
cache has no room for another layer. Free memory or remove a segmentation, and
try again.

## Coming from 5.x

| 5.x                                                                    | 6.0                                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `LabelmapMemo.createLabelmapMemo` and `DefaultHistoryMemo.push`        | `segmentation.modifySegment`                                                                     |
| A preview through a brush: `tool.addPreview()`, then write voxels      | `modifySegment(…, { viewport, preview: true })`                                                  |
| `recordHistory` on segment calls                                       | Remove it. A segment edit is [always one undo step](./11-undo-and-previews.md#what-takes-a-step) |
| Writing voxels with `setAtIndex` and `triggerSegmentationDataModified` | Still works, without an undo step. Good for loading, not for user actions                        |
