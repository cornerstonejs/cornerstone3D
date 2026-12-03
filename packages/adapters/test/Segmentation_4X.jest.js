import { describe, it, expect } from '@jest/globals';
import { getImageIdOfSourceImageBySourceImageSequence } from '../src/adapters/Cornerstone/Segmentation_4X';

/**
 * getImageIdOfSourceImageBySourceImageSequence with a SOPInstanceUID → imageId[]
 * map (index = frame number - 1), and with the older SOPInstanceUID → imageId
 * string map. sourceImageFrameMapping.jest.js covers the frame rewrite for the
 * schemes that encode the frame number.
 */

const SOP = '1.2.3.4.5';

const resolve = (mapValue, ReferencedFrameNumber) =>
  getImageIdOfSourceImageBySourceImageSequence(
    ReferencedFrameNumber === undefined
      ? { ReferencedSOPInstanceUID: SOP }
      : { ReferencedSOPInstanceUID: SOP, ReferencedFrameNumber },
    { [SOP]: mapValue }
  );

describe('getImageIdOfSourceImageBySourceImageSequence', () => {
  it('returns the imageId at ReferencedFrameNumber - 1 for a custom scheme', () => {
    const ids = ['custom:a', 'custom:b', 'custom:c'];
    expect(resolve(ids, 1)).toBe('custom:a');
    expect(resolve(ids, 3)).toBe('custom:c');
  });

  it('uses the first imageId that exists when the list has holes', () => {
    const ids = [];
    ids[1] = 'custom:b';
    expect(resolve(ids)).toBe('custom:b');
    expect(resolve(ids, 2)).toBe('custom:b');
    // Frame 1 is not in the stack: undefined lets the caller use the geometry match.
    expect(resolve(ids, 1)).toBeUndefined();
  });

  it('accepts a string-valued map', () => {
    expect(resolve('wadouri:https://x/a.dcm?frame=1', 3)).toBe(
      'wadouri:https://x/a.dcm?frame=3'
    );
    expect(resolve('custom:a')).toBe('custom:a');
  });

  it('returns undefined for an unknown SOPInstanceUID or an empty list', () => {
    expect(
      getImageIdOfSourceImageBySourceImageSequence(
        { ReferencedSOPInstanceUID: 'unknown', ReferencedFrameNumber: 1 },
        { [SOP]: ['custom:a'] }
      )
    ).toBeUndefined();
    expect(resolve([], 1)).toBeUndefined();
  });
});
