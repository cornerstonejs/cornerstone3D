import { DicomMetaDictionary } from '@dcmjs-org/core';
import { combineFrameInstance } from './combineFrameInstance';

const { naturalizeDataset } = DicomMetaDictionary;

// The API must do this: the modality fallbacks that dcmjs frameDataset does not
// compute (NM detector position, RTDOSE GridFrameOffsetVector).
describe('combineFrameInstance fallbacks', () => {
  it('gives the NM frame position and orientation from the detector', () => {
    const instance = {
      NumberOfFrames: 3,
      ImageType: ['ORIGINAL\\PRIMARY'],
      SpacingBetweenSlices: 2,
      DetectorInformationSequence: [
        {
          ImagePositionPatient: [1, 2, 3],
          ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        },
      ],
    };
    const frame = combineFrameInstance(3, instance);

    expect(frame.ImagePositionPatient).toEqual([1, 2, 7]);
    expect(frame.ImageOrientationPatient).toEqual([1, 0, 0, 0, 1, 0]);
    expect(frame.ImageType).toEqual(['ORIGINAL', 'PRIMARY']);
    expect(frame.frameNumber).toBe(3);
    expect(combineFrameInstance(3, instance)).toBe(frame);
    expect(Object.keys(instance)).not.toContain('ImagePositionPatient');
  });

  // The frames run on over the time slots, and the slices start again in each.
  it.each([
    ['every slot has all slices', [1, 2, 3, 1, 2, 3], [0, 2, 4, 0, 2, 4]],
    ['a slot misses a slice', [1, 2, 3, 1, 3, 2], [0, 2, 4, 0, 4, 2]],
    ['the slices count from 0', [0, 1, 2, 0, 1, 2], [0, 2, 4, 0, 2, 4]],
  ])(
    'gives the frames of a gated NM one slice position when %s',
    (_name, slices, expected) => {
      const gated = {
        NumberOfFrames: 6,
        SpacingBetweenSlices: 2,
        TimeSlotVector: [1, 1, 1, 2, 2, 2],
        SliceVector: slices,
        DetectorInformationSequence: [
          {
            ImagePositionPatient: [1, 2, 3],
            ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
          },
        ],
      };
      const depths = (instance) =>
        [1, 2, 3, 4, 5, 6].map(
          (frame) =>
            combineFrameInstance(frame, instance).ImagePositionPatient[2] - 3
        );

      expect(depths(gated)).toEqual(expected);
      // Without a slice for every frame, the frames count as they did.
      expect(depths({ ...gated, SliceVector: [1, 2] })).toEqual([
        0, 2, 4, 6, 8, 10,
      ]);
    }
  );

  it('gives the RTDOSE frame position from GridFrameOffsetVector', () => {
    const instance = {
      NumberOfFrames: 3,
      ImagePositionPatient: [10, 20, 30],
      ImageOrientationPatient: [0, 1, 0, 0, 0, -1],
      GridFrameOffsetVector: [0, 5, 10],
    };

    expect(combineFrameInstance(3, instance).ImagePositionPatient).toEqual([
      0, 20, 30,
    ]);
  });

  // PS3.3 C.8.8.3.2: the offsets can be the absolute z values (axial only).
  it('gives the RTDOSE frame position from absolute GridFrameOffsetVector values', () => {
    const instance = {
      NumberOfFrames: 3,
      ImagePositionPatient: [0, 0, -100],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      GridFrameOffsetVector: [-100, -97.5, -95],
    };

    expect(combineFrameInstance(1, instance).ImagePositionPatient).toEqual([
      0, 0, -100,
    ]);
    expect(combineFrameInstance(2, instance).ImagePositionPatient).toEqual([
      0, 0, -97.5,
    ]);
  });

  // OHIF/Viewers#6309: a second call must not move the cached frame again.
  it('returns the same RTDOSE frame position when a frame is combined again', () => {
    const instance = {
      Modality: 'RTDOSE',
      NumberOfFrames: 3,
      ImagePositionPatient: [84.9602, 99.4275, -1461.54],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      GridFrameOffsetVector: [0, 4, 8],
    };

    combineFrameInstance(2, instance);
    combineFrameInstance(3, instance);
    const position = combineFrameInstance(2, instance).ImagePositionPatient;

    expect(position[2]).toBeCloseTo(-1457.54);
    expect(instance.ImagePositionPatient).toEqual([84.9602, 99.4275, -1461.54]);
  });

  // The user experience must have this: the frames of a US or XA cine with no
  // position stay distinct (OHIF/Viewers#5811, RTSTRUCT contours per frame).
  it('gives [0, 0, frameNumber] to a plain multi-frame frame with no position', () => {
    const instance = naturalizeDataset({
      '00280008': { vr: 'IS', Value: [3] },
      '00080060': { vr: 'CS', Value: ['US'] },
    });

    expect(combineFrameInstance(2, instance).ImagePositionPatient).toEqual([
      0, 0, 2,
    ]);
  });

  // The API must do this: a frame request that is not valid does not throw
  // inside the metadata provider chain.
  it('gives the instance for one frame, and for a frame above NumberOfFrames', () => {
    const single = naturalizeDataset({ '00280008': { vr: 'IS', Value: [1] } });
    const multi = naturalizeDataset({ '00280008': { vr: 'IS', Value: [3] } });

    expect(combineFrameInstance(1, single)).toBe(single);
    expect(combineFrameInstance(4, multi)).toBe(multi);
    expect(combineFrameInstance('2,3', multi).ImagePositionPatient).toEqual([
      0, 0, 2,
    ]);
    // A 0 frame number, as a number or as a string, is frame 1.
    for (const frame of [0, '0']) {
      expect(combineFrameInstance(frame, multi).ImagePositionPatient).toEqual([
        0, 0, 1,
      ]);
    }
  });
});

// The API must do this: a private sequence directly in a functional group item
// is merged, and the private tag aliases of the root stay on the view.
describe('combineFrameInstance private macros', () => {
  const frameGroup = (value) => ({
    vr: 'SQ',
    Value: [
      {
        '20050010': { vr: 'LO', Value: ['Philips MR Imaging DD 005'] },
        '2005100D': { vr: 'DS', Value: [value] },
      },
    ],
  });

  it('keeps the private tag aliases of the root and of the private frame macros', () => {
    const instance = naturalizeDataset({
      '00280008': { vr: 'IS', Value: [2] },
      '70530010': { vr: 'LO', Value: ['Philips PET Private Group'] },
      '70531009': { vr: 'DS', Value: [1.88] },
      '52009229': { vr: 'SQ', Value: [{}] },
      '52009230': {
        vr: 'SQ',
        Value: [{ '00211001': frameGroup(1) }, { '00211001': frameGroup(2) }],
      },
    });

    const frame1 = combineFrameInstance(1, instance);
    const frame2 = combineFrameInstance(2, instance);

    expect(frame1['70531009']).toEqual([1.88]);
    expect(frame2['70531009']).toEqual([1.88]);
    expect(frame1['2005100D']).toEqual([1]);
    expect(frame2['2005100D']).toEqual([2]);
  });
});
