import { Enums, metaData as coreMetaData } from '@cornerstonejs/core';
import {
  metaData as metadataProviders,
  registerDefaultProviders,
  utilities,
} from '@cornerstonejs/metadata';
import metaDataManager, {
  metadataByImageURI,
} from '../imageLoader/wadors/metaDataManager';
import metaDataProvider from '../imageLoader/wadors/metaData/metaDataProvider';

// Applications keep their headers in @cornerstonejs/metadata. The older store of
// the WADO-RS loader is asked first at each read. For an image that it does not
// have it also looks for the first frame of the object.

const { IMAGE_PLANE } = Enums.MetadataModules;
const uriOf = (instance: string, frame: number | string = 1) =>
  `https://pacs.invalid/instances/${instance}/frames/${frame}`;
const idOf = (instance: string, frame?: number | string) =>
  `wadors:${uriOf(instance, frame)}`;

/** The header of an image. Its pixel spacing tells the headers apart. */
const header = (spacing: number) =>
  ({
    '00280004': { vr: 'CS', Value: ['MONOCHROME2'] },
    '00280010': { vr: 'US', Value: [4] },
    '00280011': { vr: 'US', Value: [4] },
    '00280030': { vr: 'DS', Value: [spacing, spacing] },
    '00200032': { vr: 'DS', Value: [0, 0, 0] },
    '00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] },
  }) as never;

/** The header of an object with a frame at each of these positions. */
const multiframeHeader = (positions: number[]) =>
  ({
    ...(header(1) as object),
    '00280008': { vr: 'IS', Value: [positions.length] },
    '52009230': {
      vr: 'SQ',
      Value: positions.map((z) => ({
        '00209113': {
          vr: 'SQ',
          Value: [{ '00200032': { vr: 'DS', Value: [0, 0, z] } }],
        },
      })),
    },
  }) as never;

const planeOf = (imageId: string) => coreMetaData.get(IMAGE_PLANE, imageId);
const spacingOf = (imageId: string) => planeOf(imageId)?.rowPixelSpacing;
const depthOf = (imageId: string) => planeOf(imageId)?.imagePositionPatient[2];

beforeEach(() => {
  metadataProviders.removeAllProviders();
  utilities.clearCacheData();
  registerDefaultProviders();
  coreMetaData.addProvider(metaDataProvider);
  metaDataManager.purge();
});

afterEach(() => {
  metaDataManager.purge();
  metadataProviders.removeAllProviders();
  jest.restoreAllMocks();
});

it('takes the header of the older store while it has the image, through every change', () => {
  utilities.addDicomWebInstance(idOf('typed'), header(1));
  utilities.addDicomWebInstance(idOf('both'), header(1));
  const spacings = () =>
    ['typed', 'both', 'older', 'unknown'].map((name) => spacingOf(idOf(name)));
  expect(spacings()).toEqual([1, 1, undefined, undefined]);

  metaDataManager.add(idOf('both'), header(2));
  metaDataManager.add(idOf('older'), header(3));
  expect(spacings()).toEqual([1, 2, 3, undefined]);

  metaDataManager.remove(idOf('both'));
  expect(spacings()).toEqual([1, 1, 3, undefined]);

  metaDataManager.purge();
  expect(spacings()).toEqual([1, 1, undefined, undefined]);
});

it('gives each frame its own values, also those whose number starts with 1', () => {
  const depths = Array.from({ length: 12 }, (_, index) => 100 + index);
  metaDataManager.add(idOf('object'), multiframeHeader(depths));

  const read = depths.map((_, index) => depthOf(idOf('object', index + 1)));
  expect(read).toEqual(depths);
});

it('reads the frame number after the first "/frames/" of the id', () => {
  // An id with this text twice, and one without it, have an odd first frame. It
  // is the same as ever: seven letters and a 1 where the text is missing.
  metaDataManager.add(idOf('a/frames/1'), header(5));
  metaDataManager.add(idOf('a'), header(6));
  expect(spacingOf(idOf('a/frames/1'))).toBe(5);

  const lookedUp: string[] = [];
  Object.setPrototypeOf(
    metadataByImageURI,
    new Proxy(Array.prototype, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^https:|^abcdefg/.test(key)) {
          lookedUp.push(key);
        }
        return Reflect.get(target, key, receiver);
      },
    })
  );
  const lookupsOf = (imageId: string) => {
    lookedUp.length = 0;
    metaDataManager.get(imageId);
    return lookedUp.slice();
  };

  const first = (text: string) => `https://pacs.invalid/instances/${text}`;
  expect(lookupsOf(idOf('b'))).toEqual([uriOf('b'), uriOf('b')]);
  expect(lookupsOf(idOf('b', 12))).toEqual([uriOf('b', 12), uriOf('b')]);
  expect(lookupsOf(idOf('b', '1?x=1'))).toEqual([
    uriOf('b', '1?x=1'),
    uriOf('b'),
  ]);
  expect(lookupsOf(idOf('b/frames/2', 1))).toEqual([
    first('b/frames/2/frames/1'),
    first('b/frames/1'),
  ]);
  expect(lookupsOf('local:abcdefg1')).toEqual(['abcdefg1', 'abcdefg1']);
  expect(lookupsOf('local:abcdefgh')).toEqual(['abcdefgh', 'abcdefg1']);
});

it('cuts the id of an image only once for reads in a row', () => {
  const cut = jest.spyOn(String.prototype, 'substring');
  const cutsFor = (imageIds: string[]) => {
    cut.mockClear();
    imageIds.forEach((imageId) => metaDataManager.get(imageId));
    return cut.mock.calls.length;
  };
  const [a, b] = [idOf('a'), idOf('b')];

  expect(cutsFor([a, a, a, b, b, a])).toBe(3);
});

it('reads an image anew each time, also in a row', () => {
  const image = idOf('image');
  utilities.addDicomWebInstance(image, header(1));
  expect([spacingOf(image), spacingOf(image)]).toEqual([1, 1]);

  metaDataManager.add(image, header(2));
  expect([spacingOf(image), spacingOf(image)]).toEqual([2, 2]);

  metaDataManager.remove(image);
  expect(spacingOf(image)).toBe(1);

  metaDataManager.add(image, header(3));
  metaDataManager.purge();
  expect(spacingOf(image)).toBe(1);
});

it('refuses an id that is no text, before and after a read', () => {
  const refuse = () =>
    [83, undefined, null, {}].forEach((imageId) =>
      expect(() => metaDataManager.get(imageId as never)).toThrow(TypeError)
    );
  refuse();
  metaDataManager.add(idOf('image'), header(1));
  expect(metaDataManager.get(idOf('image'))).toBeDefined();
  refuse();
});

it('asks an object that stands for an id each time', () => {
  let uri = uriOf('a');
  const imageId = { indexOf: () => 0, substring: () => uri } as never;
  metaDataManager.add(idOf('a'), header(1));
  metaDataManager.add(idOf('b'), header(2));
  const spacing = () =>
    (metaDataManager.get(imageId) as never)['00280030']['Value'][0];
  expect(spacing()).toBe(1);

  uri = uriOf('b');
  expect(spacing()).toBe(2);
});

it('does not build the id of a first frame again that it was asked for', () => {
  const cut = jest.spyOn(String.prototype, 'slice');
  const partsBuiltFor = (imageId: string) => {
    cut.mockClear();
    metaDataManager.get(imageId);
    return cut.mock.calls.filter(([start]) => start === 0).length;
  };

  expect(partsBuiltFor(idOf('unknown'))).toBe(0);
  expect(partsBuiltFor(idOf('unknown', 2))).toBe(1);
});
