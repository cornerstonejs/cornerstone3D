import { describe, it, expect } from '@jest/globals';
import { calculateCentroid } from '../src/adapters/Cornerstone/Segmentation_4X';

// A frame of 3 rows and 5 columns. The labelmap buffer is row-major, so the
// pixel at row r and column c has the index r * Columns + c.
const Rows = 3;
const Columns = 5;
const multiframe = { Rows, Columns };

const imageIds = ['imageId:0', 'imageId:1'];
const imagePlaneModule = {
  imagePositionPatient: [10, 20, 30],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  rowPixelSpacing: 2,
  columnPixelSpacing: 0.5,
};
const metadataProvider = {
  get: (type) => (type === 'imagePlaneModule' ? imagePlaneModule : undefined),
};

const worldOf = (x, y) =>
  imagePlaneModule.imagePositionPatient.map(
    (p, i) =>
      p +
      x * imagePlaneModule.columnPixelSpacing * imagePlaneModule.rowCosines[i] +
      y * imagePlaneModule.rowPixelSpacing * imagePlaneModule.columnCosines[i]
  );

describe('calculateCentroid', () => {
  it('reads the buffer index as row * Columns + column on a non-square frame', () => {
    const column = 4;
    const row = 1;
    const centroid = calculateCentroid(
      { 1: [row * Columns + column] },
      multiframe,
      metadataProvider,
      imageIds
    );

    expect(centroid.image).toEqual({ x: column, y: row, z: 1 });
    const [wx, wy, wz] = worldOf(column, row);
    expect(centroid.world.x).toBeCloseTo(wx);
    expect(centroid.world.y).toBeCloseTo(wy);
    expect(centroid.world.z).toBeCloseTo(wz);
  });

  it('averages pixels from the last row of a non-square frame', () => {
    const pixels = [
      [0, 2],
      [4, 2],
    ];
    const centroid = calculateCentroid(
      { 0: pixels.map(([c, r]) => r * Columns + c) },
      multiframe,
      metadataProvider,
      imageIds
    );

    expect(centroid.image).toEqual({ x: 2, y: 2, z: 0 });
    const [wx, wy, wz] = worldOf(2, 2);
    expect(centroid.world.x).toBeCloseTo(wx);
    expect(centroid.world.y).toBeCloseTo(wy);
    expect(centroid.world.z).toBeCloseTo(wz);
  });

  it('uses the source Columns when the SEG frame was transposed by the alignment', () => {
    // SEG frame of 3 rows x 5 columns, aligned to a source of 5 rows x 3
    // columns. The aligned buffer index 5 is row 1, column 2 of the source.
    const transposedPlane = { ...imagePlaneModule, rows: 5, columns: 3 };
    const provider = {
      get: (type) =>
        type === 'imagePlaneModule' ? transposedPlane : undefined,
    };
    const centroid = calculateCentroid(
      { 0: [5] },
      multiframe,
      provider,
      imageIds
    );

    expect(centroid.image).toEqual({ x: 2, y: 1, z: 0 });
  });
});
