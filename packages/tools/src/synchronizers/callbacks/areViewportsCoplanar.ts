import { mat3, vec3, type mat4 } from 'gl-matrix';
import type { PlanarViewport } from '@cornerstonejs/core';
import getViewportICamera from '../../utilities/getViewportICamera';

function normal(viewport: PlanarViewport) {
  return (
    viewport.getResolvedView?.()?.getSliceBasis?.()?.viewPlaneNormal ??
    getViewportICamera(viewport)?.viewPlaneNormal
  );
}

/** Compare directions in the target frame. Translation never changes a normal. */
export default function areViewportsCoplanar(
  source: PlanarViewport,
  target: PlanarViewport,
  registration?: mat4
): boolean {
  const a = normal(source);
  const b = normal(target);
  if (!a || !b) return false;
  if (!registration) return Math.abs(vec3.dot(a, b)) > 0.9;
  const transform = mat3.normalFromMat4(mat3.create(), registration);
  if (!transform) return false;
  const mapped = vec3.transformMat3(vec3.create(), a, transform);
  return Math.abs(vec3.dot(vec3.normalize(mapped, mapped), b)) > 0.9;
}
