---
id: re-order
title: Re-ordering Image Requests
summary: Technique for optimizing volume loading by controlling the order in which image requests are processed, allowing for custom loading patterns
---

# Re-ordering Image Requests

As mentioned in the [`Streaming of Volume Data`](./streaming.md) section, creation and
caching of a volume is separated from the loading of the image data.

This gives us the flexibility of loading images in any order, and the ability to
re-order the image requests to load the images in the correct order.

## getImageLoadRequests

After you create the `StreamingImageVolume` instance, you can call `getImageLoadRequests` to get the image load requests.
You can then re-order (or interleave the series request with
another series) the image requests to load the images in desired order.

- Asking for the requests starts nothing and changes nothing.
- Put them into the `imageLoadPoolManager` **before** a viewport mounts the
  volume. The mount then joins your load. If the mount comes first, it starts a
  load in the default order.
- Requests that you took before `cancelLoading()` start nothing any more. Take
  new ones.

[Custom volume loading order](../../how-to-guides/custom-volume-loading-order.md)
shows all steps.
