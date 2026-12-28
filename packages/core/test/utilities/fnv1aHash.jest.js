import { afterEach, describe, expect, it, jest } from '@jest/globals';
import resolveDisplaySetVolumeId from '../../src/RenderingEngine/helpers/resolveDisplaySetVolumeId';
import cache from '../../src/cache/cache';
import fnv1aHash from '../../src/utilities/fnv1aHash';

// The ids of volumes are made of these hashes. A stored id must stay valid, so
// the values may never change.

/** The definition of the hash, in whole numbers of any size. */
function hashByDefinition(text) {
  let hash = 0x811c9dc5n;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash ^ BigInt(text.charCodeAt(i))) * 0x01000193n) % 2n ** 32n;
  }
  return hash.toString(36);
}

const imageIdOf = (instance) =>
  `wadors:https://pacs.example.org/dicomweb/studies/1.2.840/series/1.2.840.1/instances/1.2.840.1.${instance}/frames/1`;

describe('fnv1aHash', () => {
  // From the test suite of the authors of the hash.
  it.each([
    ['', 0x811c9dc5],
    ['a', 0xe40c292c],
    ['b', 0xe70c2de5],
    ['foo', 0xa9f37ed7],
    ['foobar', 0xbf9cf968],
  ])('gives the published hash of "%s"', (text, hash) => {
    expect(fnv1aHash(text)).toBe(hash.toString(36));
  });

  it.each([
    ['a null character', '\0'],
    ['two code units', '\u{1f600}'],
    ['half of a pair', '\udfff\ud800'],
    ['the largest code unit', '\uffff'],
    ['a url', imageIdOf(1)],
    ['a long text', imageIdOf(1).repeat(200)],
  ])('follows the definition for %s', (_name, text) => {
    expect(fnv1aHash(text)).toBe(hashByDefinition(text));
  });

  it('follows the definition for random texts', () => {
    let state = 7;
    const random = () =>
      (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
    const texts = Array.from({ length: 500 }, () =>
      String.fromCharCode(
        ...Array.from({ length: random() % 60 }, () => random() >>> 16)
      )
    );

    expect(texts.map(fnv1aHash)).toEqual(texts.map(hashByDefinition));
  });
});

describe('the id of a volume', () => {
  const imageIds = [3, 1, 2].map(imageIdOf);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // The ids that 5.29.8 and 6.0.0-beta.35 give.
  it('is the one of earlier versions, for the images in any order', () => {
    expect(cache.generateVolumeId(imageIds)).toBe('volume-7ft4ic');
    expect(cache.generateVolumeId(imageIds.toReversed())).toBe('volume-7ft4ic');
    expect(cache.generateVolumeId(imageIds.toSorted())).toBe('volume-7ft4ic');
  });

  it('tells series apart that differ in one image, or in how often they have it', () => {
    expect(cache.generateVolumeId([...imageIds, imageIds[0]])).toBe(
      'volume-1fte461'
    );
    expect(cache.generateVolumeId([imageIds[0]])).toBe('volume-1lrjdlc');
  });

  it('is not made of the images when the application gives one', () => {
    const generate = jest.spyOn(cache, 'generateVolumeId');

    expect(resolveDisplaySetVolumeId({ volumeId: 'mine', imageIds })).toBe(
      'cornerstoneStreamingImageVolume:mine'
    );
    expect(resolveDisplaySetVolumeId({ imageIds }, 'pane:own')).toBe(
      'pane:own'
    );
    expect(generate).not.toHaveBeenCalled();
  });
});
