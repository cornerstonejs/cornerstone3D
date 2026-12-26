import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import { close, history, modified, setup, target } from './labelmapEditSetup';
import { arrive, streamingVolume } from './streamingSource';

// A slice of the source that has not arrived has no samples. That is not the
// value 0, so a value filter cannot match it.

const SIZE = 4;
const slicesOf = (...marked) =>
  marked.flatMap((is) => new Array(SIZE).fill(is ? 1 : 0));

/** Brings a slice that has this value everywhere. */
const bring = (imageId, value) =>
  arrive(imageId, new Int16Array(SIZE).fill(value));

/** A source with a slice for each value, and none where it says `undefined`. */
function sourceOf(name, values, origin) {
  const imageIds = values.map((_, k) => `${name}:${k}`);
  values.forEach((value, k) => {
    if (value !== undefined) bring(imageIds[k], value);
  });
  const dimensions = [2, 2, values.length];
  return streamingVolume(name, { dimensions, imageIds, origin });
}

/** Marks what lies between -10 and 10, or in another range. */
const around0 = (mask, sources, options) =>
  thresholdVolumeByRange(
    mask,
    [sources].flat().map((volume) => ({ volume, lower: -10, upper: 10 })),
    { ...target, overwrite: false, ...options }
  );

it('marks a 0 that is there, and what arrives later when it is there', () => {
  const values = new Uint8Array(4 * SIZE);
  const mask = setup(values, [2, 2, 4]);
  const source = sourceOf('ct', [40, undefined, 0, undefined]);
  expect(around0(mask, source)).toBe(mask);
  expect([...values]).toEqual(slicesOf(0, 0, 1, 0));
  // The same again finds nothing new.
  expect(around0(mask, source)).toBe(false);
  expect(modified).toHaveBeenCalledTimes(1);
  bring('ct:1', 0);
  bring('ct:3', 40);
  expect(around0(mask, source)).toBe(mask);
  expect([...values]).toEqual(slicesOf(0, 1, 1, 0));
  expect(history.undo(2)).toBe(true);
  expect(values.some(Boolean)).toBe(false);
});

it('marks nothing while no slice is there', () => {
  const values = new Uint8Array(2 * SIZE);
  const mask = setup(values, [2, 2, 2]);
  for (const origin of [undefined, [0, 0, 0.4]])
    for (const overlapType of [0, 1]) {
      const source = sourceOf('ct', [undefined, undefined], origin);
      expect(around0(mask, source, { overlapType })).toBe(false);
    }
  expect(values.some(Boolean)).toBe(false);
});

it('leaves a voxel out when one of several sources has no sample for it', () => {
  const values = new Uint8Array(3 * SIZE);
  const mask = setup(values, [2, 2, 3]);
  const sources = [
    sourceOf('ct', [0, 0, 0]),
    sourceOf('pet', [0, undefined, 0]),
  ];
  expect(around0(mask, sources)).toBe(mask);
  expect([...values]).toEqual(slicesOf(1, 0, 1));
});

describe('an unbounded companion to a PET intensity threshold', () => {
  const extent = (volume) => ({ volume, lower: -Infinity, upper: Infinity });
  const above = (volume) => ({ volume, lower: 4, upper: Infinity });

  it('uses the PET values when the matching CT has missing slices', () => {
    const values = new Uint8Array(4 * SIZE);
    const mask = setup(values, [2, 2, 4]);
    const pet = sourceOf('pet', [6, 2, undefined, 5]);
    const ct = sourceOf('ct', [undefined, undefined, 0, 0]);
    thresholdVolumeByRange(mask, [above(pet), extent(ct)], {
      ...target,
      overwrite: true,
    });
    expect([...values]).toEqual(slicesOf(1, 0, 0, 1));
  });

  it.each([0, 1])(
    'still clips to the CT grid with overlapType %i',
    (overlapType) => {
      const values = new Uint8Array(3 * SIZE);
      const mask = setup(values, [2, 2, 3]);
      const pet = sourceOf('pet', [6, 6, 6]);
      // Only the first two slices overlap the single CT slice.
      const ct = sourceOf('ct', [undefined], [0, 0, 0.4]);
      thresholdVolumeByRange(mask, [extent(ct), above(pet)], {
        ...target,
        overwrite: true,
        overlapType,
      });
      expect([...values]).toEqual(slicesOf(1, 1, 0));
    }
  );

  it('requires a sample for a one-sided range and for a lone source', () => {
    const values = new Uint8Array(2 * SIZE);
    const mask = setup(values, [2, 2, 2]);
    const pet = sourceOf('pet', [6, 6]);
    const ct = sourceOf('ct', [undefined, undefined]);
    for (const ranges of [
      [extent(ct)],
      [above(pet), { volume: ct, lower: 0, upper: Infinity }],
      [above(pet), { volume: ct, lower: -Infinity, upper: 0 }],
    ]) {
      expect(
        thresholdVolumeByRange(mask, ranges, { ...target, overwrite: true })
      ).toBe(false);
      expect([...values]).toEqual(slicesOf(0, 0));
    }
  });
});

it('empties a voxel without a sample when it replaces the whole mask', () => {
  const values = new Uint8Array(3 * SIZE).fill(1);
  const mask = setup(values, [2, 2, 3]);
  const source = sourceOf('ct', [0, undefined, 40]);
  expect(around0(mask, source, { overwrite: true })).toBe(mask);
  expect([...values]).toEqual(slicesOf(1, 0, 0));
});

describe('a voxel of the mask that lies in two slices of the source', () => {
  // Voxel k lies in the slices k - 1 and k. The first and the last one have a
  // part outside of the source.
  const marks = (samples, overlapType) => {
    const values = new Uint8Array(5 * SIZE);
    const mask = setup(values, [2, 2, 5]);
    around0(mask, sourceOf('pet', samples, [0, 0, 0.4]), { overlapType });
    close();
    return [...values];
  };

  it('needs one sample in range, whatever has arrived of the other slice', () => {
    expect(marks([0, undefined, 0, 40], 0)).toEqual(slicesOf(1, 1, 1, 1, 0));
    expect(marks([40, undefined, undefined, 0], 0)).toEqual(
      slicesOf(0, 0, 0, 1, 1)
    );
  });

  it('needs both slices when all samples have to be in range', () => {
    expect(marks([0, undefined, 0, 0], 1)).toEqual(slicesOf(1, 0, 0, 1, 1));
    expect(marks([0, 0, 0, 0], 1)).toEqual(slicesOf(1, 1, 1, 1, 1));
  });
});
