---
id: volumeLoader
title: Volume Loaders
summary: Pluggable functions that retrieve and prepare 3D volumes for rendering, supporting both streaming of 2D image sets and direct 3D data formats
---

# Volume Loaders

A volume loader builds a volume from image IDs or a source such as a NIfTI
file. The part of the volume ID before the first colon selects the loader.
Give each volume a unique ID because Cornerstone reuses a cached volume
when the ID matches.

## Load a series

For a 3D series, pass the images in the series. For a dynamic series,
pass the complete list of images across all phases and select the
dynamic loader. At startup, Cornerstone registers the dynamic scheme.
The 3D example uses the default fallback loader. If your application
replaces the fallback, register the 3D scheme explicitly.

```ts
import { volumeLoader } from '@cornerstonejs/core';

async function openSeries(
  seriesId: string,
  imageIds: string[],
  dynamic = false
) {
  const scheme = dynamic
    ? 'cornerstoneStreamingDynamicImageVolume'
    : 'cornerstoneStreamingImageVolume';
  const volume = await volumeLoader.createAndCacheVolume(
    `${scheme}:${seriesId}`,
    { imageIds }
  );
  volume.load();
  return volume;
}
```

Supply the image metadata before creating the volume. The loader uses it to
sort the frames, set the spacing and place the grid in world coordinates.
The promise resolves when the volume is available. Its `load()` method
starts streaming frames. Each decoded frame updates the relevant slices.

The dynamic loader splits the images into dimension groups. A planar or
3D viewport can select a group independently. See
[the dimension group of a dynamic volume](../../migration-guides/6x/for-agents/2-rendering-changes.md#the-dimension-group-of-a-dynamic-volume).

### Decide between 3D and 4D

A 3D volume takes one image for each slice. It refuses a list with several
dimension groups, and the error names their number. Look at the images before you
choose the scheme:

```ts
import { utilities } from '@cornerstonejs/core';

function openAny(seriesId: string, imageIds: string[]) {
  const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);
  return openSeries(seriesId, imageIds, imageIdGroups.length > 1);
}
```

To open a single group as a 3D volume, pass `imageIdGroups[0]`. The headers
have to be there for this: while they are missing, a 4D series looks like a 3D
one. `utilities.areDimensionGroupsKnown(imageIds)` tells whether the answer is
final.

NIfTI files work alike. `createNiftiImageIdsAndCacheMetadata` gives the images of
every volume in the file, so a 4D file needs the dynamic scheme.

### Know when a load has ended

`load()` returns at once. `volume.loadStatus.loaded` becomes true only when every
image is there. If images failed, the load still ends:
`IMAGE_VOLUME_LOADING_COMPLETED` fires, `loading` is false and `loaded` stays
false. The next `load()` asks for the failed images again.

`openSeries` above starts the load before it returns the volume. A listener that
you add then can be too late, because a load of cached images ends inside
`load()`. Give `load` a callback instead. It joins the load that runs, and is
called at once if every image is there:

```ts
async function measureSeries(
  seriesId: string,
  imageIds: string[],
  measure: () => void
) {
  const volume = await openSeries(seriesId, imageIds);
  volume.load(() => {
    // False when an image failed
    if (volume.loadStatus?.loaded) measure();
  });
}
```

To use the event, add its listener before the load starts. See
[wait for all images](../streaming-image-volume/streaming.md#wait-for-all-images).

If the volume leaves the cache while the loader makes it, for example because
the user opened another study, `createAndCacheVolume` rejects with an error
whose `name` is `'AbortError'`.

## Register Volume Loaders

Use [`registerVolumeLoader`](/docs/api/core/namespaces/volumeLoader/functions/registerVolumeLoader)
when your application needs a custom scheme. Keep the `volumeLoader`
import from the first example. You can pass either built-in function
directly under strict TypeScript settings.

```ts
import {
  cornerstoneStreamingImageVolumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
} from '@cornerstonejs/core';

volumeLoader.registerVolumeLoader(
  'study3d',
  cornerstoneStreamingImageVolumeLoader
);
volumeLoader.registerVolumeLoader(
  'study4d',
  cornerstoneStreamingDynamicImageVolumeLoader
);
```

After registration, a volume ID such as `study4d:perfusion` selects the
dynamic loader. Pass the complete list of image IDs to the display set.
The first viewport can request a dimension group before the volume enters
the cache. Cornerstone recognizes the registered built-in function even
under a different scheme. A wrapper around the function has its own
identity. The `cornerstoneStreamingDynamicImageVolume:` scheme still
requests a dynamic mount when you supply a wrapper there. For a wrapper
under a custom name, cache the dynamic volume before mounting it if you
need the phase information on first display.

Both built-in functions require image IDs. A custom loader returns an
object with a `promise` that resolves to the volume and can provide
`cancelFn` and `decache` callbacks.

## Default unknown volume loader

If the volume ID has no scheme or the scheme has no registered loader,
Cornerstone calls the fallback loader. The default is
`cornerstoneStreamingImageVolumeLoader`. Applications can replace it with
`volumeLoader.registerUnknownVolumeLoader`. Prefer an explicit dynamic
scheme when the application opens both 3D and 4D data.

The fallback is shared across viewports. If a test or application changes
it temporarily, keep the previous function and restore it afterward.
TypeScript infers a type that covers custom and built-in loaders.

```ts
const previous = volumeLoader.registerUnknownVolumeLoader(
  cornerstoneStreamingImageVolumeLoader
);
// Open data that needs this fallback.
if (previous) volumeLoader.registerUnknownVolumeLoader(previous);
```

### Store or call a previous fallback

In 5.x, applications often stored the previous loader in a
`Types.VolumeLoaderFn` variable or property. That type permits a call with
only a volume ID. The previous loader in 6.0 can be a built-in streaming
loader, which also requires image IDs. Under strict TypeScript settings,
use the registration function's return type for both forms of storage.

```ts
type Fallback = ReturnType<typeof volumeLoader.registerUnknownVolumeLoader>;
const saved: Fallback = previous;
const viewer: { fallback: Fallback } = { fallback: saved };
```

If your loader delegates to the previous one, validate the IDs before
calling it. Pass through any other options your application supplies.

```ts
import type { Types } from '@cornerstonejs/core';

const delegate: Types.VolumeLoaderFn = (id, options) => {
  const { fallback } = viewer;
  const imageIds = options?.imageIds;
  if (
    !fallback ||
    !Array.isArray(imageIds) ||
    !imageIds.length ||
    !imageIds.every((item) => typeof item === 'string' && item.length > 0)
  ) {
    throw new Error('Delegation requires a fallback and image IDs');
  }
  return fallback(id, { ...options, imageIds });
};
```

An application that knows its own loader can still call that function
directly with the options it accepts.
