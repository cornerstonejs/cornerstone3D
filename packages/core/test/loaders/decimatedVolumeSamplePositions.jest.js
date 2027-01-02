import { afterEach, describe, expect, it } from '@jest/globals';
import cache from '../../src/cache/cache';
import { decimatedVolumeLoader } from '../../src/loaders/decimatedVolumeLoader';
import * as metaData from '../../src/metaData';
import VoxelManager from '../../src/utilities/VoxelManager';

const origin = [-76.3, -41.7, 12.5];
const columnSpacing = 0.3;
const rowSpacing = 0.4;
const numberOfSlices = 3;

let provider;

afterEach(() => {
  metaData.removeProvider(provider);
  cache.purgeCache();
});

/**
 * Puts full size images in the cache, as the image loader gives them to a
 * decimated volume. Each pixel holds its own column, or its own row.
 */
async function createDecimatedVolume(axis, [columns, rows], ijkDecimation) {
  const imageIds = Array.from(
    { length: numberOfSlices },
    (_, k) => `decimated-${axis}:${k}`
  );

  provider = (type, imageId) => {
    const k = Number(/:(\d+)/.exec(imageId)?.[1]);

    return {
      imagePlaneModule: {
        rows,
        columns,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [origin[0], origin[1], origin[2] + k],
        pixelSpacing: [rowSpacing, columnSpacing],
        rowPixelSpacing: rowSpacing,
        columnPixelSpacing: columnSpacing,
      },
      imagePixelModule: {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        pixelRepresentation: 0,
        samplesPerPixel: 1,
        photometricInterpretation: 'MONOCHROME2',
      },
      generalSeriesModule: { modality: 'CT' },
    }[type];
  };
  metaData.addProvider(provider, 10000);

  const volume = await decimatedVolumeLoader(`volume-${axis}`, {
    imageIds,
    ijkDecimation,
  }).promise;

  volume.imageIds.forEach((imageId) => {
    const scalarData = Uint16Array.from(
      { length: columns * rows },
      (_, index) =>
        axis === 'columns' ? index % columns : Math.floor(index / columns)
    );

    cache.putImageSync(imageId, {
      imageId,
      width: columns,
      height: rows,
      voxelManager: VoxelManager.createImageVoxelManager({
        width: columns,
        height: rows,
        scalarData,
        numberOfComponents: 1,
      }),
      getPixelData: () => scalarData,
      sizeInBytes: scalarData.byteLength,
    });
  });

  return volume;
}

/** The column or the row of the full size image at the place of a voxel. */
function sourceIndexAt(volume, axis, index) {
  const world = volume.imageData.indexToWorld(index);

  return axis === 'columns'
    ? (world[0] - origin[0]) / columnSpacing
    : (world[1] - origin[1]) / rowSpacing;
}

describe('the samples of a decimated volume', () => {
  it.each([
    ['a factor of 2', [64, 48], [2, 2, 1]],
    ['a factor of 4', [64, 48], [4, 4, 1]],
    ['a factor for each axis', [64, 48], [2, 4, 1]],
    ['a size that the factor does not divide', [67, 51], [4, 4, 1]],
  ])('lie where the volume puts them: %s', async (_, size, ijkDecimation) => {
    for (const axis of ['columns', 'rows']) {
      const volume = await createDecimatedVolume(axis, size, ijkDecimation);
      const [width, height] = volume.dimensions;
      const slice = volume.voxelManager.getSliceData({
        sliceIndex: 1,
        slicePlane: 2,
      });
      const read = [];
      const expected = [];

      for (let n = 0; n < (axis === 'columns' ? width : height); n++) {
        const index = axis === 'columns' ? [n, 0, 1] : [0, n, 1];
        const value = volume.voxelManager.getAtIJKPoint(index);

        expect(slice[index[1] * width + index[0]]).toBe(value);
        read.push(value);
        expected.push(Math.round(sourceIndexAt(volume, axis, index)));
      }

      expect(read).toEqual(expected);
      metaData.removeProvider(provider);
    }
  });
});

describe('an image of another size that no decimation explains', () => {
  function readColumns(imageWidth, width) {
    const imageId = `other-size:${imageWidth}`;
    const scalarData = Uint16Array.from({ length: imageWidth }, (_, i) => i);

    cache.putImageSync(imageId, {
      imageId,
      width: imageWidth,
      height: 1,
      voxelManager: VoxelManager.createImageVoxelManager({
        width: imageWidth,
        height: 1,
        scalarData,
        numberOfComponents: 1,
      }),
      getPixelData: () => scalarData,
      sizeInBytes: scalarData.byteLength,
    });

    const voxelManager = VoxelManager.createImageVolumeVoxelManager({
      dimensions: [width, 1, 1],
      imageIds: [imageId],
      numberOfComponents: 1,
    });

    return Array.from({ length: width }, (_, i) =>
      voxelManager.getAtIJK(i, 0, 0)
    );
  }

  it('keeps the two ends of a smaller image at the ends of the slice', () => {
    expect(readColumns(4, 8)).toEqual([0, 0, 0, 1, 1, 2, 2, 3]);
  });

  it('keeps the two ends of a larger image at the ends of the slice', () => {
    expect(readColumns(12, 8)).toEqual([0, 1, 3, 4, 6, 7, 9, 11]);
  });

  it('reads the first pixel for a slice of one column', () => {
    expect(readColumns(5, 1)).toEqual([0]);
  });
});
