import { describe, it, expect } from '@jest/globals';
import { buildSopUIDImageIdIndexMap } from '../src/adapters/Cornerstone3D/Segmentation/labelmapImagesFromBuffer';
import { getImageIdOfSourceImageBySourceImageSequence } from '../src/adapters/Cornerstone/Segmentation_4X';
import { getReferencedFrameNumber } from '../src/adapters/Cornerstone3D/Segmentation/perFrameFunctionalGroups';

/**
 * Regression test for PR-2611: multiframe wadouri/dicomfile SEGs losing
 * `ReferencedFrameNumber`.
 *
 * A multiframe source series shares a single SOPInstanceUID across every frame.
 * `buildSopUIDImageIdIndexMap` must store an imageId from which
 * `getImageIdOfSourceImageBySourceImageSequence` can rebuild the per-frame id
 * for any `ReferencedFrameNumber` — i.e. every SEG frame must map back to the
 * matching source frame, not collapse onto frame 1.
 */

const SOP = '1.2.826.0.1.multiframe';

// A metadataProvider stub that returns the given SOPInstanceUID for every
// imageId in the multiframe source stack.
const makeMetadataProvider = (imageIdToSop) => ({
  get: (type, imageId) => {
    if (type === 'generalImageModule') {
      return { sopInstanceUID: imageIdToSop[imageId] };
    }
    return undefined;
  },
});

const resolveFrame = (referencedImageIds, frameNumber) => {
  const imageIdToSop = Object.fromEntries(
    referencedImageIds.map((id) => [id, SOP])
  );
  const map = buildSopUIDImageIdIndexMap(
    referencedImageIds,
    makeMetadataProvider(imageIdToSop)
  );
  return getImageIdOfSourceImageBySourceImageSequence(
    { ReferencedSOPInstanceUID: SOP, ReferencedFrameNumber: frameNumber },
    map
  );
};

describe('buildSopUIDImageIdIndexMap + source-image frame mapping', () => {
  it('maps every frame of a multiframe wadouri source (not just frame 1)', () => {
    const referencedImageIds = [
      'wadouri:https://x/seg.dcm?frame=1',
      'wadouri:https://x/seg.dcm?frame=2',
      'wadouri:https://x/seg.dcm?frame=3',
    ];

    expect(resolveFrame(referencedImageIds, 1)).toBe(referencedImageIds[0]);
    expect(resolveFrame(referencedImageIds, 2)).toBe(referencedImageIds[1]);
    expect(resolveFrame(referencedImageIds, 3)).toBe(referencedImageIds[2]);
  });

  it('maps every frame of a multiframe dicomfile source', () => {
    const referencedImageIds = [
      'dicomfile:42?frame=1',
      'dicomfile:42?frame=2',
      'dicomfile:42?frame=3',
    ];

    expect(resolveFrame(referencedImageIds, 1)).toBe(referencedImageIds[0]);
    expect(resolveFrame(referencedImageIds, 2)).toBe(referencedImageIds[1]);
    expect(resolveFrame(referencedImageIds, 3)).toBe(referencedImageIds[2]);
  });

  it('still maps every frame of a multiframe wadors source (control)', () => {
    const referencedImageIds = [
      'wadors:https://x/studies/1/series/2/instances/3/frames/1',
      'wadors:https://x/studies/1/series/2/instances/3/frames/2',
      'wadors:https://x/studies/1/series/2/instances/3/frames/3',
    ];

    expect(resolveFrame(referencedImageIds, 1)).toBe(referencedImageIds[0]);
    expect(resolveFrame(referencedImageIds, 2)).toBe(referencedImageIds[1]);
    expect(resolveFrame(referencedImageIds, 3)).toBe(referencedImageIds[2]);
  });

  it('adds no frame suffix for an empty ReferencedFrameNumber, and reads a list', () => {
    const base = 'wadors:https://x/studies/1/series/2/instances/3';
    const map = { [SOP]: base };
    const resolve = (ReferencedFrameNumber) =>
      getImageIdOfSourceImageBySourceImageSequence(
        { ReferencedSOPInstanceUID: SOP, ReferencedFrameNumber },
        map
      );

    expect(resolve([])).toBe(base);
    expect(resolve([2])).toBe(`${base}/frames/2`);
  });
});

describe('buildSopUIDImageIdIndexMap', () => {
  it('groups imageIds by SOPInstanceUID and skips one without a UID', () => {
    const imageIdToSop = {
      'custom:a1': '1.A',
      'custom:b1': '1.B',
      'custom:a2': '1.A',
      'custom:none': undefined,
    };
    const map = buildSopUIDImageIdIndexMap(
      Object.keys(imageIdToSop),
      makeMetadataProvider(imageIdToSop)
    );

    expect(map).toEqual({
      '1.A': ['custom:a1', 'custom:a2'],
      '1.B': ['custom:b1'],
    });
  });

  it('round-trips a custom-scheme multiframe stack that is not in frame order', () => {
    // The data source gives the frame number only in the frame module.
    const frames = { 'custom:f3': 3, 'custom:f2': 2, 'custom:f1': 1 };
    const metadataProvider = {
      get: (type, imageId) => {
        if (type === 'generalImageModule') {
          return { sopInstanceUID: SOP };
        }
        if (type === 'frameModule') {
          return { frameNumber: frames[imageId], numberOfFrames: 3 };
        }
        return undefined;
      },
    };
    const stack = Object.keys(frames);
    const map = buildSopUIDImageIdIndexMap(stack, metadataProvider);

    stack.forEach((imageId) => {
      // Export writes this ReferencedFrameNumber; reload must find the same imageId.
      const ReferencedFrameNumber = getReferencedFrameNumber(
        imageId,
        metadataProvider
      );
      expect(ReferencedFrameNumber).toBe(frames[imageId]);
      expect(
        getImageIdOfSourceImageBySourceImageSequence(
          { ReferencedSOPInstanceUID: SOP, ReferencedFrameNumber },
          map
        )
      ).toBe(imageId);
    });
  });
});
