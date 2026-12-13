import { labelmapFrameGroup } from './labelmapFrames';
import { cache, type Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import {
  getLabelmapForSegment,
  getSegmentBinding,
} from './labelmapSegmentBindings';
import {
  getDynamicLabelmapGroups,
  isDynamicLabelmapVolume,
} from './dynamicLabelmapVolume';

type Pixels = Types.IVoxelManager<number>;
type Source = { pixels: Pixels; group?: number; current: () => boolean };

/** Enumerate storage, independent of the viewport, the current phase or the
 * bounds of the last edit. A missing frame cannot be treated as empty. */
export function pixelSources(layer: LabelmapLayer): Source[] | undefined {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);
  if (volume) {
    const current = () => cache.getVolume(layer.volumeId) === volume;
    if (isDynamicLabelmapVolume(volume)) {
      return getDynamicLabelmapGroups(volume).map((phase) => ({
        pixels: phase.voxelManager,
        group: phase.dimensionGroupNumber,
        current,
      }));
    }
    return [{ pixels: volume.voxelManager as Pixels, current }];
  }
  if (layer.volumeId && !layer.imageIds?.length) return;
  const result: Source[] = [];
  for (const [i, id] of (layer.imageIds ?? []).entries()) {
    const pixels = cache.getImage(id)?.voxelManager as Pixels;
    if (!pixels) return;
    result.push({
      pixels,
      current: () => cache.getImage(id)?.voxelManager === pixels,
      group: labelmapFrameGroup(layer, layer.referencedImageIds?.[i]),
    });
  }
  return result;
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

/** A layer move owns one label on the source and all pixels on the private
 * layer. Compare directly with the recorded runs without allocating new runs. */
export function matchesLabelRuns(
  pixels: Pixels,
  label: number,
  runs: number[],
  exclusive = false
): boolean {
  let start = 0;
  let next = runs[0];
  let matches = true;
  forEachLabel(pixels, (index, value) => {
    if (value !== label) {
      if (exclusive) matches = false;
      return;
    }
    if (index !== next) {
      matches = false;
      return;
    }
    if (++next === runs[start + 1]) {
      start += 2;
      next = runs[start];
    }
  });
  return matches && start === runs.length;
}

export function forEachIndex(runs: number[], visit: (index: number) => void) {
  for (let i = 0; i < runs.length; i += 2) {
    for (let index = runs[i]; index < runs[i + 1]; index++) visit(index);
  }
}

/** A removal can skip voxels that now belong to a different segment. It
 * cannot drop the binding for a label that gained voxels after this step. */
export function captureSegmentPixels(
  mask: Segmentation,
  index: number,
  empty = false
) {
  const binding = getSegmentBinding(mask, index);
  if (!binding) return (data: Segmentation) => !getSegmentBinding(data, index);
  const { labelmapId, labelValue } = binding;
  const layer = getLabelmapForSegment(mask, index);
  const sources = layer && pixelSources(layer);
  const expected = sources?.map(({ pixels }) =>
    empty ? [] : labelRuns(pixels, labelValue)
  );
  return (data: Segmentation) => {
    const current = getSegmentBinding(data, index);
    if (
      !sources ||
      current?.labelmapId !== labelmapId ||
      current.labelValue !== labelValue
    )
      return false;
    const storage = getLabelmapForSegment(data, index);
    const parts = storage && pixelSources(storage);
    return (
      parts?.length === sources.length &&
      parts.every(({ pixels }, i) => {
        if (sources[i].pixels !== pixels) return false;
        const runs = expected[i];
        const now = labelRuns(pixels, labelValue);
        let n = 0;
        for (let j = 0; j < now.length; j += 2) {
          while (n < runs.length && runs[n + 1] <= now[j]) n += 2;
          if (n >= runs.length || runs[n] > now[j] || runs[n + 1] < now[j + 1])
            return false;
        }
        return true;
      })
    );
  };
}
