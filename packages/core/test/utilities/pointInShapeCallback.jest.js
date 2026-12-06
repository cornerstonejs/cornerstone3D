import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import { pointInShapeCallback } from '../../src/utilities/pointInShapeCallback';

// A 4 x 3 x 2 volume in real patient coordinates: non-zero origin,
// non-unit spacing and an oblique (rotated about Z) direction.
const dimensions = [4, 3, 2];
const spacing = [0.5, 0.75, 2.5];
const origin = [-120.5, 33.25, -410];
const c = Math.cos(Math.PI / 6);
const s = Math.sin(Math.PI / 6);
const direction = [c, s, 0, -s, c, 0, 0, 0, 1];

function createImageData() {
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(dimensions);
  imageData.setSpacing(spacing);
  imageData.setOrigin(origin);
  imageData.setDirection(direction);
  const values = new Float32Array(
    dimensions[0] * dimensions[1] * dimensions[2]
  );
  // Store each voxel's own linear index as its value.
  values.forEach((_, index) => {
    values[index] = index;
  });
  imageData.getPointData().setScalars(
    vtkDataArray.newInstance({
      name: 'Pixels',
      numberOfComponents: 1,
      values,
    })
  );
  return imageData;
}

const toIndex = ([i, j, k]) =>
  i + j * dimensions[0] + k * dimensions[0] * dimensions[1];

const boundsIJK = [
  [1, 2],
  [0, 2],
  [0, 1],
];

const expectedIJK = [];
for (let k = 0; k <= 1; k++) {
  for (let j = 0; j <= 2; j++) {
    for (let i = 1; i <= 2; i++) {
      expectedIJK.push([i, j, k]);
    }
  }
}

describe('pointInShapeCallback', () => {
  it('returns the points of the shape without a callback', () => {
    const imageData = createImageData();

    const points = pointInShapeCallback(imageData, {
      pointInShapeFn: () => true,
      boundsIJK,
      returnPoints: true,
    });

    expect(points.map((point) => point.value)).toEqual(
      expectedIJK.map(toIndex)
    );
  });

  it('returns the IJK point of each returned point', () => {
    const imageData = createImageData();

    const points = pointInShapeCallback(imageData, {
      pointInShapeFn: () => true,
      callback: () => undefined,
      boundsIJK,
      returnPoints: true,
    });

    expect(points.map((point) => Array.from(point.pointIJK))).toEqual(
      expectedIJK
    );
  });

  // Guards: these pass before and after the fix.
  it('returns the world point and index of each returned point', () => {
    const imageData = createImageData();

    const points = pointInShapeCallback(imageData, {
      pointInShapeFn: () => true,
      callback: () => undefined,
      boundsIJK,
      returnPoints: true,
    });

    expect(points).toHaveLength(expectedIJK.length);
    points.forEach((point, n) => {
      const world = imageData.indexToWorld(expectedIJK[n], [0, 0, 0]);
      expect(point.index).toBe(toIndex(expectedIJK[n]));
      expect(point.value).toBe(toIndex(expectedIJK[n]));
      point.pointLPS.forEach((v, axis) => {
        expect(v).toBeCloseTo(world[axis], 4);
      });
    });
  });

  it('passes the current IJK point to the callback', () => {
    const imageData = createImageData();
    const seen = [];

    const result = pointInShapeCallback(imageData, {
      pointInShapeFn: (_pointLPS, pointIJK) => pointIJK[0] === 2,
      callback: ({ pointIJK, value }) => {
        seen.push({ pointIJK: [...pointIJK], value });
      },
      boundsIJK,
    });

    const expected = expectedIJK.filter(([i]) => i === 2);
    expect(result).toBeUndefined();
    expect(seen).toEqual(
      expected.map((ijk) => ({ pointIJK: ijk, value: toIndex(ijk) }))
    );
  });

  it('returns an empty array when no point is in the shape', () => {
    const imageData = createImageData();

    const points = pointInShapeCallback(imageData, {
      pointInShapeFn: () => false,
      boundsIJK,
      returnPoints: true,
    });

    expect(points).toEqual([]);
  });
});
