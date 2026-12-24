import { vec3 } from 'gl-matrix';
import { EPSILON } from '../../../constants';
import { OrientationAxis } from '../../../enums';
import type { IImageVolume, Point3 } from '../../../types';
import { acquisitionNormal } from '../../../utilities/isAcquisitionPlaneNormal';
import { transformWorldToIndexContinuous } from '../../../utilities/transformWorldToIndex';
import type { ImagesByPlace } from '../../../utilities/imagesByPlace';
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
 * to read it. A slice index counts the images of the source, and `ACQUISITION`
 * is the plane of the images of the source: a layer has other slices, and may
 * have been acquired in another plane. Both become the plane that the source
 * shows. A view state that says the same to every volume stays as it is.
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

  const showsImages = viewState.slice?.kind === 'stackIndex';

  if (!showsImages && viewState.orientation !== OrientationAxis.ACQUISITION) {
    return viewState;
  }

  return {
    ...viewState,
    slice: showsImages
      ? {
          kind: 'volumePoint',
          sliceWorldPoint: [...camera.focalPoint] as Point3,
        }
      : viewState.slice,
    orientation: isAlongSlices(imageVolume, camera.viewPlaneNormal)
      ? OrientationAxis.ACQUISITION
      : { viewPlaneNormal: camera.viewPlaneNormal, viewUp: camera.viewUp },
  };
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
  return (
    Math.abs(vec3.dot(acquisitionNormal(direction), viewPlaneNormal)) >
    1 - EPSILON
  );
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
