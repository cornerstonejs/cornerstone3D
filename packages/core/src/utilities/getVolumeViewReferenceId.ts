import type { Point3 } from '../types';

export default function getVolumeViewReferenceId(args: {
  sliceIndex: number;
  viewPlaneNormal: Point3;
  volumeId: string;
  dimensionGroupNumber?: number;
}): string {
  const { sliceIndex, viewPlaneNormal, volumeId } = args;
  const querySeparator = volumeId.includes('?') ? '&' : '?';
  const formattedNormal = viewPlaneNormal.map((value) => value.toFixed(3));

  const group = args.dimensionGroupNumber;
  const suffix = group === undefined ? '' : `&dimensionGroupNumber=${group}`;
  return `volumeId:${volumeId}${querySeparator}sliceIndex=${sliceIndex}&viewPlaneNormal=${formattedNormal.join(',')}${suffix}`;
}

/** Group of a cached statistics target. Only the generated suffix belongs
 * to the reference. A volume ID may contain query parameters of its own. */
export function getTargetDimensionGroup(targetId: string): number | undefined {
  if (!targetId.startsWith('volumeId:')) return;
  const match =
    /[?&]sliceIndex=[^&]+&viewPlaneNormal=[^&]+&dimensionGroupNumber=(\d+)$/.exec(
      targetId
    );
  return match ? Number(match[1]) : undefined;
}
