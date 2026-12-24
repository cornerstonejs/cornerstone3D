import { vec3 } from 'gl-matrix';
import { MetadataModules } from '../../../enums';
import * as metaData from '../../../metaData';
import type {
  CPUIImageData,
  ICamera,
  IImageVolume,
  Mat3,
  Point3,
} from '../../../types';
import { getImageFrame } from '../../../utilities/imageFrame';
import type { SliceBand } from '../../../utilities/sliceBand';
import {
  getStackImageHalfSlices,
  hasImagePosition,
  hasNeighbourImageAtSamePosition,
} from '../viewReferenceCompatibility';
import {
  getPlanarVolumeSliceGrid,
  placePointOnGridSlice,
} from './planarSliceBasis';

type ImagePlane = Pick<CPUIImageData, 'direction' | 'origin' | 'spacing'>;

/**
 * The slice band of the slice on display. In the plane of the images it
 * lies on the image on display and reaches half the distance to the
 * neighbouring image on each side (`getStackImageHalfSlices`), by the
 * image planes of the images, so the images drawn as they are and their
 * volume give the same band. In a plane across the images it lies on the
 * slice of the volume that the view is on (`getSliceIndex`), which the
 * contour cuts of a segmentation are drawn for, and reaches half the scroll
 * step each way. The focal point can lie anywhere in it, as after a jump to
 * a point.
 *
 * @param args.view - The camera of the view on display.
 * @param args.currentImageId - The image on display, if the view shows one.
 * @param args.drawsImages - Whether the source is drawn from its images.
 * @param args.getImageIds - The image of each slice of the source.
 * @param args.getImageData - The image data of the image on display of a
 * source that is drawn from its images.
 * @param args.getImageVolume - The volume that the source is cut from.
 * @returns The band, or undefined while the viewport shows nothing.
 */
export function createPlanarSliceBand(args: {
  view: Pick<ICamera, 'focalPoint' | 'viewPlaneNormal'> | undefined;
  currentImageId: string | undefined;
  drawsImages: boolean;
  getFrameOfReferenceUID: () => string;
  getImageIds: () => (string | undefined)[];
  getImageData: () => ImagePlane | undefined;
  getImageVolume: () => IImageVolume | undefined;
}): SliceBand | undefined {
  const { view, currentImageId } = args;
  const viewNormal = view?.viewPlaneNormal;
  const length = viewNormal
    ? Math.hypot(viewNormal[0], viewNormal[1], viewNormal[2])
    : 0;

  if (!view?.focalPoint || !(length > 0)) {
    return;
  }

  const normal: Point3 = [
    viewNormal[0] / length,
    viewNormal[1] / length,
    viewNormal[2] / length,
  ];
  const FrameOfReferenceUID = args.getFrameOfReferenceUID();

  if (currentImageId) {
    const imageIds = args.getImageIds();
    const imageIdIndex = Math.max(0, imageIds.indexOf(currentImageId));
    // The image data of images drawn as they are is that of the image on
    // display; that of a volume starts at its first slice.
    const imagePlane = args.drawsImages
      ? args.getImageData()
      : getImagePlaneData(currentImageId);

    if (!imagePlane) {
      return;
    }

    const halfSlices = getStackImageHalfSlices(
      imageIds,
      imageIdIndex,
      imagePlane
    );
    const imageNormal = imagePlane.direction.slice(6, 9) as Point3;
    // The half slices count along the normal of the image, which the view
    // can look along either way.
    const reversed =
      vec3.dot(imageNormal as unknown as vec3, normal as unknown as vec3) < 0;

    return {
      FrameOfReferenceUID,
      point: [...imagePlane.origin] as Point3,
      normal,
      below: reversed ? halfSlices.above : halfSlices.below,
      above: reversed ? halfSlices.below : halfSlices.above,
      byImage:
        !hasImagePosition(currentImageId) ||
        hasNeighbourImageAtSamePosition(imageIds, imageIdIndex, imageNormal),
    };
  }

  const volume = args.getImageVolume();

  if (!volume) {
    return;
  }

  const grid = getPlanarVolumeSliceGrid(volume, normal);
  const { step } = grid;

  return {
    FrameOfReferenceUID,
    point: placePointOnGridSlice(grid, normal, view.focalPoint as Point3),
    normal,
    below: step / 2,
    above: step / 2,
  };
}

/**
 * The plane of an image by its image plane metadata, as the image data of
 * that image gives it: its position, its row, column and normal directions
 * and its spacing, the slice thickness across. Undefined without a position
 * or the directions.
 */
function getImagePlaneData(imageId: string): ImagePlane | undefined {
  const plane = metaData.get(MetadataModules.IMAGE_PLANE, imageId);
  const { imagePositionPatient, rowCosines, columnCosines } = plane ?? {};

  if (
    imagePositionPatient?.length !== 3 ||
    rowCosines?.length !== 3 ||
    columnCosines?.length !== 3
  ) {
    return;
  }

  const frame = getImageFrame(plane);
  const normal = vec3.cross(
    vec3.create(),
    frame.rowCosines,
    frame.columnCosines
  );

  return {
    origin: [...frame.origin] as Point3,
    direction: [...frame.rowCosines, ...frame.columnCosines, ...normal] as Mat3,
    spacing: [
      plane.columnPixelSpacing ?? 1,
      plane.rowPixelSpacing ?? 1,
      plane.sliceThickness ?? 1,
    ] as Point3,
  };
}
