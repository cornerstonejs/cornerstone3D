import type { Types } from '@cornerstonejs/core';
import {
  cutSurfaceWithParallelPlanes,
  getPointIdsByPosition,
} from '../../../utilities/math/polyline/cutSurfaceWithParallelPlanes';

type Cut = { points: Float32Array; lines: number[] };
type CutCache = {
  pointIds: Int32Array;
  polys: Types.ISurface['polys'];
  length: number;
  planes: Map<string, Cut>;
};
const cuts = new WeakMap<Types.ISurface['points'], CutCache>();

/** Share a cut between the line actor and the intersection tool. Panning or
 * zooming in a plane does not change its cut. Keep at most the latest three
 * planes (orthogonal MPR) per mesh, irrespective of scroll distance. */
export function surfaceCut(
  surface: Types.ISurface,
  origin: Types.Point3,
  normal: Types.Point3
): Cut {
  const offset =
    normal[0] * origin[0] + normal[1] * origin[1] + normal[2] * origin[2];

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
  const key = normal.join(',') + ',' + offset;
  let cut = cache.planes.get(key);
  if (!cut) {
    cut = cutSurfaceWithParallelPlanes(
      points,
      polys,
      normal,
      new Float64Array([offset]),
      cache.pointIds
    ).get(0) ?? { points: new Float32Array(0), lines: [] };
    if (cache.planes.size === 3)
      cache.planes.delete(cache.planes.keys().next().value);
    cache.planes.set(key, cut);
  }
  return cut;
}
