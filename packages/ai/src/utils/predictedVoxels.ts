import { utilities, type Types } from '@cornerstonejs/core';
import { utilities as toolUtilities } from '@cornerstonejs/tools';
import { vec3 } from 'gl-matrix';

type Mask = Pick<ImageData, 'width' | 'height' | 'data'>;
type CanvasPlane = {
  origin: Types.Point3;
  rightVector: Types.Point3;
  downVector: Types.Point3;
};

/** Project the binary output onto the labelmap grid. Island removal sees
 * this prediction alone, including when a painted segment encloses a hole. */
export function predictedVoxels(
  viewport: Types.IViewport,
  mask: Mask,
  plane: CanvasPlane,
  dimensions: Types.Point3,
  worldToIndex: (point: Types.Point3) => ArrayLike<number>,
  cutoff: number,
  seeds: Types.Point3[],
  cleanup?: { maxInternalRemove: number; fillInternalEdge: boolean }
) {
  const indices = new Set<number>();
  const voxels = new utilities.VoxelManager<number>(dimensions, {
    _get: (index) => Number(indices.has(index)),
    _set: (index, v) => (v ? !!indices.add(index) : indices.delete(index)),
    _getConstructor: () => Uint8Array,
  });
  const toGrid = (world: Types.Point3) =>
    Array.from(worldToIndex(world), Math.round) as Types.Point3;
  const inside = (point: Types.Point3) =>
    point.every((v, i) => v >= 0 && v < dimensions[i]);
  const { origin, downVector, rightVector } = plane;
  const row = vec3.create();
  const point = vec3.create();
  for (let j = 0; j < mask.height; j++) {
    vec3.scaleAndAdd(row, origin, downVector, j);
    for (let i = 0; i < mask.width; i++) {
      if (mask.data[4 * (i + j * mask.width)] <= cutoff) continue;
      vec3.scaleAndAdd(point, row, rightVector, i);
      const ijk = toGrid(point as Types.Point3);
      if (inside(ijk)) voxels.setAtIJKPoint(ijk, 1);
    }
  }

  const points = seeds.map(toGrid).filter(inside);
  if (cleanup && indices.size && points.length) {
    const islands = new toolUtilities.IslandRemoval(cleanup);
    if (
      islands.initialize(viewport, voxels, {
        segmentIndex: 1,
        points,
      })
    ) {
      islands.floodFillSegmentIsland();
      islands.removeExternalIslands();
      islands.removeInternalIslands();
    }
  }
  return indices;
}
