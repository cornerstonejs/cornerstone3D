---
id: streaming
title: Streaming of Volume Data
summary: Progressive loading system that creates volumes from 2D images, with pre-fetching of metadata to optimize performance and memory usage
---

# Streaming of Volume data

With the addition of [`Volumes`](../cornerstone-core/volumes.md) to `Cornerstone3D`, we are adding and maintaining `Streaming-volume-image-loader`
which is a progressive loader for volumes. This loader is designed to accept imageIds and
load them into a `Volume`.

## Creating Volumes From Images

Since 3D `Volume` is composed of 2D images (in `StreamingImageVolume`), its volume metadata is derived from the metadata of the 2D images.
Therefore, an initial call to fetch images metadata is required for this loader. This way,
not only we can pre-allocate and cache a `Volume` in memory, but we also can render the volume
as the 2D images are being loaded (progressive loading).

![](../../assets/volume-building.png)

The metadata of all images (`imageIds`) gives the grid of the volume before the
first pixel arrives. Each image that arrives is a slice of that grid.

## Volumes and images share their pixels

A `StreamingImageVolume` holds no voxels of its own. Its slices are the
[`Image`](../cornerstone-core/images.md) objects in the cache. So a stack view and
an MPR of the same series load each image once, and an image that a stack
already loaded is there for the volume.

`Cornerstone3D` can make a volume from a set of `imageIds` if they form a regular
grid: the same frame of reference, size, direction and pixel spacing, and an
even distance between the slices. A series of several dimension groups needs the
[dynamic scheme](../cornerstone-core/volumeLoader.md#decide-between-3d-and-4d).

## Usage

`createAndCacheVolume` makes the volume from the metadata of the images and puts
it into the cache, without pixels.

```js
import { Enums, eventTarget, volumeLoader } from '@cornerstonejs/core';

const ctVolumeId = 'cornerstoneStreamingImageVolume:CT_VOLUME';
const ctVolume = await volumeLoader.createAndCacheVolume(ctVolumeId, {
  imageIds: ctImageIds,
});
```

`ctVolume.load()` loads the pixels. It returns at once. A viewport that mounts the
volume calls it for you and draws each slice as it arrives, so call it yourself
only to start earlier.

### Wait for all images

Only code that reads all voxels has to wait. Continue the code above with this:

```js
const { IMAGE_VOLUME_LOADING_COMPLETED } = Enums.Events;

function onLoadEnd({ detail }) {
  if (detail.volumeId !== ctVolumeId) return;
  // An image failed. Keep the listener: the next load() asks for it again.
  if (!ctVolume.loadStatus.loaded) return;

  eventTarget.removeEventListener(IMAGE_VOLUME_LOADING_COMPLETED, onLoadEnd);
  computeHistogram(ctVolume);
}

if (ctVolume.loadStatus.loaded) {
  // Loaded before, so no event comes any more.
  computeHistogram(ctVolume);
} else {
  // First the listener: a load of cached images ends inside load().
  eventTarget.addEventListener(IMAGE_VOLUME_LOADING_COMPLETED, onLoadEnd);
  ctVolume.load();
}
```

- The event fires at the end of each load, also when images failed. It is not
  repeated for a listener that you add later.
- If a viewport starts the load, mount the volume in the place of
  `ctVolume.load()`, after the listener.
- A cancelled load fires `IMAGE_VOLUME_LOADING_CANCELLED` instead. If you close
  the volume before it is complete, remove the listener yourself.

To wait for one load only, give `load` a callback in place of all this. It is
called at the end of the load, or at once if every image is there:

```js
ctVolume.load(() => {
  // False when an image failed
  if (ctVolume.loadStatus.loaded) computeHistogram(ctVolume);
});
```

## imageLoader

The volume asks the image loader of each `imageId` for its images, the same
loader that a stack uses. A request for the full image never settles for a
lossy stage that another viewport is loading: the lossy image shows first, and
the full one follows.

## Alternative implementations to consider

Although we believe our pre-fetching method for volumes ensures that the volume is loaded as fast as possible,
There can be other implementations of volume loaders that don't rely on this prefetching.

#### Creating Volumes without pre-fetching metadata

In this scenario, each image needs to be created separately, which means each image needs to be loaded and a
Cornerstone [`Image`](../cornerstone-core/images.md) should be created. This is a costly operation as all the image
objects are loaded in memory and a separate creation of a [`Volume`](../cornerstone-core/volumes.md) is required from
those images.

Advantages:

- Not need for a separate metadata call to fetch the image metadata.

Disadvantages:

- Performance cost
- Cannot progressively load the image data, as it requires creating a new volume for each image change
