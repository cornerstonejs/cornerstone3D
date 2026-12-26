---
id: basic-video
title: Render Video
summary: Tutorial on rendering and annotating videos in Cornerstone3D, including video viewport configuration and time-based annotation capabilities
---

# Render Video

In this tutorial, you will learn how to render a video.

## Preface

Start from the [project](./intro.md) of the tutorials, with the file
`src/createImageIds.js` from [Load Images](./load-images.md).

The server has to give the video as MP4. It should answer byte range requests, and
the file should be in the 'fast start' format. Without these, seeking in a large
video does not work.

## Implementation

**Initialize cornerstone and related libraries**

```js
import { init as coreInit } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';

coreInit();
dicomImageLoaderInit();
```

**Create an HTML element**

First let's create an HTML element and style it to look like a viewport.

```js
const content = document.getElementById('content');
const element = document.createElement('div');

element.style.width = '500px';
element.style.height = '500px';

content.appendChild(element);
```

Next, we need a `renderingEngine` and a `viewport`.

```js
const renderingEngineId = 'myRenderingEngine';
const renderingEngine = new RenderingEngine(renderingEngineId);
```

We can then create a `viewport` inside the renderingEngine by using the `enableElement` API. Note that since we want to render a video, we have to specify the `ViewportType.VIDEO`.

```js
const viewportId = 'VIDEO';

const viewportInput = {
  viewportId,
  element,
  type: ViewportType.VIDEO,
};

renderingEngine.enableElement(viewportInput);
```

A video viewport shows a video display set. The image id of a DICOM video instance
can be passed as the `displaySetId`, so no registration is needed.

The series of this tutorial has four pictures and one video. The
[rules for display sets](../concepts/cornerstone-metadata/display-sets.md) take it
apart, and mark the display set with the video:

```js
const imageIds = await createImageIds({
  StudyInstanceUID: '2.25.96975534054447904995905761963464388233',
  SeriesInstanceUID: '2.25.15054212212536476297201250326674987992',
  wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
});

const groups = splitImageIdsBySplitRules(
  // The rules need each instance once, not each frame
  imageIds.filter((imageId) => imageId.endsWith('/frames/1')),
  {
    getNaturalizedInstance: (imageId) => ({
      ...metaData.get('naturalized', imageId),
      imageId,
    }),
    splitRules: compiledDisplaySetRules,
  }
);
const displaySets = groups.map((group, splitNumber) =>
  createDisplaySetFromGroup(group, { splitNumber })
);
const video = displaySets.find(({ handler }) => handler === 'video');
```

Then show it, and play:

```js
const viewport = renderingEngine.getViewport(viewportId);

await viewport.setDisplaySets({ displaySetId: video.instances[0].imageId });
await viewport.play();
```

The video opens on its first frame. Pass `options: { frameNumber }` in the
entry of `setDisplaySets` to open it on another frame (frame numbers start at
1).

:::note
The viewport plays the video from the `/rendered` address of the instance, which a
DICOMweb server has for it. A server can need a setting to give MP4 there, for example
for a video that is stored as MPEG2.
:::

## Final code

<details>
<summary>Final code</summary>

```js
import { init as coreInit, RenderingEngine, Enums } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  compiledDisplaySetRules,
  createDisplaySetFromGroup,
  metaData,
  splitImageIdsBySplitRules,
} from '@cornerstonejs/metadata';
import { createImageIds } from './createImageIds.js';

const { ViewportType } = Enums;

const content = document.getElementById('content');
const element = document.createElement('div');

element.style.width = '500px';
element.style.height = '500px';

content.appendChild(element);
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  coreInit();
  dicomImageLoaderInit();

  const imageIds = await createImageIds({
    StudyInstanceUID: '2.25.96975534054447904995905761963464388233',
    SeriesInstanceUID: '2.25.15054212212536476297201250326674987992',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  const groups = splitImageIdsBySplitRules(
    // The rules need each instance once, not each frame
    imageIds.filter((imageId) => imageId.endsWith('/frames/1')),
    {
      getNaturalizedInstance: (imageId) => ({
        ...metaData.get('naturalized', imageId),
        imageId,
      }),
      splitRules: compiledDisplaySetRules,
    }
  );
  const displaySets = groups.map((group, splitNumber) =>
    createDisplaySetFromGroup(group, { splitNumber })
  );
  const video = displaySets.find(({ handler }) => handler === 'video');

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  const renderingEngine = new RenderingEngine(renderingEngineId);

  const viewportId = 'VIDEO';

  renderingEngine.enableElement({
    viewportId,
    element,
    type: ViewportType.VIDEO,
  });

  const viewport = renderingEngine.getViewport(viewportId);

  await viewport.setDisplaySets({ displaySetId: video.instances[0].imageId });
  await viewport.play();
}

run();
```

</details>

:::note Tip

- Visit [Examples](/docs/tutorials/examples#run-examples-locally) page to see how to run the examples locally.
- Check how to debug examples in the [Debugging](/docs/tutorials/examples#source-code-and-debugging) section.

:::

# Video Annotations

If the video viewport shows a display set whose image id has associated
metadata, as above, then it is possible to use annotations with the video viewport.
These annotations will be shown on either a range of frames or a single frame,
with some amount of time range allowed so that the annotation will actually be seen.

The `utilities.AnnotationMultiSlice` class of the tools supports setting and
retrieving frame ranges on annotations. This is done by modifying the imageID in
the `/frames/<number>` section or the `frameNumber=<number>` attribute. These
become a range when the annotation applies to a range of values. On a video
viewport it sets the view state key `frameRange`.

The frame range is automatically set when created to the current range being
played on the video when the video is playing, or the frame number currently
being displayed when not playing.
