import type { Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import {
  getLabelmapForSegment,
  getSegmentBinding,
} from './labelmapSegmentBindings';
import { slicesOf } from './layerSlices';

type Pixels = Types.IVoxelManager<number>;

/** Every buffer that stores voxels of the layer, in every phase. Undefined when
 * one is missing, because that cannot be treated as empty. */
function buffersOf(layer: LabelmapLayer): Set<Pixels> | undefined {
  const slices = slicesOf(layer);
  return (
    slices &&
    new Set(
      [...slices.values()].flatMap(({ stores }) =>
        stores.map(({ pixels }) => pixels)
      )
    )
  );
}

/** Visit the full storage, including sparse layers whose modified bounds
 * cover only the last stroke. Never expand a sparse layer into a dense copy. */
function forEachLabel(
  pixels: Pixels,
  visit: (index: number, value: number) => void
) {
  const raw = pixels.getWritableScalarData?.();
  if (raw) {
    for (let i = 0; i < raw.length; i++) if (raw[i]) visit(i, raw[i]);
  } else if (pixels.map instanceof Map) {
    // Map iteration follows the order the pen touched the pixels. A replay
    // can add the same pixels in a different order.
    const indices = [...pixels.map.keys()].sort((a, b) => a - b);
    for (const index of indices) {
      const value = pixels.getAtIndex(index);
      if (value) visit(index, value);
    }
  } else {
    pixels.forEach(
      ({ index, value }) => {
        if (value) visit(index, value as number);
      },
      { boundsIJK: pixels.getDefaultBounds?.(), isInObject: () => true }
    );
  }
}

/** Compact half-open intervals, safe to replay even when the source is
 * run-length encoded. Mutating an RLE row during iteration can skip a run. */
export function labelRuns(pixels: Pixels, label: number): number[] {
  const runs: number[] = [];
  forEachLabel(pixels, (index, value) => {
    if (value !== label) return;
    if (runs.length && runs[runs.length - 1] === index) runs[runs.length - 1]++;
    else runs.push(index, index + 1);
  });
  return runs;
}

/** Whether the segment has a voxel left on any image. Storage that is not
 * there cannot tell, so it counts as used. */
export function holdsVoxels(mask: Segmentation, index: number): boolean {
  const { labelValue } = getSegmentBinding(mask, index) ?? {};
  const layer = getLabelmapForSegment(mask, index);
  const buffers = layer && buffersOf(layer);
  if (!buffers) return true;
  return [...buffers].some((pixels) => {
    const raw = pixels.getWritableScalarData?.();
    if (raw) return raw.includes(labelValue);
    let found = false;
    forEachLabel(pixels, (_index, value) => {
      found ||= value === labelValue;
    });
    return found;
  });
}

/** A removal can skip voxels that now belong to a different segment. It
 * cannot drop the binding for a label that gained voxels after this step. */
export function captureSegmentPixels(mask: Segmentation, index: number) {
  const binding = getSegmentBinding(mask, index);
  if (!binding) return (data: Segmentation) => !getSegmentBinding(data, index);
  const { labelmapId, labelValue } = binding;
  const layer = getLabelmapForSegment(mask, index);
  const buffers = layer && buffersOf(layer);
  // The order of the images can change with the volume that shows them.
  const expected = new Map(
    [...(buffers ?? [])].map((pixels) => [
      pixels,
      labelRuns(pixels, labelValue),
    ])
  );
  return (data: Segmentation) => {
    const current = getSegmentBinding(data, index);
    if (
      !buffers ||
      current?.labelmapId !== labelmapId ||
      current.labelValue !== labelValue
    )
      return false;
    const storage = getLabelmapForSegment(data, index);
    const now = storage && buffersOf(storage);
    return (
      now?.size === expected.size &&
      [...now].every((pixels) => {
        const runs = expected.get(pixels);
        if (!runs) return false;
        const left = labelRuns(pixels, labelValue);
        let n = 0;
        for (let j = 0; j < left.length; j += 2) {
          while (n < runs.length && runs[n + 1] <= left[j]) n += 2;
          if (
            n >= runs.length ||
            runs[n] > left[j] ||
            runs[n + 1] < left[j + 1]
          )
            return false;
        }
        return true;
      })
    );
  };
}
