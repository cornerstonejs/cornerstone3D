import { vec3 } from 'gl-matrix';
import type { ActorEntry, Point2, Point3 } from '../../../types';

export type CropPlane = { origin: Point3; normal: Point3 };
type Crop = { equations: Float32Array; outside: boolean };

// Separate from the mapper's clipping planes. The resampler may need all
// six of those just to clip its own oblique slice against the source grid.
const crops = new WeakMap<object, Crop>();
export const getPlanarCrop = (target: object) => crops.get(target);

/**
 * For parallel projection a world-space half-space restricts the displayed
 * plane to a half-plane. Use the same equations in both backends, in
 * normalized canvas coordinates. Depth planes and oblique views need no
 * special cases. The crop refers to the displayed plane even for a slab.
 */
export function updatePlanarCrop(
  view: {
    canvasToWorld(p: Point2): Point3;
    getActors(): ActorEntry[];
  },
  canvas: HTMLCanvasElement,
  { width, height }: { width: number; height: number },
  planes?: readonly CropPlane[]
): void {
  let equations: Float32Array | undefined;
  if (planes) {
    const origin = view.canvasToWorld([0, 0]);
    const right = vec3.sub(
      vec3.create(),
      view.canvasToWorld([width, 0]),
      origin
    );
    const down = vec3.sub(
      vec3.create(),
      view.canvasToWorld([0, height]),
      origin
    );
    equations = new Float32Array(18);
    planes.forEach(({ normal, origin: point }, i) => {
      equations[3 * i] = vec3.dot(normal, right);
      equations[3 * i + 1] = vec3.dot(normal, down);
      equations[3 * i + 2] = vec3.dot(
        normal,
        vec3.sub(vec3.create(), origin, point)
      );
    });
  }
  function assign(target: object, outside: boolean) {
    if (equations) crops.set(target, { equations, outside });
    else crops.delete(target);
  }
  assign(canvas, false);
  for (const { actor, representationUID, reference } of view.getActors()) {
    const mapper = actor.getMapper?.();
    if (mapper)
      assign(
        mapper,
        !!representationUID ||
          (typeof reference === 'object' &&
            reference !== null &&
            'kind' in reference &&
            reference.kind === 'segmentation')
      );
  }
}

/** Clip the unit square by the six half-planes. */
function polygonOf(eq: Float32Array): Point2[] {
  let points: Point2[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  for (let i = 0; i < eq.length && points.length; i += 3) {
    const d = ([x, y]: Point2) => eq[i] * x + eq[i + 1] * y + eq[i + 2];
    const clipped: Point2[] = [];
    let prev = points[points.length - 1];
    for (const p of points) {
      const a = d(prev),
        b = d(p);
      if (a < 0 !== b < 0) {
        const t = a / (a - b);
        clipped.push([
          prev[0] + t * (p[0] - prev[0]),
          prev[1] + t * (p[1] - prev[1]),
        ]);
      }
      if (b >= 0) clipped.push(p);
      prev = p;
    }
    points = clipped;
  }
  return points;
}

export function drawWithPlanarCrop(
  ctx: CanvasRenderingContext2D,
  outside: boolean,
  draw: () => void
): void {
  const crop = crops.get(ctx.canvas);
  if (!crop) return draw();
  const { width, height } = ctx.canvas;
  const path = new Path2D();
  if (outside) path.rect(0, 0, width, height);
  polygonOf(crop.equations).forEach(([x, y], i) => {
    if (i === 0) path.moveTo(x * width, y * height);
    else path.lineTo(x * width, y * height);
  });
  path.closePath();
  ctx.save();
  try {
    const transform = ctx.getTransform();
    ctx.resetTransform();
    ctx.clip(path, 'evenodd');
    ctx.setTransform(transform);
    draw();
  } finally {
    ctx.restore();
  }
}

/** Canvas putImageData bypasses clipping. Skip those pixels in blend loops. */
export function insideCrop(eq: Float32Array, x: number, y: number) {
  for (let i = 0; i < eq.length; i += 3) {
    if (eq[i] * x + eq[i + 1] * y + eq[i + 2] < 0) return false;
  }
  return true;
}
