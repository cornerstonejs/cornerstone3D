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

/** The buffers of the images behind a volume. A volume without cached images,
 * or with an array of its own, stores the voxels itself. */
function framesBehind(
  pixels: Pixels | undefined,
  imageIds: readonly string[] | undefined
): Pixels[] | undefined {
  if (!imageIds?.length || pixels?.getWritableScalarData?.()) return;
  const frames = imageIds.map(
    (id) => cache.getImage(id)?.voxelManager as Pixels
  );
  return frames.every(Boolean) ? frames : undefined;
}

/**
 * Enumerate storage, independent of the viewport, the current phase or the
 * bounds of the last edit. A missing frame cannot be treated as empty. The
 * images decide what a source is. A volume over them is only a view, which the
 * library can drop and make again. `whole` keeps one source for each phase of
 * a volume.
 */
export function pixelSources(
  layer: LabelmapLayer,
  whole = false
): Source[] | undefined {
  const { volumeId, imageIds, referencedImageIds } = layer;
  const source = (pixels: Pixels, id: string, group?: number): Source => ({
    pixels,
    group,
    current: () => cache.getImage(id)?.voxelManager === pixels,
  });
  const volume = volumeId && cache.getVolume(volumeId);
  if (volume) {
    const phases = isDynamicLabelmapVolume(volume)
      ? getDynamicLabelmapGroups(volume)
      : [{ ...volumeFrames(volume), dimensionGroupNumber: undefined }];
    return phases.flatMap(
      ({ voxelManager, imageIds: ids, dimensionGroupNumber: group }) => {
        const frames = whole ? undefined : framesBehind(voxelManager, ids);
        return (
          frames?.map((pixels, i) => source(pixels, ids[i], group)) ?? [
            {
              pixels: voxelManager,
              group,
              current: () => cache.getVolume(volumeId) === volume,
            },
          ]
        );
      }
    );
  }
  if (volumeId && !imageIds?.length) return;
  const result: Source[] = [];
  for (const [i, id] of (imageIds ?? []).entries()) {
    const pixels = cache.getImage(id)?.voxelManager as Pixels;
    if (!pixels) return;
    result.push(
      source(pixels, id, labelmapFrameGroup(layer, referencedImageIds?.[i]))
    );
  }
  return result;
}

function volumeFrames({ voxelManager, imageIds }: Types.IImageVolume) {
  return { voxelManager: voxelManager as Pixels, imageIds };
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
  const sources = layer && pixelSources(layer);
  if (!sources) return true;
  return sources.some(({ pixels }) => {
    const raw = pixels.getWritableScalarData?.();
    if (raw) return raw.includes(labelValue);
    let found = false;
    forEachLabel(pixels, (_index, value) => {
      found ||= value === labelValue;
    });
    return found;
  });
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
  // The order of the images can change with the volume that shows them.
  const expected = new Map(
    sources?.map(({ pixels }) => [
      pixels,
      empty ? [] : labelRuns(pixels, labelValue),
    ])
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
      parts?.length === expected.size &&
      parts.every(({ pixels }) => {
        const runs = expected.get(pixels);
        if (!runs) return false;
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
