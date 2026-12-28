---
id: custom-metadata-provider
title: Custom Metadata Provider
summary: Instructions for creating and registering a custom metadata provider to store and retrieve image metadata for Cornerstone3D
---

# Custom Metadata Provider

In this how-to guide we will show you how to create a custom metadata provider. You should be familiar with
the following core concepts:

- [Image Loaders](../concepts/cornerstone-core/imageLoader.md)
- [Image Objects](../concepts/cornerstone-core/images.md)
- [Metadata Providers](../concepts/cornerstone-core/metadataProvider.md)

## Introduction

For DICOM images you rarely need this: [Load Images](../tutorials/load-images.md) hands the metadata over
with one call for each instance. Write a provider for metadata that DICOM does not have, or to answer
instead of the default.

Cornerstone **DOES NOT** deal with fetching of the metadata. It uses the registered
metadata providers (in the order of priority) to call each providers passing the `imageId` and
`type` of the metadata to be fetched. Usually, the metadata provider has a method to add parsed metadata to its cache.

One question you might ask is:

:::note How

How can I build a custom metadata provider?

:::

## Implementation

Through the following steps, we implement a custom metadata provider that stores the metadata
for scaling factors of PT images.

### Step 1: Create an add method

We need to store the metadata in a cache, and we need a method to add the metadata.

```js
import { utilities as csUtils } from '@cornerstonejs/core';

const scalingPerImageId = {};

function add(imageId, scalingMetaData) {
  const imageURI = csUtils.imageIdToURI(imageId);
  scalingPerImageId[imageURI] = scalingMetaData;
}
```

<details>

<summary>imageId vs imageURI</summary>

With the addition of `Volumes` in `Cornerstone3D`, and the caching optimizations
that happen internally between `Volumes` and `Images` ([`imageLoader`](../concepts/streaming-image-volume/streaming.md#imageloader))
we should store the imageURI (instead of the `imageId`) inside the provider's cache, since
the imageURI is unique for each image but can be retrieved with different loading schemes.

</details>

### Step 2: Create a provider

Next, a provider function is needed, to get the metadata for a specific imageId given
the type of metadata. In this case, the provider only cares about the `scalingModule` type,
and it will return the metadata for the `imageId` if it exists in the cache.

```js
function get(type, imageId) {
  if (type === 'scalingModule') {
    const imageURI = csUtils.imageIdToURI(imageId);
    return scalingPerImageId[imageURI];
  }
}
```

### Step 3: Register the provider

Finally, we need to register the provider with cornerstone.

```js title="/src/myCustomProvider.js"
import { utilities as csUtils } from '@cornerstonejs/core';

const scalingPerImageId = {};

function add(imageId, scalingMetaData) {
  const imageURI = csUtils.imageIdToURI(imageId);
  scalingPerImageId[imageURI] = scalingMetaData;
}

function get(type, imageId) {
  if (type === 'scalingModule') {
    const imageURI = csUtils.imageIdToURI(imageId);
    return scalingPerImageId[imageURI];
  }
}

export { add, get };
```

```js title="src/registerProvider.js"
import { metaData } from '@cornerstonejs/core';
import { get } from './myCustomProvider';

const priority = 100;
metaData.addProvider(get, priority);
```

## Usage Example

Now that the provider is registered, we can use it to fetch the metadata for an image.
But first, let's assume during the image loading we fetch the metadata for the imageId
and store it in the cache of the provider. Later, we can use the provider to fetch the
metadata for the imageId and use it (e.g., to properly show SUV values for tools).

```js
// Retrieve this metaData
const scalingModule = metaData.get('scalingModule', 'scheme://imageId');
```

A factor has to be a finite number above 0. Otherwise it is ignored, and the
values keep the unit of the file, such as Bq/mL. Add the factors before the
images load, because the image loader applies them.

## Tell whether the pixel size is known

If your provider answers `imagePlaneModule`, let it say whether the file states a
pixel size. Many files do not, for example photos and some X-rays. A provider
then usually fills in 1, and nobody can tell this from a real spacing of 1 mm:

```ts
import { metaData } from '@cornerstonejs/core';

function planeProvider(type: string, imageId: string) {
  const plane = type === 'imagePlaneModule' && planeOf(imageId);
  if (!plane) return;

  const known = !!plane.pixelSpacing;
  const [row, column] = plane.pixelSpacing ?? [1, 1];
  return {
    ...plane,
    pixelSpacing: [row, column],
    rowPixelSpacing: row,
    columnPixelSpacing: column,
    hasPixelSpacing: known,
  };
}

metaData.addProvider(planeProvider, 100);
```

With `hasPixelSpacing: false`, lengths are in `px` and the volume of a segment is a
number of `voxels`. When the user calibrates the image, they are in mm again.
