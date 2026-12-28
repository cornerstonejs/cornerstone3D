---
id: api
title: API
summary: Practical viewport API examples for data, overlays, appearance, framing, navigation, and segmentation slice rendering
---

# API

The viewport API is centered on logical display set ids. Register the
display set once, mount it into a viewport, then update view state and the appearance of
each display set independently.

## Create A Planar Viewport

Use `ViewportType.PLANAR` for every 2D view of a series: the acquisition
plane, a reformat, or several planes for MPR. The viewport infers the render
path from the registered dataset shape, requested orientation, rendering
configuration and WebGL support.

```ts
import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  type PlanarViewport,
} from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('renderingEngineId');

renderingEngine.enableElement({
  viewportId: 'CT_AXIAL',
  type: Enums.ViewportType.PLANAR,
  element,
  defaultOptions: {
    background: [0, 0, 0],
  },
});

const viewport = renderingEngine.getViewport<PlanarViewport>('CT_AXIAL');
```

Planar render-path selection is internal. In the acquisition plane the
viewport draws the images as they are, or cuts the slice from the volume of
the images; a reformat, a slab and data registered only as a volume are cut
from the volume. CPU/GPU choice is made by the planar render-path decision
service from runtime rendering configuration and thresholds.

## Show The Acquisition Plane

Register the images in `displaySetRegistry`, then mount them with
`setDisplaySets()`. A mount without an orientation shows the plane the images
were acquired in.

```ts
const ctDisplaySetId = 'ct';

displaySetRegistry.add(ctDisplaySetId, {
  imageIds,
});

await viewport.setDisplaySets({
  displaySetId: ctDisplaySetId,
  options: {
    initialImageIdIndex: 0,
    appearance: { voiRange: { lower: -1500, upper: 2500 } },
  },
});

viewport.render();
```

What is true of the data is registered once; what one viewport wants is said
on its mount: the orientation, the first image
(`initialImageIdIndex`) and the appearance that the display set has from its
first draw (`appearance`). The mount draws once with that appearance and fires
`DISPLAY_SET_APPEARANCE_CHANGED` once, with cause `'mount'`.

`setDisplaySets()` is variadic; the first entry becomes the source binding
unless a role is provided explicitly. Each call replaces all currently mounted
display sets. `setDisplaySets()` with no entry removes every display set from
the viewport.

`setDisplaySets()` and `addDisplaySet()` do not return runtime rendering ids.
Use the `displaySetId` you provided for later appearance updates, removal,
and view-reference operations.

## Show A Reformat

A reformat uses the same display set and the same viewport API. The mount
names an orientation other than `ACQUISITION`, so the viewport cuts the slice
from the volume of the images; in the acquisition plane the viewport decides
by itself whether it draws the images or cuts the slice, and the picture is
the same. A registration can also name the volume in the cache with
`volumeId`, as the overlay below does; the `volumeId` never chooses the path.

```ts
await viewport.setDisplaySets({
  displaySetId: ctDisplaySetId,
  options: {
    orientation: Enums.OrientationAxis.SAGITTAL,
  },
});
```

The same calls work for CPU or GPU volume slicing. Configure CPU/GPU preference
through rendering configuration and thresholds instead of passing a render mode
with the data.

## Add An Overlay

Overlays are additional data bindings mounted with `role: 'overlay'`. They use
the same viewport view state as the source but keep their own appearance.

```ts
const ptDisplaySetId = 'pt-volume-overlay';

displaySetRegistry.add(ptDisplaySetId, {
  imageIds: ptImageIds,
  volumeId: ptVolumeId,
});

await viewport.addDisplaySet(ptDisplaySetId, {
  orientation: Enums.OrientationAxis.SAGITTAL,
  role: 'overlay',
});

viewport.setDisplaySetAppearance(ptDisplaySetId, {
  colormap: {
    name: 'hsv',
  },
  opacity: 0.4,
});

viewport.render();
```

`setDisplaySets()` can also mount source and overlays together:

```ts
await viewport.setDisplaySets(
  {
    displaySetId: ctDisplaySetId,
    options: {
      orientation: Enums.OrientationAxis.SAGITTAL,
      role: 'source',
    },
  },
  {
    displaySetId: ptDisplaySetId,
    options: {
      orientation: Enums.OrientationAxis.SAGITTAL,
      role: 'overlay',
    },
  }
);
```

Use `reference` only when the registered data is semantically derived from
another object. Source images and volumes usually do not need it because
their `displaySetId`, `imageIds`, and optional `volumeId` are already the
public identity.

```ts
displaySetRegistry.add(labelmapDisplaySetId, {
  imageIds: labelmapImageIds,
  reference: {
    kind: 'segmentation',
    segmentationId,
    representationUID,
    labelmapId,
  },
});
```

## Update View State

Navigation and view appearance are separate from per-dataset appearance.
For every viewport, `ViewState` is the only mutable viewport source of
truth. Use `setViewState()` for patches and `updateViewState()` for
read-modify-write changes. Use `resetViewState()` when you want the viewport
family's default navigation reset.

```ts
viewport.setViewState({
  flipHorizontal: true,
  rotation: 90,
});

viewport.updateViewState(({ rotation = 0 }) => ({
  rotation: rotation + 30,
}));

viewport.resetViewState();
```

Use the framing when the input is a portable patch of zoom, pan, rotation
or flips rather than native view state. `setViewFraming` writes it as one
change of the view state. Pass only the keys that change:

```ts
viewport.setViewFraming({ zoom: 1.5, pan: [40, -20] });
viewport.render();
```

Read the framing from the viewport, all of it or the keys of a selector:

```ts
const framing = viewport.getViewFraming({
  pan: true,
  zoom: true,
  rotation: true,
});
```

`viewport.getViewFraming(selector)` and `viewport.setViewFraming(framing)`
replace the `getViewPresentation()` and `setViewPresentation()` of the 5.x
legacy viewports. They call `viewportProjection.getFraming` and
`viewportProjection.withFraming`, which stay public for custom viewport
families, synchronizers and calculations: `withFraming` returns the next
native `ViewState` without applying it.

Use `setImageIdIndex()` for index-style navigation. Where the viewport cuts
the slice from the volume of the images, it resolves the requested index into
a slice point of that volume internally.

```ts
await viewport.setImageIdIndex(viewport.getCurrentImageIdIndex() + 1);
```

The promise resolves with the ID of the image when the image shows. It resolves
with that ID too when the load failed, or when another image was asked for
before this one was loaded, as in a fast scroll. The index changes at once, and
`viewport.getCurrentImageId()` follows with the picture.

In a volume the index counts the slices along the view, which can run against
the order of `viewport.getImageIds()`, and the promise gives `undefined` for a
slice that shows no single image, such as a sagittal cut of axial images. To go
to an image by its ID, use
`viewport.setViewReference({ referencedImageId: imageId })`.

## Update Display Set Appearance

The appearance of a display set is scoped to one mounted display set id. Call
`setDisplaySetAppearance` with just `props` to apply the update to the
current source binding, or with an explicit `displaySetId` to target a
specific binding.

```ts
viewport.setDisplaySetAppearance(ctDisplaySetId, {
  voiRange: { lower: -1500, upper: 2500 },
});

viewport.setDisplaySetAppearance(ptDisplaySetId, {
  visible: false,
});

// Apply to the current source binding when the id is omitted.
viewport.setDisplaySetAppearance({
  voiRange: { lower: -1000, upper: 1000 },
});

viewport.render();
```

This is the preferred place for VOI, opacity, colormap, invert, blend mode,
interpolation, and visibility.

- `voiRange` needs two finite numbers. Anything else is ignored with a warning,
  and the other keys of the call apply.
- A key given as `undefined`, and `resetDisplaySetAppearance()`, go back to the
  look of the data.
- On the display set of a segmentation, only `visible` and `opacity` count. They
  hide or dim the whole mask. Its colors belong to the
  [style of the segmentation](../../cornerstone-tools/segmentation/config.md).

## Labelmap Segmentations

Register a labelmap once. In this example, `maskVolumeId` is an existing
labelmap volume. Compatible panes can display the same data. A pane makes
its only eligible segmentation the editing target. When several qualify,
select one with `context.forViewport(viewport).configure({ activeSegmentationId })`.

```ts
import { segmentation, Enums as ToolEnums } from '@cornerstonejs/tools';

const segmentationId = 'liver';
segmentation.addSegmentations([
  {
    segmentationId,
    representation: {
      type: ToolEnums.SegmentationRepresentations.Labelmap,
      data: { volumeId: maskVolumeId },
    },
  },
]);

const liver = segmentation.get(segmentationId);
if (!liver) throw new Error('Could not register mask');
liver.display.forViewport(viewport).setStyle({ fillAlpha: 0.3 }, 'Labelmap');
```

Tools chooses how to draw the mask for the current view. The brush maps
the pointer to world coordinates and edits the mask on its own grid.
Changing the image texture, orientation or slab depth preserves the edit
target. See [segmentation display and editing](../../../migration-guides/6x/for-agents/6-display-layer.md).

## View References

Use view references when transferring spatial location between viewports or
restoring a remembered view.

```ts
const reference = viewport.getViewReference();

otherViewport.setViewReference(reference);
otherViewport.render();
```

A mount starts at a view reference with the mount option
`initialViewReference`, before its first draw and its first `NEW_IMAGE`. The
reference is judged against the view that the mount shows (its orientation
and the slices of that orientation), with the answer that
`isReferenceViewable(reference, { withNavigation: true })` gives on the
mounted viewport:

```ts
await otherViewport.setDisplaySets({
  displaySetId: ctDisplaySetId,
  options: {
    orientation: Enums.OrientationAxis.SAGITTAL,
    initialViewReference: reference,
  },
});
```

`utilities.getVolumeSliceGrid` gives the slices of a view of a volume before
any viewport shows it: the number of slices, the step, the default slice and
its point, the point of each slice, and a view reference of a slice that a
mount of any volume of the frame of reference takes as
`initialViewReference`. It runs the code of the viewport, and needs the
volume in the cache or only the `imagePlaneModule` metadata of its images:

```ts
const grid = utilities.getVolumeSliceGrid({
  imageIds: ctImageIds,
  orientation: Enums.OrientationAxis.SAGITTAL,
});

grid.numberOfSlices; // getNumberOfSlices() after a mount
grid.defaultSliceIndex; // getSliceIndex() after a mount with no start
grid.getSliceWorldPoint(100); // the focal point of slice 100

await petViewport.setDisplaySets({
  displaySetId: petDisplaySetId,
  options: {
    orientation: Enums.OrientationAxis.SAGITTAL,
    initialViewReference: grid.getViewReference(),
  },
});
```

Use the framing when only pan, zoom, rotation, flips, and display
area should be copied between compatible viewport families. The framing
shape is adapter-specific, so this is appropriate for planar to planar. Do not treat it as a universal cross-family camera copy; use view
references or a synchronizer that explicitly maps scale and position semantics
for that case.

```ts
const framing = viewport.getViewFraming();

if (framing) {
  // The other viewport works out its own scale and position for its size.
  otherViewport.setViewFraming(framing);
  otherViewport.render();
}
```

A synchronizer that decides when to write can compute the view state first
with `viewportProjection.withFraming(otherViewport, framing)`, which changes
nothing, and apply it with `otherViewport.setViewState`.
