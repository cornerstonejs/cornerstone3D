jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import { createMask, createSeries, measure } from './statisticsSetup';

// The scenario "a single oblique image" of the contributor pull request #3304,
// on a real image, mask and worker: one PET image has no neighbors, so the
// sphere of the SUV peak is the disc that it cuts out of that image.
const SIZE = 16;
const SPACING = [2, 3];
const THICKNESS = 4;
const HOTTEST = [9, 6];
const c = Math.SQRT1_2;

/** Grey values without a symmetry, and one voxel above all others. */
const value = (_k, i, j) =>
  i === HOTTEST[0] && j === HOTTEST[1] ? 40 : 1 + ((i * 7 + j * 3) % 5);

/** The mean over the disc: the radius of 1 cm³ has 10% added and is rounded to
 * whole pixels along each side. */
function discMean() {
  const radius = Math.cbrt(3000 / (4 * Math.PI)) * 1.1;
  const [rx, ry] = SPACING.map((s) => Math.max(1, Math.round(radius / s)));
  const values = [];

  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const [x, y] = [(i - HOTTEST[0]) / rx, (j - HOTTEST[1]) / ry];

      if (x * x + y * y <= 1 + 1e-9) values.push(value(0, i, j));
    }
  }

  return values.reduce((sum, item) => sum + item, 0) / values.length;
}

it.each([
  ['an axial', { row: [1, 0, 0], column: [0, 1, 0], corner: [0, 0, 0] }],
  ['an oblique', { row: [c, 0, c], column: [0, 1, 0], corner: [12.5, -40, 7] }],
])(
  'the SUV peak of %s series of one image is the mean around its hottest voxel',
  async (_name, geometry) => {
    const { row, column, corner } = geometry;
    const ids = await createSeries('pet', [0], {
      modality: 'PT',
      spacing: SPACING,
      plane: { sliceThickness: THICKNESS },
      value,
      ...geometry,
    });

    // The peak is the best of several places of a segment, so it has one voxel.
    createMask('seg', ids, (i, j) =>
      i === HOTTEST[0] && j === HOTTEST[1] ? 1 : 0
    );

    const { max, peakValue, peakPoint, volume } = await measure('seg');

    expect(max.value).toBe(40);
    expect(peakValue.value).toBeCloseTo(discMean(), 6);
    peakPoint.value.forEach((position, axis) =>
      expect(position).toBeCloseTo(
        corner[axis] +
          row[axis] * SPACING[0] * HOTTEST[0] +
          column[axis] * SPACING[1] * HOTTEST[1],
        3
      )
    );
    expect(volume).toMatchObject({
      value: SPACING[0] * SPACING[1] * THICKNESS,
      unit: 'mm³',
    });
  }
);
