import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types';

/** World-space boundaries in storage order, without the outer ring. */
export default function getContourHolesDataWorld(
  annotation: Annotation
): Types.Point3[][] {
  return annotation.data.contour?.holes?.map((hole) => hole.polyline) ?? [];
}
