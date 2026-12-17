---
id: viewports
title: Open a series and change planes
summary: Use one planar viewport type for acquired images and reformats. Register once and select a plane in each pane.
---

# Open a series and change planes

Suppose the left pane shows the acquired CT images and the right pane
shows a sagittal reconstruction. Both start with the same `imageIds`.
The application has already initialized Cornerstone and created a
rendering engine and two HTML elements.

## One series, two views

In 5.x the left pane accepted an image list. The right pane needed a
volume, so the app set up two different loading paths.

```ts title="5.x"
import { Enums, volumeLoader, type Types } from '@cornerstonejs/core';

engine.enableElement({
  viewportId: 'left',
  element: leftElement,
  type: Enums.ViewportType.STACK,
});
engine.enableElement({
  viewportId: 'right',
  element: rightElement,
  type: Enums.ViewportType.ORTHOGRAPHIC,
  defaultOptions: { orientation: Enums.OrientationAxis.SAGITTAL },
});

const left = engine.getViewport<Types.IStackViewport>('left');
const right = engine.getViewport<Types.IVolumeViewport>('right');
await left.setStack(imageIds);

const volumeId = 'cornerstoneStreamingImageVolume:ct';
const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
volume.load();
await right.setVolumes([{ volumeId }]);
engine.renderViewports(['left', 'right']);
```

In 6.0 **register the series once**, then tell each pane how to show it.
A display set ID identifies the data. A viewport ID identifies a place
on screen. Opening a third pane only needs another mount of `'ct'`.

```ts title="6.0"
import {
  Enums,
  displaySetRegistry,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';

displaySetRegistry.add('ct', { imageIds });

function enable(viewportId: string, element: HTMLDivElement) {
  engine.enableElement({
    viewportId,
    element,
    type: Enums.ViewportType.PLANAR,
  });
  return engine.getViewport<PlanarViewport>(viewportId);
}

const left = enable('left', leftElement);
const right = enable('right', rightElement);
await left.setDisplaySets({ displaySetId: 'ct' });
await right.setDisplaySets({
  displaySetId: 'ct',
  options: { orientation: Enums.OrientationAxis.SAGITTAL },
});
engine.renderViewports(['left', 'right']);
```

`'ct'` is a short example ID. Give each distinct display set a stable ID
in your app. Share it across panes. When the last consumer releases it,
the code that registered it can call `displaySetRegistry.remove(id)`.

### Acquisition or axial?

**Acquisition** follows the original images. **Axial** requests an
anatomical plane. On an oblique series these show different pictures.
A fresh planar viewport defaults to acquisition. If you relied on the
5.x orthographic default, specify `Enums.OrientationAxis.AXIAL`.

To return the right pane to the acquired images, keep the same object.

```ts title="6.0"
right.setOrientation(Enums.OrientationAxis.ACQUISITION);
```

A different plane needs enough image geometry to reconstruct it. A
single image can still be displayed even when a sagittal reconstruction
is unavailable. [Try loading one image, then the series](pathname:///live-examples/basicPlanar.html).

## One slice counter

A 5.x viewer that supported both viewport types listened to different
events and read different index fields. Here `showSlice` expects a
one-based number.

```ts title="5.x"
leftElement.addEventListener(Enums.Events.STACK_NEW_IMAGE, (event) => {
  showSlice(
    (event as Types.EventTypes.StackNewImageEvent).detail.imageIdIndex + 1
  );
});
rightElement.addEventListener(Enums.Events.VOLUME_NEW_IMAGE, (event) => {
  showSlice(
    (event as Types.EventTypes.VolumeNewImageEvent).detail.imageIndex + 1
  );
});
```

In 6.0 use the same listener on either element. The index is the slice
in the current plane. In a reconstruction it need not correspond to an
entry in the original `imageIds` array.

```ts title="6.0"
function updateCounter(event: Event) {
  const { sliceIndex } = (event as Types.EventTypes.NewImageEvent).detail;
  showSlice(sliceIndex + 1);
}

leftElement.addEventListener(Enums.Events.NEW_IMAGE, updateCounter);
rightElement.addEventListener(Enums.Events.NEW_IMAGE, updateCounter);
```

The [codemods](../for-agents/3-api-map.md#what-the-codemods-handle) can
convert the input types, straightforward mounts and event names. Review
the source IDs they generate and the fields your listeners read. A branch
that used to test `STACK` versus `ORTHOGRAPHIC` often disappears entirely.

Next, [control the image and compare phases](./2-rendering.md).
