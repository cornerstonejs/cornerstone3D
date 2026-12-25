---
id: requestPoolManager
title: Request Pool Manager
summary: System for managing asynchronous image retrieval and decoding with separate queues for different operations, supporting request prioritization and reordering
---

# RequestPool Manager

A request pool runs requests in the order of their priority, and only a few at the same time.

## ImageLoad and ImageRetrieval Queues

There are two pools for images. `imageLoadPoolManager` holds the loads: the download and the
decoding of an image. `imageRetrievalPoolManager` holds the downloads alone. So a slow decoder does
not keep the next download from starting.

You can change how many requests of each kind run at the same time:

```js
// Loading = Retrieval + Decoding
imageLoadPoolManager.maxNumRequests = {
  interaction: 1000,
  thumbnail: 1000,
  prefetch: 1000,
};

// Retrieval (usually) === XHR requests
imageRetrievalPoolManager.maxNumRequests = {
  interaction: 20,
  thumbnail: 20,
  prefetch: 20,
};
```

### Usage

In your custom `imageLoader` or `volumeLoader`, to properly use the
poolManagers inside cornerstone, you need to define a `sendRequest` function to make an load image request.

```js
import { Enums, imageLoader, imageLoadPoolManager } from '@cornerstonejs/core';

function sendRequest(imageId, imageIdIndex, options) {
  return imageLoader.loadAndCacheImage(imageId, options).then(
    (image) => {
      // render
      successCallback.call(this, image, imageIdIndex, imageId);
    },
    (error) => {
      errorCallback.call(this, error, imageIdIndex, imageId);
    }
  );
}

const imageId = 'schema://image';
const imageIdIndex = 10;

const requestType = Enums.RequestType.Interaction;
const priority = -5;
const additionalDetails = { imageId };
const options = {
  targetBuffer: {
    type: 'Float32Array',
  },
};

imageLoadPoolManager.addRequest(
  sendRequest.bind(this, imageId, imageIdIndex, options),
  requestType,
  additionalDetails,
  priority
);
```

## Requests re-ordering

You could have a certain sequence in mind for retrieving the images. For example,
suppose you want to load a volume from the middle slice to the top and bottom.
We have implemented such option in the `cornerstoneStreamingImageVolumeLoader`.
You can read more about it in the [re-ordering requests](../streaming-image-volume/re-order) section.
