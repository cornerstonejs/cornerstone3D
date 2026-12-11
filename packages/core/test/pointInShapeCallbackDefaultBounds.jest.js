import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import { pointInShapeCallback } from '../src/utilities/pointInShapeCallback';

/**
 * Without `boundsIJK`, `pointInShapeCallback` visits every voxel of the
 * image. Each voxel holds its own flat index plus one, so the value read for
 * a visited point tells which voxel was read.
 */
function createImageData({
  dimensions,
  spacing = [1, 1, 1],
  origin = [0, 0, 0],
  direction = [1, 0, 0, 0, 1, 0, 0, 0, 1],
}) {
  const size = dimensions[0] * dimensions[1] * dimensions[2];
  const values = new Float32Array(size);
  for (let index = 0; index < size; index++) {
    values[index] = index + 1;
  }
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(dimensions);
  imageData.setSpacing(spacing);
  imageData.setOrigin(origin);
  imageData.setDirection(direction);
  imageData.getPointData().setScalars(
    vtkDataArray.newInstance({
      numberOfComponents: 1,
      values,
    })
  );
  return imageData;
}

function collectAll(imageData, pointInShapeFn = () => true) {
  const visited = [];
  pointInShapeCallback(imageData, {
    pointInShapeFn,
    callback: ({ value, index, pointIJK, pointLPS }) => {
      visited.push({
        value,
        index,
        pointIJK: [...pointIJK],
        pointLPS: [...pointLPS],
      });
    },
  });
  return visited;
}

describe('pointInShapeCallback without boundsIJK', () => {
  it('visits each voxel of the image once and stays inside it', () => {
    const dimensions = [4, 3, 2];
    const visited = collectAll(createImageData({ dimensions }));

    expect(visited).toHaveLength(4 * 3 * 2);
    for (const { pointIJK } of visited) {
      expect(pointIJK[0]).toBeLessThan(dimensions[0]);
      expect(pointIJK[1]).toBeLessThan(dimensions[1]);
      expect(pointIJK[2]).toBeLessThan(dimensions[2]);
    }
    const indices = visited.map(({ index }) => index);
    expect(new Set(indices).size).toBe(indices.length);
    expect(visited.map(({ value }) => value)).toEqual(
      indices.map((index) => index + 1)
    );
  });

  it('returns only in-image points with returnPoints', () => {
    const imageData = createImageData({ dimensions: [3, 2, 2] });
    const points = pointInShapeCallback(imageData, {
      pointInShapeFn: () => true,
      callback: () => undefined,
      returnPoints: true,
    });

    expect(points).toHaveLength(12);
    for (const { value } of points) {
      expect(value).not.toBeUndefined();
    }
  });

  it('works for a single slice image', () => {
    const visited = collectAll(createImageData({ dimensions: [5, 4, 1] }));

    expect(visited).toHaveLength(20);
    expect(visited.map(({ index }) => index)).toEqual(
      Array.from({ length: 20 }, (_, index) => index)
    );
  });

  it('gives finite patient coordinates for an oblique, non-unit image', () => {
    const c = Math.SQRT1_2;
    const visited = collectAll(
      createImageData({
        dimensions: [3, 4, 2],
        spacing: [0.5, 0.75, 2.5],
        origin: [-120.5, 33.25, 400],
        direction: [c, c, 0, -c, c, 0, 0, 0, 1],
      })
    );

    expect(visited).toHaveLength(24);
    for (const { pointLPS } of visited) {
      expect(pointLPS.every(Number.isFinite)).toBe(true);
    }
    const last = visited[visited.length - 1];
    expect(last.pointIJK).toEqual([2, 3, 1]);
    expect(last.value).toBe(24);
  });

  it('still applies pointInShapeFn to the whole image', () => {
    const visited = collectAll(
      createImageData({ dimensions: [4, 4, 1] }),
      (_pointLPS, pointIJK) => pointIJK[0] === pointIJK[1]
    );

    expect(visited.map(({ pointIJK }) => pointIJK)).toEqual([
      [0, 0, 0],
      [1, 1, 0],
      [2, 2, 0],
      [3, 3, 0],
    ]);
  });

  // Guard: explicit bounds are inclusive and are not changed.
  it('keeps explicit boundsIJK inclusive', () => {
    const imageData = createImageData({ dimensions: [4, 4, 3] });
    const visited = [];
    pointInShapeCallback(imageData, {
      pointInShapeFn: () => true,
      callback: ({ pointIJK }) => visited.push([...pointIJK]),
      boundsIJK: [
        [1, 2],
        [0, 3],
        [2, 2],
      ],
    });

    expect(visited).toHaveLength(2 * 4 * 1);
    expect(visited[0]).toEqual([1, 0, 2]);
    expect(visited[visited.length - 1]).toEqual([2, 3, 2]);
  });
});
