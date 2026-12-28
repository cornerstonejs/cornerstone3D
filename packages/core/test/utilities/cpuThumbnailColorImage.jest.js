import { createCanvas } from 'canvas';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import cache from '../../src/cache/cache';
import * as metaData from '../../src/metaData';
import { registerImageLoader } from '../../src/loaders/imageLoader';
import { VoxelManager, loadImageToCanvas } from '../../src/utilities';
import { createVTKImageDataFromImage } from '../../src/RenderingEngine/helpers/planarImageRendering';
import { setCanvasCreator } from '../../src/RenderingEngine/helpers/getOrCreateCanvas';
import { createImageSliceVolume } from '../../src/RenderingEngine/Viewports/Planar/CanvasFrameRenderPath';
import { normalizeRGBAImageToRGB } from '../../src/utilities/normalizeRGBAImageToRGB';
import { updateVTKImageDataWithCornerstoneImage } from '../../src/utilities/updateVTKImageDataWithCornerstoneImage';

// 5x7 = 35 pixels: 4 * 35 values are not a multiple of 3, as in the report (#3055).
const rows = 5;
const columns = 7;
const numPixels = rows * columns;

const modules = {
  imagePixelModule: {
    photometricInterpretation: 'YBR_FULL',
    samplesPerPixel: 3,
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    pixelRepresentation: 0,
  },
  generalSeriesModule: { modality: 'US' },
  imagePlaneModule: {
    rows,
    columns,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    imagePositionPatient: [0, 0, 0],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  },
};
const provider = (type, imageId) =>
  imageId?.startsWith?.('colorThumbnail:') ? modules[type] : undefined;

function createRGB(seed = 7) {
  return Uint8ClampedArray.from(
    { length: numPixels * 3 },
    (_, i) => (i * seed) % 256
  );
}

function toRGBA(rgb) {
  const rgba = new Uint8ClampedArray(numPixels * 4).fill(255);
  for (let i = 0; i < numPixels; i++) {
    rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
  }
  return rgba;
}

/** A cached color image, with the layout that its flags claim or another one. */
function createColorImage(imageId, pixelData, overrides = {}) {
  const numberOfComponents = pixelData.length / numPixels;

  return {
    imageId,
    rows,
    columns,
    width: columns,
    height: rows,
    color: true,
    rgba: numberOfComponents === 4,
    numberOfComponents,
    minPixelValue: 0,
    maxPixelValue: 255,
    slope: 1,
    intercept: 0,
    windowWidth: 256,
    windowCenter: 128,
    sizeInBytes: pixelData.byteLength,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    getPixelData: () => pixelData,
    imageFrame: { pixelData },
    voxelManager: VoxelManager.createImageVoxelManager({
      width: columns,
      height: rows,
      scalarData: pixelData,
      numberOfComponents: overrides.numberOfComponents ?? numberOfComponents,
    }),
    ...overrides,
  };
}

const scalarsOf = (imageData) => imageData.getPointData().getScalars();

beforeAll(() => metaData.addProvider(provider, 10000));
afterAll(() => metaData.removeProvider(provider));

describe('a color image that a CPU thumbnail loaded first', () => {
  const rgb = createRGB();
  let load;

  beforeEach(() => {
    setCanvasCreator(createCanvas);
    // As the DICOM image loader: the caller chooses the layout of the pixels.
    load = jest.fn((imageId, options) => ({
      promise: Promise.resolve(
        createColorImage(imageId, options.useRGBA ? toRGBA(rgb) : rgb.slice())
      ),
    }));
    registerImageLoader('colorThumbnail', load);
  });

  afterEach(() => {
    setCanvasCreator(undefined);
    cache.purgeCache();
  });

  async function drawThumbnail(imageId) {
    const canvas = createCanvas(columns, rows);
    canvas.style = {};
    await loadImageToCanvas({ canvas, imageId, useCPURendering: true });

    return cache.getImage(imageId);
  }

  it('caches the image with the three components that the viewports ask for', async () => {
    const image = await drawThumbnail('colorThumbnail:shared');

    expect(load.mock.calls[0][1].useRGBA).toBeFalsy();
    expect(Array.from(image.voxelManager.getScalarData())).toEqual(
      Array.from(rgb)
    );
  });

  it('gives a GPU viewport and a CPU viewport the right colors', async () => {
    const image = await drawThumbnail('colorThumbnail:panes');

    const scalars = scalarsOf(createVTKImageDataFromImage(image));
    expect(scalars.getNumberOfComponents()).toBe(3);
    expect(Array.from(scalars.getData())).toEqual(Array.from(rgb));

    expect(createImageSliceVolume(image).voxelManager.numberOfComponents).toBe(
      3
    );
  });
});

describe('a color image that the application loaded as RGBA', () => {
  const rgb = createRGB();
  const imageId = 'colorThumbnail:rgba';

  function expectRGBImage(image) {
    expect(image.rgba).toBe(false);
    expect(image.numberOfComponents).toBe(3);
    expect(image.voxelManager.numberOfComponents).toBe(3);
    expect(image.getPixelData()).toBeInstanceOf(Uint8ClampedArray);
    expect(Array.from(image.getPixelData())).toEqual(Array.from(rgb));
    expect(Array.from(image.voxelManager.getScalarData())).toEqual(
      Array.from(rgb)
    );
    // No second copy of the pixels stays behind on the frame.
    expect(image.imageFrame.pixelData).toBe(image.getPixelData());
  }

  // createImage of a custom loader may declare three components, or no flag.
  const layouts = {
    'the flags of its layout': {},
    'three declared components': { numberOfComponents: 3 },
    'no rgba flag': { rgba: false, numberOfComponents: 3 },
  };

  Object.entries(layouts).forEach(([name, overrides]) => {
    it(`opens in a GPU viewport, with ${name}`, () => {
      const image = createColorImage(imageId, toRGBA(rgb), overrides);

      const scalars = scalarsOf(createVTKImageDataFromImage(image));

      expect(scalars.getNumberOfComponents()).toBe(3);
      expect(Array.from(scalars.getData())).toEqual(Array.from(rgb));
      expectRGBImage(image);
    });
  });

  it('shows the image again after the viewport showed another one', () => {
    const image = createColorImage(imageId, toRGBA(rgb), {
      numberOfComponents: 3,
    });
    const otherRGB = createRGB(11);
    const other = createColorImage(`${imageId}:other`, otherRGB);
    const imageData = createVTKImageDataFromImage(other);

    updateVTKImageDataWithCornerstoneImage(imageData, image);
    expect(Array.from(scalarsOf(imageData).getData())).toEqual(Array.from(rgb));

    updateVTKImageDataWithCornerstoneImage(imageData, other);
    expect(Array.from(scalarsOf(imageData).getData())).toEqual(
      Array.from(otherRGB)
    );

    updateVTKImageDataWithCornerstoneImage(imageData, image);
    expect(Array.from(scalarsOf(imageData).getData())).toEqual(Array.from(rgb));
    expectRGBImage(image);
  });

  it('keeps RGB pixels that carry the rgba flag', () => {
    const image = createColorImage(imageId, rgb.slice(), { rgba: true });
    const { voxelManager } = image;

    const imageData = createVTKImageDataFromImage(image);

    expect(Array.from(scalarsOf(imageData).getData())).toEqual(Array.from(rgb));
    expect(image.voxelManager).toBe(voxelManager);
  });

  it('copies RGBA pixels unchanged into image data of four components', () => {
    const rgba = toRGBA(rgb);
    const image = createColorImage(imageId, rgba);
    const target = new Uint8ClampedArray(numPixels * 4);
    const imageData = {
      getPointData: () => ({ getScalars: () => ({ getData: () => target }) }),
      modified: jest.fn(),
    };

    updateVTKImageDataWithCornerstoneImage(imageData, image);

    expect(Array.from(target)).toEqual(Array.from(rgba));
    expect(imageData.modified).toHaveBeenCalled();
  });

  it('converts the image one time only', () => {
    const image = createColorImage(imageId, toRGBA(rgb));

    normalizeRGBAImageToRGB(image);
    const { voxelManager } = image;
    normalizeRGBAImageToRGB(image);

    expect(image.voxelManager).toBe(voxelManager);
    expectRGBImage(image);
  });
});
