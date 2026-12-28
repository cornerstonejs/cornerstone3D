import { vec3 } from 'gl-matrix';
import { EPSILON } from '../../../constants';
import { OrientationAxis } from '../../../enums';
import type { IImageVolume, Point3 } from '../../../types';
import { acquisitionNormal } from '../../../utilities/isAcquisitionPlaneNormal';
import { transformWorldToIndexContinuous } from '../../../utilities/transformWorldToIndex';
import type { ImagesByPlace } from '../../../utilities/imagesByPlace';
import { getPlanarViewStateVectors } from './planarOrientationVectors';
import type {
  PlanarResolvedICamera,
  PlanarViewState,
} from './PlanarViewportTypes';

/** What a layer shows of the plane of the source. */
export type PlanarLayerView = {
  /** The camera of the source, whose plane every layer shows. */
  camera: PlanarResolvedICamera;
  /** Whether the layer has a slice there. */
  hasSlice: boolean;
};

/**
 * The view state of the viewport as a layer that is drawn from its volume has
 * to read it: the plane that the source shows. The slice of the view state can
 * be another one. A slice index counts the images of the source, and a source
 * that is drawn from its images does not go to a world point. `ACQUISITION` is
 * the plane of the images of the source, and a layer may have been acquired in
 * another one. An orientation that names the plane on display stays as it is.
 *
 * @param camera - The camera of the source
 */
export function getLayerViewState(
  viewState: PlanarViewState,
  imageVolume: IImageVolume | undefined,
  camera: PlanarResolvedICamera | undefined
): PlanarViewState {
  if (
    !imageVolume?.direction ||
    !camera?.focalPoint ||
    !camera.viewPlaneNormal
  ) {
    return viewState;
  }

  return {
    ...viewState,
    slice: {
      kind: 'volumePoint',
      sliceWorldPoint: [...camera.focalPoint] as Point3,
    },
    orientation: getLayerOrientation(
      viewState.orientation,
      imageVolume,
      camera
    ),
  };
}

function getLayerOrientation(
  orientation: PlanarViewState['orientation'],
  imageVolume: IImageVolume,
  { viewPlaneNormal, viewUp }: PlanarResolvedICamera
): PlanarViewState['orientation'] {
  const named = getPlanarViewStateVectors({ imageVolume, orientation });

  if (named && isParallel(named.viewPlaneNormal, viewPlaneNormal)) {
    return orientation;
  }

  return isAlongSlices(imageVolume, viewPlaneNormal)
    ? OrientationAxis.ACQUISITION
    : { viewPlaneNormal, viewUp };
}

/** What a mounted layer shows on the plane of a camera of the source. */
export function getLayerView(
  rendering: {
    currentImageIdIndex: number;
    imageVolume?: IImageVolume;
    layerImages?: ImagesByPlace;
  },
  viewState: PlanarViewState,
  camera: PlanarResolvedICamera | undefined
): PlanarLayerView | undefined {
  if (!camera?.focalPoint || !camera.viewPlaneNormal) {
    return;
  }

  const { imageVolume, layerImages, currentImageIdIndex } = rendering;

  return {
    camera,
    hasSlice: imageVolume
      ? hasVolumeSlice(imageVolume, camera)
      : !layerImages ||
        layerImages.getPlaceOfImage(currentImageIdIndex, camera, viewState)
          .state === 'shown',
  };
}

function isAlongSlices(
  { direction }: IImageVolume,
  viewPlaneNormal: Point3
): boolean {
  return isParallel(acquisitionNormal(direction), viewPlaneNormal);
}

function isParallel(a: Point3, b: Point3): boolean {
  return Math.abs(vec3.dot(a, b)) > 1 - EPSILON;
}

/** Whether a plane along the slices of a volume lies within one of them. */
function hasVolumeSlice(
  volume: IImageVolume,
  { focalPoint, viewPlaneNormal }: PlanarResolvedICamera
): boolean {
  const { dimensions, direction, imageData } = volume;

  if (
    !direction ||
    !imageData ||
    imageData.isDeleted?.() ||
    !isAlongSlices(volume, viewPlaneNormal)
  ) {
    return true;
  }

  const slice = transformWorldToIndexContinuous(imageData, focalPoint)[2];

  return slice > -0.5 - EPSILON && slice < dimensions[2] - 0.5 + EPSILON;
}
