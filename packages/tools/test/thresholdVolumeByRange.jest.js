import { setReadOnly } from '../src/stateManagement/records';
import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import { state } from '../src/stateManagement/annotation';
import rectangleROIThresholdVolumeByRange from '../src/utilities/segmentation/rectangleROIThresholdVolumeByRange';
import threshold from '../src/tools/segmentation/strategies/compositions/threshold';
import StrategyCallbacks from '../src/enums/StrategyCallbacks';
import {
  segmentationId,
  history,
  target,
  sibling,
  modified,
  volume,
  ranges,
  setup,
} from './labelmapEditSetup';

const initial = () => new Uint8Array([0, 0, 2, 255, 0, 0, 0, 1]);
const source = () => volume('scan', new Uint8Array([1, 2, 3, 4, 0, 5, 0, 0]));
const options = { ...target, overwrite: false };

test('uses actual segment bindings, includes range endpoints and protects overwritten siblings during replay', () => {
  const values = initial();
  const mask = setup(values);
  const inputs = ranges(source());
  const run = () => thresholdVolumeByRange(mask, inputs, options);
  setReadOnly(sibling, true);
  expect(run()).toBe(mask);
  expect([...values]).toEqual([1, 1, 2, 1, 0, 0, 0, 1]);
  expect(history.undo()).toBe(true);
  expect(values).toEqual(initial());
  setReadOnly(sibling, false);
  expect(run()).toBe(mask);
  expect([...values]).toEqual([1, 1, 1, 1, 0, 0, 0, 1]);
  expect(run()).toBe(false);
  setReadOnly(sibling, true);
  expect(history.undo()).toBe(false);
  setReadOnly(sibling, false);
  expect(history.undo()).toBe(true);
  expect(values).toEqual(initial());
  expect(modified).toHaveBeenCalledTimes(4);
});

test('validates all sources and segment owners before an overwrite can erase any voxel', () => {
  const values = initial();
  const mask = setup(values);
  const inputs = ranges(source());
  const run = (data = inputs) =>
    thresholdVolumeByRange(mask, data, { ...options, overwrite: true });
  expect(() => run([])).toThrow();
  expect(() =>
    run([...inputs, { volume: undefined, lower: 1, upper: 3 }])
  ).toThrow();
  setReadOnly({ segmentationId, segmentIndex: 255 }, true);
  expect(run()).toBe(false);
  expect(values).toEqual(initial());
  expect(modified).not.toHaveBeenCalled();
  expect(history.canUndo).toBe(false);
  setReadOnly({ segmentationId, segmentIndex: 255 }, false);
  expect(run()).toBe(mask);
  expect([...values]).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
  expect(history.undo()).toBe(true);
  expect(values).toEqual(initial());
  expect(history.canUndo).toBe(false);
});

test('thresholds a private layer and restores both layers in one step', () => {
  const values = initial();
  values[7] = 0;
  const other = new Uint8Array(8);
  const privateMask = volume('other', other);
  const mask = setup(values, undefined, true);
  const inputs = ranges(source());
  setReadOnly(sibling, true);
  const upperEndpoint = { segmentationId, segmentIndex: 255 };
  setReadOnly(upperEndpoint, true);
  expect(thresholdVolumeByRange(mask, inputs, options)).toBe(privateMask);
  expect([...other]).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
  expect(values[2]).toBe(2);
  expect(values[3]).toBe(255);
  setReadOnly(sibling, false);
  setReadOnly(upperEndpoint, false);
  expect(
    thresholdVolumeByRange(mask, inputs, { ...options, overwrite: true })
  ).toBe(privateMask);
  expect([...other]).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
  expect(values.every((v) => v === 0)).toBe(true);
  expect(history.undo()).toBe(true);
  expect(values[2]).toBe(2);
  expect(values[3]).toBe(255);
  expect([...other]).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
  expect(history.redo()).toBe(true);
  expect([...other]).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
  expect(values.every((v) => v === 0)).toBe(true);
});

test('rejects a volume from a different segmentation and ignores bounds outside the grid', () => {
  const values = initial();
  const mask = setup(values);
  const scan = source();
  expect(thresholdVolumeByRange(scan, ranges(scan), options)).toBe(false);
  expect(
    thresholdVolumeByRange(mask, ranges(scan), {
      ...options,
      overwrite: true,
      boundsIJK: [
        [7, 8],
        [0, 1],
        [0, 0],
      ],
    })
  ).toBe(false);
  expect(values).toEqual(initial());
  expect(history.canUndo).toBe(false);
});

test('keeps a later unrecorded edit out of both undo and redo', () => {
  const values = initial();
  const mask = setup(values);
  expect(thresholdVolumeByRange(mask, ranges(source()), options)).toBe(mask);
  values[2] = 255;
  expect(history.undo()).toBe(true);
  expect(values[1]).toBe(0);
  expect(values[2]).toBe(255);
  values[2] = 2;
  expect(history.redo()).toBe(true);
  expect(values[1]).toBe(1);
  expect(values[2]).toBe(2);
});

function adjacentFloat(value, step) {
  const data = Float32Array.of(value);
  new Uint32Array(data.buffer)[0] += value < 0 ? -step : step;
  return data[0];
}

test.each([
  [0.1, 0.3],
  [-0.3, -0.1],
  [0.3, 0.3],
])(
  'uses Float32 precision at inclusive [%f, %f] for both direct and brush reads',
  (lower, upper) => {
    const points = Float32Array.of(
      adjacentFloat(lower, -1),
      lower,
      upper,
      adjacentFloat(upper, 1)
    );
    const size = [points.length, 1, 1];
    const values = new Uint8Array(points.length);
    const mask = setup(values, size);
    const scan = volume('scan', points, size);
    const brush = threshold[StrategyCallbacks.CreateIsInThreshold]({
      segmentIndex: target.segmentIndex,
      configuration: { threshold: { range: [lower, upper] } },
      imageData: scan.imageData,
      imageVoxelManager: scan.voxelManager,
      segmentationImageData: mask.imageData,
    });
    thresholdVolumeByRange(mask, [{ volume: scan, lower, upper }], options);
    expect([...values]).toEqual([0, 1, 1, 0]);
    expect(Array.from(points, (_, i) => Number(brush(i)))).toEqual([
      0, 1, 1, 0,
    ]);
  }
);
test('does not round an integer source threshold to Float32', () => {
  const values = new Uint8Array(2);
  const mask = setup(values, [2, 1, 1]);
  const scan = volume('scan', Uint16Array.of(1, 2), [2, 1, 1]);
  thresholdVolumeByRange(
    mask,
    [{ volume: scan, lower: 1.00000001, upper: 2 }],
    options
  );
  expect([...values]).toEqual([0, 1]);
});
test.each([0, 1])(
  'uses exact Float32 neighbors on a finer grid with overlapType %i',
  (overlapType) => {
    const values = new Uint8Array(1);
    const mask = setup(values, [1, 1, 1]);
    const run = (a, b) => {
      const scan = volume(
        'scan-' + a + '-' + b,
        Float32Array.of(a, b),
        [2, 1, 1],
        [0.5, 1, 1],
        [-0.25, 0, 0]
      );
      thresholdVolumeByRange(
        mask,
        [{ volume: scan, lower: -0.3, upper: 0.3 }],
        { ...options, overwrite: true, overlapType }
      );
      return values[0];
    };
    expect(run(-0.3, 0.3)).toBe(1);
    expect(run(adjacentFloat(-0.3, -1), adjacentFloat(0.3, 1))).toBe(0);
    expect(run(-0.3, adjacentFloat(0.3, 1))).toBe(overlapType === 0 ? 1 : 0);
  }
);

const samples = [99, 100, 101, 299, 300, 301];
test.each([
  [100, 300, [0, 1, 1, 1, 1, 0]],
  [100, 100, [0, 1, 0, 0, 0, 0]],
])(
  'volume, rectangle and brush agree on [%i, %i]',
  (lower, upper, expected) => {
    const values = new Uint8Array(samples.length);
    const size = [samples.length, 1, 1];
    const mask = setup(values, size);
    const scan = volume('scan', Uint16Array.from(samples), size);
    const inputs = [{ volume: scan, lower, upper }];
    const brush = threshold[StrategyCallbacks.CreateIsInThreshold]({
      segmentIndex: target.segmentIndex,
      configuration: { threshold: { range: [lower, upper] } },
      imageData: scan.imageData,
      imageVoxelManager: scan.voxelManager,
      segmentationImageData: mask.imageData,
    });
    expect(samples.map((_, i) => Number(brush(i)))).toEqual(expected);
    expect(thresholdVolumeByRange(mask, inputs, options)).toBe(mask);
    expect([...values]).toEqual(expected);
    expect(history.undo()).toBe(true);
    expect(values).toEqual(new Uint8Array(samples.length));
    expect(history.redo()).toBe(true);
    expect([...values]).toEqual(expected);
    expect(history.undo()).toBe(true);
    const uid = state.addAnnotation({
      annotationUID: 'threshold-rect',
      metadata: {
        toolName: 'RectangleROIThreshold',
        FrameOfReferenceUID: 'roi',
      },
      data: {
        handles: {
          points: [
            [0, 0, 0],
            [5, 0, 0],
          ],
        },
      },
    });
    try {
      expect(
        rectangleROIThresholdVolumeByRange([uid], mask, inputs, options)
      ).toBe(mask);
      expect([...values]).toEqual(expected);
    } finally {
      state.removeAnnotation(uid);
    }
  }
);

test.each([0, 1])(
  'includes the same endpoints on a shifted grid with overlapType %i',
  (overlapType) => {
    const values = new Uint8Array(1);
    const mask = setup(values, [1, 1, 1]);
    const run = (a, b, upper = 300) => {
      const scan = volume(
        'scan-' + a + '-' + b + '-' + upper,
        Uint16Array.of(a, b),
        [2, 1, 1],
        [0.5, 1, 1],
        [-0.25, 0, 0]
      );
      thresholdVolumeByRange(mask, [{ volume: scan, lower: 100, upper }], {
        ...options,
        overwrite: true,
        overlapType,
      });
      return values[0];
    };
    expect(samples.map((v) => run(v, v))).toEqual([0, 1, 1, 1, 1, 0]);
    expect(samples.map((v) => run(v, v, 100))).toEqual([0, 1, 0, 0, 0, 0]);
    // Both source voxels overlap this mask voxel. Only one is inside the range.
    expect(run(99, 100)).toBe(overlapType === 0 ? 1 : 0);
    expect(run(300, 301)).toBe(overlapType === 0 ? 1 : 0);
  }
);

describe('a source on another grid that covers a part of the mask', () => {
  /** Thresholds a mask of 12 voxels of 1 mm along one axis. */
  function thresholdAlong(axis, { start, overlapType }) {
    const along = (value, other) =>
      [0, 1, 2].map((each) => (each === axis ? value : other));
    const values = new Uint8Array(12);
    const mask = setup(values, along(12, 1));
    // Three voxels of 2 mm, all in range. The first one starts at `start`.
    const scan = volume(
      'scan',
      new Float32Array([2, 2, 2]),
      along(3, 1),
      along(2, 1),
      along(start + 1, 0)
    );
    const result = thresholdVolumeByRange(mask, ranges(scan), {
      ...options,
      overlapType,
    });
    return { changed: result !== false, marks: values.join('') };
  }

  describe.each([
    ['x', 0],
    ['y', 1],
    ['z', 2],
  ])('along %s', (_name, axis) => {
    it.each([
      ['any', 0],
      ['all', 1],
    ])('marks no voxel before or after it (%s)', (_rule, overlapType) => {
      // The source spans 5.75 to 11.75 mm, and voxel i spans i ± 0.5 mm
      expect(thresholdAlong(axis, { start: 5.75, overlapType }).marks).toBe(
        '000000111111'
      );
    });

    it('marks no voxel after a source that ends inside of the mask', () => {
      expect(thresholdAlong(axis, { start: -0.75, overlapType: 0 }).marks).toBe(
        '111111000000'
      );
    });

    it.each([
      ['after', 'any', 100, 0],
      ['after', 'all', 100, 1],
      ['before', 'any', -100, 0],
      ['before', 'all', -100, 1],
    ])(
      'marks nothing when it lies %s the mask (%s)',
      (_place, _rule, start, overlapType) => {
        expect(thresholdAlong(axis, { start, overlapType })).toEqual({
          changed: false,
          marks: '000000000000',
        });
      }
    );
  });
});
