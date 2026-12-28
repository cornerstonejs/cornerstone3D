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

| Pool                        | A request is                           | Default limit of each type |
| --------------------------- | -------------------------------------- | -------------------------- |
| `imageLoadPoolManager`      | an image, with its download and decode | 1000                       |
| `imageRetrievalPoolManager` | a download, usually an XHR request     | 200                        |

Set the limit of one type with `setMaxSimultaneousRequests`. Do not give
`maxNumRequests` a new object: a type that it leaves out sends no request any more.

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

## The limit on downloads

`imageRetrievalPoolManager` limits how many downloads of each type run at a time:

```js
// The default: at most 200 background downloads at a time
imageRetrievalPoolManager.setMaxSimultaneousRequests(
  Enums.RequestType.Prefetch,
  200
);
```

- **What counts.** A download counts from its start until its last byte arrives or
  it fails. The time that your `beforeSend` and `beforeProcessing` take counts too.
  The decode of the image does not.
- **Which loaders.** The WADO-RS loader (`wadors:`) uses this pool. WADO-URI,
  local files and NIfTI files do not.
- **An image that the user asks for passes the waiting downloads.** Its own
  download can wait here as part of a background load. Then it becomes a request
  of type `Interaction` and passes the others. The image is downloaded once.
- **It does not pass the downloads that run.** With the default that can be 200.
  The browser works through them first, and with HTTP/1.1 it sends about six at a
  time.
- **A pane that draws from a volume,** such as a sagittal one, asks for no single
  image. It waits for the load of the volume, which is a background load.

:::note Check a limit that you set before 6.0

Look for the number 20. Earlier versions of this page used it in their example.

Before 6.0 this limit did nothing: every download started at once. Now it holds,
so a low number can slow down a load that was fast before, most of all from a
distant server. Remove a limit that you do not need.

:::

### A server that does not answer

By default a download has no time limit: `xhr.timeout` is 0. If a server takes a
request and never answers, the download never ends.

Such downloads do not stop the others for good. When a server sends no data for 60
seconds, the downloads that wait for it no longer count, and the next ones start.
Nothing is aborted, and an answer that comes later still gives its image. There is
no setting for this.

On a slow line the limit still holds. The data of one download counts for all that
were sent to the same server, because they share its connections. With HTTP/1.1 the
browser sends about six at a time. With HTTP/2 about 100 share one connection, and
one of them can wait for minutes until its turn comes.

What counts as data:

| Request    | Data                                              |
| ---------- | ------------------------------------------------- |
| XHR        | each part of the body, as in the `progress` event |
| Streaming  | each part of the body                             |
| Byte range | only the complete body                            |

- **Byte ranges can pass the limit on a slow line,** when none of them is complete
  within 60 seconds.
- **A `beforeSend` that takes longer than 60 seconds** no longer counts. Nothing has
  been sent by then, so the data of other downloads does not count for it.
- **A few images that hang** keep their places while their server sends data for
  others.
- **`imageLoadPoolManager` has no such rule.** A download that never ends keeps its
  place there. So 1000 of them stop the background loads, or as many as your own
  limit allows.

An application can also set a time limit for each download. The image then fails,
and the next download starts:

```js
dicomImageLoader.init({
  beforeSend: (xhr) => {
    // Streaming and byte range requests have no xhr
    if (xhr) {
      xhr.timeout = timeLimitInMs;
    }
  },
});
```

:::note Images that are fine can fail too

The time runs from when the request is sent. It includes the wait in the browser
behind up to 200 other downloads, which can take many minutes on a slow line. No
number suits every line, so set a limit only if you know the lines of your users.

:::

The limit does not end a `beforeSend` that never finishes, for example one that
waits for a login. Nothing has been sent by then.

### Remove downloads that wait

`clearRequestStack(type)` and `filterRequests(keep)` remove the downloads that
still wait, for example when a study closes. Their images fail with an error whose
`name` is `'AbortError'`, and `IMAGE_LOAD_FAILED` fires for each of them. A later
request downloads them again. Downloads that run go on.

## Requests re-ordering

You could have a certain sequence in mind for retrieving the images. For example,
suppose you want to load a volume from the middle slice to the top and bottom.
We have implemented such option in the `cornerstoneStreamingImageVolumeLoader`.
You can read more about it in the [re-ordering requests](../streaming-image-volume/re-order) section.
