import { describe, it, expect, afterEach, jest } from '@jest/globals';
import VoxelManager from '../src/utilities/VoxelManager';
import { ImageVolume } from '../src/cache/classes/ImageVolume';
import { pointInShapeCallback } from '../src/utilities/pointInShapeCallback';
import cache from '../src/cache/cache';

// A volume keeps its voxels in one image for each slice. The points of a shape
// have the values that the array of the whole volume has.

const DIMENSIONS = [5, 4, 6];
const [WIDTH, HEIGHT, DEPTH] = DIMENSIONS;
const SIZE = WIDTH * HEIGHT;
const SPACING = [0.5, 0.75, 2.5];
const ORIGIN = [-120.5, 33.25, -410];
const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
const DIRECTION = [c, s, 0, -s, c, 0, 0, 0, 1];
const IMAGE_IDS = Array.from({ length: DEPTH }, (_, k) => `shape-volume:${k}`);
/** The value of a voxel by its index in the volume. */
const valueAt = (index) => ((index * 37) % 101) + 1;

afterEach(() => {
  IMAGE_IDS.forEach(
    (imageId) => cache.getImage(imageId) && cache.removeImageLoadObject(imageId)
  );
  jest.restoreAllMocks();
});

/**
 * @param options.slices - those with an image, all by default
 * @param options.runLengths - whether the images store runs, of the even values
 */
function createVolume({
  slices = IMAGE_IDS.map((_, k) => k),
  components = 1,
  runLengths = false,
} = {}) {
  for (const k of slices) {
    const scalarData = Uint8Array.from({ length: SIZE * components }, (_, n) =>
      valueAt(k * SIZE * components + n)
    );
    const voxelManager = runLengths
      ? VoxelManager.createRLEImageVoxelManager({ dimensions: [WIDTH, HEIGHT] })
      : VoxelManager.createImageVoxelManager({
          width: WIDTH,
          height: HEIGHT,
          scalarData,
          numberOfComponents: components,
        });
    if (runLengths)
      scalarData.forEach((v, n) => v % 2 || voxelManager.setAtIndex(n, v));
    cache.putImageSync(IMAGE_IDS[k], {
      imageId: IMAGE_IDS[k],
      width: WIDTH,
      height: HEIGHT,
      voxelManager,
      sizeInBytes: scalarData.byteLength,
    });
  }
  return new ImageVolume({
    volumeId: 'shape-volume',
    imageIds: IMAGE_IDS,
    dimensions: DIMENSIONS,
    spacing: SPACING,
    origin: ORIGIN,
    direction: DIRECTION,
    dataType: 'Uint8Array',
    numberOfComponents: components,
    metadata: {},
  });
}

const BOUNDS = [
  [1, 3],
  [0, 2],
  [2, 4],
];
/** Every other voxel. */
const isIn = (_pointLPS, [i, j, k]) => (i + j + k) % 2 === 0;

/** The points of the shape between bounds, in the order of the volume. */
function pointsOf([[i0, i1], [j0, j1], [k0, k1]], valueOf = valueAt) {
  const points = [];
  for (let k = k0; k <= k1; k++)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (!isIn(undefined, [i, j, k])) continue;
        const index = i + WIDTH * (j + HEIGHT * k);
        points.push({ value: valueOf(index), index, pointIJK: [i, j, k] });
      }
  return points;
}

/** What a callback gets for each point, and what the function returns. */
function visit({ imageData }, options = {}) {
  const visited = [];
  const returned = pointInShapeCallback(imageData, {
    pointInShapeFn: isIn,
    callback: ({ value, index, pointIJK, pointLPS }) => {
      const at = imageData.worldToIndex(pointLPS);
      pointIJK.forEach((x, axis) => expect(at[axis]).toBeCloseTo(x, 3));
      visited.push({ value, index, pointIJK: [...pointIJK] });
    },
    ...options,
  });
  return { visited, returned };
}

describe('pointInShapeCallback on a volume of images', () => {
  it('gives the voxels between the bounds, in the order of the volume', () => {
    const { visited, returned } = visit(createVolume(), { boundsIJK: BOUNDS });

    expect(visited).toEqual(pointsOf(BOUNDS));
    expect(returned).toBeUndefined();
  });

  it('returns the points when asked, also without a callback', () => {
    const volume = createVolume();
    const { visited, returned } = visit(volume, {
      boundsIJK: BOUNDS,
      returnPoints: true,
    });

    expect(returned).toMatchObject(visited);
    expect(returned).toHaveLength(visited.length);
    expect(returned.every(({ pointLPS }) => pointLPS.length === 3)).toBe(true);
    expect(
      visit(volume, {
        boundsIJK: BOUNDS,
        returnPoints: true,
        callback: undefined,
      }).returned
    ).toEqual(returned);
  });

  it('visits the whole volume without bounds', () => {
    const all = DIMENSIONS.map((size) => [0, size - 1]);

    expect(visit(createVolume()).visited).toEqual(pointsOf(all));
  });

  it('gives 0 where an image has not arrived', () => {
    const volume = createVolume({ slices: [0, 2, 4] });

    expect(visit(volume, { boundsIJK: BOUNDS }).visited).toEqual(
      pointsOf(BOUNDS, (index) =>
        Math.floor(index / SIZE) === 3 ? 0 : valueAt(index)
      )
    );
    // No image between the bounds.
    const slice = [BOUNDS[0], BOUNDS[1], [3, 3]];
    expect(visit(volume, { boundsIJK: slice }).visited).toEqual(
      pointsOf(slice, () => 0)
    );
  });

  it('gives 0 where images of run lengths store nothing', () => {
    const volume = createVolume({ runLengths: true });

    expect(visit(volume, { boundsIJK: BOUNDS }).visited).toEqual(
      pointsOf(BOUNDS, (index) => (valueAt(index) % 2 ? 0 : valueAt(index)))
    );
  });

  // Four voxels on each slice, and on the first slice also the first voxel. An
  // empty voxel reads undefined without a default.
  it.each([
    ['without a default', undefined],
    ['with a default', 0],
  ])(
    'gives the voxels of run lengths %s in a 4D volume, and copies no phase',
    (_name, defaultValue) => {
      const { imageData } = createVolume({ slices: [] });
      const phases = [7, 9];
      const voxels = VoxelManager.createScalarDynamicVolumeVoxelManager({
        dimensions: DIMENSIONS,
        numberOfComponents: 1,
        imageIdGroups: phases.map((label, phase) =>
          IMAGE_IDS.slice(3 * phase, 3 * phase + 3).map((imageId, k) => {
            const voxelManager = VoxelManager.createRLEImageVoxelManager({
              dimensions: [WIDTH, HEIGHT],
              defaultValue,
            });
            for (const n of k ? [7, 8, 12, 13] : [0, 7, 8, 12, 13])
              voxelManager.setAtIndex(n, label);
            cache.putImageSync(imageId, {
              imageId,
              width: WIDTH,
              height: HEIGHT,
              voxelManager,
              sizeInBytes: 100,
            });
            return imageId;
          })
        ),
      });
      imageData.set({ voxelManager: voxels }, true);
      const copyAll = jest.spyOn(voxels, 'getCompleteScalarDataArray');
      const boundsIJK = [
        [0, WIDTH - 1],
        [0, HEIGHT - 1],
        [0, 2],
      ];

      phases.forEach((label, phase) => {
        voxels.setDimensionGroupNumber(phase + 1);
        const sums = [0, 0, 0];
        const values = new Set();
        pointInShapeCallback(imageData, {
          pointInShapeFn: () => true,
          boundsIJK,
          callback: ({ value, pointIJK }) => {
            values.add(value);
            sums[pointIJK[2]] += value;
          },
        });
        expect(sums).toEqual([5 * label, 4 * label, 4 * label]);
        expect([...values].sort()).toEqual([0, label]);
      });
      expect(copyAll).not.toHaveBeenCalled();
    }
  );

  // The index is that of the array: beyond a row lies the next one. Each side is
  // also tested alone, because on every side at once one check hides another.
  it.each([
    ['before the first column', [[-2, 3], BOUNDS[1], BOUNDS[2]]],
    ['after the last column', [[1, 6], [1, 3], BOUNDS[2]]],
    ['before the first row', [BOUNDS[0], [-1, 2], BOUNDS[2]]],
    ['after the last row', [BOUNDS[0], [0, 4], BOUNDS[2]]],
    ['before the first slice', [BOUNDS[0], BOUNDS[1], [-1, 2]]],
    ['after the last slice', [BOUNDS[0], BOUNDS[1], [3, 6]]],
    [
      'on every side',
      [
        [-2, 6],
        [-1, 4],
        [-1, 6],
      ],
    ],
  ])('reads the same for bounds that reach out %s', (_name, beyond) => {
    const valueOf = (index) =>
      index >= 0 && index < SIZE * DEPTH ? valueAt(index) : undefined;

    expect(
      visit(createVolume(), {
        boundsIJK: beyond,
        callback: undefined,
        returnPoints: true,
      }).returned
    ).toMatchObject(pointsOf(beyond, valueOf));
  });

  it('gives three values for a voxel in colour', () => {
    const { visited } = visit(createVolume({ components: 3 }), {
      boundsIJK: BOUNDS,
    });

    expect(visited).toEqual(
      pointsOf(BOUNDS).map(({ index, pointIJK }) => ({
        value: [0, 1, 2].map((n) => valueAt(3 * index + n)),
        index: 3 * index,
        pointIJK,
      }))
    );
  });

  it('gives the voxels of the start while the callback changes them', () => {
    const { voxelManager, imageData } = createVolume();
    const values = [];
    pointInShapeCallback(imageData, {
      pointInShapeFn: isIn,
      boundsIJK: BOUNDS,
      callback: ({ value, index }) => {
        values.push(value);
        // The voxels to come, on this slice and on the next one.
        voxelManager.setAtIndex(index + 2, 200);
        voxelManager.setAtIndex(index + SIZE, 200);
      },
    });

    expect(values).toEqual(pointsOf(BOUNDS).map(({ value }) => value));
    expect(voxelManager.getAtIJK(3, 1, 3)).toBe(200);
  });

  // The guard of the gain: a sphere in a CT used to copy all of its slices.
  it('reads the slices between the bounds, and no others', () => {
    const { voxelManager, imageData } = createVolume();
    const copyAll = jest.spyOn(voxelManager, 'getCompleteScalarDataArray');
    const readSlice = jest.spyOn(voxelManager, '_getSliceView');

    expect(visit({ imageData }, { boundsIJK: BOUNDS }).visited).toEqual(
      pointsOf(BOUNDS)
    );
    expect(copyAll).not.toHaveBeenCalled();
    expect(readSlice.mock.calls).toEqual([[2], [3], [4]]);
  });
});
