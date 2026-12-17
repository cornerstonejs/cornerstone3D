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
[the dimension group of a dynamic volume](../../migration-guides/6x/2-rendering-changes.md#the-dimension-group-of-a-dynamic-volume).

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
dynamic loader. Both built-in functions require image IDs. A custom loader
returns an object with a `promise` that resolves to the volume and can
provide `cancelFn` and `decache` callbacks.

## Default unknown volume loader

If the volume ID has no scheme or the scheme has no registered loader,
Cornerstone calls the fallback loader. The default is
`cornerstoneStreamingImageVolumeLoader`. Applications can replace it with
`volumeLoader.registerUnknownVolumeLoader`. Use the dynamic scheme explicitly
for 4D data.
