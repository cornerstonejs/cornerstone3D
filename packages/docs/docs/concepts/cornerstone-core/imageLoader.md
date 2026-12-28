---
id: imageLoader
title: Image Loaders
summary: JavaScript functions that retrieve and prepare medical images for display, supporting various formats and protocols through a pluggable architecture
---

# Image Loaders

An `ImageLoader` is a JavaScript function that is responsible for taking an [`ImageId`](./imageId.md) and returning
an [`Image Object`](./images.md). Since loading images usually requires a call to a server, the API for image loading needs to be asynchronous. Cornerstone requires that Image Loaders return an Object containing a Promise which Cornerstone will use to receive the Image Object asynchronously, or an Error if one has occurred.

## Image Loader Workflow

1. `ImageLoaders` register themselves using [`registerImageLoader`](/docs/api/core/namespaces/imageLoader/functions/registerImageLoader) API with cornerstone to load specific ImageId URL schemes
2. The application requests to load an image using the `loadImage` API for stack or `createAndCacheVolume` API for volume.
3. Cornerstone delegates the request to load the image to the `ImageLoader` registered with the URL scheme of the imageId.
4. The ImageLoader will return an `Image Load Object` containing a Promise which it will resolve with the corresponding Image Object once it has obtained the pixel data. Obtaining the pixel data may require a call to a remote server using `XMLHttpRequest`, decompression of the pixel data (e.g. from JPEG 2000), and conversion of the pixel data into the format that Cornerstone understands (e.g. RGB vs YBR color).
5. The [Image Object](./images.md) passed back by the resolved Promise is then displayed using `renderingEngine` API.

If something goes wrong, the promise rejects. This also holds when the loader
itself throws, and when no loader is registered for the scheme of the `ImageId`.
So one `catch` is enough:

```js
imageLoader.loadAndCacheImage(imageId).catch(showError);
```

Several viewports can ask for the same image. They share one request. If one of
them asks for a quick, lossy version and another for the full image, the second
promise waits for the full one.

## Register Image Loader

You can use [`registerImageLoader`](/docs/api/core/namespaces/imageLoader/functions/registerImageLoader) to make an external image loader available to the
cornerstone library. This function accept a `scheme` which the image loader function (second argument) should act on.

## Available Image Loaders

| Image Loader                                                                                                              | Used for                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [Cornerstone DICOM Image Loader](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/dicomImageLoader)      | DICOM Part 10 images; Supports WADO-URI and WADO-RS; Supports multi-frame DICOM instances; Supports reading DICOM files from the File objects |
| [Web image loader](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/core/examples/webLoader), an example | PNG and JPEG                                                                                                                                  |
| [Cornerstone-nifti-image-loader](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/nifti-volume-loader)   | NIFTI, 3D and [4D](./volumeLoader.md#decide-between-3d-and-4d)                                                                                |

### CornerstoneDICOMImageLoader

[`@cornerstonejs/dicom-image-loader`](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/dicomImageLoader) loads DICOM images. Its `init` registers the image loaders and the metadata providers:

```js
import { init } from '@cornerstonejs/dicom-image-loader';

init({
  // The number of workers that decode. The default is half of the cores.
  maxWebWorkers: 4,
});
```

After that, these image ids load with it:

| Image id              | The image                               |
| --------------------- | --------------------------------------- |
| `wadors:` + address   | A frame from a DICOMweb server          |
| `wadouri:` + address  | A DICOM file on a web server            |
| `dicomfile:` + number | A file of the user, in the file manager |

Call `init` once. Each call [empties the cache](../../how-to-guides/open-and-close-a-viewer.md#start-once).
[Load Images](../../tutorials/load-images.md) shows how to get the image ids and their
metadata.

### CornerstoneWebImageLoader

For PNG and JPEG images, see the [webLoader example](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/core/examples/webLoader)
