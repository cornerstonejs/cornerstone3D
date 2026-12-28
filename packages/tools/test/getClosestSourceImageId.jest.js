import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import { utilities } from '../src';
import {
  getClosestSourceImageId,
  getClosestImageIdForStackViewport,
} from '../src/utilities/annotationHydration';

/**
 * Images at 0, 1, 3 and 4 mm along z: the image at 2 mm is missing, so they
 * do not form a regular volume.
 */
const POSITIONS = { 'gap:0': 0, 'gap:1': 1, 'gap:3': 3, 'gap:4': 4 };
const NORMAL = [0, 0, 1];

function imagePlaneProvider(type, imageId) {
  if (type === 'imagePlaneModule' && imageId in POSITIONS) {
    return {
      imagePositionPatient: [10, 20, POSITIONS[imageId]],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    };
  }
}

const viewport = { getImageIds: () => Object.keys(POSITIONS) };

/** The image closest to a point at a height, for each name. */
function closestAt(lookup, z, normal = NORMAL) {
  return lookup(viewport, [0, 0, z], normal);
}

/**
 * `utilities.getClosestSourceImageId` is the 6.0 name of the 5.x
 * `utilities.getClosestImageIdForStackViewport` of the tools, which 6.x keeps
 * as a deprecated alias of the same function.
 */
describe('getClosestSourceImageId and its 5.x name', () => {
  beforeAll(() => metaData.addProvider(imagePlaneProvider, 10000));
  afterAll(() => metaData.removeProvider(imagePlaneProvider));

  it('gives the image whose plane is closest to the point, from the position of each image', () => {
    expect(closestAt(getClosestSourceImageId, 0.2)).toBe('gap:0');
    expect(closestAt(getClosestSourceImageId, 1.4)).toBe('gap:1');
    expect(closestAt(getClosestSourceImageId, 2.6)).toBe('gap:3');
    expect(closestAt(getClosestSourceImageId, 3.2)).toBe('gap:3');
    expect(closestAt(getClosestSourceImageId, 9)).toBe('gap:4');
    expect(closestAt(getClosestSourceImageId, 3.2, [0, 0, -1])).toBe('gap:3');
  });

  it('gives undefined for a viewport without images', () => {
    expect(
      getClosestSourceImageId({ getImageIds: () => [] }, [0, 0, 0], NORMAL)
    ).toBeUndefined();
  });

  it('is the same function under the 5.x name, in utilities and in its module', () => {
    expect(typeof utilities.getClosestSourceImageId).toBe('function');
    expect(utilities.getClosestSourceImageId).toBe(getClosestSourceImageId);
    expect(getClosestImageIdForStackViewport).toBe(getClosestSourceImageId);
    expect(utilities.getClosestImageIdForStackViewport).toBe(
      getClosestSourceImageId
    );
  });

  it('gives the same images to a caller of the 5.x name, alone and next to the new name', () => {
    expect(closestAt(getClosestImageIdForStackViewport, 2.6)).toBe('gap:3');
    [0.2, 1.4, 2.6, 3.2, 9].forEach((z) => {
      expect(closestAt(utilities.getClosestImageIdForStackViewport, z)).toBe(
        closestAt(utilities.getClosestSourceImageId, z)
      );
    });
  });
});
