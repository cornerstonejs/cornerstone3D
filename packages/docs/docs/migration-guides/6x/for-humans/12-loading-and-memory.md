---
id: loading-and-memory
title: Loading and memory
summary: What a loading volume tells you, what happens to an image that does not arrive, which images a full cache keeps, and how to open NIfTI files.
---

# Loading and memory

## One copy of the pixels

A volume holds no voxels of its own. It is a list of images in the cache. A
stack view, an MPR and a tool over the same series share these images.

This has two effects that you notice:

- A frame that one viewport loaded is there for all of them.
- A volume whose images leave the cache has holes. So the cache now knows which
  images a volume needs, see [What a full cache keeps](#what-a-full-cache-keeps).

## Wait for a volume

A viewport draws each image as it arrives. Wait only if your own code reads
the voxels of the whole volume.

```ts title="5.x"
// True after every load, also when images were missing
if (volume.loadStatus.loaded) computeHistogram(volume);
```

```ts
// True only when every image is there
if (volume.loadStatus?.loaded) computeHistogram(volume);
```

To know that a load has ended, with or without all images, listen for
`IMAGE_VOLUME_LOADING_COMPLETED`. Add the listener **before** the viewport mounts
the volume. The event is not repeated for a later listener, and a load can end
at once when the images are in the cache. Do not check
`!volume.loadStatus.loading` instead: that is also true before the first load.

If the load may be over already, ask the volume:

```ts
// At once if every image is there, otherwise at the end of the load
volume.load(() => {
  if (volume.loadStatus?.loaded) computeHistogram(volume);
});
```

This call can start a load: it asks for images that are missing or that failed.
It does not call back when the load is cancelled. Listen for
`IMAGE_VOLUME_LOADING_CANCELLED` to know that.

A volume that you made from images in the cache may have nothing to load. It has
no `loadStatus`, fires no event and does not call back.

**A failed image is asked for again.** A server can fail for a moment. Each
later `volume.load()` asks for the missing images, and each viewport that
mounts the volume calls it. So the event can fire more than once.

**Opening another study stops the load.** If the volume leaves the cache while
it is being made, the promise rejects with an `AbortError`. That is no failure
that a user has to see:

```ts
try {
  await viewport.setDisplaySets({ displaySetId: 'ct' });
} catch (error) {
  if ((error as Error).name !== 'AbortError') showError(error);
}
```

## Choose the order of the images

To load two series side by side, put their requests into the queue **before** a
viewport mounts them. The mount then joins your load and starts no second one.
[Custom volume loading order](../../../how-to-guides/custom-volume-loading-order.md)
has the steps.

## Check your download limit

An application can limit how many downloads run at a time:

```ts
// The example of the 5.x documentation
imageRetrievalPoolManager.setMaxSimultaneousRequests(
  Enums.RequestType.Prefetch,
  20
);
```

**In 5.x this limit did nothing.** All downloads started at once. Now it holds,
so this example lets 20 background downloads run at a time. The default is 200.

Look for `imageRetrievalPoolManager` in your code, and check the number:

- A low number can now make a load slower, most of all from a distant server.
- If you have no reason for a number of your own, remove the line.

An image that the user asks for passes the downloads that still wait. Up to 200
of them can run already, and those still come first.

There is one exception to the limit. If a server sends nothing for a minute, the
downloads that wait for it no longer count, and the next ones start. So a server
that does not answer cannot stop the others.

If you empty this queue when a study closes, the images that still waited fail
with an `AbortError`. That is no failure that a user has to see.
[The limit on downloads](../../../concepts/cornerstone-core/requestPoolManager.md#the-limit-on-downloads)
has the details, and what to do about a server that does not answer.

## What a full cache keeps

When the cache needs room, it removes images that a loader can bring back. It
never removes these:

| Image                                                        | Until                                   |
| ------------------------------------------------------------ | --------------------------------------- |
| An image of a volume in the cache                            | The last volume that uses it is removed |
| A mask image of a segmentation                               | You remove the segmentation             |
| An image that you derived, with `createAndCacheDerivedImage` | You release or remove it                |

In 5.x a full cache could remove the mask images of a stack, and the user's
work with them.

If you made the mask as a volume, with `createAndCacheDerivedLabelmapVolume`, that
volume stays in the cache after you remove the segmentation, and it keeps its images.
Remove it too: `cache.removeVolumeLoadObject(maskVolumeId)`. See
[Open and close a viewer](../../../how-to-guides/open-and-close-a-viewer.md#what-stays-in-memory).

The last row needs your attention. An application that makes derived images
of its own has to let them go, or they fill the cache:

```ts
// The cache may remove them when it needs room
cache.releaseImages(derivedImageIds);

// Or remove one now
cache.removeImageLoadObject(derivedImageIds[0]);
```

A local volume with `preventCache: true` keeps its slices in the same way. Call
`cache.releaseImages(volume.imageIds)` when you are done with it.

If your application keeps images for a reason of its own, name them:

```ts
const release = cache.addImageRetainer(() => imageIdsOfMyReport);
// Later, when the report closes
release();
```

If nothing can go, the new image is not cached and `CACHE_SIZE_EXCEEDED` fires.
A stack still shows it. A volume counts it as failed and asks again later.
`cache.purgeCache()` removes everything, masks too.

### Close local files

A local file is held in three places: the file itself, the decoded image and the
parsed file, which has all its pixels too. Cornerstone does not know when you are
done with a study, so let go of all three when the user closes it:

```ts
import { wadouri } from '@cornerstonejs/dicom-image-loader';
import * as metadata from '@cornerstonejs/metadata';

const { NATURALIZED } = metadata.Enums.MetadataModules;

// First take the study out of the viewports, and remove its volumes
for (const imageId of imageIdsOfStudy) {
  if (cache.getImageLoadObject(imageId)) {
    cache.removeImageLoadObject(imageId);
  }
  // The parsed file, with the metadata of all its frames
  metadata.utilities.clearTypedCacheData(NATURALIZED, imageId);
  wadouri.fileManager.remove(Number(wadouri.parseImageId(imageId).url));
}
```

If you skip the metadata, the files take their full size in memory once more each
time the user opens them. Remote DICOM files (`wadouri:`) need the same line.

Do not clear the metadata of an image that is still open: its measurements need
them. `wadouri.fileManager.purge()` forgets every file, but no image and no
metadata, so open images keep working.

The next file gets a new image ID, so it never shows the picture or the pixel size
of an earlier one. In 5.x the IDs started again at `dicomfile:0` after `purge()`.
Always use the ID that `fileManager.add(file)` returns.

## Voxels can change their type

DICOM headers are sometimes wrong: a file says 12 bits and holds larger values.
Cornerstone checks the values of each image that arrives. If one does not fit,
the volume switches to the smallest type that holds it, for every modality. It
does the same when you write a value that does not fit.

So do not keep an array of voxels across a load or a write. Read it again.

A volume in color has three values for each voxel, also for `YBR` and
`PALETTE COLOR` files:

```ts
const step = volume.voxelManager?.numberOfComponents ?? 1;
for (let i = 0; i < voxels.length; i += step) {
  useVoxel(voxels.subarray(i, i + step));
}
```

## NIfTI files

A 4D NIfTI file, such as an fMRI, now gives **all** its volumes. 5.x opened the
first one and dropped the others without a word. Decide what you want to show:

```ts
const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);

if (imageIdGroups.length > 1) {
  // Every volume, one dimension group each
  displaySetRegistry.add('fmri', {
    imageIds,
    volumeId: 'cornerstoneStreamingDynamicImageVolume:fmri',
  });
} else {
  displaySetRegistry.add('fmri', { imageIds });
}
```

To show only the first volume, as in 5.x, register `imageIdGroups[0]`.

- The number of a group is its place in the file. NIfTI does not always say
  whether the fourth axis is time, a b-value or something else.
- **Values can differ from 5.x, and are right now.** This holds for files with only a
  slope or only an intercept, for big-endian files, and for large values.
  Remove your own rescaling.
- **The promise rejects** for a file that is missing, broken or not supported,
  such as RGB24, INT64 or a file with a fifth dimension. Catch it and tell the
  user.

## When the GPU has no room

Most views need no 3D texture. A thick slab and a 3D viewport do. If you limit
the texture memory with `ImageVolume.setTextureBudget(bytes)` and it is used
up:

- **A slab** is cut on the CPU, with the same depth and the same picture. It goes
  back to the GPU when there is room.
- **A 3D viewport or a slab in color** shows nothing of that volume, and never
  the wrong dimension group. Tell the user why:

```ts
const state = viewport.getFidelityState();
if (state.shownState === 'unavailable') {
  showMessage((state.issues ?? []).map(({ message }) => message).join(' '));
}
```
