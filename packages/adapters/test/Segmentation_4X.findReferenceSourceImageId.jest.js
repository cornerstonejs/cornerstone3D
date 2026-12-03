import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { utilities } from '@cornerstonejs/core';
import { findReferenceSourceImageId } from '../src/adapters/Cornerstone/Segmentation_4X';

const segLogger = utilities.logger.adaptersLog.getLogger(
  'Cornerstone.Segmentation_4X'
);

const sopUIDImageIdIndexMap = {
  'sop.1': 'wadors:https://x/instances/sop.1',
  'sop.2': 'wadors:https://x/instances/sop.2',
  'sop.3': 'wadors:https://x/instances/sop.3',
};
const imageIds = Object.values(sopUIDImageIdIndexMap);

const ref = (sop) => ({ ReferencedSOPInstanceUID: sop });
const derivation = (...sources) => [{ SourceImageSequence: sources }];

const resolve = (multiframe, frameSegment = 0, metadataProvider = undefined) =>
  findReferenceSourceImageId(
    multiframe,
    frameSegment,
    imageIds,
    metadataProvider,
    1e-3,
    sopUIDImageIdIndexMap
  );

describe('findReferenceSourceImageId', () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = jest.spyOn(segLogger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe('per-frame functional groups', () => {
    it('uses DerivationImageSequence[0].SourceImageSequence[0]', () => {
      const multiframe = {
        PerFrameFunctionalGroupsSequence: [
          { DerivationImageSequence: derivation(ref('sop.2'), ref('sop.3')) },
        ],
      };

      expect(resolve(multiframe, 0)).toBe(sopUIDImageIdIndexMap['sop.2']);
    });

    it('takes precedence over shared and top-level sequences', () => {
      const multiframe = {
        PerFrameFunctionalGroupsSequence: [
          { DerivationImageSequence: derivation(ref('sop.1')) },
        ],
        SharedFunctionalGroupsSequence: {
          DerivationImageSequence: derivation(ref('sop.2')),
        },
        SourceImageSequence: [ref('sop.3')],
      };

      expect(resolve(multiframe, 0)).toBe(sopUIDImageIdIndexMap['sop.1']);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('shared functional groups', () => {
    it('maps a single shared source to every frame (dcmjs array form)', () => {
      const multiframe = {
        PerFrameFunctionalGroupsSequence: [{}, {}],
        SharedFunctionalGroupsSequence: [
          { DerivationImageSequence: derivation(ref('sop.2')) },
        ],
      };

      expect(resolve(multiframe, 0)).toBe(sopUIDImageIdIndexMap['sop.2']);
      expect(resolve(multiframe, 1)).toBe(sopUIDImageIdIndexMap['sop.2']);
    });

    it('maps several shared sources by position only when the count equals NumberOfFrames', () => {
      const shared = {
        DerivationImageSequence: derivation(
          ref('sop.1'),
          ref('sop.2'),
          ref('sop.3')
        ),
      };

      expect(
        resolve(
          { NumberOfFrames: 3, SharedFunctionalGroupsSequence: shared },
          2
        )
      ).toBe(sopUIDImageIdIndexMap['sop.3']);
      expect(
        resolve(
          { NumberOfFrames: 6, SharedFunctionalGroupsSequence: shared },
          2
        )
      ).toBeUndefined();
    });
  });

  describe('top-level SourceImageSequence', () => {
    it('is used when no per-frame group references a source', () => {
      const multiframe = {
        SourceImageSequence: [ref('sop.1'), ref('sop.2'), ref('sop.3')],
      };

      expect(resolve(multiframe, 2)).toBe(sopUIDImageIdIndexMap['sop.3']);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('using top-level SourceImageSequence')
      );
    });

    it('is not used when the per-frame DerivationImageSequence is empty', () => {
      const multiframe = {
        PerFrameFunctionalGroupsSequence: [{ DerivationImageSequence: [] }],
        SourceImageSequence: [ref('sop.1')],
      };

      expect(resolve(multiframe, 0)).toBeUndefined();
    });
  });

  it('prefers the geometry match over a shared multi-frame source with no frame number', () => {
    const multiframeSource = 'wadors:https://x/instances/mf';
    const frameIds = [1, 2, 3].map((n) => `${multiframeSource}/frames/${n}`);
    const metadataProvider = {
      get: (type, imageId) => {
        const frame = frameIds.indexOf(imageId) + 1;
        if (type === 'instance') {
          return {
            FrameOfReferenceUID: 'for.1',
            SeriesInstanceUID: 'series.1',
            ImagePositionPatient: [0, 0, 0],
            NumberOfFrames: 3,
          };
        }
        if (type === 'imagePlaneModule') {
          return { imagePositionPatient: [0, 0, frame] };
        }
        return undefined;
      },
    };
    const multiframe = {
      FrameOfReferenceUID: 'for.1',
      ReferencedSeriesSequence: { SeriesInstanceUID: 'series.1' },
      PerFrameFunctionalGroupsSequence: [
        { PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 2] }] },
      ],
      SharedFunctionalGroupsSequence: {
        DerivationImageSequence: derivation(ref('sop.mf')),
      },
    };

    expect(
      findReferenceSourceImageId(
        multiframe,
        0,
        frameIds,
        metadataProvider,
        1e-3,
        { 'sop.mf': frameIds[0] }
      )
    ).toBe(frameIds[1]);
  });
});
