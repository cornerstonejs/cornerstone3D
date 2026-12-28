---
id: load-images
title: Load Images
summary: Get the image ids and the metadata of a series from a DICOMweb server, from files that the user picks or from DICOM files on a web server, and show the series in a viewport
---

# Load Images

In this tutorial, you will read a series from a DICOMweb server and show it.
After that, the page shows the same for files that the user picks.

Cornerstone3D needs two things for each image:

- an **image id**, a string that says where the image is, and
- its **metadata**, such as the size and the position of the image.

You supply both. The DICOM image loader then fetches and decodes the pixels, when a
viewport shows the image.

Start from the [project](./intro.md) of the tutorials.

## From a DICOMweb server

A DICOMweb server gives the metadata of a whole series in one answer. This
function asks for it, hands it over, and returns the image ids. The other
tutorials use this file too.

```js title="src/createImageIds.js"
import { utilities } from '@cornerstonejs/metadata';

const SOP_INSTANCE_UID = '00080018';
const INSTANCE_NUMBER = '00200013';
const NUMBER_OF_FRAMES = '00280008';

const valueOf = (instance, tag) => instance[tag]?.Value?.[0];

/** Loads the metadata of a series, and returns the id of each image. */
export async function createImageIds({
  wadoRsRoot,
  StudyInstanceUID,
  SeriesInstanceUID,
}) {
  const seriesUrl = `${wadoRsRoot}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}`;
  const response = await fetch(`${seriesUrl}/metadata`, {
    headers: { Accept: 'application/dicom+json' },
  });

  if (!response.ok) {
    throw new Error(`The server answered with status ${response.status}`);
  }

  const instances = await response.json();

  // A server can answer in any order
  instances.sort(
    (a, b) => valueOf(a, INSTANCE_NUMBER) - valueOf(b, INSTANCE_NUMBER)
  );

  return instances.flatMap((instance) => {
    const uid = valueOf(instance, SOP_INSTANCE_UID);
    const frames = `wadors:${seriesUrl}/instances/${uid}/frames/`;
    const frameCount = Number(valueOf(instance, NUMBER_OF_FRAMES) ?? 1);

    utilities.addDicomWebInstance(`${frames}1`, instance);

    return Array.from({ length: frameCount }, (_, i) => `${frames}${i + 1}`);
  });
}
```

- The image id is `wadors:` and the address of one frame. The part before the first
  colon chooses the [image loader](../concepts/cornerstone-core/imageLoader.md).
- `addDicomWebInstance` takes the metadata of one instance as the server sent it.
  Call it once for each instance, with the id of the first frame. The other frames
  find it.
- A viewport shows the acquired images in the order of the list, so sort it.

Call `createImageIds` **after** the `init` of the DICOM image loader. That `init`
[empties the cache and the metadata](../how-to-guides/open-and-close-a-viewer.md#start-once).

### Final code

```js title="src/main.js"
import {
  init as coreInit,
  RenderingEngine,
  Enums,
  displaySetRegistry,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import { createImageIds } from './createImageIds.js';

const content = document.getElementById('content');
const element = document.createElement('div');

element.style.width = '500px';
element.style.height = '500px';

content.appendChild(element);

/**
 * Runs the demo
 */
async function run() {
  coreInit();
  dicomImageLoaderInit();

  const imageIds = await createImageIds({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  const renderingEngine = new RenderingEngine('myRenderingEngine');

  renderingEngine.enableElement({
    viewportId: 'CT',
    element,
    type: Enums.ViewportType.PLANAR,
  });

  displaySetRegistry.add('ct', { imageIds });

  const viewport = renderingEngine.getViewport('CT');

  await viewport.setDisplaySets({ displaySetId: 'ct' });
  viewport.render();
}

run();
```

The [next tutorial](./render-a-series.md) explains these calls one by one.

### Send a login with each request

Add your header to the `fetch` above, and give the image loader a function that
adds it to the requests for the pixels:

```js
dicomImageLoaderInit({
  beforeSend: () => ({ Authorization: `Bearer ${getToken()}` }),
});
```

The function runs for each request, so a token that changes is no problem.

## From files of the user

A DICOM file holds its own metadata. This function reads the files that the user
picked, and registers each series in them as a display set. It returns the display
set ids.

```js title="src/addLocalFiles.js"
import { displaySetRegistry } from '@cornerstonejs/core';
import { wadouri } from '@cornerstonejs/dicom-image-loader';
import { utilities } from '@cornerstonejs/metadata';

/** Registers each series in the files as a display set, and returns the ids. */
export async function addLocalFiles(files) {
  const read = await Promise.all(
    Array.from(files, async (file) => {
      const imageId = wadouri.fileManager.add(file);
      const instance = await utilities.addDicomPart10Instance(
        imageId,
        await file.arrayBuffer()
      );

      return { imageId, instance };
    })
  );

  // The files come in the order of their names
  read.sort((a, b) => a.instance.InstanceNumber - b.instance.InstanceNumber);

  const series = new Map();

  for (const { imageId, instance } of read) {
    const id = instance.SeriesInstanceUID;
    const frameCount = Number(instance.NumberOfFrames ?? 1);
    const imageIds =
      frameCount > 1
        ? Array.from(
            { length: frameCount },
            (_, i) => `${imageId}?frame=${i + 1}`
          )
        : [imageId];

    series.set(id, [...(series.get(id) ?? []), ...imageIds]);
  }

  series.forEach((imageIds, id) => displaySetRegistry.add(id, { imageIds }));

  return [...series.keys()];
}
```

Connect it to a file input, for example at the end of `run` in the code above:

```js
const input = document.createElement('input');
input.type = 'file';
input.multiple = true;
content.prepend(input);

input.onchange = async () => {
  const [displaySetId] = await addLocalFiles(input.files);

  await viewport.setDisplaySets({ displaySetId });
  viewport.render();
};
```

In TypeScript, name the type of the result, or `instance` has the type `never`: put
`as NaturalizedInstance` after the call, a type of `@cornerstonejs/metadata`.

The files stay in memory until you let them go. See
[Close local files](../migration-guides/6x/for-humans/12-loading-and-memory.md#close-local-files).

## From DICOM files on a web server

A server without DICOMweb can still serve files. The image id is `wadouri:` and the
address of the file, for example `wadouri:https://example.com/slice-1.dcm`. For one
frame of a multi-frame file, add `?frame=2`, or `&frame=2` if the address has a
question mark.

The metadata are in the file, so they are known only after the file arrived. The
viewport needs them before it can sort the slices of a volume. Load the images
first:

```js
import { imageLoader } from '@cornerstonejs/core';

await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

displaySetRegistry.add('ct', { imageIds });
```

## What a series can hold

The functions above treat a series as one list of images. That is right for most CT,
MR and PET series. A series can also mix images that do not belong together, such as
a scout view, several b-values or a video. The
[rules for display sets](../concepts/cornerstone-metadata/display-sets.md) take such a
series apart. For a series with several time points, see
[A 4D series](./render-a-series.md#a-4d-series).

For NIfTI files, see the
[NIfTI loader](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/nifti-volume-loader#readme).
For your own format, write an [image loader](../how-to-guides/custom-imageLoader.md)
and a [metadata provider](../how-to-guides/custom-metadata-provider.md).

## If nothing shows

- **`Worker failed` or `does not provide an export named 'default'`** in the
  development server: the [Vite setting](./intro.md#2-configure-the-development-server)
  is missing. For other bundlers, see
  [workers and WebAssembly files](../getting-started/vue-angular-react-vite.md#workers).
- **A CORS error**: the server has to allow your page, with
  `Access-Control-Allow-Origin`. No setting in the browser code replaces that.
- **Some images are missing**: Cornerstone3D fires `IMAGE_LOAD_FAILED` for each one.

  ```js
  import { eventTarget, Enums } from '@cornerstonejs/core';

  eventTarget.addEventListener(Enums.Events.IMAGE_LOAD_FAILED, ({ detail }) =>
    console.error(detail.imageId, detail.error)
  );
  ```
