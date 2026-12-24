---
id: render-a-series
title: Render a Series
summary: Tutorial that shows a series of medical images in a Cornerstone3D planar viewport, turns the viewport to another plane, and shows two planes side by side
---

# Render a Series

In this tutorial, you will learn how to show a series of images in a
viewport, turn that viewport to another plane, and show two planes side by
side.

## Preface

In order to render a series we need:

- run initializers for the libraries
- an `element` (HTMLDivElement) for each viewport
- the path to the images (`imageId`s).

## Implementation

We have already stored images on a server for the purpose of this tutorial.

### Step 1: Initialize the libraries

```js
import { init as coreInit } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';

await coreInit();
await dicomImageLoaderInit();
```

### Step 2: Create a viewport

First let's create an HTML element and style it to look like a viewport.

```js
const content = document.getElementById('content');
const element = document.createElement('div');

element.style.width = '500px';
element.style.height = '500px';

content.appendChild(element);
```

Next, we need a `renderingEngine`.

```js
const renderingEngineId = 'myRenderingEngine';
const renderingEngine = new RenderingEngine(renderingEngineId);
```

We can then create a `viewport` inside the renderingEngine by using the
`enableElement` API. A planar viewport (`PLANAR`) shows a series in the plane
in which its images were acquired, or in any other plane.

```ts
const viewportId = 'CT';

renderingEngine.enableElement({
  viewportId,
  element,
  type: Enums.ViewportType.PLANAR,
});

const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
```

`getViewport` returns a viewport of any kind. In TypeScript, name the
`PlanarViewport` class of `@cornerstonejs/core`, as here, to call the methods
that only a planar viewport has, such as `setOrientation` in step 4. In
JavaScript, leave out `<PlanarViewport>`.

### Step 3: Show the series

A viewport shows display sets. We register the images of the series once as a
display set, under an id that we choose, and then show that display set in the
viewport.

:::info
The imageIds that we use here are generated using the `createImageIdsAndCacheMetaData` function.

```js
const imageIds = await createImageIdsAndCacheMetaData({
  StudyInstanceUID:
    '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
  SeriesInstanceUID:
    '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
});
```

:::

```js
const displaySetId = 'ct';

displaySetRegistry.add(displaySetId, { imageIds });

await viewport.setDisplaySets({
  displaySetId,
  options: { initialImageIdIndex: 60 },
});

viewport.render();
```

A display set shown without an orientation is in its **acquisition plane**,
the plane in which its images were acquired: axial for this CT. The
`initialImageIdIndex` option chooses the image that is shown first.

![](../assets/tutorial-basic-stack.png)

### Step 4: Turn to another plane

The same viewport shows any other plane. Turn it with `setOrientation`:

```js
viewport.setOrientation(Enums.OrientationAxis.SAGITTAL);
```

A plane other than the acquisition plane is a **reformat**, cut from the
volume that the images form. The viewport creates that volume and loads its
images by itself, so the sagittal plane fills in as the images arrive. To go
back, turn the viewport to `Enums.OrientationAxis.ACQUISITION`.

:::note Tip
A reformat needs images that form a regular grid.
`viewport.canRenderOrientation(Enums.OrientationAxis.SAGITTAL)` tells
beforehand whether the viewport can show that plane, for example to turn on a
menu of planes.
:::

### Step 5: Two planes side by side

For multiplanar reformatting (MPR), show the same display set in two
viewports, each in its own plane. Start from two elements in a row instead of
one:

```js
const content = document.getElementById('content');

const viewportGrid = document.createElement('div');
viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

// element for the acquisition plane
const element1 = document.createElement('div');
element1.style.width = '500px';
element1.style.height = '500px';

// element for the sagittal plane
const element2 = document.createElement('div');
element2.style.width = '500px';
element2.style.height = '500px';

viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);

content.appendChild(viewportGrid);
```

Create both viewports at once with the `setViewports` API.

```js
const viewportId1 = 'CT_ACQUISITION';
const viewportId2 = 'CT_SAGITTAL';

renderingEngine.setViewports([
  {
    viewportId: viewportId1,
    element: element1,
    type: Enums.ViewportType.PLANAR,
  },
  {
    viewportId: viewportId2,
    element: element2,
    type: Enums.ViewportType.PLANAR,
  },
]);
```

Then show the display set in both. The `orientation` option names the plane
of a viewport; without it, a viewport shows the acquisition plane, as in step 3.

```js
const acquisitionViewport = renderingEngine.getViewport(viewportId1);
const sagittalViewport = renderingEngine.getViewport(viewportId2);

await Promise.all([
  acquisitionViewport.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 60 },
  }),
  sagittalViewport.setDisplaySets({
    displaySetId,
    options: { orientation: Enums.OrientationAxis.SAGITTAL },
  }),
]);

renderingEngine.renderViewports([viewportId1, viewportId2]);
```

The first viewport draws the acquired images. The second cuts its slice from
the volume of the images, which it creates and loads by itself. Each viewport
keeps its own plane: `setOrientation` on one of them leaves the other as it is.

### Step 6 (optional): Create and load the volume yourself

The viewports create and load the volume of the images when a plane needs it.
To start loading the volume earlier, for example while the user still looks at
the acquisition plane, create it yourself with the `volumeLoader` API, under
an id that we choose, and name that id when the display set is registered.

```js
const volumeId = 'myVolume';

// Define a volume in memory
const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });

// Start loading its images
volume.load();

displaySetRegistry.add(displaySetId, { imageIds, volumeId });
```

:::note Important
Defining a volume is not the same as loading it. Without `volume.load()`, the
viewports start the load when they show the volume.
:::

Without the `volumeId` in the registration, the viewports would not use this
volume: they would create another volume of the same images.

The viewports draw each image as it arrives. Wait for the load only if your own
code reads the whole volume, for example for a histogram:

```js
volume.load(() => {
  // The load has ended. It is complete if every image arrived.
  if (volume.loadStatus?.loaded) computeHistogram(volume);
});
```

### A 4D series

A 3D volume takes one image for each slice. If the series has several time
points, b-values or cardiac phases, a 3D volume refuses it and names the number
of groups. Ask first, and choose the scheme of the `volumeId`:

```js
const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);

displaySetRegistry.add(
  'series',
  imageIdGroups.length > 1
    ? { imageIds, volumeId: 'cornerstoneStreamingDynamicImageVolume:series' }
    : { imageIds }
);
```

Each viewport then chooses its own group, for example the third:

```js
viewport.setViewState({ dimensionGroupNumber: 3 });
```

## Final code

<details>
<summary>Final code</summary>

```js
import {
  RenderingEngine,
  Enums,
  init as coreInit,
  displaySetRegistry,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import { createImageIdsAndCacheMetaData } from '../../../../utils/demo/helpers';

const content = document.getElementById('content');

const viewportGrid = document.createElement('div');
viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

// element for the acquisition plane
const element1 = document.createElement('div');
element1.style.width = '500px';
element1.style.height = '500px';

// element for the sagittal plane
const element2 = document.createElement('div');
element2.style.width = '500px';
element2.style.height = '500px';

viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);

content.appendChild(viewportGrid);
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  await coreInit();
  await dicomImageLoaderInit();

  // Get Cornerstone imageIds and fetch metadata into RAM
  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  const renderingEngine = new RenderingEngine(renderingEngineId);

  const viewportId1 = 'CT_ACQUISITION';
  const viewportId2 = 'CT_SAGITTAL';

  renderingEngine.setViewports([
    {
      viewportId: viewportId1,
      element: element1,
      type: Enums.ViewportType.PLANAR,
    },
    {
      viewportId: viewportId2,
      element: element2,
      type: Enums.ViewportType.PLANAR,
    },
  ]);

  // Register the images once, under an id that we choose
  const displaySetId = 'ct';

  displaySetRegistry.add(displaySetId, { imageIds });

  const acquisitionViewport = renderingEngine.getViewport(viewportId1);
  const sagittalViewport = renderingEngine.getViewport(viewportId2);

  await Promise.all([
    acquisitionViewport.setDisplaySets({
      displaySetId,
      options: { initialImageIdIndex: 60 },
    }),
    sagittalViewport.setDisplaySets({
      displaySetId,
      options: { orientation: Enums.OrientationAxis.SAGITTAL },
    }),
  ]);

  renderingEngine.renderViewports([viewportId1, viewportId2]);
}

run();
```

</details>

You should see the following:

<div style={{width:"75%"}}>

![](../assets/tutorial-render-a-series.png)

</div>

## Read more

Learn more about:

- [imageId](../concepts/cornerstone-core/imageId.md)
- [display sets](../concepts/cornerstone-metadata/display-sets.md)
- [rendering engine](../concepts/cornerstone-core/renderingEngine.md)
- [viewport](../concepts/cornerstone-core/viewports.md)
- [volumes](../concepts/cornerstone-core/volumes.md)
- [loading and memory](../migration-guides/6x/for-humans/12-loading-and-memory.md): when a volume is complete, and what the cache keeps

To load one image, then the series, and change the plane in one viewport,
please visit the <a href="/live-examples/basicPlanar.html" target="_blank">Basic Planar Viewport</a> example page.
For more controls of a planar viewport, visit <a href="/live-examples/stackAPI.html" target="_blank">Source image controls</a>
on the acquisition plane and <a href="/live-examples/volumeAPI.html" target="_blank">Reconstructed slice controls</a> on a reformat.

:::note Tip

- Visit [Examples](../examples.md) page to see how to run the examples locally.

:::
