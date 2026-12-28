import * as cornerstone from '@cornerstonejs/core';

// Todo: this loader should exist in a separate package in the same monorepo

/**
 * creates a cornerstone Image object for the specified pixels and imageId
 *
 * The cache keeps this object, so it refers to the RGB pixels only. A callback
 * that refers to the decoded image would keep a second copy of the pixels.
 *
 * @param pixels - The RGB pixels, with their size
 * @param imageId - the imageId for this image
 * @returns Cornerstone Image Object
 */
function createImage({ rgb, rows, columns }: RGBPixels, imageId: string) {
  return {
    imageId,
    minPixelValue: 0,
    maxPixelValue: 255,
    slope: 1,
    intercept: 0,
    windowCenter: 128,
    windowWidth: 255,
    voiLUTFunction: cornerstone.Enums.VOILUTFunctionType.LINEAR,
    dataType: 'Uint8Array' as const,
    getPixelData: () => rgb,
    // Cornerstone draws the RGB pixels itself when there is no canvas
    getCanvas: undefined,
    rows,
    columns,
    height: rows,
    width: columns,
    color: true,
    // we converted the canvas rgba already to rgb
    rgba: false,
    columnPixelSpacing: 1, // for web it's always 1
    rowPixelSpacing: 1, // for web it's always 1
    invert: false,
    sizeInBytes: rgb.byteLength,
    numberOfComponents: 3,
  };
}

type RGBPixels = { rgb: Uint8Array; rows: number; columns: number };

/**
 * Decodes an image file to RGB pixels, and frees the decoded image and the
 * canvas right away instead of when the browser collects its garbage.
 */
async function decodeToRGB(arrayBuffer: ArrayBuffer): Promise<RGBPixels> {
  const bitmap = await createImageBitmap(new Blob([arrayBuffer]));
  const { width: columns, height: rows } = bitmap;
  const canvas = document.createElement('canvas');
  canvas.width = columns;
  canvas.height = rows;

  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();

  const { data } = context.getImageData(0, 0, columns, rows);
  canvas.width = 0;
  canvas.height = 0;

  // remove the alpha channel (RGBA to RGB)
  const rgb = new Uint8Array(columns * rows * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    rgb[j] = data[i];
    rgb[j + 1] = data[i + 1];
    rgb[j + 2] = data[i + 2];
  }

  return { rgb, rows, columns };
}

//
// This is a cornerstone image loader for web images such as PNG and JPEG
//
const options = {
  // callback allowing customization of the xhr (e.g. adding custom auth headers, cors, etc)
  beforeSend: (xhr) => {
    // xhr
  },
};

// Loads an image given a url to an image
function loadImage(uri, imageId) {
  const xhr = new XMLHttpRequest();

  xhr.open('GET', uri, true);
  xhr.responseType = 'arraybuffer';
  options.beforeSend(xhr);

  xhr.onprogress = function (oProgress) {
    if (oProgress.lengthComputable) {
      // evt.loaded the bytes browser receive
      // evt.total the total bytes set by the header
      const loaded = oProgress.loaded;
      const total = oProgress.total;
      const percentComplete = Math.round((loaded / total) * 100);

      const eventDetail = {
        imageId,
        loaded,
        total,
        percentComplete,
      };

      cornerstone.triggerEvent(
        cornerstone.eventTarget,
        'cornerstoneimageloadprogress',
        eventDetail
      );
    }
  };

  const promise = new Promise<ReturnType<typeof createImage>>(
    (resolve, reject) => {
      xhr.onload = function () {
        decodeToRGB(this.response)
          .then((pixels) => createImage(pixels, imageId))
          .then(resolve, reject);
      };
      xhr.onerror = function (error) {
        reject(error);
      };

      xhr.send();
    }
  );

  const cancelFn = () => {
    xhr.abort();
  };

  return {
    promise,
    cancelFn,
  };
}

function registerWebImageLoader(imageLoader): void {
  imageLoader.registerImageLoader('web', _loadImageIntoBuffer);
}

/**
 * Small stripped down loader from cornerstoneDICOMImageLoader
 * Which doesn't create cornerstone images that we don't need
 */
function _loadImageIntoBuffer(
  imageId: string,
  options?: {
    targetBuffer?: {
      arrayBuffer: ArrayBuffer;
      offset: number;
      length: number;
    };
  }
): cornerstone.Types.IImageLoadObject {
  const uri = imageId.replace('web:', '');

  const request = loadImage(uri, imageId);
  const promise = request.promise.then((image) => {
    if (options?.targetBuffer?.length) {
      const { arrayBuffer, offset, length } = options.targetBuffer;
      new Uint8Array(arrayBuffer, offset, length).set(image.getPixelData());
    }
    return image;
  });
  return { promise, cancelFn: request.cancelFn };
}

export default registerWebImageLoader;
