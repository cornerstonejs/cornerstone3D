---
id: pet-ct-fusion
title: PET/CT Fusion
summary: Show a CT, a PET and the PET in color over the CT side by side, link their slices, change the opacity, and read HU and SUV with one measurement
---

# PET/CT Fusion

In this tutorial, you will show a CT and a PET of the same study next to each other,
and the PET in color over the CT. The three views scroll together, and a circle in
the fusion gives the HU of the CT and the SUV of the PET.

## Preface

Start from the [project](./intro.md) of the tutorials, with the file
`src/createImageIds.js` from [Load Images](./load-images.md).

## Implementation

**Register the two series**

```js
const [ctImageIds, ptImageIds] = await Promise.all([
  createImageIds({ ...study, SeriesInstanceUID: ctSeries }),
  createImageIds({ ...study, SeriesInstanceUID: ptSeries }),
]);

displaySetRegistry.add('ct', { imageIds: ctImageIds });
displaySetRegistry.add('pt', { imageIds: ptImageIds });
```

**Ask whether the PET has SUV**

A PET file holds activity, usually in Bq/mL. The image loader turns it into SUV by body
weight, with a factor that Cornerstone3D works out from the headers. Ask for that factor:

```js
const isSUV = ptImageIds.every(
  (imageId) => metaData.get('scalingModule', imageId)?.suvbw
);
```

**Choose how the PET looks**

The appearance belongs to a display set in one viewport, so the same PET can be gray in
one viewport and in color in another one. All values are those of the data, here SUV:

```js
const petWindow = isSUV ? { voiRange: { lower: 0, upper: 5 } } : {};
const petColors = {
  name: 'Black-Body Radiation',
  // Nothing below an SUV of 0.5, everything from 2.5
  ...(isSUV && {
    opacityMapping: [
      { value: 0.5, opacity: 0 },
      { value: 2.5, opacity: 1 },
    ],
  }),
};
```

- `voiRange` is the window.
- `colormap.name` is a preset of vtk.js, such as `hsv`, `jet` or `Black-Body Radiation`.
  Register colors of your own with `utilities.colormap.registerColormap`.
- `colormap.opacityMapping` gives the opacity for a value. It is linear between two points.
- `opacity` scales all of it, from 0 to 1. Without a mapping, the PET covers the CT
  evenly, also where there is no activity.

**Show the PET over the CT**

`setDisplaySets` takes several display sets. The first one is the source, which decides the
plane and the slices. The others are overlays:

```js
await fusion.setDisplaySets(
  { displaySetId: 'ct', options: { appearance: ctLook } },
  {
    displaySetId: 'pt',
    options: {
      role: 'overlay',
      appearance: { ...petWindow, colormap: petColors, opacity: 0.7 },
    },
  }
);
```

The two series can have different voxel sizes. Each one is cut at the same plane.

**Change the opacity**

```js
slider.oninput = () => {
  fusion.setDisplaySetAppearance('pt', { opacity: Number(slider.value) });
  fusion.render();
};
```

**Link the three viewports**

```js
const position = synchronizers.createCameraPositionSynchronizer('position');

viewportIds.forEach((viewportId) =>
  position.add({ renderingEngineId, viewportId })
);
```

## If the PET has no SUV

The factor needs these headers:

- `Units`, and `CorrectedImage` with `ATTN` and `DECY`;
- for `BQML`: the patient weight, the dates and times of the series and the acquisition,
  `DecayCorrection`, and the dose, the half-life and the start time of the
  radiopharmaceutical.

`GML` values are SUV already, and a Philips PET in counts has its own factor in the file.

If something is missing, **there is no factor and no error**. The pixels keep the values
of the file, which are often in the thousands, and the tools print `raw` in place of
`SUV`, or the unit of the file where a viewport draws the acquired images. A window of 0
to 5 then shows a black or a white picture. So ask first, as above, and let the viewport
use the window of the file.

If you know the factor from elsewhere, give it **before** the images load, because the
image loader applies it:

```js
metaData.addProvider((type, imageId) => {
  if (type === 'scalingModule' && ptImageIds.includes(imageId)) {
    return { suvbw: myFactor };
  }
}, 100);
```

See [Custom Metadata Provider](../how-to-guides/custom-metadata-provider.md) and
[Units you can trust](../migration-guides/6x/for-humans/7-measurements.md#units-you-can-trust).

## Final code

<details>
<summary>Final code</summary>

```js
import {
  init as coreInit,
  RenderingEngine,
  Enums,
  displaySetRegistry,
  metaData,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as cornerstoneToolsInit,
  addTool,
  CircleROITool,
  Enums as csToolsEnums,
  StackScrollTool,
  synchronizers,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import { createImageIds } from './createImageIds.js';

const { MouseBindings } = csToolsEnums;

const study = {
  StudyInstanceUID:
    '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
  wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
};
const ctSeries =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561';
const ptSeries =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015';

const content = document.getElementById('content');

const slider = document.createElement('input');
slider.type = 'range';
slider.max = '1';
slider.step = '0.05';
slider.value = '0.7';
content.appendChild(slider);

const viewportGrid = document.createElement('div');
viewportGrid.style.display = 'flex';
content.appendChild(viewportGrid);

const viewportIds = ['CT', 'PET', 'FUSION'];
const elements = viewportIds.map(() => {
  const element = document.createElement('div');

  element.style.width = '450px';
  element.style.height = '450px';
  viewportGrid.appendChild(element);

  return element;
});
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  coreInit();
  dicomImageLoaderInit();
  cornerstoneToolsInit();

  // Register the two series
  const [ctImageIds, ptImageIds] = await Promise.all([
    createImageIds({ ...study, SeriesInstanceUID: ctSeries }),
    createImageIds({ ...study, SeriesInstanceUID: ptSeries }),
  ]);

  displaySetRegistry.add('ct', { imageIds: ctImageIds });
  displaySetRegistry.add('pt', { imageIds: ptImageIds });

  // Three viewports in the coronal plane
  const renderingEngineId = 'myRenderingEngine';
  const renderingEngine = new RenderingEngine(renderingEngineId);

  renderingEngine.setViewports(
    viewportIds.map((viewportId, i) => ({
      viewportId,
      element: elements[i],
      type: Enums.ViewportType.PLANAR,
      defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
    }))
  );

  // The wheel scrolls, the left button measures
  const toolGroup = ToolGroupManager.createToolGroup('myToolGroup');

  addTool(StackScrollTool);
  addTool(CircleROITool);
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addTool(CircleROITool.toolName);
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });
  toolGroup.setToolActive(CircleROITool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });

  const position = synchronizers.createCameraPositionSynchronizer('position');

  viewportIds.forEach((viewportId) => {
    toolGroup.addViewport(viewportId, renderingEngineId);
    position.add({ renderingEngineId, viewportId });
  });

  // Without the headers for SUV, the values are those of the file
  const isSUV = ptImageIds.every(
    (imageId) => metaData.get('scalingModule', imageId)?.suvbw
  );
  const petWindow = isSUV ? { voiRange: { lower: 0, upper: 5 } } : {};
  const petColors = {
    name: 'Black-Body Radiation',
    // Nothing below an SUV of 0.5, everything from 2.5
    ...(isSUV && {
      opacityMapping: [
        { value: 0.5, opacity: 0 },
        { value: 2.5, opacity: 1 },
      ],
    }),
  };
  const ctLook = { voiRange: { lower: -160, upper: 240 } };

  const [ct, pet, fusion] = viewportIds.map((viewportId) =>
    renderingEngine.getViewport(viewportId)
  );

  await Promise.all([
    ct.setDisplaySets({ displaySetId: 'ct', options: { appearance: ctLook } }),
    pet.setDisplaySets({
      displaySetId: 'pt',
      options: { appearance: { ...petWindow, invert: true } },
    }),
    fusion.setDisplaySets(
      { displaySetId: 'ct', options: { appearance: ctLook } },
      {
        displaySetId: 'pt',
        options: {
          role: 'overlay',
          appearance: {
            ...petWindow,
            colormap: petColors,
            opacity: Number(slider.value),
          },
        },
      }
    ),
  ]);

  renderingEngine.render();

  slider.oninput = () => {
    fusion.setDisplaySetAppearance('pt', { opacity: Number(slider.value) });
    fusion.render();
  };
}

run();
```

</details>

You should see the CT, the PET in inverted gray, and the PET in color over the CT. Draw a
circle on the bright spot in the fusion: the text has the values of both series, for
example `Max: 75.0 HU 24.3 SUV`.

A circle that you draw in the fusion also shows on the CT, but not on the PET alone. See
[Viewport scope](../migration-guides/6x/for-humans/5-scope.md) to change that.

## Read more

- [Which display sets a tool measures](../concepts/cornerstone-tools/annotation/measurementTargets.md)
- [The appearance of a display set](../concepts/cornerstone-core/generic-viewport/api.md#update-display-set-appearance)
- [Synchronizers](../concepts/cornerstone-tools/synchronizers.md), also for the window
- The <a href="/live-examples/petCt.html" target="_blank">PET/CT</a> example has nine
  slices, a maximum intensity projection and crosshairs.
