import { beforeEach, describe, expect, it } from '@jest/globals';
import { displaySetRegistry } from '../src/displayset';
import { MetadataModules } from '../src/enums';
import { addTyped, get, removeAllProviders } from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import {
  addDicomWebInstance,
  clearCacheData,
  clearTypedCacheData,
  getCacheData,
} from '../src/utilities';

// An application that closes a file clears its NATURALIZED metadata, which hold
// the pixels of a Part 10 file. Nothing of the file may stay, and nothing of
// another file may go.

const { NATURALIZED, INSTANCE, IMAGE_PLANE, GENERAL_IMAGE, URI_MODULE } =
  MetadataModules;
const DERIVED = [INSTANCE, IMAGE_PLANE, GENERAL_IMAGE, URI_MODULE];

const attributes = (spacing, frames) => ({
  '00280004': { vr: 'CS', Value: ['MONOCHROME2'] },
  '00280008': { vr: 'IS', Value: [frames] },
  '00280010': { vr: 'US', Value: [4] },
  '00280011': { vr: 'US', Value: [4] },
  '00280030': { vr: 'DS', Value: [spacing, spacing] },
});
const add = (imageId, spacing = 1, frames = 1) =>
  addDicomWebInstance(imageId, attributes(spacing, frames));
const read = (imageId) => DERIVED.forEach((type) => get(type, imageId));
const spacingOf = (imageId) => get(IMAGE_PLANE, imageId)?.rowPixelSpacing;
const kept = (imageIds) =>
  imageIds.flatMap((imageId) =>
    [NATURALIZED, ...DERIVED].filter(
      (type) => getCacheData(type, imageId) !== undefined
    )
  );

beforeEach(() => {
  removeAllProviders();
  clearCacheData();
  registerDefaultProviders();
});

describe.each([
  ['?frame=', 'dicomfile:1', (n) => `dicomfile:1?frame=${n}`],
  ['&frame=', 'dicomfile:1', (n) => `dicomfile:1&frame=${n}`],
  [
    '/frames/',
    'wadors:https://pacs.invalid/instances/1',
    (n) => `wadors:https://pacs.invalid/instances/1/frames/${n}`,
  ],
])('a file with frames named by %s', (_form, file, frame) => {
  const frames = [1, 2, 3].map(frame);

  it.each([
    ['the file', file],
    ['one of its frames', frames[1]],
  ])('goes as a whole when %s is cleared', (_name, cleared) => {
    add(file, 1, 3);
    frames.forEach(read);
    expect(kept(frames)).toContain(INSTANCE);

    clearTypedCacheData(NATURALIZED, cleared);

    expect(kept([file, ...frames])).toEqual([]);
  });

  it('goes as a whole after its display set was removed', () => {
    add(file, 1, 3);
    frames.forEach(read);
    displaySetRegistry.add('closed', { imageIds: frames });
    displaySetRegistry.remove('closed');
    clearTypedCacheData(MetadataModules.DISPLAY_SET);

    clearTypedCacheData(NATURALIZED, file);

    expect(kept([file, ...frames])).toEqual([]);
  });
});

it('leaves the other files', () => {
  const others = ['dicomfile:10', 'dicomfile:10?frame=2', 'dicomfile:2'];
  add('dicomfile:1', 1, 2);
  add('dicomfile:10', 3, 2);
  add('dicomfile:2', 5);
  ['dicomfile:1?frame=1', ...others].forEach(read);
  const before = others.map((imageId) => getCacheData(INSTANCE, imageId));

  clearTypedCacheData(NATURALIZED, 'dicomfile:1?frame=1');

  others.forEach((imageId, i) =>
    expect(getCacheData(INSTANCE, imageId)).toBe(before[i])
  );
  expect(others.map(spacingOf)).toEqual([3, 3, 5]);
});

it('gives the new values of an id after the whole cache was cleared once', () => {
  clearCacheData();
  add('wadouri:https://pacs.invalid/a', 2);
  expect(spacingOf('wadouri:https://pacs.invalid/a')).toBe(2);

  clearTypedCacheData(NATURALIZED, 'wadouri:https://pacs.invalid/a');
  add('wadouri:https://pacs.invalid/a', 0.5);

  expect(spacingOf('wadouri:https://pacs.invalid/a')).toBe(0.5);
});

describe('a file that is still on its way', () => {
  const FILE = 'dicomfile:1';

  /** Adds a file whose bytes come when `arrive` is called. */
  function request(rows) {
    let arrive;
    const arrived = new Promise((resolve) => (arrive = resolve));
    const added = addTyped(NATURALIZED, FILE, {
      part10Buffer: () => arrived,
    });

    return { added, arrive: () => arrive(part10(rows)) };
  }

  /** The shortest Part 10 file: its meta information and its rows. */
  function part10(rows) {
    const text = (value) => [...value].map((char) => char.charCodeAt(0));
    const syntax = text('1.2.840.10008.1.2.1\0');

    return new Uint8Array([
      ...new Array(128).fill(0),
      ...text('DICM'),
      ...[2, 0, 0, 0, ...text('UL'), 4, 0, 8 + syntax.length, 0, 0, 0],
      ...[2, 0, 16, 0, ...text('UI'), syntax.length, 0, ...syntax],
      ...[40, 0, 16, 0, ...text('US'), 2, 0, rows, 0],
    ]);
  }

  it.each([
    ['the file', () => clearTypedCacheData(NATURALIZED, FILE)],
    ['a frame', () => clearTypedCacheData(NATURALIZED, `${FILE}?frame=1`)],
    ['the whole cache', () => clearCacheData()],
  ])('is not stored after %s was cleared', async (_name, clear) => {
    const { added, arrive } = request(7);
    clear();
    arrive();

    expect((await added).Rows).toBe(7);
    expect(getCacheData(NATURALIZED, FILE)).toBeUndefined();
  });

  it.each([
    ['before', (earlier, later) => [earlier, later]],
    ['after', (earlier, later) => [later, earlier]],
  ])(
    'does not get in the way of a new request that ends %s it',
    async (_name, order) => {
      const earlier = request(7);
      clearTypedCacheData(NATURALIZED, FILE);
      const later = request(9);

      for (const { added, arrive } of order(earlier, later)) {
        arrive();
        await added;
      }

      expect(getCacheData(NATURALIZED, FILE).Rows).toBe(9);
    }
  );
});
