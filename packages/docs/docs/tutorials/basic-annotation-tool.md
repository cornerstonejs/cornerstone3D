---
id: basic-annotation-tool
title: Annotation Tools
summary: Guide for implementing annotation tools in Cornerstone3D, including tool configuration, viewport setup, and interactive annotation of medical images
---

# Annotation Tools

In this tutorial, you will learn how to use annotation tools to annotate.

## Preface

Start from the [project](./intro.md) of the tutorials, with the file
`src/createImageIds.js` from [Load Images](./load-images.md).

## Implementation

**Initialize cornerstone and related libraries**

```js
import { init as coreInit } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import { init as cornerstoneToolsInit } from '@cornerstonejs/tools';

coreInit();
dicomImageLoaderInit();
cornerstoneToolsInit();
```

First let's create two elements and style them to contain viewports.

```js
const content = document.getElementById('content');

// element for axial view
const element1 = document.createElement('div');
element1.style.width = '500px';
element1.style.height = '500px';

// element for sagittal view
const element2 = document.createElement('div');
element2.style.width = '500px';
element2.style.height = '500px';

content.appendChild(element1);
content.appendChild(element2);
```

Next, we need a `renderingEngine`

```js
const renderingEngineId = 'myRenderingEngine';
const renderingEngine = new RenderingEngine(renderingEngineId);
```

Loading a volume is possible by using the `volumeLoader` API.

```js
// Define a volume in memory
const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
```

We can then create a `viewport`s inside the renderingEngine by using the `setViewports` API.

```js
const viewportId1 = 'CT_AXIAL';
const viewportId2 = 'CT_SAGITTAL';

const viewportInput = [
  {
    viewportId: viewportId1,
    element: element1,
    type: ViewportType.PLANAR,
    defaultOptions: {
      orientation: Enums.OrientationAxis.AXIAL,
    },
  },
  {
    viewportId: viewportId2,
    element: element2,
    type: ViewportType.PLANAR,
    defaultOptions: {
      orientation: Enums.OrientationAxis.SAGITTAL,
    },
  },
];

renderingEngine.setViewports(viewportInput);

// Start the load. The viewports draw each slice as it arrives.
volume.load();
```

In order for us to use tools, add them inside `Cornerstone3DTools` internal state via the `addTool` API.

```js
addTool(BidirectionalTool);
```

Next, create a ToolGroup and add the tools we want to use.
ToolGroups makes it possible to share tools between multiple viewports, so we also need to let the ToolGroup know which viewports it should act on.

```js
const toolGroupId = 'myToolGroup';
const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

// Add tools to the ToolGroup
toolGroup.addTool(BidirectionalTool.toolName);

toolGroup.addViewport(viewportId1, renderingEngineId);
toolGroup.addViewport(viewportId2, renderingEngineId);
```

:::note Tip

Why do we add the `renderingEngineId` to the ToolGroup? Because a `viewportId` is unique within its rendering engine only.

:::

Next, set the Tool to be active, which means we also need to define a bindings for the tool (which mouse button makes it active).

```js
toolGroup.setToolActive(BidirectionalTool.toolName, {
  bindings: [
    {
      mouseButton: csToolsEnums.MouseBindings.Primary, // Left Click
    },
  ],
});
```

Let's register the volume as a display set, show it in the viewports and set its
window. The window is a key of the appearance of the display set.

```js
const displaySetId = 'ctVolume';

displaySetRegistry.add(displaySetId, {
  imageIds,
  volumeId,
});

await Promise.all(
  [viewportId1, viewportId2].map(async (viewportId) => {
    const viewport = renderingEngine.getViewport(viewportId);

    await viewport.setDisplaySets({ displaySetId });
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: -180, upper: 220 },
    });
  })
);

// Render the image
renderingEngine.renderViewports([viewportId1, viewportId2]);
```

## Final code

<details>
<summary>Final Code</summary>

```js
import {
  init as coreInit,
  RenderingEngine,
  Enums,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as cornerstoneToolsInit,
  ToolGroupManager,
  Enums as csToolsEnums,
  addTool,
  BidirectionalTool,
} from '@cornerstonejs/tools';
import { createImageIds } from './createImageIds.js';

const { ViewportType } = Enums;

const content = document.getElementById('content');

// element for axial view
const element1 = document.createElement('div');
element1.style.width = '500px';
element1.style.height = '500px';

// element for sagittal view
const element2 = document.createElement('div');
element2.style.width = '500px';
element2.style.height = '500px';

content.appendChild(element1);
content.appendChild(element2);
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  coreInit();
  dicomImageLoaderInit();
  cornerstoneToolsInit();

  const imageIds = await createImageIds({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  const volumeId = 'myVolume';
  const renderingEngine = new RenderingEngine(renderingEngineId);
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });
  const viewportId1 = 'CT_AXIAL';
  const viewportId2 = 'CT_SAGITTAL';

  const viewportInput = [
    {
      viewportId: viewportId1,
      element: element1,
      type: ViewportType.PLANAR,
      defaultOptions: {
        orientation: Enums.OrientationAxis.AXIAL,
      },
    },
    {
      viewportId: viewportId2,
      element: element2,
      type: ViewportType.PLANAR,
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
      },
    },
  ];

  renderingEngine.setViewports(viewportInput);

  // Start the load. The viewports draw each slice as it arrives.
  volume.load();

  addTool(BidirectionalTool);

  const toolGroupId = 'myToolGroup';
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  // Add tools to the ToolGroup
  toolGroup.addTool(BidirectionalTool.toolName);

  toolGroup.addViewport(viewportId1, renderingEngineId);
  toolGroup.addViewport(viewportId2, renderingEngineId);

  toolGroup.setToolActive(BidirectionalTool.toolName, {
    bindings: [
      {
        mouseButton: csToolsEnums.MouseBindings.Primary, // Left Click
      },
    ],
  });

  const displaySetId = 'ctVolume';

  displaySetRegistry.add(displaySetId, {
    imageIds,
    volumeId,
  });

  await Promise.all(
    [viewportId1, viewportId2].map(async (viewportId) => {
      const viewport = renderingEngine.getViewport(viewportId);

      await viewport.setDisplaySets({
        displaySetId,
      });
      viewport.setDisplaySetAppearance(displaySetId, {
        voiRange: { lower: -180, upper: 220 },
      });
    })
  );

  // Render the image
  renderingEngine.renderViewports([viewportId1, viewportId2]);
}

run();
```

</details>

You should be able to annotate images with the tools you added.

![](../assets/tutorial-annotation.png)

## Read more

Learn more about:

- [ToolGroup](../concepts/cornerstone-tools/toolGroups.md)
- [Annotations](../concepts/cornerstone-tools/annotation/index.md)
- [Read the values of a measurement](../migration-guides/6x/for-humans/7-measurements.md#read-annotation-measurements)
- [All tools](../concepts/cornerstone-tools/tools.md#all-tools)
- [Save and load measurements](../how-to-guides/save-and-load-measurements.md)

For advanced usage of Annotation tools, please visit <a href="/live-examples/volumeAnnotationTools.html" target="_blank">Annotation Tools in MPR</a> example page.

:::note Tip

- Visit [Examples](/docs/tutorials/examples#run-examples-locally) page to see how to run the examples locally.
- Check how to debug examples in the [Debugging](/docs/tutorials/examples#source-code-and-debugging) section.

:::
