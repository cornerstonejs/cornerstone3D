---
id: state
title: State
summary: Register a segmentation once and display it in compatible viewports.
---

# Segmentation state

A segmentation owns its segments and source data. Viewports choose how to
display it. Register the segmentation once, even if three orthogonal panes
and a 3D pane share the data.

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

Images that do not form a regular volume, such as a series with a missing
slice, keep one mask frame for each image. This holds for a labelmap given as
images and for one given as a volume derived from a reconstruction of the
series. A
brush stroke on an acquired image changes the frame of that image. In a pane
that shows the same reconstruction, a stroke changes the frame of the image
drawn at that slice. In any other pane the frame cannot be established, so
the stroke is refused before it writes anything, with a `CHANGE_REFUSED`
event whose reason is `representation`. Edit such a mask on its acquired
images or in a pane of its reconstruction. Missing slices are never filled.

## Working with stored data

```ts
const stored = segmentation.state.getSegmentation('liver');
const index = segmentation.addSegment(
  'liver',
  { label: 'Second lesion' },
  {
    viewport,
    recordHistory: true,
  }
);
if (index !== false) {
  segmentation.updateSegment(
    { segmentationId: 'liver', segmentIndex: index },
    { label: 'Lesion B' },
    { viewport, recordHistory: true }
  );
}
```

Use commands for changes to stored data. A segment index identifies a row
within a segmentation. Overlapping segments can use separate layers and
different stored label values. Use
[editSegmentMask](../../../migration-guides/6x/for-agents/6-display-layer.md#preview-without-changing-stored-pixels)
to compute a mask from the current segment. A preview stays out of committed
pixels and [exports](./saving.md) until the user accepts it.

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
