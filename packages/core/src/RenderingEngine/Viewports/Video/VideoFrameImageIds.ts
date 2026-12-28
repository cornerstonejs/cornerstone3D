import { generateFrameImageId } from '../../../utilities/splitImageIdsBy4DTags';
import { getDisplaySetImageId } from '../displaySetAccess';

/**
 * The image ids of the frames of a video. It keeps those that it made last, so
 * the same array comes back while the video stays the same.
 *
 * @internal
 */
export default class VideoFrameImageIds {
  private last?: {
    displaySetId: string;
    numberOfFrames: number;
    imageIds: string[];
  };

  /**
   * @returns One image id per frame, or the image id of the video alone when it
   * has no place for a frame number.
   */
  get(displaySetId: string, numberOfFrames: number): string[] {
    if (
      this.last?.displaySetId === displaySetId &&
      this.last.numberOfFrames === numberOfFrames
    ) {
      return this.last.imageIds;
    }

    const sourceImageId = getDisplaySetImageId(displaySetId) ?? displaySetId;
    let imageIds = Array<string>(numberOfFrames);

    for (let frameNumber = 1; frameNumber <= numberOfFrames; frameNumber++) {
      try {
        imageIds[frameNumber - 1] = generateFrameImageId(
          sourceImageId,
          frameNumber
        );
      } catch {
        imageIds = [sourceImageId];
        break;
      }
    }

    this.last = { displaySetId, numberOfFrames, imageIds };

    return imageIds;
  }
}
