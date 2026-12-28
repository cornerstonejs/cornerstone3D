import type { Types } from '@cornerstonejs/core';
import {
  cutSurfaceWithParallelPlanes,
  getPointIdsByPosition,
} from '../../../utilities/math/polyline/cutSurfaceWithParallelPlanes';

type Cut = { points: Float32Array; lines: number[] };
type PlaneCut = { normal: Types.Point3; offset: number; cut: Cut };
type CutCache = {
  pointIds: Int32Array;
  polys: Types.ISurface['polys'];
  length: number;
  planes: Map<string, PlaneCut>;
};
const cuts = new WeakMap<Types.ISurface['points'], CutCache>();

/** Two unit normals this close give one plane, float32 normals too. */
const PARALLEL = 1 - 1e-6;

/**
 * The line actor cuts at the centre of core's slice planes, which lies a few
 * micrometres from the plane of a view reference. A cut within this, in mm,
 * serves the intersection tool too.
 */
const SAME_PLANE = 1e-3;

/** The latest planes kept per mesh: those of an orthogonal MPR, each perhaps
 * cut by the line actor and the intersection tool. */
const MAX_PLANES = 6;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function cacheOf(surface: Types.ISurface): CutCache {
  const { points, polys } = surface;
  let cache = cuts.get(points);
  if (
    !cache ||
    cache.pointIds.length * 3 !== points.length ||
    cache.polys !== polys ||
    cache.length !== polys.length
  ) {
    cache = {
      pointIds: getPointIdsByPosition(points),
      polys,
      length: polys.length,
      planes: new Map(),
    };
    cuts.set(points, cache);
  }
  return cache;
}

/** Share a cut between the line actor and the intersection tool. Panning or
 * zooming in a plane does not change its cut. A cut of the same plane, within
 * `SAME_PLANE`, serves this one. */
export function surfaceCut(
  surface: Types.ISurface,
  origin: Types.Point3,
  normal: Types.Point3
): Cut {
  const offset = dot(normal, origin);
  for (const plane of cacheOf(surface).planes.values())
    if (
      dot(plane.normal, normal) > PARALLEL &&
      Math.abs(plane.offset - offset) < SAME_PLANE
    )
      return plane.cut;

  return surfaceCutAtOffset(surface, normal, offset);
}

/** The cut of a surface by the plane of `normal` at `offset` along it. The
 * key holds the exact offset: a plane through vertices of the surface cuts
 * them by the last bits of its offset. */
export function surfaceCutAtOffset(
  surface: Types.ISurface,
  normal: Types.Point3,
  offset: number
): Cut {
  const { points, polys } = surface;
  const cache = cacheOf(surface);
  const key = normal.join(',') + ',' + offset;
  let plane = cache.planes.get(key);
  if (!plane) {
    const cut = cutSurfaceWithParallelPlanes(
      points,
      polys,
      normal,
      new Float64Array([offset]),
      cache.pointIds
    ).get(0) ?? { points: new Float32Array(0), lines: [] };
    if (cache.planes.size === MAX_PLANES)
      cache.planes.delete(cache.planes.keys().next().value);
    plane = { normal, offset, cut };
    cache.planes.set(key, plane);
  }
  return plane.cut;
}
