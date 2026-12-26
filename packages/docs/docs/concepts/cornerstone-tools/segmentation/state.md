---
id: state
title: State
summary: Register a segmentation once and display it in compatible viewports.
---

# Segmentation state

A **segmentation** is one finding with a list of **segments**. For example,
the segmentation `organs` has the segments 1 (liver) and 2 (spleen). It owns
the voxels, contours or surfaces. Viewports only choose how to display them.
Register the segmentation once, even if three orthogonal panes and a 3D pane
share the data.

## Adding segmentations

For a labelmap given as a volume, first create a derived volume using the
source geometry. A segmentation ID identifies the finding. A volume ID identifies
the cached pixels.

```ts
import { volumeLoader } from '@cornerstonejs/core';
import { context, segmentation, Enums } from '@cornerstonejs/tools';

const labelmap = volumeLoader.createAndCacheDerivedLabelmapVolume(
  sourceVolumeId,
  {
    volumeId: 'liver-pixels',
  }
);

segmentation.addSegmentations([
  {
    segmentationId: 'liver',
    label: 'Liver',
    segments: {
      1: { label: 'Organ', color: [165, 110, 200] },
      2: { label: 'Lesion', color: [33, 194, 162] },
    },
    activeSegmentIndex: 2,
    representation: {
      type: Enums.SegmentationRepresentations.Labelmap,
      data: { volumeId: labelmap.volumeId },
    },
  },
]);
```

For a labelmap given as images, pass
`{ imageIds: labelmapImageIds, referencedImageIds: sourceImageIds }` as the data. For contours, see [contour sets](./contour.md). Keep a
phase-specific import tied to its group with
`source: { displaySetId, dimensionGroupNumber }`. A mask shared across
phases can omit the group. Every segmentation belongs to a collection.
Omit `collectionId` to use `default`.

Loading takes no undo step. Put the segments, labels and colors of a file
into `addSegmentations` or `updateSegmentations`.

### Masks on images that are no regular volume

A series with a missing slice, for example, keeps one mask image for each
source image. Missing slices are never filled. The same holds for a mask of some
slices with others in between.

- A stroke on an acquired image changes the mask image of that image.
- In a pane that shows the reconstruction of the same series, a stroke
  changes the mask image drawn at that slice.
- In a pane of another series, it changes the mask image of the slice that lies
  there.
- Where the pane shows no mask image, as in a gap, on a slice without one or in a
  plane across the images, the stroke is refused before it writes anything.
  `CHANGE_REFUSED` gives the reason `representation`.
- From your code, name the images: `grid: { imageIds }`. See
  [Edit voxels from your application](#edit-voxels-from-your-application).

## Working with stored data

```ts
const stored = segmentation.state.getSegmentation('liver');
const index = segmentation.addSegment(
  'liver',
  { label: 'Second lesion' },
  { viewport }
);
if (index !== false) {
  segmentation.updateSegment(
    { segmentationId: 'liver', segmentIndex: index },
    { label: 'Lesion B' },
    { viewport }
  );
}
```

Each of these calls is one undo step. There is no option to turn that off,
because they are commands of the user. `addSegment`, `removeSegment`,
`copySegment` and `updateSegment` return `false` when the change is refused,
for example by a lock.

A segment index names a row of the segmentation. It is not always the number
in the voxels: overlapping segments, and the 256th segment of an 8-bit mask,
live in another layer with their own stored value. The library makes these
layers. To read mask images yourself, look up the layer of the segment first,
and again after each edit.

```ts
function layerOf(segmentationId: string, segmentIndex: number) {
  const record = segmentation.state.getSegmentation(segmentationId);
  const labelmap = record?.representationData.Labelmap;
  const binding = labelmap?.segmentBindings?.[segmentIndex];
  const layer = binding && labelmap?.labelmaps?.[binding.labelmapId];
  return layer && { imageIds: layer.imageIds, label: binding.labelValue };
}
```

## Edit voxels from your application

Use `segmentation.modifySegment` for the result of an algorithm, a server or
a model. It is the same editor that the brush uses, so locks, overlap, layers
and undo work alike.

```ts
import type { Types as CoreTypes } from '@cornerstonejs/core';

async function addRegion(ct: CoreTypes.IImageVolume, data: Uint8Array) {
  // The live segment. If somebody deletes it, this handle is refused.
  const lesion = segmentation.get('liver')?.segment(2);
  if (!lesion) return false;
  // 1 inside and 0 outside, one value for each voxel of the grid.
  return segmentation.modifySegment(lesion, 'add', { grid: ct, data });
}
```

[Edit segments](../../../migration-guides/6x/for-humans/10-edit-segments.md)
explains `'add'`, `'remove'` and `'set'`, overlap, single images, groups and
slow models. A preview stays out of the stored voxels and of
[exports](./saving.md) until the user accepts it.

## Viewports

A compatible viewport displays the source representation automatically.
Choose a different representation when the data or the required conversion
is available. For example, in a 3D viewport with surface data or PolySeg
installed, request a surface.

```ts
const view = context.forViewport(volumeViewport3D);
const target = { segmentationId: 'liver' };
const surface = segmentation
  .get(target.segmentationId)
  ?.display.forViewport(volumeViewport3D);
surface?.setRepresentation('Surface');
const row = view.inspect(target);
if (!row?.visible) console.log(row?.reason);
```

Use `surface?.resetRepresentation()` to resume the inherited choice.
`surface?.setVisible(false)` hides the overlay in one pane.
Check `segmentation.removeSegmentation('liver')` before dropping a row.
Protection on a segment can block the deletion. For teardown, use
`unload({ segmentationId: 'liver' })` to release it from all panes.
See [styles and colors](./config.md) and
[display scopes](../../../migration-guides/6x/for-agents/6-display-layer.md).
