import { vec3 } from 'gl-matrix';
import { MPR_CAMERA_VALUES } from '../../../constants';
import { MetadataModules, OrientationAxis } from '../../../enums';
import * as metaData from '../../../metaData';
import type { IImageVolume, OrientationVectors, Point3 } from '../../../types';
import getAcquisitionPlaneOrientation from '../../../utilities/getAcquisitionPlaneOrientation';
import { getOrientationAxes } from '../../../utilities/imageFrame';
import {
  calculateCameraPosition,
  getOrientationFromScanAxisNormal,
} from '../../helpers/getCameraVectors';
import { isPlanarOrientationVectors } from './planarOrientationAndScaling';
import type { PlanarOrientation, PlanarViewState } from './PlanarViewportTypes';

type PlanarViewStateVectors = {
  viewPlaneNormal: Point3;
  viewUp: Point3;
};

export function getAcquisitionCameraVectors(
  imageVolume: IImageVolume
): PlanarViewStateVectors {
  const { viewPlaneNormal, viewUp } =
    getAcquisitionPlaneOrientation(imageVolume);

  return {
    viewPlaneNormal,
    viewUp: viewUp as Point3,
  };
}

export function getPlanarViewStateVectors(args: {
  imageVolume: IImageVolume;
  orientation?: PlanarViewState['orientation'];
}): PlanarViewStateVectors | undefined {
  const { imageVolume, orientation } = args;

  if (!orientation) {
    return;
  }

  if (orientation === OrientationAxis.ACQUISITION) {
    return getAcquisitionCameraVectors(imageVolume);
  }

  if (isPlanarOrientationVectors(orientation)) {
    return {
      viewPlaneNormal: [...orientation.viewPlaneNormal] as Point3,
      viewUp: [
        ...(orientation.viewUp ||
          getAcquisitionCameraVectors(imageVolume).viewUp),
      ] as Point3,
    };
  }

  const cameraValues = MPR_CAMERA_VALUES[orientation];

  if (!cameraValues) {
    return;
  }

  return {
    viewPlaneNormal: [...cameraValues.viewPlaneNormal] as Point3,
    viewUp: [...cameraValues.viewUp] as Point3,
  };
}

export function getBaseReformatOrientation(
  orientation: PlanarOrientation
):
  | OrientationAxis.AXIAL
  | OrientationAxis.CORONAL
  | OrientationAxis.SAGITTAL
  | undefined {
  switch (orientation) {
    case OrientationAxis.AXIAL_REFORMAT:
      return OrientationAxis.AXIAL;
    case OrientationAxis.CORONAL_REFORMAT:
      return OrientationAxis.CORONAL;
    case OrientationAxis.SAGITTAL_REFORMAT:
      return OrientationAxis.SAGITTAL;
    default:
      return;
  }
}

/**
 * The view vectors of a reformat name for a series of images, as the legacy
 * volume viewport gives them: the axes of the acquisition matched to the base
 * axis of the name. REFORMAT takes the axis closest to `viewPlaneNormal`, or
 * to the acquisition without one. Undefined when the first image has no image
 * orientation.
 */
export function getReformatVectorsOfImages(
  orientation: PlanarOrientation,
  imageIds: string[] | undefined,
  viewPlaneNormal?: Point3
): OrientationVectors | undefined {
  const imageOrientationPatient = imageIds?.[0]
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageIds[0])
        ?.imageOrientationPatient
    : undefined;

  if (!imageOrientationPatient || imageOrientationPatient.length !== 6) {
    return;
  }

  const axes = getOrientationAxes(imageOrientationPatient);
  const rowCosine = vec3.clone(axes.rowCosines);
  const columnCosine = vec3.clone(axes.columnCosines);
  const scanAxis = vec3.cross(vec3.create(), rowCosine, columnCosine);
  const cameraVectors = calculateCameraPosition(
    rowCosine,
    columnCosine,
    scanAxis,
    getBaseReformatOrientation(orientation) ??
      getOrientationFromScanAxisNormal(
        viewPlaneNormal ? vec3.clone(viewPlaneNormal as vec3) : scanAxis
      )
  );

  return {
    viewPlaneNormal: cameraVectors.viewPlaneNormal,
    viewUp: cameraVectors.viewUp,
  };
}

export function isReformatOrientation(orientation: PlanarOrientation): boolean {
  return (
    orientation === OrientationAxis.REFORMAT ||
    orientation === OrientationAxis.AXIAL_REFORMAT ||
    orientation === OrientationAxis.CORONAL_REFORMAT ||
    orientation === OrientationAxis.SAGITTAL_REFORMAT
  );
}
