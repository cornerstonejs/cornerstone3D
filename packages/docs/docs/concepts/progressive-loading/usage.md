---
id: usage
title: Usage
summary: Guide to implementing progressive loading in Cornerstone3D applications through the imageRetrieveMetadataProvider for both stacks and volumes
---

Now that we have learned about the retrieve configuration, let's see how we can use it in Cornerstone3D.

## `imageRetrieveMetadataProvider`

This metadata provider holds the retrieve configurations. To load a set of images progressively, add a configuration to it.

### Stacks

You can specify an imageId-specific retrieve configuration by including the imageIds as the key for your metadata. Considering our
one stage retrieve configuration from the previous section we have the following:

```js
import { utilities } from '@cornerstonejs/core';

const retrieveConfiguration = {
  stages: [
    {
      id: 'initialImages',
      retrieveType: 'single',
    },
  ],
  retrieveOptions: {
    single: {
      streaming: true,
    },
  },
};

utilities.imageRetrieveMetadataProvider.add('imageId1', retrieveConfiguration);
```

If you don't need to define an imageId-specific retrieve configuration, you can then scope your metadata to `stack` in order for it to be applied to all imageIds.

```js
utilities.imageRetrieveMetadataProvider.add('stack', retrieveConfiguration);
```

### Volumes

For loading a volume as progressive loading, you can use the `volumeId` as the key for your metadata.

```js
import { utilities } from '@cornerstonejs/core';

const volumeId = 'cornerstoneStreamingImageVolume:CT_VOLUME';
utilities.imageRetrieveMetadataProvider.add(volumeId, retrieveConfiguration);
```

Or you can scope your metadata to `volume` in order for it to be applied to all volumeIds.

```js
utilities.imageRetrieveMetadataProvider.add('volume', retrieveConfiguration);
```

:::tip
That is all you need to do! Everything else for loading the image progressively is handled by the Cornerstone3D library.
:::
