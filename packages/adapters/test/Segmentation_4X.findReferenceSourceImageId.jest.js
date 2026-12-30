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

// The map shape that buildSopUIDImageIdIndexMap gives: a list for each instance.
const idOf = (sop) => 'wadors:https://x/instances/' + sop;
const imageIds = ['sop.1', 'sop.2', 'sop.3'].map(idOf);
const sopUIDImageIdIndexMap = Object.fromEntries(
  ['sop.1', 'sop.2', 'sop.3'].map((sop) => [sop, [idOf(sop)]])
);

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

      expect(resolve(multiframe, 0)).toBe(idOf('sop.2'));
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

      expect(resolve(multiframe, 0)).toBe(idOf('sop.1'));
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

      expect(resolve(multiframe, 0)).toBe(idOf('sop.2'));
      expect(resolve(multiframe, 1)).toBe(idOf('sop.2'));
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
      ).toBe(idOf('sop.3'));
      expect(
        resolve(
          { NumberOfFrames: 6, SharedFunctionalGroupsSequence: shared },
          2
        )
      ).toBeUndefined();
    });
  });

  describe('top-level SourceImageSequence', () => {
    it('maps one item for each frame by position, when no per-frame group references a source', () => {
      const multiframe = {
        NumberOfFrames: 3,
        SourceImageSequence: [ref('sop.1'), ref('sop.2'), ref('sop.3')],
      };

      expect(resolve(multiframe, 2)).toBe(idOf('sop.3'));
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('using top-level SourceImageSequence')
      );
    });

    it('applies one item to every frame, and no item when the count is not the frame count', () => {
      expect(
        resolve({ NumberOfFrames: 4, SourceImageSequence: [ref('sop.2')] }, 3)
      ).toBe(idOf('sop.2'));
      expect(
        resolve(
          {
            NumberOfFrames: 6,
            SourceImageSequence: [ref('sop.1'), ref('sop.2'), ref('sop.3')],
          },
          2
        )
      ).toBeUndefined();
    });

    it('is not used when the per-frame DerivationImageSequence is empty', () => {
      const multiframe = {
        PerFrameFunctionalGroupsSequence: [{ DerivationImageSequence: [] }],
        SourceImageSequence: [ref('sop.1')],
      };

      expect(resolve(multiframe, 0)).toBeUndefined();
    });
  });

  it('prefers an explicit shared frame when two frames share a plane', () => {
    const frameIds = [1, 2].map((n) => `${idOf('sop.mf')}/frames/${n}`);
    const position = [0, 0, 2];
    const multiframe = {
      FrameOfReferenceUID: 'for.1',
      ReferencedSeriesSequence: { SeriesInstanceUID: 'series.1' },
      PerFrameFunctionalGroupsSequence: [{}],
      SharedFunctionalGroupsSequence: [
        {
          DerivationImageSequence: derivation({
            ...ref('sop.mf'),
            ReferencedFrameNumber: 2,
          }),
          PlanePositionSequence: { ImagePositionPatient: position },
        },
      ],
    };
    const metadataProvider = {
      get: (type) =>
        type === 'instance'
          ? {
              FrameOfReferenceUID: 'for.1',
              SeriesInstanceUID: 'series.1',
              NumberOfFrames: 2,
            }
          : { imagePositionPatient: position },
    };

    expect(
      findReferenceSourceImageId(
        multiframe,
        0,
        frameIds,
        metadataProvider,
        1e-3,
        { 'sop.mf': frameIds }
      )
    ).toBe(frameIds[1]);
  });

  it.each([
    [
      'a per-frame',
      (item) => ({
        PerFrameFunctionalGroupsSequence: [
          {
            DerivationImageSequence: derivation(item),
            PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 2] }],
          },
        ],
      }),
    ],
    [
      'a shared',
      (item) => ({
        PerFrameFunctionalGroupsSequence: [
          { PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 2] }] },
        ],
        SharedFunctionalGroupsSequence: {
          DerivationImageSequence: derivation(item),
        },
      }),
    ],
    [
      'a per-frame single-item',
      (item) => ({
        PerFrameFunctionalGroupsSequence: [
          {
            DerivationImageSequence: derivation(item),
            PlanePositionSequence: { ImagePositionPatient: ['0', '0', '2'] },
          },
        ],
      }),
    ],
    [
      'a shared single-item',
      (item) => ({
        PerFrameFunctionalGroupsSequence: [{}],
        SharedFunctionalGroupsSequence: [
          {
            DerivationImageSequence: derivation(item),
            PlanePositionSequence: { ImagePositionPatient: [0, 0, 2] },
          },
        ],
      }),
    ],
  ])(
    'prefers the geometry match over %s reference to a multi-frame source with no frame number',
    (_, groups) => {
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
        ...groups(ref('sop.mf')),
      };

      expect(
        findReferenceSourceImageId(
          multiframe,
          0,
          frameIds,
          metadataProvider,
          1e-3,
          { 'sop.mf': frameIds }
        )
      ).toBe(frameIds[1]);
    }
  );
});
