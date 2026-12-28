// The contours of a mask, and the axes that are measured in them, through the
// public functions. The compute worker is the real one, in the test thread.
import { segmentation, utilities } from '../src';
import { createMask, createSeries, randomFrom } from './statisticsSetup';
import { traceWholeSlices } from './wholeSliceTracer';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

const { generateContourSetsFromLabelmap } = utilities.contours;
const { contourAndFindLargestBidirectional, getSegmentLargestBidirectional } =
  utilities.segmentation;
const stored = () => segmentation.state.getSegmentation('mask');

// The filter prints a time for every image.
beforeEach(() => {
  jest.spyOn(console, 'time').mockImplementation(() => {});
  jest.spyOn(console, 'timeEnd').mockImplementation(() => {});
});

const angle = (25 * Math.PI) / 180;
const tilted = {
  row: [Math.cos(angle), 0, Math.sin(angle)],
  spacing: [0.7, 0.3],
  corner: [-5.6, -2.4, 0],
};
const even = [0, 2, 4, 6];
const uneven = [0, 2, 7, 8];

describe.each([
  ['even slices', even],
  ['uneven slices', uneven],
])('a block of 5 x 5 voxels on %s', (_, positions) => {
  const spacing = [0.5, 0.5];
  describe.each([
    ['first', (i) => i < 5, [-0.25, 2.25]],
    ['last', (i) => i > 10, [5.25, 7.75]],
  ])('in the %s corner', (__, inside, edges) => {
    let ids;
    beforeEach(async () => {
      ids = await createSeries('ct', positions, { spacing });
      createMask('mask', ids, (i, j, id) =>
        id === ids[2] && inside(i) && inside(j) ? 1 : 0
      );
    });

    it('is traced around its voxels', async () => {
      const [set, ...others] = await generateContourSetsFromLabelmap({
        segmentation: stored(),
      });
      expect(others).toEqual([]);
      expect(set.sliceContours).toMatchObject([
        { sliceIndex: 2, FrameNumber: 3, referencedImageId: ids[2] },
      ]);
      const [{ contours, polyData }] = set.sliceContours;
      expect(contours.map(({ type }) => type)).toEqual(['CLOSED_PLANAR']);
      // One point for each side of a voxel at the edge of the block.
      expect(polyData.points).toHaveLength(20);
      for (const axis of [0, 1]) {
        const values = polyData.points.map((point) => point[axis]);
        expect([Math.min(...values), Math.max(...values)]).toEqual(edges);
      }
      expect(polyData.points.every(([, , z]) => z === positions[2])).toBe(true);
    });

    it('has its largest axes from side to side', async () => {
      const results = await getSegmentLargestBidirectional({
        segmentationId: 'mask',
        segmentIndices: 1,
      });
      // This one needs a mask that is one volume.
      if (positions === even)
        results.push(await contourAndFindLargestBidirectional(stored()));
      expect(results).toHaveLength(positions === even ? 2 : 1);
      for (const { maxMajor, maxMinor } of results) {
        // 5 voxels across and 4 down, and the same turned by 90 degrees
        expect(maxMajor).toBeCloseTo(0.5 * Math.hypot(5, 4), 5);
        expect(maxMinor).toBeCloseTo(0.5 * Math.hypot(5, 4), 5);
      }
    });
  });
});

/** Discs of two segments over one another, and some that erase. */
function randomMask(seed) {
  const random = randomFrom(seed);
  const discs = Array.from({ length: 9 }, (_, n) => ({
    x: 16 * random(),
    y: 16 * random(),
    slice: Math.floor(4 * random()),
    radius: 2 + 4 * random(),
    label: n % 3,
  }));
  return (i, j, id) =>
    discs.reduce(
      (label, disc) =>
        Math.abs(Number(id.split(':').at(-1)) - disc.slice) < 2 &&
        Math.hypot(i - disc.x, j - disc.y) < disc.radius
          ? disc.label
          : label,
      0
    );
}

describe.each([
  ['even slices', even, {}],
  ['uneven slices', uneven, {}],
  ['tilted even slices', even, tilted],
  ['tilted uneven slices', uneven, tilted],
])('a walk over the whole of %s', (_, positions, options) => {
  /** What a function gives, and what it gives with the plain tracer. */
  async function withBothTracers(run) {
    const result = await run();
    const tracer = jest
      .spyOn(
        globalThis.mockComputeWorker,
        'generateContourSetsFromLabelmapImages'
      )
      .mockImplementation(traceWholeSlices);
    const expected = await run();
    expect(tracer).toHaveBeenCalled();
    tracer.mockRestore();
    return { result, expected };
  }

  it.each([1, 2, 3, 4, 5])('gives the same results, mask %d', async (seed) => {
    const ids = await createSeries('ct', positions, options);
    createMask('mask', ids, randomMask(seed));

    const contours = await withBothTracers(() =>
      generateContourSetsFromLabelmap({ segmentation: stored() })
    );
    expect(contours.result.map(({ segmentIndex }) => segmentIndex)).toEqual([
      1, 2,
    ]);
    expect(contours.result).toEqual(contours.expected);

    for (const segmentIndices of [1, [2, 1], 0])
      for (const mode of ['individual', 'collective']) {
        const { result, expected } = await withBothTracers(() =>
          getSegmentLargestBidirectional({
            segmentationId: 'mask',
            segmentIndices,
            mode,
          })
        );
        expect(result).toEqual(expected);
      }

    if (positions === uneven) return;
    for (const segmentIndex of [1, 2]) {
      const { result, expected } = await withBothTracers(() =>
        contourAndFindLargestBidirectional(stored(), { segmentIndex })
      );
      expect(result).toEqual(expected);
    }
  });
});
