---
id: cache
title: Cache
summary: Core component for managing memory usage of images and volumes, handling caching mechanisms and optimizing memory allocation
---

# Cache

The cache keeps the decoded images and the volumes. By default it holds 3 GB. Change that
with `cache.setMaxCacheSize(bytes)`, and read the size of its images with
`cache.getCacheSize()`.

A volume holds no pixels of its own. It is a list of images in the cache.

## Which images a full cache keeps

When the cache needs room, it evicts images, starting with those that nobody
used for the longest time. It never evicts an image that one of these holds:

1. **A volume in the cache that contains it,** also when the image arrives after
   the volume was made. If two volumes share an image, it stays until the last
   of them is removed.
2. **The cache itself, for a derived image.** No loader can bring back an image
   that your application made with `createAndCacheDerivedImage`. It stays until
   you release or remove it.
3. **A retainer.** An owner outside the cache names the images that it needs. The
   tools package keeps the mask images of every segmentation in this way, until
   the segmentation is removed.

A local image without a `referencedImageId` has no such protection, and can be
evicted.

```js
import { cache } from '@cornerstonejs/core';

// Derived images that you no longer need
cache.releaseImages(derivedImageIds); // evicted when the cache needs room
cache.removeImageLoadObject(imageId); // removed now

// Keep some images while a report is open
const release = cache.addImageRetainer(() => reportImageIds);
release();
```

`createLocalVolume({ preventCache: true })` keeps its slices until
`cache.releaseImages(volume.imageIds)`.

**When nothing can be evicted,** a new image is not cached and
`CACHE_SIZE_EXCEEDED` fires. A stack still shows the image. A volume counts it
as failed, and asks for it again at the next `load()` once there is room.

`removeVolumeLoadObject`, `removeImageLoadObject` and `purgeCache` are orders,
not evictions: they remove what you name, masks too. A volume that is removed
while a loader still makes it rejects its promise with an `AbortError`.

### The id of a volume

The part of a volume id before the first colon names the volume loader. A viewport that makes the
volume of a display set adds this part if it is missing: a display set with the `volumeId`
`ct` has its volume in the cache under `cornerstoneStreamingImageVolume:ct`, and
`cache.getVolume('ct')` gives `undefined`. Write the whole id in the registration, and the ids are
the same everywhere.

`volumeLoader.createAndCacheVolume` keeps the id as you give it.

## Utilities for the cache

There are various utility functions you can use to manage the cache.

- **isCacheable**: One of the many utility functions that the `Cache` API provides is `isCacheable` which you can use to check if there is enough free space before initiating the fetch for the volume or image.
- **purgeCache**: Deletes all the images and volumes inside the cache.
- **decacheIfNecessaryUntilBytesAvailable**: It purges the cache if necessary based on the requested number of bytes.

## Cache Optimizations

All data in the cache is actually `image` objects. When you request a volume, we pass the images necessary for the volume to the GPU on demand, and at no point do we store the voxel data of the volume in the cache. If you need to access the voxel data of a volume, you can do so by using the `VoxelManager` class.

If you ever actually need the full voxel data of a volume, you can use the `VoxelManager` class method `.getCompleteScalarDataArray()` to get the full voxel data.

This new change that was introduced in `Cornerstone3D` 2.x is part of the new image-based approach that aims to improve performance, reduce memory usage, and provide more efficient data access, especially for large datasets.

Here are other benefits of the new approach:

1. Single Source of Truth
   - Previously: Data existed in both image cache and volume cache, leading to synchronization issues.
   - Now: Only one source of truth - the image cache.
   - Benefits: Improved syncing between a labelmap given as images and one given as a volume.

2. New Volume Creation Approach
   - Everything now loads as images.
   - Volume streaming is performed image by image.
   - Only images are cached in the image cache.
   - For volume rendering, data goes directly from image cache to GPU, bypassing CPU scalar data.
   - Benefits: Eliminated need for scalar data in CPU, reduced memory usage, improved performance.

3. VoxelManager for Tools
   - Acts as an intermediary between indexes and scalar data.
   - Provides mappers from IJK to indexes.
   - Retrieves information without creating scalar data.
   - Processes each image individually.
   - Benefits: Efficient handling of tools requiring pixel data in CPU.

4. Handling Non-Image Volumes
   - Volumes without images (e.g., NIFTI) are chopped and converted to stack format.
   - Makes non-image volumes compatible with the new image-based approach.

5. Optimized Caching Mechanism
   - Data stored in native format instead of always caching as float32.
   - On-the-fly conversion to required format when updating GPU textures.
   - Benefits: Reduced memory usage, eliminated unnecessary data type conversions.

6. Elimination of SharedArrayBuffer
   - Removed dependency on SharedArrayBuffer.
   - Each decoded image goes directly to the GPU 3D texture at the correct size and position.
   - Benefits: Reduced security constraints, simplified web worker implementation.
