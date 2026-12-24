import { OrientationAxis } from '../../../enums';
import type { IImageVolume, Point3 } from '../../../types';
import {
  getPointOfTurnedView,
  getVolumeImageIdIndexWorldPoint,
} from './planarSliceBasis';
import type { PlanarViewState } from './PlanarViewportTypes';

/**
 * The slice and the orientation of the view state of a source that moves
 * from the frame path to the volume path. The slice becomes the world point of
 * the image on display, by its place in the volume: the volume sorts its
 * images by position, so the index of the image can be another. A slice
 * that a caller gave as a world point meanwhile stays. An orientation
 * name that the frame path drew as the plane of the images becomes
 * ACQUISITION, so the volume shows the images as they were shown.
 *
 * @param args.showsPlaneOfImages - Whether an orientation name is the plane of
 * the images.
 * @param args.imageId - The image on display.
 * @param args.getFocalPoint - The focal point of the view, for a volume that
 * does not hold that image.
 */
export function getPlanarViewStateOnVolumePath(args: {
  viewState: PlanarViewState;
  imageVolume: IImageVolume | undefined;
  imageId: string;
  showsPlaneOfImages: (orientation: PlanarViewState['orientation']) => boolean;
  getFocalPoint: () => Point3 | undefined;
}): Partial<PlanarViewState> {
  const { viewState, imageVolume, imageId, showsPlaneOfImages } = args;
  const { slice, orientation } = viewState;
  const patch: Partial<PlanarViewState> = {};
  const volumeImageIdIndex = imageVolume?.imageIds?.indexOf(imageId);
  const sliceWorldPoint =
    imageVolume && volumeImageIdIndex >= 0
      ? getVolumeImageIdIndexWorldPoint(imageVolume, volumeImageIdIndex)
      : args.getFocalPoint();

  if (typeof orientation === 'string' && showsPlaneOfImages(orientation)) {
    patch.orientation = OrientationAxis.ACQUISITION;
  }

  if (slice?.kind !== 'volumePoint' && sliceWorldPoint) {
    patch.slice = {
      kind: 'volumePoint',
      sliceWorldPoint: imageVolume
        ? getPointOfTurnedView(
            imageVolume,
            patch.orientation ?? orientation,
            sliceWorldPoint
          )
        : ([...sliceWorldPoint] as Point3),
    };
  }

  return patch;
}
