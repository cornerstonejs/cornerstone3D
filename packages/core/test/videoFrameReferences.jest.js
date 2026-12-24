import { describe, expect, it } from '@jest/globals';
import {
  asFrameRangeReference,
  getReferencedFrames,
  withoutFrames,
} from '../src/RenderingEngine/Viewports/Video/videoFrameReferences';

describe('The frames that a view reference of a video is for', () => {
  const paused = {
    isPlaying: false,
    playbackRange: [10, 20],
    displayedFrameNumber: 7,
  };
  const playing = { ...paused, isPlaying: true };

  it.each([
    ['the frame on display', {}, paused, [7, 6, undefined]],
    ['the playback range of a video that plays', {}, playing, [10, 9, 19]],
    ['a frame index', { sliceIndex: 3 }, playing, [4, 3, undefined]],
    ['a frame number', { frameNumber: 3 }, playing, [3, 2, undefined]],
    [
      'a range of frame indices',
      { sliceIndex: 3, rangeEndSliceIndex: 8 },
      paused,
      [4, 3, 8],
    ],
    [
      'a range from the frame on display',
      { rangeEndSliceIndex: 8 },
      paused,
      [7, 6, 8],
    ],
    [
      'the start of playback up to another end',
      { rangeEndSliceIndex: 12 },
      playing,
      [10, 9, 12],
    ],
  ])('are %s', (_name, specifier, video, expected) => {
    const { frameNumber, sliceIndex, rangeEndSliceIndex } = getReferencedFrames(
      specifier,
      video
    );

    expect([frameNumber, sliceIndex, rangeEndSliceIndex]).toEqual(expected);
  });
});

describe('A reference whose image names a range of frames', () => {
  it('is one to the first frame, up to the last one', () => {
    expect(
      asFrameRangeReference({
        FrameOfReferenceUID: '1',
        referencedImageId: 'wadors:/instances/1/frames/3-9',
      })
    ).toEqual({
      FrameOfReferenceUID: '1',
      referencedImageId: 'wadors:/instances/1/frames/3',
      multiSliceReference: {
        referencedImageId: 'wadors:/instances/1/frames/9',
      },
    });
  });

  it('gives an image URI too when that names the range', () => {
    expect(
      asFrameRangeReference({ referencedImageURI: '/a?frameNumber=3-9&b=1' })
    ).toEqual({
      referencedImageURI: '/a?frameNumber=3&b=1',
      multiSliceReference: {
        referencedImageId: '/a?frameNumber=9&b=1',
        referencedImageURI: '/a?frameNumber=9&b=1',
      },
    });
  });

  it.each([
    [undefined],
    [{}],
    [{ referencedImageId: '/instances/1/frames/3' }],
    [{ referencedImageId: '/instances/1' }],
    [{ referencedImageId: '/frames/3-9', multiSliceReference: {} }],
  ])('is the only one that changes, not %j', (viewRef) => {
    expect(asFrameRangeReference(viewRef)).toBe(viewRef);
  });
});

it('The image of a video without its frame is the same for each frame', () => {
  expect(withoutFrames('/instances/1/frames/3-9')).toBe('/instances/1');
  expect(withoutFrames('/instances/1')).toBe('/instances/1');
});
