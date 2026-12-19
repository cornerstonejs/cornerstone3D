---
id: migration
title: Migration
summary: Before and after examples for moving stack, volume, overlay, segmentation, and camera-style code to the viewport APIs
---

# Migration

:::note

This page shows the move from the legacy viewport API of 5.x, which 6.0 removed. For the upgrade to 6.0 see the [6.0 migration guide](../../../migration-guides/6x/index.md), which has the call that replaces each legacy name.

:::

This migration guide is local to the viewport architecture. It is not a
general Cornerstone migration guide.

The goal is to move application code from viewport-class-specific behavior to
logical data ids, inferred render paths, bindings, view state, and the appearance of each display set.

If you need to add custom viewport types from extensions, use `Enums.ViewportTypes`
(register with `registerViewportType`, then `Enums.ViewportTypes.<NAME>`) as
documented in the
[5.x Generic Viewport migration guide](../../../migration-guides/5x/2-generic-viewport.md#extending-viewport-types-new-pattern).

## Stack Or Volume Viewport Selection

Before, the viewport type usually encoded the data shape:

```ts
renderingEngine.enableElement({
  viewportId,
  type: Enums.ViewportType.STACK,
  element,
});

await viewport.setStack(imageIds);
```

```ts
renderingEngine.enableElement({
  viewportId,
  type: Enums.ViewportType.ORTHOGRAPHIC,
  element,
});

await viewport.setVolumes([{ volumeId }]);
```

Now, every 2D view of a series uses `PLANAR`, in the acquisition plane or in
a reformat, and the viewport decides whether it draws the images or cuts the
slice from their volume:

```ts
renderingEngine.enableElement({
  viewportId,
  type: Enums.ViewportType.PLANAR,
  element,
});

const viewport = renderingEngine.getViewport(viewportId) as PlanarViewport;
```

## From `setStack`

Before:

```ts
await stackViewport.setStack(imageIds, 0);
stackViewport.setProperties({
  voiRange: { lower: -1500, upper: 2500 },
});
stackViewport.render();
```

Now:

```ts
const displaySetId = 'ct';

displaySetRegistry.add(displaySetId, {
  imageIds,
});

await viewport.setDisplaySets({
  displaySetId,
  options: {
    initialImageIdIndex: 0,
    appearance: { voiRange: { lower: -1500, upper: 2500 } },
  },
});
viewport.render();
```

## From `setVolumes`

Before:

```ts
await volumeViewport.setVolumes([
  {
    volumeId,
    callback: ({ volumeActor }) => {
      volumeActor.getProperty().setRGBTransferFunction(0, cfun);
    },
  },
]);
```

Now:

```ts
const displaySetId = 'ct';

displaySetRegistry.add(displaySetId, {
  imageIds,
  volumeId,
});

await viewport.setDisplaySets({
  displaySetId,
  options: {
    orientation: Enums.OrientationAxis.AXIAL,
  },
});

viewport.setDisplaySetAppearance(displaySetId, {
  voiRange,
  colormap,
});
viewport.render();
```

## Fusion Overlays

Before, fusion often depended on volume actors, blend mode setup, and renderer
state owned by the viewport:

```ts
await volumeViewport.setVolumes([
  { volumeId: ctVolumeId },
  { volumeId: ptVolumeId },
]);

volumeViewport.setProperties(
  {
    colormap: { name: 'hsv' },
    voiRange: ptVoiRange,
  },
  ptVolumeId
);
```

Now, source and overlay are explicit data bindings:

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

viewport.setDisplaySetAppearance(ptDisplaySetId, {
  colormap: {
    name: 'hsv',
  },
  opacity: 0.4,
});
```

## Adding Overlay Images

Before:

```ts
viewport.addImages([{ imageId }]);
```

Now, prefer registering overlay data and setting the appearance of each display set:

```ts
displaySetRegistry.add(overlayDisplaySetId, {
  imageIds: [imageId],
});

await viewport.addDisplaySet(overlayDisplaySetId, {
  role: 'overlay',
  appearance: { opacity: 0.5, visible: true },
});
```

The compatibility `addImages()` path still exists for image overlays, but new
code should use display set ids and bindings directly.

## VOI, Colormap, Opacity, And Visibility

Before:

```ts
viewport.setProperties({
  voiRange,
  colormap,
  invert: true,
});
```

Now:

```ts
viewport.setDisplaySetAppearance(displaySetId, {
  voiRange,
  colormap,
  invert: true,
  visible: true,
});
```

This makes the appearance explicitly per display set binding, which matters when
the viewport has both source and overlay display sets.

## Pan, Zoom, Rotation, And Flips

Before, code often patched a camera object:

```ts
const camera = viewport.getCamera();

viewport.setCamera({
  ...camera,
  parallelScale: camera.parallelScale * 0.8,
});
```

Now, use semantic viewport APIs:

```ts
viewport.setScale(viewport.getScale() * 1.25);
viewport.setPan([40, -20]);

viewport.updateViewState(({ rotation = 0 }) => ({
  rotation: rotation + 30,
}));

const nextViewState = viewportProjection.withFraming(viewport, {
  rotation: 90,
});

if (nextViewState) {
  viewport.setViewState(nextViewState);
}

viewport.setViewState({ flipHorizontal: true });
viewport.render();
```

The legacy adapters of 5.x ran camera-style calls on these viewports. 6.0
removed them: code uses view state and viewport projection APIs, a viewport has
no `getCamera()` or `setCamera()`, and `getViewPresentation()` and
`setViewPresentation()` are `getViewFraming()` and `setViewFraming()`.

Before:

```ts
const presentation = viewport.getViewPresentation();

viewport.setViewPresentation({
  ...presentation,
  zoom: presentation.zoom * 2,
});
```

Now:

```ts
const framing = viewport.getViewFraming();

viewport.setViewFraming({
  zoom: (framing?.zoom ?? 1) * 2,
});
```

Before:

```ts
viewport.setCamera({
  focalPoint,
  position,
});
```

Now, use a view reference for spatial navigation or a framing patch for
display navigation:

```ts
targetViewport.setViewReference(sourceViewport.getViewReference());
targetViewport.render();
```

```ts
const nextViewState = viewportProjection.withFraming(viewport, {
  zoom: 1.5,
});

if (nextViewState) {
  viewport.setViewState(nextViewState);
}
```

If you are changing a native field such as planar orientation, a video media
anchor, or ECG signal range, update the native view state directly with
`setViewState()` or `updateViewState()`. Use `resetViewState()` for the reset
operation; `resetCamera()` was a member of the legacy viewports, which 6.0
removed.

## Slice Navigation

Before:

```ts
await stackViewport.setImageIdIndex(index);
```

```ts
volumeViewport.setCamera({
  focalPoint,
  position,
});
```

Now:

```ts
await viewport.setImageIdIndex(index);
```

Where the viewport draws its images, this stores an image index. Where it cuts
the slice from the volume of the images, the viewport resolves the index into a
slice point of that volume, so the state has one slice locator.

For spatial navigation across viewports:

```ts
const viewReference = sourceViewport.getViewReference();

targetViewport.setViewReference(viewReference);
targetViewport.render();
```

## Segmentations

In 5.x, applications attached representations to viewports explicitly.
In 6.0, add the data once with `segmentation.addSegmentations`. Each
eligible pane displays it according to scope. A pane makes its only
eligible segmentation the brush target. When several qualify, choose one
with `context.forViewport(viewport).configure({ activeSegmentationId })`.
To change one pane, get the object's display for that viewport.

```ts
import { segmentation } from '@cornerstonejs/tools';

const mask = segmentation.get(segmentationId);
if (!mask) throw new Error('Unknown segmentation');
const local = mask.display.forViewport(viewport);
local.setRepresentation('Labelmap');
local.setStyle({ fillAlpha: 0.3 }, 'Labelmap');
```

Remove any `useSliceRendering` setting. Cornerstone chooses the overlay
rendering path. Hide with `local.setVisible(false)` and return to the
shared eye with `local.resetVisibility()`. To remove an item from a
presentation, use [scope exclusions](../../../migration-guides/6x/for-agents/6-display-layer.md).

## Recommended Migration Order

1. Move the creation of every 5.x stack and orthographic viewport to
   `ViewportType.PLANAR`.
2. Register each source or overlay as a logical display set id.
3. Replace `setStack()` and `setVolumes()` with `setDisplaySets()` or
   `addDisplaySet()`.
4. Move VOI, colormap, opacity, blend mode, and visibility to
   `setDisplaySetAppearance(displaySetId, ...)`.
5. Replace clean-code camera patches with view state, viewport projection, pan,
   zoom, and view reference APIs.
6. Add the segmentation once. Set the active segmentation in each pane
   where you want to edit it.
