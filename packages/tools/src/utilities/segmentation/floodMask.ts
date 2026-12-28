import { sparseMarks } from './editRegions';
import type { OpenLabelmapEdit } from './labelmapWrite';
import { utilities, type Types } from '@cornerstonejs/core';
import {
  FLOOD_SLICE_FLAG_VISITED,
  type FloodFillSliceLazyResult,
} from './floodFillSliceLazy';

/** Reuse the flood's sparse visit masks for island cleanup. Only the final
 * indices go to the labelmap writer, so no temporary segment is required. */
export function floodMask(
  dimensions: Types.Point3,
  { sliceMasks, bbox }: Pick<FloodFillSliceLazyResult, 'sliceMasks' | 'bbox'>
) {
  const [width, height, depth] = dimensions;
  const frame = width * height;
  const pixels = new utilities.VoxelManager<number>(dimensions, {
    _get: (index) =>
      sliceMasks.get(Math.floor(index / frame))?.[index % frame] &
      FLOOD_SLICE_FLAG_VISITED,
    _set: (index, value) => {
      const z = Math.floor(index / frame);
      if (z < 0 || z >= depth) return false;
      let slice = sliceMasks.get(z);
      if (!slice) {
        if (!value) return false;
        slice = new Uint8Array(frame);
        sliceMasks.set(z, slice);
      }
      const offset = index % frame;
      const flag = value ? FLOOD_SLICE_FLAG_VISITED : 0;
      if (slice[offset] === flag) return false;
      slice[offset] = flag;
      return true;
    },
  });
  if (bbox)
    pixels.setBounds(
      bbox.min.map((min, i) => [min, bbox.max[i]]) as Types.BoundsIJK
    );
  function indices() {
    const result = new Set<number>();
    for (const [z, slice] of sliceMasks) {
      const start = z * frame;
      for (let i = 0; i < slice.length; i++) {
        if (slice[i] & FLOOD_SLICE_FLAG_VISITED) result.add(start + i);
      }
    }
    return result;
  }
  return { pixels, indices };
}

/** Replace only the last fill of this interaction. Compute the full result
 * before clearing anything, and never claim pre-existing segment voxels. */
export function commitRegion(
  edit: OpenLabelmapEdit,
  indices: ReadonlySet<number>,
  previous?: ReadonlySet<number>
) {
  const { pixels, label, frame } = edit;
  const owned = new Set<number>();
  const marks = sparseMarks(frame.size, (visit) => {
    for (const index of previous ?? [])
      if (!indices.has(index)) visit(index, false);
    for (const index of indices) {
      if (index >= frame.length) continue; // padding slice of a non-reconstructable stack
      visit(index, true);
      if (pixels.getAtIndex(index) !== label || previous?.has(index))
        owned.add(index);
    }
  });
  return edit.commit([{ marks }]) ? owned : undefined;
}
