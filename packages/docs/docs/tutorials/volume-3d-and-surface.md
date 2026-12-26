---
id: volume-3d-and-surface
title: 3D Volume and Surface
summary: Render a CT in a 3D viewport with a preset, turn it with the mouse, and show a segment as a surface that follows each stroke of the brush
---

# 3D Volume and Surface

In this tutorial, you will render a CT in 3D and choose how it looks. Then you will turn a
segment into a surface, which follows when you paint.

## Preface

Start from the [project](./intro.md) of the tutorials, with the file
`src/createImageIds.js` from [Load Images](./load-images.md).

The conversion from a mask to a surface is an add-on:

```bash
npm install @cornerstonejs/polymorphic-segmentation@beta
```

A 3D viewport needs WebGL 2. The other viewports also draw without it.

## Implementation

**Register the add-on** when you start the tools:

```js
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';

cornerstoneToolsInit({ addons: { polySeg } });
```

**Create a 3D viewport** with the type `VOLUME_3D`. The orientation is the side from which you
look at first:

```js
renderingEngine.enableElement({
  viewportId: 'VOLUME',
  element,
  type: Enums.ViewportType.VOLUME_3D,
  defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
});
```

**Render the volume with a preset.** A preset gives each value a color and an opacity:

```js
await volumeViewport.setDisplaySets({
  displaySetId: 'ct',
  options: { appearance: { preset: 'CT-Bone' } },
});
```

`CONSTANTS.VIEWPORT_PRESETS` of core has the names of all presets, for CT and MR. Change the
preset at any time:

```js
volumeViewport.setDisplaySetAppearance('ct', { preset: 'CT-Lung' });
volumeViewport.render();
```

**Turn it with the mouse.** `TrackballRotateTool` is the tool for that. A 3D viewport needs a tool
group of its own, because a brush has no use there:

```js
toolGroup3D.setToolActive(TrackballRotateTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Primary }],
});
```

**Show a segment as a surface.** A 3D viewport draws surfaces only, not masks. Ask for the surface
once in the viewport that has to show it:

```js
segmentation
  .get(segmentationId)
  .display.forViewport(surfaceViewport)
  .setRepresentation('Surface');
```

The add-on makes the surface in a worker, and makes it again after each edit. The mask stays the
data: the surface is only drawn.

:::note
One 3D viewport can show the volume and the surface together. Mount the display set there too, and
hide it with `setDisplaySetAppearance('ct', { visible: false })` when only the surface has to show.
:::

## Final code

This code marks everything above 300 HU as the first segment, so that there is something to
convert. The [segmentation tutorial](./basic-segmentation-tools.md) explains that part.

<details>
<summary>Final code</summary>

```js
import {
  init as coreInit,
  RenderingEngine,
  CONSTANTS,
  Enums,
  displaySetRegistry,
  volumeLoader,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
import {
  init as cornerstoneToolsInit,
  addTool,
  BrushTool,
  Enums as csToolsEnums,
  segmentation,
  StackScrollTool,
  ToolGroupManager,
  TrackballRotateTool,
  ZoomTool,
} from '@cornerstonejs/tools';
import { createImageIds } from './createImageIds.js';

const { MouseBindings } = csToolsEnums;
const { ViewportType, OrientationAxis } = Enums;

const content = document.getElementById('content');

const presets = document.createElement('select');
CONSTANTS.VIEWPORT_PRESETS.forEach(({ name }) => presets.add(new Option(name)));
presets.value = 'CT-Bone';
content.appendChild(presets);

const viewportGrid = document.createElement('div');
viewportGrid.style.display = 'flex';
content.appendChild(viewportGrid);

function createElement() {
  const element = document.createElement('div');

  // The right mouse button zooms
  element.oncontextmenu = (e) => e.preventDefault();
  element.style.width = '450px';
  element.style.height = '450px';
  viewportGrid.appendChild(element);

  return element;
}
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  coreInit();
  dicomImageLoaderInit();
  cornerstoneToolsInit({ addons: { polySeg } });

  const imageIds = await createImageIds({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });
  const volumeId = 'cornerstoneStreamingImageVolume:ct';
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  displaySetRegistry.add('ct', { imageIds, volumeId });

  // One slice to paint on, the volume in 3D, and the surface of the segment
  const renderingEngineId = 'myRenderingEngine';
  const renderingEngine = new RenderingEngine(renderingEngineId);
  const in3D = {
    type: ViewportType.VOLUME_3D,
    defaultOptions: {
      orientation: OrientationAxis.CORONAL,
      background: CONSTANTS.BACKGROUND_COLORS.slicer3D,
    },
  };

  renderingEngine.setViewports([
    {
      viewportId: 'SLICE',
      element: createElement(),
      type: ViewportType.PLANAR,
      defaultOptions: { orientation: OrientationAxis.CORONAL },
    },
    { viewportId: 'VOLUME', element: createElement(), ...in3D },
    { viewportId: 'SURFACE', element: createElement(), ...in3D },
  ]);

  const [slice, volumeViewport, surfaceViewport] = [
    'SLICE',
    'VOLUME',
    'SURFACE',
  ].map((viewportId) => renderingEngine.getViewport(viewportId));

  // Paint and scroll on the slice, turn and zoom in 3D
  addTool(BrushTool);
  addTool(StackScrollTool);
  addTool(TrackballRotateTool);
  addTool(ZoomTool);

  const toolGroup = ToolGroupManager.createToolGroup('slice');
  toolGroup.addTool(BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_SPHERE',
  });
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.setToolActive(BrushTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });
  toolGroup.addViewport('SLICE', renderingEngineId);

  const toolGroup3D = ToolGroupManager.createToolGroup('3d');
  toolGroup3D.addTool(TrackballRotateTool.toolName);
  toolGroup3D.addTool(ZoomTool.toolName);
  toolGroup3D.setToolActive(TrackballRotateTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
  toolGroup3D.setToolActive(ZoomTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Secondary }],
  });
  toolGroup3D.addViewport('VOLUME', renderingEngineId);
  toolGroup3D.addViewport('SURFACE', renderingEngineId);

  // Show the CT on the slice and in 3D
  await Promise.all([
    slice.setDisplaySets({ displaySetId: 'ct' }),
    volumeViewport.setDisplaySets({
      displaySetId: 'ct',
      options: { appearance: { preset: presets.value } },
    }),
  ]);
  renderingEngine.render();

  presets.onchange = () => {
    volumeViewport.setDisplaySetAppearance('ct', { preset: presets.value });
    volumeViewport.render();
  };

  // A mask with everything above 300 HU
  const segmentationId = 'MY_SEGMENTATION_ID';

  volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
    volumeId: segmentationId,
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { label: 'Bone' } },
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: segmentationId },
      },
    },
  ]);

  await new Promise((resolve) => volume.load(resolve));

  const voxels = volume.voxelManager.getCompleteScalarDataArray();

  await segmentation.modifySegment(
    segmentation.get(segmentationId).segment(1),
    'set',
    { grid: volume, data: Uint8Array.from(voxels, (hu) => (hu > 300 ? 1 : 0)) },
    { viewport: slice }
  );

  // Ask for the surface once. It follows each edit of the mask.
  segmentation
    .get(segmentationId)
    .display.forViewport(surfaceViewport)
    .setRepresentation('Surface');
}

run();
```

</details>

You should see a coronal slice with the bone marked, the CT in 3D, and the surface of the bone.
Turn both 3D views with the left mouse button, and choose another preset. Paint on the slice: the
surface follows when you let go of the button.

## Read more

- [3D viewport](../concepts/cornerstone-core/viewports.md#3d-viewport)
- [Which representation a viewport shows](../migration-guides/6x/for-humans/5-scope.md#default-segmentation-representation)
- [What PolySeg converts](../migration-guides/6x/for-humans/9-polyseg.md), and
  [its worker](../getting-started/vue-angular-react-vite.md#workers) if your bundler does not find it
- [When the GPU has no room](../migration-guides/6x/for-humans/12-loading-and-memory.md#when-the-gpu-has-no-room)
- The <a href="/live-examples/volumeViewport3D.html" target="_blank">3D Volume Rendering</a> and
  <a href="/live-examples/volumeCroppingTool.html" target="_blank">Volume Cropping</a> examples
