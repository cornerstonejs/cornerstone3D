# @cornerstonejs/nifti-volume-loader

Loads 3D and 4D NIfTI files, `.nii` and `.nii.gz`, for Cornerstone3D.

## Show a file

```ts
import {
  displaySetRegistry,
  imageLoader,
  utilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  cornerstoneNiftiImageLoader,
  createNiftiImageIdsAndCacheMetadata,
} from '@cornerstonejs/nifti-volume-loader';

// Once, at startup
imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);

async function showFile(viewport: PlanarViewport, url: string) {
  const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });

  // A 4D file gives the images of all its volumes, one dimension group each.
  const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);
  displaySetRegistry.add(
    url,
    imageIdGroups.length > 1
      ? { imageIds, volumeId: `cornerstoneStreamingDynamicImageVolume:${url}` }
      : { imageIds }
  );
  await viewport.setDisplaySets({ displaySetId: url });
  viewport.render();
}
```

- Show another volume of a 4D file with `viewport.setViewState({ dimensionGroupNumber: 2 })`. The number is the place of the volume in the file, from 1.
- To show the first volume only, register `imageIdGroups[0]`. A 3D volume refuses the images of several volumes.
- The promise rejects for a file that is missing, broken or not supported, such as RGB24, INT64, complex numbers or a fifth dimension.

## Injecting headers

You can add headers to the requests of the loader, for example for authentication:

```ts
import { init } from '@cornerstonejs/nifti-volume-loader';

init({
  beforeSend: (xhr, headers, url) => {
    headers['Cornerstone3D-Is-Awesome'] = 'True';
    return headers;
  },
});
```

Now every request of the loader has the header `Cornerstone3D-Is-Awesome` with the value `True`.
