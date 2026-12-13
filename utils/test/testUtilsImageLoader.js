import { cache, utilities } from '@cornerstonejs/core';
import { decodeImageIdInfo } from './testUtils';
import {
  getVerticalBarImage,
  getVerticalBarRGBImage,
} from './testUtilsPixelData';

const typedArrayConstructors = {
  Uint8Array,
  Uint16Array,
  Float32Array,
};

function getTypedArrayConstructor(dataType = 'Uint8Array') {
  const TypedArrayConstructor = typedArrayConstructors[dataType];

  if (!TypedArrayConstructor) {
    throw new Error(`Unsupported fake image data type: ${dataType}`);
  }

  return TypedArrayConstructor;
}

function getBitsAllocated(dataType = 'Uint8Array') {
  switch (dataType) {
    case 'Uint16Array':
      return 16;
    case 'Float32Array':
      return 32;
    case 'Uint8Array':
    default:
      return 8;
  }
}

/**
 * It creates an image based on the imageId name for testing purposes. It splits the imageId
 * based on "_" and deciphers each field of scheme, rows, columns, barStart, barWidth, x_spacing, y_spacing, rgb, and PT.
 * An optional `photometricInterpretation` field, MONOCHROME1 for example, gives the
 * photometric interpretation of the image; a MONOCHROME1 image is marked `invert`.
 * fakeLoader: myImage_64_64_10_20_1_1_0 will load a grayscale test image of size 64 by
 * 64 and with a vertical bar which starts at 10th pixel and span 20 pixels
 * width, with pixel spacing of 1 mm and 1 mm in x and y direction.
 *
 * fakeImageLoader should be registered for each test image:
 *
 * @example
 * ```javascript
 * imageLoader.registerImageLoader('fakeImageLoader', imageLoader)
 * ```
 *
 * then you can use imageId like: 'fakeImageLoader: myImage_64_64_10_20_1_1_0'
 *
 * @param {imageId} imageId
 * @returns Promise that resolves to the image
 */
const fakeImageLoader = (imageId) => {
  const imageInfo = decodeImageIdInfo(imageId);
  const {
    rows,
    columns,
    barStart,
    barWidth,
    xSpacing,
    ySpacing,
    rgb,
    id,
    dataType,
    photometricInterpretation = rgb ? 'RGB' : 'MONOCHROME2',
  } = imageInfo;

  const numberOfComponents = rgb ? 3 : 1;
  const TypedArrayConstructor = getTypedArrayConstructor(dataType);
  const pixelData = new TypedArrayConstructor(
    rows * columns * numberOfComponents
  );

  const imageVoxelManager = utilities.VoxelManager.createImageVoxelManager({
    height: rows,
    width: columns,
    numberOfComponents,
    scalarData: pixelData,
  });

  const image = {
    rows,
    columns,
    width: columns,
    height: rows,
    imageId,
    intercept: 0,
    slope: 1,
    voxelManager: imageVoxelManager,
    invert: photometricInterpretation === 'MONOCHROME1',
    windowCenter: 40,
    windowWidth: 400,
    maxPixelValue: 255,
    minPixelValue: 0,
    rowPixelSpacing: ySpacing,
    columnPixelSpacing: xSpacing,
    getPixelData: () => imageVoxelManager.getScalarData(),
    sizeInBytes: pixelData.byteLength,
    FrameOfReferenceUID: 'Stack_Frame_Of_Reference',
    imageFrame: {
      photometricInterpretation,
    },
  };

  if (rgb) {
    getVerticalBarRGBImage(
      imageVoxelManager,
      rows,
      columns,
      barStart,
      barWidth
    );
  } else {
    getVerticalBarImage(imageVoxelManager, rows, columns, barStart, barWidth);
  }

  // Todo: separated fakeImageLoader for cpu and gpu

  return {
    promise: Promise.resolve(image),
  };
};

/**
 * Returns the requested metadata for the imageId
 *
 * Note: fakeMetadataLoader should be added as a provider for each test
 *
 * ```javascript
 * metaData.addProvider(fakeMetaDataProvider, 10000)
 * ```
 *
 * @param {string} type - metadata type
 * @param {string} imageId - the imageId
 * @returns metadata based on the imageId and type
 */
function fakeMetaDataProvider(type, imageId) {
  if (!imageId?.startsWith('fakeImageLoader')) {
    return;
  }

  // don't try to provide incorrect information for derived
  // images, as it will cause errors, rather let the rest of providers
  // handle it
  if (imageId.startsWith('derived')) {
    return;
  }

  if (Array.isArray(imageId)) {
    return;
  }

  if (typeof imageId !== 'string') {
    throw new Error(
      `Expected imageId to be of type string, but received ${imageId}`
    );
  }

  const imageInfo = decodeImageIdInfo(imageId);

  if (!imageInfo) {
    return;
  }

  const {
    rows,
    columns,
    barStart,
    barWidth,
    xSpacing,
    ySpacing,
    sliceIndex = 0,
    rgb,
    PT = false,
    id,
    ipp = [0, 0, sliceIndex],
    dataType,
    photometricInterpretation = rgb ? 'RGB' : 'MONOCHROME2',
  } = imageInfo;

  const modality = PT ? 'PT' : 'MR';
  const bitsAllocated = rgb ? 24 : getBitsAllocated(dataType);

  if (type === 'imagePixelModule') {
    const imagePixelModule = {
      photometricInterpretation,
      rows,
      columns,
      samplesPerPixel: rgb ? 3 : 1,
      bitsAllocated,
      bitsStored: bitsAllocated,
      highBit: bitsAllocated,
      pixelRepresentation: 0,
    };

    return imagePixelModule;
  } else if (type === 'generalSeriesModule') {
    const generalSeriesModule = {
      modality: modality,
    };
    return generalSeriesModule;
  } else if (type === 'scalingModule') {
    const scalingModule = {
      suvbw: 100,
      suvlbm: 100,
      suvbsa: 100,
    };
    return scalingModule;
  } else if (type === 'imagePlaneModule') {
    const imagePlaneModule = {
      rows,
      columns,
      width: rows,
      height: columns,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: ipp,
      ...(imageInfo.frameOfReferenceUID && {
        frameOfReferenceUID: imageInfo.frameOfReferenceUID,
      }),
      pixelSpacing: [xSpacing, ySpacing],
      rowPixelSpacing: ySpacing,
      columnPixelSpacing: xSpacing,
    };

    return imagePlaneModule;
  } else if (type === 'voiLutModule') {
    return {
      windowWidth: undefined,
      windowCenter: undefined,
    };
  } else if (type === 'modalityLutModule') {
    return {
      rescaleSlope: undefined,
      rescaleIntercept: undefined,
    };
  }
}

export { fakeImageLoader, fakeMetaDataProvider };
