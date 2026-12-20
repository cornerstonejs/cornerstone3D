import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
} from '@jest/globals';
import * as metaData from '../../src/metaData';
import cache from '../../src/cache/cache';
import VoxelManager from '../../src/utilities/VoxelManager';
import {
  createAndCacheVolumeFromImages,
  createAndCacheVolumeFromImagesSync,
} from '../../src/loaders/volumeLoader';

const width = 3;
const height = 2;
const depth = 2;
// Real patient coordinates: a non-zero origin, non-unit spacing and an
// oblique direction.
const rowCosines = [Math.SQRT1_2, Math.SQRT1_2, 0];
const columnCosines = [0, 0, -1];
// row x column
const normal = [-Math.SQRT1_2, Math.SQRT1_2, 0];
const firstPosition = [-120.5, 33.25, 87];
const sliceSpacing = 2.5;

const series = {
  rgb: { photometricInterpretation: 'RGB', samplesPerPixel: 3 },
  mono: { photometricInterpretation: 'MONOCHROME2', samplesPerPixel: 1 },
};

const metadataByImageId = new Map();

function provider(type, imageId) {
  return metadataByImageId.get(imageId)?.[type];
}

function imageIdsFor(name) {
  return Array.from({ length: depth }, (_, k) => `volfromimages:${name}:${k}`);
}

function addSeries(name) {
  const { photometricInterpretation, samplesPerPixel } = series[name];
  const imageIds = imageIdsFor(name);

  imageIds.forEach((imageId, k) => {
    const imagePositionPatient = firstPosition.map(
      (value, axis) => value + k * sliceSpacing * normal[axis]
    );

    metadataByImageId.set(imageId, {
      imagePixelModule: {
        samplesPerPixel,
        photometricInterpretation,
        bitsAllocated: 8,
        bitsStored: 8,
        highBit: 7,
        pixelRepresentation: 0,
      },
      imagePlaneModule: {
        frameOfReferenceUID: '1.2.3',
        rows: height,
        columns: width,
        imageOrientationPatient: [...rowCosines, ...columnCosines],
        rowCosines,
        columnCosines,
        imagePositionPatient,
        pixelSpacing: [0.7, 0.4],
        rowPixelSpacing: 0.7,
        columnPixelSpacing: 0.4,
      },
      generalSeriesModule: { modality: 'XC', seriesInstanceUID: name },
      voiLutModule: undefined,
    });

    // Distinct values for every sample of every voxel of every slice.
    const scalarData = new Uint8Array(width * height * samplesPerPixel);
    for (let i = 0; i < scalarData.length; i++) {
      scalarData[i] = k * 100 + i;
    }

    const voxelManager = VoxelManager.createImageVoxelManager({
      width,
      height,
      scalarData,
      numberOfComponents: samplesPerPixel,
    });

    cache.putImageSync(imageId, {
      imageId,
      width,
      height,
      columns: width,
      rows: height,
      color: samplesPerPixel > 1,
      numberOfComponents: samplesPerPixel,
      voxelManager,
      getPixelData: () => scalarData,
      sizeInBytes: scalarData.byteLength,
    });
  });

  return imageIds;
}

function expectedScalarData(imageIds) {
  const slices = imageIds.map((imageId) =>
    Array.from(cache.getImage(imageId).getPixelData())
  );
  return slices.flat();
}

describe('createAndCacheVolumeFromImages with images in the cache', () => {
  beforeAll(() => {
    metaData.addProvider(provider, 10000);
  });

  afterAll(() => {
    metaData.removeProvider(provider);
  });

  afterEach(() => {
    cache.purgeCache();
    metadataByImageId.clear();
  });

  it('gives an RGB volume three components (red on main)', async () => {
    const imageIds = addSeries('rgb');

    const volume = await createAndCacheVolumeFromImages('rgb-volume', imageIds);

    expect(volume.voxelManager.numberOfComponents).toBe(3);
    expect(volume.imageData.get('numberOfComponents').numberOfComponents).toBe(
      3
    );
  });

  it('reads the RGB voxels of every slice (red on main)', () => {
    const imageIds = addSeries('rgb');

    const volume = createAndCacheVolumeFromImagesSync('rgb-sync', imageIds);

    expect(volume.voxelManager.getScalarDataLength()).toBe(
      width * height * depth * 3
    );
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray())
    ).toEqual(expectedScalarData(volume.imageIds));
    // The last voxel of the last slice, as an RGB triple.
    expect(
      Array.from(volume.voxelManager.getAtIJK(width - 1, height - 1, depth - 1))
    ).toEqual(
      Array.from(
        cache
          .getImage(volume.imageIds[depth - 1])
          .getPixelData()
          .slice(-3)
      )
    );
  });

  it('reads every sample of an RGB slice in each plane', () => {
    const imageIds = addSeries('rgb');

    const volume = createAndCacheVolumeFromImagesSync('rgb-slices', imageIds);
    const { voxelManager } = volume;
    const rgbAt = (i, j, k) => Array.from(voxelManager.getAtIJK(i, j, k));

    // XY: the whole image of the slice.
    const lastImage = Array.from(
      cache.getImage(volume.imageIds[depth - 1]).getPixelData()
    );
    expect(
      Array.from(
        voxelManager.getSliceData({ sliceIndex: depth - 1, slicePlane: 2 })
      )
    ).toEqual(lastImage);
    expect(Array.from(voxelManager.getMiddleSliceData())).toEqual(
      Array.from(
        cache.getImage(volume.imageIds[Math.floor(depth / 2)]).getPixelData()
      )
    );

    // XZ at j = 1 and YZ at i = 2, as RGB triples in slice order.
    const xz = [];
    for (let k = 0; k < depth; k++) {
      for (let i = 0; i < width; i++) {
        xz.push(...rgbAt(i, 1, k));
      }
    }
    expect(
      Array.from(voxelManager.getSliceData({ sliceIndex: 1, slicePlane: 1 }))
    ).toEqual(xz);

    const yz = [];
    for (let k = 0; k < depth; k++) {
      for (let j = 0; j < height; j++) {
        yz.push(...rgbAt(2, j, k));
      }
    }
    expect(
      Array.from(voxelManager.getSliceData({ sliceIndex: 2, slicePlane: 0 }))
    ).toEqual(yz);
  });

  it('keeps a single-component volume at one component (guard)', () => {
    const imageIds = addSeries('mono');

    const volume = createAndCacheVolumeFromImagesSync('mono-sync', imageIds);

    expect(volume.voxelManager.numberOfComponents).toBe(1);
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray())
    ).toEqual(expectedScalarData(volume.imageIds));
    // Geometry from the metadata of the images.
    expect(volume.dimensions).toEqual([width, height, depth]);
    expect(volume.spacing[0]).toBeCloseTo(0.4);
    expect(volume.spacing[1]).toBeCloseTo(0.7);
    expect(volume.spacing[2]).toBeCloseTo(sliceSpacing);
    volume.origin.forEach((value, axis) =>
      expect(value).toBeCloseTo(firstPosition[axis])
    );
  });
});
