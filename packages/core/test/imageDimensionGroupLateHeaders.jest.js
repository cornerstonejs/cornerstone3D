import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as metaData from '../src/metaData';
import {
  areDimensionGroupsKnown,
  getImageDimensionGroup,
  indexStackDimensionGroups,
} from '../src/utilities/getViewportDimensionGroup';

// The phases of a list of images whose headers arrive one after the other, as a
// loader that reads them from the files gives them.

const PHASES = 3;
const SLICES = 4;
const imageIdOf = (index) => `late:${index}`;
const phaseOf = (index) => Math.floor(index / SLICES) + 1;
const series = (count = PHASES * SLICES) =>
  Array.from({ length: count }, (_, index) => imageIdOf(index));

let headers;
const provider = jest.fn((type, imageId) => headers.get(imageId)?.[type]);

/** The complete header of an image, as from its file. */
function addHeader(index, { position = [0, 0, index % SLICES], phase } = {}) {
  headers.set(imageIdOf(index), {
    imagePlaneModule: position && { imagePositionPatient: position },
    instance: phase ? { TemporalPositionIdentifier: phase } : {},
  });
}

const groupsOf = (imageIds) =>
  imageIds.map((imageId) => getImageDimensionGroup(imageIds, imageId));

beforeEach(() => {
  headers = new Map();
  provider.mockClear();
  metaData.addProvider(provider, 10000);
});
afterEach(() => metaData.removeProvider(provider));

describe('the dimension groups of images whose headers come late', () => {
  it.each([
    ['in order', (count) => [...Array(count).keys()]],
    ['from the back', (count) => [...Array(count).keys()].reverse()],
    [
      'mixed',
      (count) =>
        [...Array(count).keys()].sort(
          (a, b) => ((a * 7) % count) - ((b * 7) % count)
        ),
    ],
  ])(
    'are asked for again until the last header is there (%s)',
    (_order, orderOf) => {
      const imageIds = series();

      for (const index of orderOf(imageIds.length)) {
        expect(groupsOf(imageIds)).toEqual(imageIds.map(() => undefined));
        expect(areDimensionGroupsKnown(imageIds)).toBe(false);
        addHeader(index, { phase: phaseOf(index) });
      }

      expect(areDimensionGroupsKnown(imageIds)).toBe(true);
      expect(groupsOf(imageIds)).toEqual(imageIds.map((_, i) => phaseOf(i)));
    }
  );

  it.each([2, 3])(
    'are asked for again when the positions of %i phases were there before the phases',
    (phases) => {
      const imageIds = series(phases * SLICES);
      imageIds.forEach((imageId, index) =>
        headers.set(imageId, {
          imagePlaneModule: { imagePositionPatient: [0, 0, index % SLICES] },
        })
      );
      expect(groupsOf(imageIds)).toEqual(imageIds.map(() => undefined));
      expect(areDimensionGroupsKnown(imageIds)).toBe(false);

      imageIds.forEach((_, index) => {
        expect(areDimensionGroupsKnown(imageIds)).toBe(false);
        addHeader(index, { phase: phaseOf(index) });
      });
      expect(groupsOf(imageIds)).toEqual(imageIds.map((_, i) => phaseOf(i)));
    }
  );

  it('come from a provider that names the phases and has no instance', () => {
    const imageIds = series();
    imageIds.forEach((imageId, index) =>
      headers.set(imageId, {
        imagePlaneModule: { imagePositionPatient: [0, 0, index % SLICES] },
        TemporalPositionIdentifier: phaseOf(index),
      })
    );

    expect(groupsOf(imageIds)).toEqual(imageIds.map((_, i) => phaseOf(i)));
    expect(areDimensionGroupsKnown(imageIds)).toBe(true);
  });

  it.each([
    ['a 3D series', (index) => ({ position: [0, 0, index] })],
    ['a cine at one position without phases', () => ({ position: [0, 0, 0] })],
    ['images without a position', () => ({ position: null })],
  ])(
    'are known not to exist for %s, once every header is there',
    (_name, headerOf) => {
      const imageIds = series(5);
      imageIds.slice(1).forEach((_, i) => addHeader(i + 1, headerOf(i + 1)));
      expect(areDimensionGroupsKnown(imageIds)).toBe(false);

      addHeader(0, headerOf(0));
      expect(areDimensionGroupsKnown(imageIds)).toBe(true);
      expect(groupsOf(imageIds)).toEqual(imageIds.map(() => undefined));

      provider.mockClear();
      groupsOf(imageIds);
      expect(provider).not.toHaveBeenCalled();
    }
  );

  it('reach every copy of the list that shares the index', () => {
    const [mounted, snapshot, registered] = [series(), series(), series()];
    indexStackDimensionGroups(mounted, snapshot, registered);
    expect(groupsOf(registered)).toEqual(registered.map(() => undefined));

    mounted.forEach((_, index) => addHeader(index, { phase: phaseOf(index) }));
    const expected = mounted.map((_, index) => phaseOf(index));

    expect(groupsOf(registered)).toEqual(expected);
    provider.mockClear();
    for (const list of [mounted, snapshot]) {
      expect(groupsOf(list)).toEqual(expected);
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it('cost one look at the first missing header per question, and not one per image', () => {
    const imageIds = series(3000);
    imageIds
      .slice(0, 1500)
      .forEach((_, index) => addHeader(index, { position: [0, 0, index] }));
    getImageDimensionGroup(imageIds, imageIds[0]);

    provider.mockClear();
    for (let i = 0; i < 100; i++) {
      getImageDimensionGroup(imageIds, imageIds[0]);
    }
    expect(provider.mock.calls.length).toBeLessThanOrEqual(200);
  });
});
