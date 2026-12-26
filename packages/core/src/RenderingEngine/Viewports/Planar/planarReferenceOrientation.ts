import { vec3 } from 'gl-matrix';
import { EPSILON, MPR_CAMERA_VALUES } from '../../../constants';
import type { OrientationVectors, Point3, ViewReference } from '../../../types';
import type { PlaneRestriction } from '../../../types/IViewport';
import isEqual from '../../../utilities/isEqual';

const STANDARD_VIEWS = [
  MPR_CAMERA_VALUES.axial,
  MPR_CAMERA_VALUES.sagittal,
  MPR_CAMERA_VALUES.coronal,
];

/** Two directions of unit length are the same within this distance. */
const SAME_DIRECTION = EPSILON / 10;

/**
 * The standard view of a plane: the axial, the sagittal or the coronal view,
 * whichever is closest to the plane, laid into it. A plane has two sides and
 * no up direction, so its normal alone cannot say how to look at it: taken as
 * the view plane normal it can show the mirror image. The view looks from the
 * side of the standard view, and its view up is the one of the standard view
 * projected into the plane.
 */
export function getStandardViewOfPlane(
  planeNormal: Point3
): Required<OrientationVectors> {
  const normal = vec3.normalize(vec3.create(), planeNormal);
  const [closest] = STANDARD_VIEWS.map((view) => ({
    view,
    alignment: vec3.dot(normal, view.viewPlaneNormal),
  })).sort((a, b) => Math.abs(b.alignment) - Math.abs(a.alignment));
  const { view, alignment } = closest;

  if (alignment < 0) {
    vec3.negate(normal, normal);
  }

  if (vec3.distance(normal, view.viewPlaneNormal) < SAME_DIRECTION) {
    return {
      viewPlaneNormal: [...view.viewPlaneNormal] as Point3,
      viewUp: [...view.viewUp] as Point3,
    };
  }

  const viewUp = vec3.scaleAndAdd(
    vec3.create(),
    view.viewUp,
    normal,
    -vec3.dot(view.viewUp, normal)
  );

  vec3.normalize(viewUp, viewUp);

  return {
    viewPlaneNormal: [...normal] as Point3,
    viewUp: [...viewUp] as Point3,
  };
}

/**
 * The orientation that a view turns to for a reference that names a view
 * plane normal: that of the reference when it also has a view up, as a
 * reference of a viewport has, else the standard view of its plane, as for a
 * measurement of a DICOM SR, which names only the plane of its image.
 */
export function getOrientationOfReference(
  viewRef: Pick<ViewReference, 'viewPlaneNormal' | 'viewUp'>
): Required<OrientationVectors> {
  const { viewPlaneNormal, viewUp } = viewRef;

  return viewUp
    ? {
        viewPlaneNormal: [...viewPlaneNormal] as Point3,
        viewUp: [...viewUp] as Point3,
      }
    : getStandardViewOfPlane(viewPlaneNormal);
}

/**
 * Whether the in-plane vectors of a plane restriction lie in the plane of a
 * normal. A restriction without vectors is a point, which every plane takes.
 */
export function isPlaneRestrictionInPlane(
  { inPlaneVector1, inPlaneVector2 }: PlaneRestriction,
  planeNormal: Point3
): boolean {
  return [inPlaneVector1, inPlaneVector2].every(
    (vector) => !vector || isEqual(0, vec3.dot(planeNormal, vector))
  );
}

/**
 * The normal of the plane to show for a plane restriction, whose sign says
 * nothing. Two directions span one plane. One direction, as that of a drawn
 * line, lies in many: the plane of the acquired images goes first, where a
 * line of these images was drawn, then the axial, the sagittal and the
 * coronal plane, as in 5.x, and for a line across all of them the plane that
 * holds it and the scan axis. Undefined for a point.
 */
export function getPlaneNormalOfRestriction(
  planeRestriction: PlaneRestriction,
  acquisitionPlaneNormal?: Point3
): Point3 | undefined {
  const { inPlaneVector1, inPlaneVector2 } = planeRestriction;
  const vector = inPlaneVector1 ?? inPlaneVector2;

  if (!vector) {
    return;
  }

  const spanned =
    inPlaneVector1 && inPlaneVector2
      ? unitCross(inPlaneVector1, inPlaneVector2)
      : undefined;

  if (spanned) {
    return spanned;
  }

  const candidates = [
    ...(acquisitionPlaneNormal ? [acquisitionPlaneNormal] : []),
    ...STANDARD_VIEWS.map(({ viewPlaneNormal }) => viewPlaneNormal as Point3),
  ];

  return (
    candidates.find((normal) =>
      isPlaneRestrictionInPlane(planeRestriction, normal)
    ) ?? candidates.map((normal) => unitCross(vector, normal)).find(Boolean)
  );
}

/** The cross product of two directions, or undefined when they are parallel. */
function unitCross(a: Point3, b: Point3): Point3 | undefined {
  const cross = vec3.cross(vec3.create(), a, b);

  return vec3.length(cross) > EPSILON
    ? ([...vec3.normalize(cross, cross)] as Point3)
    : undefined;
}
