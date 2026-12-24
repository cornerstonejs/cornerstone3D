import type { ViewReference } from '../../../types';
import FrameRange from '../../../utilities/FrameRange';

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
