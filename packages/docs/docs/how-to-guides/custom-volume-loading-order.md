---
id: custom-volume-loading
title: Custom Volume Loading Order
summary: Tutorial for customizing the order in which volume slices are loaded, allowing for interleaved loading of multiple volumes for improved visualization
---

# Custom Volume Loading Order

In this how-to guide we will show you how to load a volume in a custom order.

## Introduction

`Volumes` can be made from a set of 2D images, one question you might ask is:

:::note How

How can I re-order the image requests (top-down, bottom-up, etc.) in a volume loading process?

:::

## Implementation

Let's re-order two volume loadings so that they load their slice together (instead of one volume after the other). To create a custom volume loading order, we need to get the `imageLoadRequests` from the volume objects and sort them in a custom order.

Do this **before** a viewport shows the volumes. A viewport that mounts a volume
calls its `load()`. If your requests are in the queue by then, the viewport joins
them. If not, it starts a load in the default order, and your order has little
effect.

### Step 1: Create a Volume

We create a volume similar to previous tutorials out of set of `imageIds`

```ts
import {
  displaySetRegistry,
  imageLoadPoolManager,
  volumeLoader,
  type StreamingImageVolume,
} from '@cornerstonejs/core';

const ptVolume = (await volumeLoader.createAndCacheVolume(ptVolumeId, {
  imageIds: ptImageIds,
})) as StreamingImageVolume;
const ctVolume = (await volumeLoader.createAndCacheVolume(ctVolumeId, {
  imageIds: ctImageIds,
})) as StreamingImageVolume;
```

### Step 2: Getting imageLoad requests

Next, we need to get the imageLoad requests. This starts no load.

```ts
const ctRequests = ctVolume.getImageLoadRequests(0);
const ptRequests = ptVolume.getImageLoadRequests(0);
```

### Step 3: Custom ordering of requests

We merge the two lists, one request of each in turn.

```ts
const ctPtRequests = [];
for (let i = 0; i < Math.max(ctRequests.length, ptRequests.length); i++) {
  if (ctRequests[i]) ctPtRequests.push(ctRequests[i]);
  if (ptRequests[i]) ctPtRequests.push(ptRequests[i]);
}
```

### Step 4: Add requests back to imageLoadPoolManager

We need to add back the requests to the `imageLoadPoolManager` (we need to take
care of the values to be bound to the `callLoadImage` too). Pass the
`additionalDetails` on unchanged: the volume finds its requests by them.

```ts
ctPtRequests.forEach((request) => {
  const { callLoadImage, imageId, imageIdIndex, options } = request;

  imageLoadPoolManager.addRequest(
    () => callLoadImage(imageId, imageIdIndex, options),
    request.requestType,
    request.additionalDetails,
    request.priority
  );
});
```

### Step 5: Show the volumes

Now mount them. The viewports draw the slices in the order in which they arrive.

```ts
displaySetRegistry.add('ct', { imageIds: ctImageIds, volumeId: ctVolumeId });
displaySetRegistry.add('pt', { imageIds: ptImageIds, volumeId: ptVolumeId });

await viewport.setDisplaySets({ displaySetId: 'ct' }, { displaySetId: 'pt' });
```

:::note Tip

There is no need to call `volume.load` yourself.

If you cancel the load with `volume.cancelLoading()`, take new requests to start
it again. The old ones do nothing. A queue of your own, outside the
`imageLoadPoolManager`, is not seen by a viewport: it then starts its own load.

:::

## Results

![customLoading](../assets/custom-loading.gif)
