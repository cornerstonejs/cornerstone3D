import { MetadataModules } from '../enums';
import {
  clearCacheData,
  clearTypedCacheData,
  getCacheData,
  setCacheData,
} from '../utilities/metadataProvider/cacheData';
import { displaySetRegistry } from './displaySetRegistry';
import type { IDisplaySet } from './IDisplaySet';
import { registerDisplaySetMetadata } from './registerDisplaySetMetadata';

const DISPLAY_SET = MetadataModules.DISPLAY_SET;

/** What the registry holds under the id, as an object to compare. */
function registered(displaySetId: string) {
  return displaySetRegistry.get(displaySetId) as object | undefined;
}

function createDisplaySet(
  displaySetId: string,
  underlyingImageIds: string[] = []
): IDisplaySet {
  return {
    displaySetId,
    isDisplayable: true,
    instances: [],
    imageIds: [`${displaySetId}:frame`],
    underlyingImageIds,
  };
}

describe('displaySetRegistry', () => {
  afterEach(() => {
    displaySetRegistry.clear();
    clearCacheData();
  });

  it('can clear loader data without dropping names, aliases or reverse lookups', () => {
    const entry = createDisplaySet('ct', ['ct-img']);
    registerDisplaySetMetadata(['ct-img'], entry);
    setCacheData(MetadataModules.IMAGE_PLANE, 'ct-img', { rows: 100 });
    clearCacheData({ preserveDisplaySets: true });
    expect(registered('ct')).toBe(entry);
    expect(getCacheData(DISPLAY_SET, 'ct-img')).toBe(entry);
    expect(displaySetRegistry.findIds('ct-img')).toContain('ct');
    expect(getCacheData(MetadataModules.IMAGE_PLANE, 'ct-img')).toBeUndefined();
    clearCacheData();
    expect(registered('ct')).toBeUndefined();
  });

  it('indexes the same frame under different loaders and forgets replaced sources', () => {
    const uri = 'https://example.test/frames/1';
    const alternate = 'dicomweb:' + uri;
    displaySetRegistry.add('a', { imageIds: ['wadors:' + uri] });
    displaySetRegistry.add('b', { imageId: alternate });
    expect(displaySetRegistry.findIds(uri)).toEqual(['a', 'b']);
    expect(displaySetRegistry.findIds(alternate)).toEqual(['a', 'b']);
    expect(displaySetRegistry.findIds(uri + '0')).toEqual([]);
    displaySetRegistry.add('a', { imageIds: ['new'] });
    expect(displaySetRegistry.findIds('wadors:' + uri)).toEqual(['b']);
    displaySetRegistry.remove('b');
    expect(displaySetRegistry.findIds(alternate)).toEqual([]);
    clearCacheData();
    expect(displaySetRegistry.findIds('new')).toEqual([]);
  });

  it('indexes frames filled in at mount and refreshes a replaced or growing list', () => {
    const displaySet = {
      imageIds: [] as string[],
      volumeId: undefined as string | undefined,
    };
    displaySetRegistry.add('late', displaySet);
    displaySet.imageIds = ['frame-1', 'frame-2'];
    expect(displaySetRegistry.get('late')).toBe(displaySet);
    expect(displaySetRegistry.findIds('frame-2')).toEqual(['late']);
    displaySet.imageIds.push('frame-3');
    displaySetRegistry.get('late');
    expect(displaySetRegistry.findIds('frame-3')).toEqual(['late']);
    displaySet.imageIds = ['a', 'b', 'c'];
    displaySet.volumeId = 'volume';
    displaySetRegistry.get('late');
    expect(displaySetRegistry.findIds('frame-1')).toEqual([]);
    expect(displaySetRegistry.findIds('a')).toEqual(['late']);
    expect(displaySetRegistry.findIds('volume')).toEqual(['late']);
    displaySet.volumeId = 'new-volume';
    displaySetRegistry.get('late');
    expect(displaySetRegistry.findIds('volume')).toEqual([]);
    expect(displaySetRegistry.findIds('new-volume')).toEqual(['late']);
  });

  for (const [what, clear] of Object.entries({
    cache: () => clearCacheData(),
    registrations: () => clearTypedCacheData(DISPLAY_SET),
    descriptor: () => clearTypedCacheData(DISPLAY_SET, 'late'),
  })) {
    it(`does not adopt an unrelated entry after clearing the ${what}`, () => {
      displaySetRegistry.add('late', { imageIds: ['frame-1'] });
      clear();
      setCacheData(DISPLAY_SET, 'late', { imageIds: ['other'] });
      expect(displaySetRegistry.get('late')).toBeUndefined();
      expect(displaySetRegistry.findIds('frame-1')).toEqual([]);
    });
  }

  describe('a write', () => {
    it('keeps the object itself in MetadataModules.DISPLAY_SET', () => {
      const descriptor = { imageIds: ['image:1'] };

      displaySetRegistry.add('ds', descriptor);

      expect(displaySetRegistry.get('ds')).toBe(descriptor);
      expect(getCacheData(DISPLAY_SET, 'ds')).toBe(descriptor);
    });

    it('replaces what an earlier add under the same id wrote', () => {
      const first = { imageIds: ['image:1'] };
      const second = { imageIds: ['image:2'] };

      displaySetRegistry.add('ds', first);
      displaySetRegistry.add('ds', second);

      expect(registered('ds')).toBe(second);
      expect(getCacheData(DISPLAY_SET, 'ds')).toBe(second);
    });

    it('does not copy or change an application display set, and shows the changes the application makes to it', () => {
      const ohifDisplaySet = {
        displaySetInstanceUID: 'uid-1',
        imageIds: ['image:1'],
      };

      displaySetRegistry.add('uid-1', ohifDisplaySet);
      ohifDisplaySet.imageIds = ['image:1', 'image:2'];

      expect(Object.keys(ohifDisplaySet)).toEqual([
        'displaySetInstanceUID',
        'imageIds',
      ]);
      expect(displaySetRegistry.get('uid-1').imageIds).toEqual([
        'image:1',
        'image:2',
      ]);
    });

    it('throws when the descriptor has a displaySetId that is not the id, and stores nothing', () => {
      expect(() =>
        displaySetRegistry.add('ds-a', { displaySetId: 'ds-b', imageIds: [] })
      ).toThrow(
        'displaySetRegistry.add: the descriptor has the displaySetId "ds-b", ' +
          'which is not the id "ds-a" that it is added under'
      );
      expect(displaySetRegistry.has('ds-a')).toBe(false);
      expect(getCacheData(DISPLAY_SET, 'ds-a')).toBeUndefined();
    });

    it('takes a descriptor whose displaySetId is the id', () => {
      const descriptor = { displaySetId: 'ds-a', imageIds: ['image:1'] };

      displaySetRegistry.add('ds-a', descriptor);

      expect(displaySetRegistry.get('ds-a')).toBe(descriptor);
    });

    it('refuses an empty id', () => {
      expect(() => displaySetRegistry.add('', { imageIds: [] })).toThrow(
        'A display set is registered under a non-empty id'
      );
    });

    it('is not made by a value that was written to the module without the registry', () => {
      setCacheData(DISPLAY_SET, 'uid-2', {
        displaySetInstanceUID: 'uid-2',
        imageIds: ['image:1'],
      });

      expect(displaySetRegistry.has('uid-2')).toBe(false);
      expect(displaySetRegistry.get('uid-2')).toBeUndefined();
    });
  });

  describe('display set ids and image id aliases', () => {
    it('does not answer get or has for an image id that registerDisplaySetMetadata stored the display set under', () => {
      const displaySet = createDisplaySet('ds', ['instance:1']);

      registerDisplaySetMetadata(['series:1'], displaySet);

      expect(registered('ds')).toBe(displaySet);
      expect(getCacheData(DISPLAY_SET, 'series:1')).toBe(displaySet);
      expect(getCacheData(DISPLAY_SET, 'instance:1')).toBe(displaySet);
      expect(displaySetRegistry.get('series:1')).toBeUndefined();
      expect(displaySetRegistry.has('series:1')).toBe(false);
      expect(displaySetRegistry.has('instance:1')).toBe(false);
    });

    it('stores the frame image ids too with includeImageIds', () => {
      const displaySet = createDisplaySet('ds');

      registerDisplaySetMetadata([], displaySet, { includeImageIds: true });

      expect(getCacheData(DISPLAY_SET, 'ds:frame')).toBe(displaySet);
      expect(displaySetRegistry.has('ds:frame')).toBe(false);
    });

    it('does not let an alias overwrite a display set id', () => {
      const descriptor = { imageId: 'ecg:1' };
      const displaySet = createDisplaySet('ds');

      displaySetRegistry.add('ecg:1', descriptor);
      registerDisplaySetMetadata(['ecg:1'], displaySet);

      expect(displaySetRegistry.get('ecg:1')).toBe(descriptor);

      displaySetRegistry.remove('ds');

      expect(displaySetRegistry.get('ecg:1')).toBe(descriptor);
    });

    it('lets a display set id overwrite an alias', () => {
      const displaySet = createDisplaySet('ds');
      const descriptor = { imageId: 'series:1' };

      registerDisplaySetMetadata(['series:1'], displaySet);
      displaySetRegistry.add('series:1', descriptor);

      expect(displaySetRegistry.get('series:1')).toBe(descriptor);

      displaySetRegistry.remove('ds');

      expect(displaySetRegistry.get('series:1')).toBe(descriptor);
    });
  });

  describe('removal', () => {
    it('removes the display set and the aliases that it wrote', () => {
      const displaySet = createDisplaySet('ds', ['instance:1']);

      registerDisplaySetMetadata(['series:1'], displaySet);
      displaySetRegistry.remove('ds');

      expect(displaySetRegistry.has('ds')).toBe(false);
      expect(getCacheData(DISPLAY_SET, 'ds')).toBeUndefined();
      expect(getCacheData(DISPLAY_SET, 'series:1')).toBeUndefined();
      expect(getCacheData(DISPLAY_SET, 'instance:1')).toBeUndefined();
    });

    it('removes nothing for an alias', () => {
      const displaySet = createDisplaySet('ds');

      registerDisplaySetMetadata(['series:1'], displaySet);
      displaySetRegistry.remove('series:1');

      expect(registered('ds')).toBe(displaySet);
      expect(getCacheData(DISPLAY_SET, 'series:1')).toBe(displaySet);
    });

    it('leaves an alias that another display set wrote since', () => {
      const first = createDisplaySet('ds-1');
      const second = createDisplaySet('ds-2');

      registerDisplaySetMetadata(['shared:1'], first);
      registerDisplaySetMetadata(['shared:1'], second);
      displaySetRegistry.remove('ds-1');

      expect(getCacheData(DISPLAY_SET, 'shared:1')).toBe(second);
    });

    it('clear() removes every display set and its aliases, and leaves what the registry did not write', () => {
      const written = { displaySetInstanceUID: 'uid-3' };

      setCacheData(DISPLAY_SET, 'uid-3', written);
      registerDisplaySetMetadata(['series:1'], createDisplaySet('ds-1'));
      displaySetRegistry.add('ds-2', { imageIds: ['image:2'] });
      displaySetRegistry.clear();

      expect(displaySetRegistry.has('ds-1')).toBe(false);
      expect(displaySetRegistry.has('ds-2')).toBe(false);
      expect(getCacheData(DISPLAY_SET, 'series:1')).toBeUndefined();
      expect(getCacheData(DISPLAY_SET, 'uid-3')).toBe(written);
    });

    it('forgets the display sets that clearCacheData() cleared', () => {
      displaySetRegistry.add('ds', { imageIds: ['image:1'] });
      clearCacheData();

      expect(displaySetRegistry.has('ds')).toBe(false);

      displaySetRegistry.clear();

      expect(getCacheData(DISPLAY_SET, 'ds')).toBeUndefined();
    });
  });

  describe('display sets that share image ids', () => {
    const at = (imageId: string) => getCacheData(DISPLAY_SET, imageId);
    const images = (count: number) =>
      Array.from({ length: count }, (_, i) => `image:${i}`);

    it('gives an image id back to the display set that stays, whichever leaves', () => {
      const whole = createDisplaySet('whole');
      const part = createDisplaySet('part');

      registerDisplaySetMetadata(images(6), whole);
      registerDisplaySetMetadata(images(3), part);
      expect(images(6).map(at)).toEqual([
        ...Array(3).fill(part),
        ...Array(3).fill(whole),
      ]);

      displaySetRegistry.remove('part');
      expect(images(6).map(at)).toEqual(Array(6).fill(whole));

      registerDisplaySetMetadata(images(3), part);
      displaySetRegistry.remove('whole');
      expect(images(6).map(at)).toEqual([
        ...Array(3).fill(part),
        ...Array(3).fill(undefined),
      ]);
    });

    it('goes back from the newest display set to the one before it, and to none after the last', () => {
      const sets = ['a', 'b', 'c', 'd'].map((id) => createDisplaySet(id));

      for (const displaySet of sets) {
        registerDisplaySetMetadata(['image:0'], displaySet);
      }

      expect(at('image:0')).toBe(sets[3]);
      displaySetRegistry.remove('d');
      expect(at('image:0')).toBe(sets[2]);
      displaySetRegistry.remove('b');
      expect(at('image:0')).toBe(sets[2]);
      displaySetRegistry.remove('c');
      expect(at('image:0')).toBe(sets[0]);
      displaySetRegistry.remove('a');
      expect(at('image:0')).toBeUndefined();
    });

    it('gives an image id back when a display set is registered again without it', () => {
      const whole = createDisplaySet('whole');
      const part = createDisplaySet('part');

      registerDisplaySetMetadata(images(3), whole);
      registerDisplaySetMetadata(images(3), part);
      registerDisplaySetMetadata(images(1), part);
      expect(images(3).map(at)).toEqual([part, whole, whole]);

      displaySetRegistry.add('part', { imageIds: ['image:0'] });
      expect(images(3).map(at)).toEqual([whole, whole, whole]);
    });

    it('gives an image id back that was a display set id', () => {
      const earlier = createDisplaySet('earlier');
      const later = createDisplaySet('later');
      const own = { imageId: 'image:0' };

      registerDisplaySetMetadata(['image:0'], earlier);
      displaySetRegistry.add('image:0', own);
      registerDisplaySetMetadata(['image:0'], later);
      expect(at('image:0')).toBe(own);

      displaySetRegistry.remove('later');
      expect(at('image:0')).toBe(own);

      displaySetRegistry.remove('image:0');
      expect(at('image:0')).toBe(earlier);
      expect(displaySetRegistry.has('image:0')).toBe(false);

      displaySetRegistry.remove('earlier');
      expect(at('image:0')).toBeUndefined();
    });

    it('gives no image id to a display set that was never stored under it', () => {
      displaySetRegistry.add('added', { imageIds: ['image:0'] });
      registerDisplaySetMetadata(['image:0'], createDisplaySet('ds'));
      displaySetRegistry.remove('ds');

      expect(at('image:0')).toBeUndefined();
      expect(displaySetRegistry.findIds('image:0')).toEqual(['added']);
    });

    it('clear() leaves no image id behind', () => {
      registerDisplaySetMetadata(images(3), createDisplaySet('a'));
      registerDisplaySetMetadata(images(3), createDisplaySet('b'));
      displaySetRegistry.add('image:0', { imageId: 'image:0' });
      displaySetRegistry.clear();

      expect(images(3).map(at)).toEqual(Array(3).fill(undefined));
    });
  });

  describe('registering again under the same id', () => {
    it('replaces the image ids of the earlier registration', () => {
      const first = createDisplaySet('ds');
      const second = createDisplaySet('ds');

      registerDisplaySetMetadata(['image:a', 'image:b'], first);
      registerDisplaySetMetadata(['image:b', 'image:c'], second);

      expect(registered('ds')).toBe(second);
      expect(getCacheData(DISPLAY_SET, 'image:a')).toBeUndefined();
      expect(getCacheData(DISPLAY_SET, 'image:b')).toBe(second);
      expect(getCacheData(DISPLAY_SET, 'image:c')).toBe(second);

      registerDisplaySetMetadata(['image:b'], second);

      expect(getCacheData(DISPLAY_SET, 'image:b')).toBe(second);
      expect(getCacheData(DISPLAY_SET, 'image:c')).toBeUndefined();

      displaySetRegistry.remove('ds');

      expect(getCacheData(DISPLAY_SET, 'image:b')).toBeUndefined();
    });

    it('keeps the aliases when add is given the same object, and drops them for a new object', () => {
      const displaySet = createDisplaySet('ds');

      registerDisplaySetMetadata(['image:a'], displaySet);
      displaySetRegistry.add('ds', displaySetRegistry.get('ds'));

      expect(getCacheData(DISPLAY_SET, 'image:a')).toBe(displaySet);

      displaySetRegistry.add('ds', { imageIds: ['image:z'] });

      expect(getCacheData(DISPLAY_SET, 'image:a')).toBeUndefined();
    });

    it('takes an image id array that the application reuses with other ids', () => {
      const imageIds = ['image:a'];
      const displaySet = createDisplaySet('ds');

      registerDisplaySetMetadata(imageIds, displaySet);
      imageIds.splice(0, 1, 'image:b');
      registerDisplaySetMetadata(imageIds, displaySet);

      expect(getCacheData(DISPLAY_SET, 'image:a')).toBeUndefined();
      expect(getCacheData(DISPLAY_SET, 'image:b')).toBe(displaySet);
    });
  });
});
