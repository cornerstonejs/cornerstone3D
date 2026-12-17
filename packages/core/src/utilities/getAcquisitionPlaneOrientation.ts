import type { IImageVolume, OrientationVectors, Point3 } from '../types';
import { acquisitionNormal } from './isAcquisitionPlaneNormal';

export default function getAcquisitionPlaneOrientation(
  imageVolume: IImageVolume
): OrientationVectors {
  const { direction } = imageVolume;

  return {
    viewPlaneNormal: Array.from(
      acquisitionNormal(direction),
      (x) => -x
    ) as Point3,
    viewUp: direction.slice(3, 6).map((x) => -x) as Point3,
  };
}
