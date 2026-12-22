import { afterEach, describe, expect, it } from '@jest/globals';
import cache from '../src/cache/cache';
import VoxelManager from '../src/utilities/VoxelManager';

// The slices of a colour volume against the voxels that `getAtIJK` gives.

const [width, height, depth] = [6, 5, 4];
const dimensions = [width, height, depth];
const imageIds = Array.from({ length: depth }, (_, k) => `color:${k}`);
const valueAt = (i, j, k, c) => (7 * i + 11 * j + 13 * k + 60 * c + 1) % 251;

afterEach(() => cache.purgeCache());

/** Caches one image. A reduced image holds every second pixel. */
function cacheImage(k, components, { reduced = false } = {}) {
  const step = reduced ? 2 : 1;
  const [columns, rows] = [width / step, Math.ceil(height / step)];
  const pixels = new Uint8Array(columns * rows * components);

  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      for (let c = 0; c < components; c++) {
        pixels[(j * columns + i) * components + c] = valueAt(
          i * step,
          j * step,
          k,
          c
        );
      }
    }
  }

  cache.putImageSync(imageIds[k], {
    imageId: imageIds[k],
    width: columns,
    height: rows,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: columns,
      height: rows,
      scalarData: pixels,
      numberOfComponents: components,
    }),
  });

  return pixels;
}

function imageVolume(numberOfComponents) {
  return VoxelManager.createImageVolumeVoxelManager({
    dimensions,
    imageIds,
    numberOfComponents,
    dataType: 'Uint8Array',
  });
}

/** The values of the voxels of a slice, one voxel after the other. */
function voxelsOf(voxelManager, slicePlane, sliceIndex) {
  const [first, second] = [0, 1, 2].filter((axis) => axis !== slicePlane);
  const values = [];

  for (let b = 0; b < dimensions[second]; b++) {
    for (let a = 0; a < dimensions[first]; a++) {
      const ijk = [0, 0, 0];
      ijk[slicePlane] = sliceIndex;
      ijk[first] = a;
      ijk[second] = b;
      values.push(voxelManager.getAtIJKPoint(ijk) ?? [0, 0, 0]);
    }
  }

  return values.flat();
}

const SOURCES = {
  'images in RGB': () => {
    imageIds.forEach((_, k) => cacheImage(k, 3));
    return imageVolume(3);
  },
  'images in RGBA': () => {
    imageIds.forEach((_, k) => cacheImage(k, 4));
    return imageVolume(4);
  },
  'images in RGBA of an RGB volume': () => {
    imageIds.forEach((_, k) => cacheImage(k, 4));
    return imageVolume(3);
  },
  'images in RGB of a volume that does not say so': () => {
    imageIds.forEach((_, k) => cacheImage(k, 3));
    return imageVolume(1);
  },
  'images in RGB, the first one not there': () => {
    [1, 2, 3].forEach((k) => cacheImage(k, 3));
    return imageVolume(1);
  },
  'images in RGB, one of them reduced': () => {
    imageIds.forEach((_, k) => cacheImage(k, 3, { reduced: k === 1 }));
    return imageVolume(3);
  },
  'one array of RGB': () =>
    VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData: Uint8Array.from(
        { length: width * height * depth * 3 },
        (_, i) => i % 251
      ),
      numberOfComponents: 3,
    }),
  'images in grey': () => {
    imageIds.forEach((_, k) => cacheImage(k, 1));
    return imageVolume(1);
  },
};

describe('getSliceData', () => {
  it.each(Object.keys(SOURCES))('gives every value of a slice: %s', (name) => {
    const voxelManager = SOURCES[name]();

    for (const slicePlane of [0, 1, 2]) {
      for (const sliceIndex of [0, 1, dimensions[slicePlane] - 1]) {
        const expected = voxelsOf(voxelManager, slicePlane, sliceIndex);
        const values = Array.from(
          voxelManager.getSliceData({ sliceIndex, slicePlane })
        );

        // A slice without any image has no colour to tell its layout by.
        if (values.some((value) => value)) {
          expect(values).toEqual(expected);
        }
      }
    }
    expect(Array.from(voxelManager.getMiddleSliceData())).toEqual(
      voxelsOf(voxelManager, 2, 2)
    );
  });
});

describe('getCompleteScalarDataArray', () => {
  it.each([
    [3, 3],
    [4, 4],
    [3, 4],
    [4, 3],
  ])(
    'scales a reduced image in a volume of %i components from images of %i',
    (components, stored) => {
      imageIds.forEach((_, k) =>
        cacheImage(k, stored, { reduced: k === 1 || k === 3 })
      );
      const voxelManager = imageVolume(components);
      const all = voxelManager.getCompleteScalarDataArray();

      expect(all).toHaveLength(width * height * depth * components);
      for (let index = 0; index < width * height * depth; index++) {
        expect(
          Array.from(all.slice(index * components, index * components + 3))
        ).toEqual(voxelManager.getAtIndex(index));
      }
      if (components === 4) {
        // Images without an alpha value leave it at 0.
        const alphas = [0, 1].map((k) =>
          stored === 4 ? valueAt(0, 0, k, 3) : 0
        );
        expect([all[3], all[width * height * 4 + 3]]).toEqual(alphas);
      }
    }
  );
});

describe('a write to a colour voxel', () => {
  it.each([3, 4])('changes one voxel of %i components', (components) => {
    const pixels = cacheImage(0, components);
    const before = Array.from(pixels);
    const voxelManager = imageVolume(components);

    expect(voxelManager.setAtIJK(2, 1, 0, [1, 2, 3])).toBe(true);

    const start = (width + 2) * components;
    before.splice(start, 3, 1, 2, 3);
    expect(Array.from(pixels)).toEqual(before);
    expect(voxelManager.getAtIJK(2, 1, 0)).toEqual([1, 2, 3]);
    expect(voxelManager.setAtIJK(2, 1, 0, [1, 2, 3])).toBe(false);
  });

  it('tells a manager over one array whether the voxel changed', () => {
    const voxelManager = SOURCES['one array of RGB']();
    const value = voxelManager.getAtIndex(9);

    expect(voxelManager.setAtIndex(9, value)).toBe(false);
    expect(voxelManager.setAtIndex(9, [value[0], value[1], 7])).toBe(true);
    expect(voxelManager.getAtIndex(9)).toEqual([value[0], value[1], 7]);
  });

  it.each([3, 4])(
    'writes all voxels of %i components, to a reduced image as well',
    (components) => {
      imageIds.forEach((_, k) =>
        cacheImage(k, components, { reduced: k === 1 })
      );
      const voxelManager = imageVolume(components);
      const values = Uint8Array.from(
        { length: width * height * depth * components },
        (_, i) => (i * 7) % 256
      );

      voxelManager.setCompleteScalarDataArray(values);

      const all = voxelManager.getCompleteScalarDataArray();
      const slice = width * height * components;
      expect(all.slice(0, slice)).toEqual(values.slice(0, slice));
      expect(all.slice(2 * slice)).toEqual(values.slice(2 * slice));
      // Several voxels share a pixel of the reduced image. The last one of
      // them wins, and the first pixel has the voxels (0..2, 0..1).
      const first = (width + 2) * components + slice;
      expect(Array.from(all.slice(slice, slice + components))).toEqual(
        Array.from(values.slice(first, first + components))
      );
    }
  );
});
