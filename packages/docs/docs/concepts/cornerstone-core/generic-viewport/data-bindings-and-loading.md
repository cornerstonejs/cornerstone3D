---
id: data-bindings-and-loading
title: Data Bindings And Loading
summary: How viewport data providers, bindings, and the appearance of each display set work together
---

# Data Bindings And Loading

The viewports separate loading, binding, viewport navigation, and render
appearance.

The viewport asks its `DataProvider` to load a logical data id. The loaded data
is passed to the selected render path, and the render path returns a
`ViewportDataBinding`. The binding contains the mounted runtime rendering plus
callbacks for view state, appearance, rendering, resize, and cleanup.

## Data Provider

A data provider converts an application-level data id into loaded data. For
planar viewports this may resolve image ids, volumes, acquisition orientation,
metadata, and the internally selected effective render path. The loaded object
describes the data; it does not own viewport navigation.

## Viewport Data Binding

A binding represents one mounted data/render-path pair. It has a role:

- `source` defines the active view used by the viewport.
- `overlay` draws additional data aligned to the source.

Bindings receive `applyViewState(viewState)` whenever the viewport navigation
state changes. This replaces the older `updateCamera()` language because the
binding is applying viewport state, not owning camera truth.

The viewport keeps bindings keyed by display set id. That means tools and
application code can update a single mounted display set without reaching into
actors or mapper objects:

```ts
viewport.setDisplaySetAppearance(petDisplaySetId, {
  visible: false,
});

viewport.render();
```

`reference` is an optional semantic relationship on registered data. It is used
when a binding renders something derived from another object, such as a
segmentation labelmap, volume, image, geometry, or another data id. It is not an
actor id and it is not used as runtime actor identity.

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

## View State and Appearance

Viewport state and the appearance of a display set have different ownership:

- `viewState` is local viewport navigation and layout state.
- `DisplaySetAppearance` is the per-binding appearance such as VOI, opacity,
  colormap, interpolation, visibility, or playback settings.

This split lets one viewport pan, zoom, rotate, and navigate once while multiple
bindings render with their own appearance settings.

## Segmentation Bindings

The segmentation display tool resolves each layer's labelmap data and
mounts a compatible overlay for the source view. Cornerstone selects
the rendering path. The segmentation owns the mask and preview. Each
viewport owns its binding and can draw the same data with a different
orientation or style.

```ts
import { segmentation } from '@cornerstonejs/tools';

const mask = segmentation.get(segmentationId);
mask?.display.forViewport(viewport).setVisible(false);
```

Hiding an overlay leaves the data and other viewports intact. See
[segmentation state](../../cornerstone-tools/segmentation/state.md).

## Loading Flow

The typical flow is:

1. The viewport infers the render path from dataset shape, orientation, and
   rendering configuration.
2. The viewport calls `dataProvider.load(displaySetId, options)` with that internal
   decision.
3. The render path resolver selects the runtime path for the loaded data.
4. The render path mounts runtime resources and returns a binding.
5. The viewport stores the binding with its data id and role.
6. The viewport pushes current `viewState` and the appearance into the
   binding.
7. The binding projects that state into renderer commands during render or
   resize.

The viewport remains the owner of navigation state throughout this flow.
