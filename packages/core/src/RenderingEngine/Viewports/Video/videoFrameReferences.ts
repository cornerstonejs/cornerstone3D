import type { ViewReference, ViewReferenceSpecifier } from '../../../types';
import FrameRange from '../../../utilities/FrameRange';

/**
 * The frames that a view reference of a video is for: those that the specifier
 * names, else the playback range while the video plays, else the frame on
 * display.
 *
 * @param video.playbackRange - The first and the last frame number that
 * playback stays in.
 * @returns The frame by its 1-based number and its 0-based index, and the index
 * of the last frame of a range.
 */
export function getReferencedFrames(
  specifier: ViewReferenceSpecifier,
  video: {
    isPlaying: boolean;
    playbackRange: [number, number];
    displayedFrameNumber: number;
  }
): { frameNumber: number; sliceIndex: number; rangeEndSliceIndex?: number } {
  const isPlayingRange =
    specifier.sliceIndex === undefined &&
    specifier.frameNumber === undefined &&
    video.isPlaying;
  const frameNumber = isPlayingRange
    ? video.playbackRange[0]
    : (specifier.frameNumber ??
      (typeof specifier.sliceIndex === 'number'
        ? specifier.sliceIndex + 1
        : video.displayedFrameNumber));

  return {
    frameNumber,
    sliceIndex:
      typeof specifier.sliceIndex === 'number'
        ? specifier.sliceIndex
        : frameNumber - 1,
    rangeEndSliceIndex:
      specifier.rangeEndSliceIndex ??
      (isPlayingRange ? video.playbackRange[1] - 1 : undefined),
  };
}

/** An image id or an image URI of a video without its frame part. */
export function withoutFrames(image: string): string {
  const framesMatch = image.match(FrameRange.frameRangeExtractor);

  return framesMatch ? image.substring(0, framesMatch.index) : image;
}

/**
 * Gives a reference whose image names a range of frames (`.../frames/3-9`)
 * as a reference to the first frame with the last frame in
 * `multiSliceReference`, which is how the reference check reads a range.
 * Any other reference comes back as it is.
 */
export function asFrameRangeReference(viewRef: ViewReference): ViewReference {
  const image = viewRef?.referencedImageURI ?? viewRef?.referencedImageId;

  if (!image || viewRef.multiSliceReference) {
    return viewRef;
  }

  const firstFrame = FrameRange.imageIdToFrameStart(image);
  const lastFrame = FrameRange.imageIdToFrameEnd(image);

  if (!(lastFrame > firstFrame)) {
    return viewRef;
  }

  const atFrame = (value: string | undefined, frame: number) =>
    value?.replace(
      FrameRange.frameRangeExtractor,
      (_match, prefix: string) => `${prefix}${frame}`
    );

  return {
    ...viewRef,
    referencedImageId: atFrame(viewRef.referencedImageId, firstFrame),
    referencedImageURI: atFrame(viewRef.referencedImageURI, firstFrame),
    multiSliceReference: {
      referencedImageId: atFrame(viewRef.referencedImageId ?? image, lastFrame),
      referencedImageURI: atFrame(viewRef.referencedImageURI, lastFrame),
    },
  };
}
