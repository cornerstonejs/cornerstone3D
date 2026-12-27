import { afterEach, describe, expect, it } from '@jest/globals';
import { cache, Enums, utilities, volumeLoader } from '@cornerstonejs/core';
import StreamingDynamicImageVolume from '@cornerstonejs/core/cache/classes/StreamingDynamicImageVolume';
import {
  generateImageFromTimeData,
  getDataInTime,
  updateVolumeFromTimeData,
} from '../src/utilities/dynamicVolume';

// Sums, means, differences and curves over the phases of a 4D volume, while
// images of a phase are missing, reduced, or were removed. Every voxel of phase p
// holds 10 p.

const { SUM, AVERAGE, SUBTRACT } = Enums.GenerateImageType;
const { LOSSY } = Enums.ImageQualityStatus;
const { VoxelManager } = utilities;
const WIDTH = 4;
const FRAME = WIDTH * WIDTH;
const NOT_LOADED = /Dimension group 3 is not fully loaded/;

const imageIdOf = (phase, slice) => `time:${phase}:${slice}`;

function putImage(phase, slice, imageQualityStatus) {
  const imageId = imageIdOf(phase, slice);
  const pixels = new Float32Array(FRAME).fill(10 * phase);

  cache.putImageSync(imageId, {
    imageId,
    imageQualityStatus,
    width: WIDTH,
    height: WIDTH,
    rows: WIDTH,
    columns: WIDTH,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: WIDTH,
      height: WIDTH,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  });
}

/**
 * A volume over `slices` slices, with an image for every phase and slice that
 * `has` accepts, of which those that `isLoaded` accepts are in the cache.
 */
function createVolume({
  phases = 3,
  slices = 3,
  has = () => true,
  isLoaded = () => true,
} = {}) {
  const imageIdGroups = Array.from({ length: phases }, (_, p) =>
    Array.from({ length: slices }, (_, k) =>
      has(p + 1, k) ? imageIdOf(p + 1, k) : undefined
    )
  );
  const imageIds = imageIdGroups.flat().filter(Boolean);
  const dimensions = [WIDTH, WIDTH, slices];

  imageIdGroups.forEach((group, p) =>
    group.forEach((imageId, k) => {
      if (imageId && isLoaded(p + 1, k)) {
        putImage(p + 1, k);
      }
    })
  );

  return new StreamingDynamicImageVolume(
    {
      volumeId: 'time',
      metadata: { FrameOfReferenceUID: 'frame' },
      dimensions,
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      dataType: 'Float32Array',
      imageIds,
      imageIdGroups,
      splittingTag: 'TemporalPositionIdentifier',
      numberOfComponents: 1,
      voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
        dimensions,
        imageIdGroups,
        numberOfComponents: 1,
        dataType: 'Float32Array',
      }),
    },
    { imageIds, loadStatus: { loaded: false, loading: false, callbacks: [] } }
  );
}

/** A volume that holds its voxels itself, over the same space at `spacing`. */
function createScalarVolume(volumeId, { spacing = 1, fill = 0 } = {}) {
  const dimensions = [WIDTH, WIDTH, 3].map((size) => size / spacing);

  return volumeLoader.createLocalVolume(volumeId, {
    metadata: { FrameOfReferenceUID: 'frame' },
    dimensions,
    spacing: [spacing, spacing, spacing],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    scalarData: new Float32Array(
      dimensions[0] * dimensions[1] * dimensions[2]
    ).fill(fill),
  });
}

const values = (data) => [...new Set(data)];
const untilPhase3 = (phase) => phase < 3;

afterEach(() => cache.purgeCache());

describe('a calculation over all phases', () => {
  it.each([
    [SUM, undefined, 60],
    [AVERAGE, undefined, 20],
    [SUM, [1, 3], 40],
    [AVERAGE, [2, 3], 25],
    [SUBTRACT, [1, 3], -20],
  ])('gives %s of %s as %d', (operation, dimensionGroupNumbers, expected) => {
    const volume = createVolume();
    const targetVolume = createScalarVolume('target', { fill: 7 });
    const options = { dimensionGroupNumbers };

    expect(
      values(generateImageFromTimeData(volume, operation, options))
    ).toEqual([expected]);
    updateVolumeFromTimeData(volume, operation, { ...options, targetVolume });
    expect(
      values(targetVolume.voxelManager.getCompleteScalarDataArray())
    ).toEqual([expected]);
  });

  describe.each([
    ['that has not arrived', { isLoaded: untilPhase3 }, NOT_LOADED],
    [
      'without its last slice',
      { isLoaded: (p, k) => p < 3 || k < 2 },
      /not fully loaded: 1 of 3 slices/,
    ],
    [
      'without its first slice',
      { isLoaded: (p, k) => p < 3 || k > 0 },
      /not fully loaded: 1 of 3 slices/,
    ],
    [
      'that has no image of a slice',
      { has: (p, k) => p < 3 || k !== 1 },
      /Dimension group 3 has no image of slice 1/,
    ],
  ])('refuses a phase %s', (_state, layout, message) => {
    it.each([
      [SUM, undefined],
      [AVERAGE, undefined],
      [SUBTRACT, [1, 3]],
    ])('for %s', (operation, dimensionGroupNumbers) => {
      const volume = createVolume(layout);
      const targetVolume = createScalarVolume('target', { fill: 7 });
      const options = { dimensionGroupNumbers, targetVolume };

      // Which phase is on display changes nothing.
      for (const shown of [1, 3]) {
        volume.dimensionGroupNumber = shown;
        expect(() =>
          generateImageFromTimeData(volume, operation, options)
        ).toThrow(message);
        expect(() =>
          updateVolumeFromTimeData(volume, operation, options)
        ).toThrow(message);
      }
      expect(
        values(targetVolume.voxelManager.getCompleteScalarDataArray())
      ).toEqual([7]);

      // The phases that are there still count.
      expect(
        values(
          generateImageFromTimeData(volume, operation, {
            dimensionGroupNumbers: [1, 2],
          })
        )
      ).toHaveLength(1);
    });
  });

  it('refuses a reduced image and one that left the cache, until the full one is there', () => {
    const volume = createVolume();
    cache.removeImageLoadObject(imageIdOf(3, 2), { force: true });
    expect(() => generateImageFromTimeData(volume, SUM, {})).toThrow(
      NOT_LOADED
    );

    putImage(3, 2, LOSSY);
    expect(() => generateImageFromTimeData(volume, SUM, {})).toThrow(
      NOT_LOADED
    );

    cache.removeImageLoadObject(imageIdOf(3, 2), { force: true });
    putImage(3, 2);
    expect(values(generateImageFromTimeData(volume, SUM, {}))).toEqual([60]);
  });

  it('refuses a phase that the volume does not have', () => {
    const volume = createVolume();

    for (const phase of [0, 4, 1.5]) {
      expect(() =>
        generateImageFromTimeData(volume, SUM, {
          dimensionGroupNumbers: [1, phase],
        })
      ).toThrow(RangeError);
    }
  });
});

describe('the values of a point over time', () => {
  const at = (slice) => ({ worldCoordinate: [1, 1, slice] });

  it('needs the slice of the point only', () => {
    const volume = createVolume({ isLoaded: (p, k) => p < 3 || k === 1 });

    expect(getDataInTime(volume, at(1))).toEqual([10, 20, 30]);
    expect(() => getDataInTime(volume, at(2))).toThrow(NOT_LOADED);
    expect(
      getDataInTime(volume, { ...at(2), dimensionGroupNumbers: [1, 2] })
    ).toEqual([10, 20]);
  });

  it('tells a slice that the phase does not have', () => {
    const volume = createVolume({ has: (p, k) => p !== 2 || k !== 1 });

    expect(getDataInTime(volume, at(2))).toEqual([10, 20, 30]);
    expect(() => getDataInTime(volume, at(1))).toThrow(
      /Dimension group 2 has no image of slice 1/
    );
  });

  // Each voxel has its own value: its index in the slice, plus 100 per slice and
  // 1000 per phase.
  it.each([
    ['the center of a voxel', [2, 1, 1], [2, 1, 1]],
    [
      'a center that is rounded down',
      [2 - 1e-9, 1 - 1e-9, 1 - 1e-9],
      [2, 1, 1],
    ],
    ['a point before the center', [1.6, 0.7, 0.8], [2, 1, 1]],
    ['a point after the center', [2.4, 1.3, 1.2], [2, 1, 1]],
    ['the outer half of the first voxel', [-0.4, -0.3, -0.2], [0, 0, 0]],
    ['the outer half of the last voxel', [3.4, 3.3, 2.2], [3, 3, 2]],
  ])(
    'come from the voxel that holds %s',
    (_name, worldCoordinate, [i, j, k]) => {
      const volume = createVolume();

      for (const phase of [1, 2, 3]) {
        for (const slice of [0, 1, 2]) {
          const pixels = cache
            .getImage(imageIdOf(phase, slice))
            .voxelManager.getScalarData();
          pixels.forEach(
            (_, n) => (pixels[n] = 1000 * phase + 100 * slice + n)
          );
        }
      }

      const value = 100 * k + WIDTH * j + i;
      expect(getDataInTime(volume, { worldCoordinate })).toEqual([
        1000 + value,
        2000 + value,
        3000 + value,
      ]);
    }
  );

  it.each([[[-0.6, 1, 1]], [[1, 3.6, 1]], [[1, 1, 2.6]]])(
    'are refused at %j, outside the volume',
    (worldCoordinate) => {
      expect(() => getDataInTime(createVolume(), { worldCoordinate })).toThrow(
        'outside bounds'
      );
    }
  );
});

describe.each([
  ['on the grid of the volume', 1],
  ['on a finer grid', 0.5],
])('the values under a mask %s over time', (_grid, spacing) => {
  /** One voxel of the mask in the middle of slice `k` of the volume. */
  function createMask(k) {
    const mask = createScalarVolume('mask', { spacing });
    const [i, j, slice] = [2, 2, k].map((index) => index / spacing);

    mask.voxelManager.setAtIJK(i, j, slice, 1);

    return { maskVolumeId: 'mask' };
  }

  it('need the slices under the mask only', () => {
    const volume = createVolume({ isLoaded: (p, k) => p < 3 || k < 2 });

    expect(getDataInTime(volume, createMask(0))[0]).toEqual([[10, 20, 30]]);
  });

  it('are refused when a phase misses such a slice', () => {
    const volume = createVolume({ isLoaded: (p, k) => p < 3 || k < 2 });
    const mask = createMask(2);

    expect(() => getDataInTime(volume, mask)).toThrow(NOT_LOADED);
    expect(
      getDataInTime(volume, { ...mask, dimensionGroupNumbers: [1, 2] })[0]
    ).toEqual([[10, 20]]);
  });
});

// Every voxel of a phase has the same value, so a value where the volume has no
// voxel comes from a voxel elsewhere.
it.each([
  ['before', [-5, 1, 1]],
  ['after', [7, 1, 1]],
  ['above', [1, -5, 1]],
  ['below', [1, 7, 1]],
])('has no value under a mask voxel %s the volume', (_place, origin) => {
  const mask = volumeLoader.createLocalVolume('mask', {
    metadata: { FrameOfReferenceUID: 'frame' },
    dimensions: [1, 1, 1],
    spacing: [2, 2, 2],
    origin,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    scalarData: new Float32Array([1]),
  });

  expect(
    getDataInTime(createVolume(), { maskVolumeId: mask.volumeId })
  ).toEqual([[[NaN, NaN, NaN]], [[0, 0, 0]]]);
});
