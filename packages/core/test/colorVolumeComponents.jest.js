import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from '@jest/globals';
import cache from '../src/cache/cache';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import VoxelManager from '../src/utilities/VoxelManager';

// How many values a voxel of a volume has, from the header of a series before its
// images arrive, and from the images when some of them are decoded.

const [columns, rows, slices] = [4, 3, 3];
const phasesOf = (name) => (name.startsWith('4d') ? 2 : 1);
const headers = new Map();
let seriesCount = 0;

/** The colour of a voxel, or its one value. */
const valueAt = (index, k, c) => (5 * index + 40 * k + 80 * c + 3) % 256;

function provider(type, imageId) {
  const [scheme, name, frame] = String(imageId).split(':');
  if (scheme !== 'colour') return;
  const { bits, photometricInterpretation, rescale } = headers.get(name);
  const k = Number(frame) % slices;

  return {
    imagePixelModule: {
      photometricInterpretation,
      samplesPerPixel: /RGB|YBR/.test(photometricInterpretation) ? 3 : 1,
      bitsAllocated: bits,
      bitsStored: bits,
      highBit: bits - 1,
      pixelRepresentation: 0,
    },
    imagePlaneModule: {
      frameOfReferenceUID: 'colour',
      rows,
      columns,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, k],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
    },
    generalSeriesModule: { modality: 'OT', seriesInstanceUID: name },
    modalityLutModule: rescale,
    TemporalPositionIdentifier:
      phasesOf(name) > 1 ? Math.floor(Number(frame) / slices) + 1 : undefined,
  }[type];
}

/** An image as a loader decodes it, with this many values for each pixel. */
function decode(imageId) {
  const [, name, frame] = imageId.split(':');
  const { decoded, Type = Uint8ClampedArray } = headers.get(name);
  const k = Number(frame) % slices;
  const pixels = Type.from({ length: rows * columns * decoded }, (_, i) =>
    valueAt(Math.floor(i / decoded), k, i % decoded)
  );
  const image = {
    imageId,
    rows,
    columns,
    height: rows,
    width: columns,
    color: decoded > 1,
    dataType: Type.name,
    numberOfComponents: decoded,
    minPixelValue: Math.min(...pixels),
    maxPixelValue: Math.max(...pixels),
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: columns,
      height: rows,
      scalarData: pixels,
      numberOfComponents: decoded,
    }),
  };

  return { promise: Promise.resolve(image) };
}

function addSeries(header, { dynamic = false } = {}) {
  const name = `${dynamic ? '4d' : '3d'}-${seriesCount++}`;
  headers.set(name, { bits: 8, decoded: 3, ...header });

  return Array.from(
    { length: slices * phasesOf(name) },
    (_, i) => `colour:${name}:${i}`
  );
}

beforeAll(() => {
  metaData.addProvider(provider, 20000);
  imageLoader.registerImageLoader('colour', decode);
});

afterAll(() => metaData.removeProvider(provider));

afterEach(() => {
  cache.purgeCache();
  headers.clear();
});

const load = (imageIds) =>
  Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

const expectedValues = (components) =>
  Array.from({ length: slices * rows * columns * components }, (_, i) => {
    const voxel = Math.floor(i / components);
    const k = Math.floor(voxel / (rows * columns));
    return valueAt(voxel - k * rows * columns, k, i % components);
  });

const COLOUR = {
  RGB: { photometricInterpretation: 'RGB' },
  YBR_FULL: { photometricInterpretation: 'YBR_FULL' },
  YBR_FULL_422: { photometricInterpretation: 'YBR_FULL_422' },
  YBR_RCT: { photometricInterpretation: 'YBR_RCT' },
  YBR_ICT: { photometricInterpretation: 'YBR_ICT' },
  'YBR_FULL, decoded with an alpha value': {
    photometricInterpretation: 'YBR_FULL',
    decoded: 4,
  },
  'a palette of 256 colours': { photometricInterpretation: 'PALETTE COLOR' },
  'a palette with indices of 16 bits': {
    photometricInterpretation: 'PALETTE COLOR',
    bits: 16,
  },
  // The rescale of the grey values that the colours were made from.
  'a palette with a rescale': {
    photometricInterpretation: 'PALETTE COLOR',
    bits: 16,
    rescale: { rescaleSlope: 0.5, rescaleIntercept: -1024 },
  },
};

describe('a volume of images in colour', () => {
  describe.each([
    ['before its images', () => []],
    ['after its last image', (ids) => ids.slice(-1)],
    ['after all its images', (ids) => ids],
  ])('made %s', (_when, first) => {
    it.each(Object.keys(COLOUR))('has three values: %s', async (name) => {
      const imageIds = addSeries(COLOUR[name]);
      await load(first(imageIds));

      const volume = await volumeLoader.createAndCacheVolumeFromImages(
        `volume-${name}`,
        imageIds
      );
      const { voxelManager } = volume;

      expect(voxelManager.numberOfComponents).toBe(3);
      expect(volume.imageData.get('numberOfComponents')).toEqual({
        numberOfComponents: 3,
      });
      expect(volume.dataType).toBe('Uint8Array');

      // One that is made after all its images has nothing to load.
      if (first(imageIds).length < imageIds.length) {
        const { success } = await new Promise((resolve) =>
          volume.load(resolve)
        );
        expect(success).toBe(true);
      }

      const all = voxelManager.getCompleteScalarDataArray();
      expect(Array.from(all)).toEqual(expectedValues(3));
      expect(voxelManager.getScalarDataLength()).toBe(all.length);
      expect(volume.sizeInBytes).toBe(all.byteLength);
      expect(Array.from(voxelManager.getAtIJK(1, 2, 2)).slice(0, 3)).toEqual(
        [0, 1, 2].map((c) => valueAt(9, 2, c))
      );
    });
  });

  it.each(['YBR_FULL_422', 'a palette of 256 colours'])(
    'has three values in every dimension group: %s',
    async (name) => {
      const imageIds = addSeries(COLOUR[name], { dynamic: true });
      const volume = await volumeLoader.createAndCacheVolume(
        `cornerstoneStreamingDynamicImageVolume:${name}`,
        { imageIds }
      );
      await new Promise((resolve) => volume.load(resolve));

      expect(volume.numDimensionGroups).toBe(2);
      expect(volume.voxelManager.numberOfComponents).toBe(3);
      for (const group of [1, 2]) {
        expect(
          Array.from(volume.voxelManager.getDimensionGroupScalarData(group))
        ).toEqual(expectedValues(3));
      }
    }
  );

  it('believes the images when the header calls them grey', async () => {
    const imageIds = addSeries({ photometricInterpretation: 'MONOCHROME2' });
    await load(imageIds);

    const volume = volumeLoader.createAndCacheVolumeFromImagesSync(
      'grey-header',
      imageIds
    );

    expect(volume.voxelManager.numberOfComponents).toBe(3);
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray())
    ).toEqual(expectedValues(3));
  });
});

describe('a volume of images with one value for each pixel', () => {
  it.each([
    ['grey images', { photometricInterpretation: 'MONOCHROME2' }],
    ['inverted grey images', { photometricInterpretation: 'MONOCHROME1' }],
    // A loader can leave the lookup of the colours to the application.
    [
      'the indices of a palette',
      { photometricInterpretation: 'PALETTE COLOR', bits: 16 },
    ],
  ])('has one value: %s', async (_name, header) => {
    const imageIds = addSeries({ ...header, decoded: 1, Type: Uint8Array });
    await load(imageIds);

    const volume = volumeLoader.createAndCacheVolumeFromImagesSync(
      'one-value',
      imageIds
    );

    expect(volume.voxelManager.numberOfComponents).toBe(1);
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray())
    ).toEqual(expectedValues(1));
  });
});
