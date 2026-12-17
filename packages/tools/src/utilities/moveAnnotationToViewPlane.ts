import type { Annotation } from '../types';
import { utilities, type Types } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import * as vec3 from 'gl-matrix/vec3';
import {
  canMoveAnnotation,
  moveRestriction,
  notifyReferenceChange,
} from '../stateManagement/annotation/annotationPlane';
import { annotationEntry } from '../stateManagement/records';
import getViewportICamera from './getViewportICamera';

/**
 * Moves an annotation to the current view plane by projecting its points onto the plane.
 * For each point in the annotation, calculates the projected distance from the focal point
 * to the point along the view plane normal, then moves the point by that distance in the
 * opposite direction of the normal to place it on the view plane. The
 * camera is that of `getCamera` on a viewport that has one, else the camera
 * of `getViewportICamera`, as on a direct next viewport.
 *
 * @param annotation - The annotation to move to the view plane
 * @param viewport - The viewport containing the view plane to move to
 * @returns The modified annotation with points projected onto the view plane
 */
export function moveAnnotationToViewPlane(
  annotation: Annotation,
  viewport: Types.IViewport
) {
  if (!canMoveAnnotation(annotation, viewport)) return;
  const points = annotation.data?.handles?.points;
  if (!points?.length) return;
  const reference = viewport.getViewReference();
  const { focalPoint, viewPlaneNormal } = getViewportICamera(
    viewport,
    reference
  );
  const distance = vec3.dot(
    vec3.sub(vec3.create(), points[0], focalPoint),
    viewPlaneNormal
  );
  const handles = new Set([
    ...points,
    ...(annotation.data.contour?.polyline ?? []),
  ]);
  for (const point of handles)
    vec3.scaleAndAdd(point, point, viewPlaneNormal, -distance);
  const { metadata } = annotation;
  if (utilities.viewportIsInStackMode(viewport)) {
    metadata.referencedImageId = (
      viewport as PlanarViewport
    ).getCurrentImageId();
    metadata.referencedImageURI = undefined;
  }
  if (reference?.sliceIndex !== undefined)
    metadata.sliceIndex = reference.sliceIndex;
  moveRestriction(annotation, reference, points[0]);
  if (annotationEntry(annotation.annotationUID))
    notifyReferenceChange(annotation, viewport);
  return annotation;
}
