---
id: basic-segmentation-tools
title: Segmentation Tools
summary: Paint a labelmap with a brush in three planes, undo a stroke, and change a segment from your own code with a preview
---

# Segmentation Tools

In this tutorial, you will paint a segment with a brush, take a stroke back, and
change the segment from your own code.

## Preface

In order to render a volume we need:

- Initialize cornerstone and related libraries.
- HTMLDivElements to render different orientation of the volume (e.g., one for Axial, one for Sagittal)
- The path to the images (`imageId`s).

## Implementation

**Initialize cornerstone and related libraries**

```js
import { init as coreInit } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import { init as cornerstoneToolsInit } from '@cornerstonejs/tools';

await coreInit();
await dicomImageLoaderInit();
await cornerstoneToolsInit();
```

We have already stored images on a server for the purpose of this tutorial.

First let's create three HTMLDivElements and style them to contain viewports for Axial, Sagittal, and Coronal views.

```js
const content = document.getElementById('content');

const viewportGrid = document.createElement('div');
viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

// element for axial view
const element1 = document.createElement('div');
element1.style.width = '500px';
element1.style.height = '500px';

// element for sagittal view
const element2 = document.createElement('div');
element2.style.width = '500px';
element2.style.height = '500px';

// element for coronal view
const element3 = document.createElement('div');
element3.style.width = '500px';
element3.style.height = '500px';

viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);
viewportGrid.appendChild(element3);

content.appendChild(viewportGrid);
```

Register the brush tool with Cornerstone and then add it to your tool group.

```js
addTool(BrushTool);
```

Create the group that handles painting in all three viewports.

```js
const toolGroupId = 'CT_TOOLGROUP';
const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

// Segmentation Tools
toolGroup.addTool(BrushTool.toolName);
```

And for having the brush tool active as the left mouse button is pressed, set the `BrushTool` to be active:

```js
toolGroup.setToolActive(BrushTool.toolName, {
  bindings: [{ mouseButton: csToolsEnums.MouseBindings.Primary }],
});
```

Next, we can deal with volume loading. First, let's load the actual
CT volume we are intending to use for rendering.

```js
const volumeName = 'CT_VOLUME_ID';
const volumeId = `${volumeName}`;

// Define a volume in memory for CT
const volume = await volumeLoader.createAndCacheVolume(volumeId, {
  imageIds,
});
```

We need another volume for segmentation (we don't want to modify the CT volume for segmentation). We can use the CT volume (`volumeId`) as a reference for metadata to create a new volume for segmentation.

```js
const segmentationId = 'MY_SEGMENTATION_ID';

// Create a segmentation of the same resolution as the source data for the CT volume
volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
  volumeId: segmentationId,
});
```

Then, add the created segmentation to the `Cornerstone3DTools` segmentation state. Use `segmentation.addSegmentations`.

```js
// Add the segmentations to state. As seen the labelmap data
// which is the cached volumeId is provided to the state
segmentation.addSegmentations([
  {
    segmentationId,
    segments: { 1: { label: 'Bone' } },
    representation: {
      // The type of segmentation
      type: csToolsEnums.SegmentationRepresentations.Labelmap,
      // This ID identifies the derived mask, separate from the CT.
      data: {
        volumeId: segmentationId,
      },
    },
  },
]);
```

This segmentation uses the `default` collection. Any compatible viewport
showing this CT can display the labelmap. For editing, select the segmentation
explicitly in each pane after mounting the CT. A pane can display the mask
without having a brush target.

Let's create a rendering engine and add viewports, and let the ToolGroup know about the viewports it is acting on:

```js
// Instantiate a rendering engine
const renderingEngineId = 'myRenderingEngine';
const renderingEngine = new RenderingEngine(renderingEngineId);

// Create the viewports
const viewportId1 = 'CT_AXIAL';
const viewportId2 = 'CT_SAGITTAL';
const viewportId3 = 'CT_CORONAL';

const viewportInputArray = [
  {
    viewportId: viewportId1,
    type: ViewportType.PLANAR,
    element: element1,
    defaultOptions: {
      orientation: Enums.OrientationAxis.AXIAL,
    },
  },
  {
    viewportId: viewportId2,
    type: ViewportType.PLANAR,
    element: element2,
    defaultOptions: {
      orientation: Enums.OrientationAxis.SAGITTAL,
    },
  },
  {
    viewportId: viewportId3,
    type: ViewportType.PLANAR,
    element: element3,
    defaultOptions: {
      orientation: Enums.OrientationAxis.CORONAL,
    },
  },
];

renderingEngine.setViewports(viewportInputArray);

toolGroup.addViewport(viewportId1, renderingEngineId);
toolGroup.addViewport(viewportId2, renderingEngineId);
toolGroup.addViewport(viewportId3, renderingEngineId);
```

Start the load, mount the volume in the three panes, then choose the brush target
with `context.forViewport(viewport)` from `@cornerstonejs/tools`.

```js
// Start the load. The panes draw each slice as it arrives.
volume.load();

// Register the volume once and show it on the viewports
const displaySetId = 'ctVolume';

displaySetRegistry.add(displaySetId, {
  imageIds,
  volumeId,
});

await Promise.all(
  [viewportId1, viewportId2, viewportId3].map(async (viewportId) => {
    const viewport = renderingEngine.getViewport(viewportId);

    await viewport.setDisplaySets({ displaySetId });
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: -180, upper: 220 },
    });
  })
);
```

All three viewports share this labelmap. Render the panes and paint on
one slice. The other views will show the same edits at the intersection.

```js
// Render the image
renderingEngine.render();
```

## Undo a stroke

Everything that the user does is a step on one list: a stroke, a measurement, a
decision about a preview. One call gives the usual shortcuts for the viewport
that has the focus: Ctrl or Cmd+Z, Redo, Enter to accept and Escape to cancel.

```js
hotkeys.bind(viewportGrid);
```

For buttons, call the list yourself:

```js
const history = utilities.HistoryMemo.DefaultHistoryMemo;

history.undo();
history.redo();
```

## Edit the segment from your code

An algorithm, a server or a model gives you voxels. Pass them to
`segmentation.modifySegment` with the live segment and the grid that they belong
to. This is the editor of the brush, so locks, overlap, all viewports and Undo
work alike.

```js
/** Mark everything above 300 HU, as a preview. */
async function findBone(viewport) {
  const [width, height, slices] = volume.dimensions;
  const bone = segmentation.get(segmentationId).segment(1);
  const data = new Uint8Array(width * height * slices);
  // Your own code reads the voxels, so the CT has to be complete.
  await new Promise((resolve) => volume.load(resolve));
  if (!volume.loadStatus.loaded) throw new Error('An image did not load');
  const voxels = volume.voxelManager.getCompleteScalarDataArray();
  for (let i = 0; i < data.length; i++) data[i] = voxels[i] > 300 ? 1 : 0;

  return segmentation.modifySegment(
    bone,
    'add', // or 'remove' or 'set'
    { grid: volume, data },
    { viewport, preview: true }
  );
}
```

- `'add'` keeps what the segment has, `'remove'` erases the marked voxels of this
  segment only, and `'set'` replaces its whole shape.
- The grid is compared with the mask. A result for another resolution is
  rejected, and nothing is stored at a wrong place.
- `false` means that nothing changed, or that the edit was refused, for example
  by a lock.

The preview shows in all three panes and is not stored yet. The user decides:

```js
acceptButton.onclick = () => segmentation.getPreview(viewport)?.accept();
rejectButton.onclick = () => segmentation.getPreview(viewport)?.reject();
```

Accept is a step of its own. One Undo opens the preview again, and the next one
takes it away.

Without `preview: true` the voxels are stored at once, as one step. To keep the
voxels of other segments under the new ones, pass `overwriteMode: 'none'`. For a
model that runs for seconds, pass a function instead of `data`, so that it can be
cancelled and never overwrites a newer stroke. See
[Edit segments from your application](../migration-guides/6x/for-humans/10-edit-segments.md).

## Final code

<details>
<summary>Final code</summary>

```js
import {
  init as coreInit,
  RenderingEngine,
  Enums,
  volumeLoader,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as cornerstoneToolsInit,
  ToolGroupManager,
  Enums as csToolsEnums,
  addTool,
  BrushTool,
  context,
  hotkeys,
  segmentation,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  createImageIdsAndCacheMetaData,
} from '../../../../utils/demo/helpers';

const { ViewportType } = Enums;

const content = document.getElementById('content');

const viewportGrid = document.createElement('div');
viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

// element for axial view
const element1 = document.createElement('div');
element1.style.width = '500px';
element1.style.height = '500px';

// element for sagittal view
const element2 = document.createElement('div');
element2.style.width = '500px';
element2.style.height = '500px';

// element for coronal view
const element3 = document.createElement('div');
element3.style.width = '500px';
element3.style.height = '500px';

viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);
viewportGrid.appendChild(element3);

content.appendChild(viewportGrid);
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  await coreInit();
  await dicomImageLoaderInit();
  await cornerstoneToolsInit();

  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';

  addTool(BrushTool);

  const toolGroupId = 'CT_TOOLGROUP';
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  // Segmentation Tools
  toolGroup.addTool(BrushTool.toolName);

  toolGroup.setToolActive(BrushTool.toolName, {
    bindings: [{ mouseButton: csToolsEnums.MouseBindings.Primary }],
  });

  const volumeName = 'CT_VOLUME_ID';
  const volumeId = `${volumeName}`;

  // Define a volume in memory for CT
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  const segmentationId = 'MY_SEGMENTATION_ID';

  // Create a segmentation of the same resolution as the source data for the CT volume
  volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
    volumeId: segmentationId,
  });

  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { label: 'Bone' } },
      representation: {
        // The type of segmentation
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        // This ID identifies the derived mask, separate from the CT.
        data: {
          volumeId: segmentationId,
        },
      },
    },
  ]);

  // Create the viewports
  const viewportId1 = 'CT_AXIAL';
  const viewportId2 = 'CT_SAGITTAL';
  const viewportId3 = 'CT_CORONAL';

  const viewportInputArray = [
    {
      viewportId: viewportId1,
      type: ViewportType.PLANAR,
      element: element1,
      defaultOptions: {
        orientation: Enums.OrientationAxis.AXIAL,
      },
    },
    {
      viewportId: viewportId2,
      type: ViewportType.PLANAR,
      element: element2,
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
      },
    },
    {
      viewportId: viewportId3,
      type: ViewportType.PLANAR,
      element: element3,
      defaultOptions: {
        orientation: Enums.OrientationAxis.CORONAL,
      },
    },
  ];

  const renderingEngine = new RenderingEngine(renderingEngineId);
  renderingEngine.setViewports(viewportInputArray);

  toolGroup.addViewport(viewportId1, renderingEngineId);
  toolGroup.addViewport(viewportId2, renderingEngineId);
  toolGroup.addViewport(viewportId3, renderingEngineId);

  // Start the load. The panes draw each slice as it arrives.
  volume.load();

  // Register the volume once and show it on the viewports
  const displaySetId = 'ctVolume';

  displaySetRegistry.add(displaySetId, {
    imageIds,
    volumeId,
  });

  await Promise.all(
    [viewportId1, viewportId2, viewportId3].map(async (viewportId) => {
      const viewport = renderingEngine.getViewport(viewportId);

      await viewport.setDisplaySets({
        displaySetId,
      });
      context.forViewport(viewport).configure({
        activeSegmentationId: segmentationId,
      });
      viewport.setDisplaySetAppearance(displaySetId, {
        voiRange: { lower: -180, upper: 220 },
      });
    })
  );

  // Render the image
  renderingEngine.render();

  // Undo, Redo, Enter to accept and Escape to cancel, for the focused pane
  hotkeys.bind(viewportGrid);

  const viewport = renderingEngine.getViewport(viewportId1);
  const history = utilities.HistoryMemo.DefaultHistoryMemo;

  /** Mark everything above 300 HU, as a preview. */
  async function findBone() {
    const [width, height, slices] = volume.dimensions;
    const bone = segmentation.get(segmentationId).segment(1);
    const data = new Uint8Array(width * height * slices);
    // Your own code reads the voxels, so the CT has to be complete.
    await new Promise((resolve) => volume.load(resolve));
    if (!volume.loadStatus.loaded) throw new Error('An image did not load');
    const voxels = volume.voxelManager.getCompleteScalarDataArray();
    for (let i = 0; i < data.length; i++) data[i] = voxels[i] > 300 ? 1 : 0;

    return segmentation.modifySegment(
      bone,
      'add',
      { grid: volume, data },
      { viewport, preview: true }
    );
  }

  addButtonToToolbar({ title: 'Find bone', onClick: findBone });
  addButtonToToolbar({
    title: 'Accept',
    onClick: () => segmentation.getPreview(viewport)?.accept(),
  });
  addButtonToToolbar({
    title: 'Reject',
    onClick: () => segmentation.getPreview(viewport)?.reject(),
  });
  addButtonToToolbar({ title: 'Undo', onClick: () => history.undo() });
  addButtonToToolbar({ title: 'Redo', onClick: () => history.redo() });
}

run();
```

</details>

You should be able to draw segmentations with the brush tool, take a stroke back
with Undo, and accept or reject the bone that your code found.

![](../assets/basic-segmentation-tools.png)

## Read more

Learn more about:

- [Segmentation](../concepts/cornerstone-tools/segmentation/index.md)
- [SegmentationTools](../concepts/cornerstone-tools/segmentation/segmentation-tools.md)
- [Edit segments from your application](../migration-guides/6x/for-humans/10-edit-segments.md)
- [Undo and previews](../migration-guides/6x/for-humans/11-undo-and-previews.md)

The <a href="/live-examples/editSegments.html" target="_blank">Edit Segments from Your Application</a>
example has every operation, overlap, a model for two organs and Cancel.

:::note Tip

- Visit [Examples](/docs/tutorials/examples#run-examples-locally) page to see how to run the examples locally.
- Check how to debug examples in the [Debugging](/docs/tutorials/examples#source-code-and-debugging) section.

:::
