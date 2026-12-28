---
id: synchronizers
title: Synchronizers
summary: Mechanism for coordinating actions across multiple viewports, enabling synchronization of camera position, windowing levels, and other visualization parameters
---

# Synchronizers

Synchronizers can be used to link particular actions across viewports (e.g. sync pan/zoom interaction), but they can also be used to tie any callback to a particular event. Synchronizers require:

- An [`Event`](/docs/api/core/namespaces/Enums/enumerations/Events) to listen for
- A function to call when that event is raised on a source viewport
- An array of `source` viewports
- An array of `target` viewports

The provided function receives the event, source viewports, and target viewports, and is often used to check “some value” on the source viewport. The function then updates the target viewports, often using public API exposed by the core library, to match that state/value.

## Usage

The `SynchronizerManager` exposes similar API to that of the `ToolGroupManager`. A
created Synchronizer has methods like `addTarget`, `addSource`, `add` (which adds
the viewport as a "source" and a "target"), and equivalent `remove*` methods.

Synchronizers will self-remove sources/targets if the viewport becomes disabled.
Synchronizers also expose a `disabled` flag that can be used to temporarily prevent
synchronization.

```js
import { Enums } from '@cornerstonejs/core';
import { SynchronizerManager } from '@cornerstonejs/tools';

const cameraPositionSynchronizer = SynchronizerManager.createSynchronizer(
  'synchronizerName',
  Enums.Events.CAMERA_MODIFIED,
  (
    synchronizerInstance,
    sourceViewport,
    targetViewport,
    cameraModifiedEvent
  ) => {
    // Synchronization logic should go here
  }
);

// Add viewports to synchronize
const firstViewport = { renderingEngineId, viewportId };
const secondViewport = {
  /* */
};

cameraPositionSynchronizer.addSource(firstViewport);
cameraPositionSynchronizer.addTarget(secondViewport);
```

### Choose the event

`CAMERA_MODIFIED` and `NEW_IMAGE` fire at different moments. A stack fires
`CAMERA_MODIFIED` when the user asks for an image, and `NEW_IMAGE` when the image
shows. A synchronizer that follows slices needs the second one. A synchronizer
that follows both the zoom and the slice listens to both:

```js
const followSource = SynchronizerManager.createSynchronizer(
  'followSource',
  Enums.Events.CAMERA_MODIFIED,
  (synchronizer, source, target, event) => {
    // A sharper stage of the same image moves nobody
    if (event.detail.cause === 'betterStage') return;
    // Synchronization logic
  },
  { auxiliaryEvents: [{ name: Enums.Events.NEW_IMAGE }] }
);
```

Both events have a `cause` in their detail:

| Event             | `cause`          | Meaning                                                            |
| ----------------- | ---------------- | ------------------------------------------------------------------ |
| `CAMERA_MODIFIED` | `'view'`         | The user or your code changed the view                             |
|                   | `'imageRequest'` | A stack was asked for another image. The picture is still the same |
|                   | `'mount'`        | The viewport shows a new display set                               |
|                   | `'resize'`       | The element changed its size                                       |
| `NEW_IMAGE`       | `'navigation'`   | Another image, slice or frame shows                                |
|                   | `'mount'`        | The first image of a display set shows                             |
|                   | `'betterStage'`  | The same image shows in a better quality                           |

A viewport that opens or changes its size joins its group. It takes the view of
the group and does not give its own to the others.

### Built-in Synchronizers

These synchronizers can be used right away. Create them with the functions of
`synchronizers`:

| Function                           | Links                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `createCameraPositionSynchronizer` | Position in space, with zoom and pan                                             |
| `createImageSliceSynchronizer`     | The slice only. Each viewport keeps its zoom                                     |
| `createZoomPanSynchronizer`        | Zoom and pan only                                                                |
| `createViewFramingSynchronizer`    | The [framing](../cornerstone-core/viewportReferencePresentation.md#view-framing) |
| `createSlabThicknessSynchronizer`  | The slab thickness                                                               |
| `createVOISynchronizer`            | The window, and the colormap if you ask for it                                   |

A target that is closed or not enabled yet is skipped. The other targets still
follow.

#### Position Synchronizer

It synchronize the camera properties including the zoom, pan and scrolling between the viewports.

```js
const ctAxial = {
  viewportId: VIEWPORT_IDS.CT.AXIAL,
  type: ViewportType.PLANAR,
  element,
  defaultOptions: {
    orientation: Enums.OrientationAxis.AXIAL,
  },
};

const ptAxial = {
  viewportId: VIEWPORT_IDS.PT.AXIAL,
  type: ViewportType.PLANAR,
  element,
  defaultOptions: {
    orientation: Enums.OrientationAxis.AXIAL,
    background: [1, 1, 1],
  },
};

const axialSync = synchronizers.createCameraPositionSynchronizer('axialSync');

[ctAxial, ptAxial].forEach(({ viewportId }) => {
  axialSync.add({ renderingEngineId, viewportId });
});
```

When the source changes, all the target viewports follow its position, zoom and pan. A scroll moves them once, when the image of the source is there. If that image fails to load, nothing moves. A viewport that is added with `syncPan: false` or `syncZoom: false` keeps its own pan or zoom, and does not give it to the others.

Synchronizers should avoid treating `ICamera` as a universal state object: a
6.0 viewport has no `getCamera` and `setCamera`. Read the portable framing through
`viewportProjection.getFraming(sourceViewport, { selector })`, translate it
for the target with `viewportProjection.withFraming(targetViewport,
framing)`, and then apply the returned native state with
`targetViewport.setViewState(nextViewState)`. The projection service is pure and
does not mutate either viewport.

#### VOI Synchronizer

It synchronizes the VOI between the viewports. For instance, if in the 3x3 layout of PET/CT, the CT image contrast gets manipulated, we want the fusion viewports to reflect the change as well.

```js
const ctWLSync = synchronizers.createVOISynchronizer('ctWLSync', {
  syncInvertState: true,
  syncColormap: false,
});

ctViewports.forEach((viewport) => {
  const { renderingEngineId, viewportId } = viewport;
  ctWLSync.addSource({ renderingEngineId, viewportId });
});

fusionViewports.forEach((viewport) => {
  const { renderingEngineId, viewportId } = viewport;
  ctWLSync.addTarget({ renderingEngineId, viewportId });
});
```

Internally, `voiSyncCallback` runs after the `DISPLAY_SET_APPEARANCE_CHANGED`
event. It copies what a caller set or reset (`cause` `'edit'` or `'reset'`),
never the window of a mount or of a scroll: the window, the invert with
`syncInvertState`, and the colormap and the opacity with `syncColormap`.
