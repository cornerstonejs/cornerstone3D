import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  createSliceReader,
  type VolumeVoxels,
} from '@cornerstonejs/core/utilities/volumeSliceReader';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import {
  getOrCreateLabelmapVolume,
  getLabelValueForSegment,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import {
  forEachLabelmapImageReference,
  getLabelmapFrames,
} from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { copyMaskedSlices } from './volumeSlices';

type Layer = { source: LabelmapLayer; labels: Map<number, number> };
type Pixels = ArrayLike<number>;

/** Overlapping segments must be measured independently on their own layers.
 * For a union, each covered position contributes exactly once. */
export function workerLabelmaps(
  segmentation: Segmentation,
  indices: number[],
  mode: 'individual' | 'collective',
  viewport?: Types.IViewport
) {
  const layers = new Map<LabelmapLayer, Layer>();
  for (const index of indices) {
    const source = resolveLabelmapForSegment(segmentation, index);
    if (!source) continue;
    const layer = layers.get(source) ?? {
      source,
      labels: new Map<number, number>(),
    };
    layer.labels.set(
      getLabelValueForSegment(segmentation, index),
      mode === 'individual' ? index : indices[0]
    );
    layers.set(source, layer);
  }
  const selected = [...layers.values()];
  const groups =
    mode === 'individual' ? selected.map((layer) => [layer]) : [selected];
  return groups
    .filter((group) => group.length)
    .map((group) => selection(group, viewport));
}

function selection(group: Layer[], viewport?: Types.IViewport) {
  const [{ source, labels }] = group;
  const indices = [...new Set(labels.values())];
  // A single ordinary labelmap needs no copy or relabeling.
  const direct =
    group.length === 1 && [...labels].every(([value, id]) => value === id);
  const combine = (length: number) =>
    Math.max(...indices) <= 255
      ? new Uint8Array(length)
      : new Uint32Array(length);
  function add(output: Uint8Array | Uint32Array, layer: Layer, pixels: Pixels) {
    if (pixels?.length !== output.length)
      throw new Error('Selected labelmaps do not share a grid');
    for (let i = 0; i < output.length; i++) {
      if (pixels[i]) {
        const index = layer.labels.get(pixels[i]);
        if (index) output[i] = index;
      }
    }
  }

  // A stack can cover only part of a series. Join the frames by their
  // references, irrespective of layer order and the order of the slices.
  type Frame = { imageId: string; layer: Layer };
  const frames = new Map<string, Frame[]>();
  function stack(only?: Set<string>) {
    const byReference = new Map<string, Frame[]>();
    const coverage = group.map((layer) => {
      const refs = new Set<string>();
      const images = getLabelmapFrames(layer.source);
      forEachLabelmapImageReference(images, (referenceId, imageId) => {
        if (only && !only.has(referenceId)) return;
        const entries = byReference.get(referenceId) ?? [];
        entries.push({ imageId, layer });
        byReference.set(referenceId, entries);
        refs.add(referenceId);
      });
      return refs.size;
    });
    const imageIds: string[] = [];
    const references: string[] = [];
    for (const [ref, entries] of byReference) {
      const { imageId } = entries[0];
      imageIds.push(imageId);
      references.push(ref === imageId ? undefined : ref);
      frames.set(imageId, entries);
    }
    return {
      imageIds,
      references,
      sparse: coverage.some((n) => n !== byReference.size),
    };
  }

  return {
    source,
    indices,
    stack,
    volume(pixels: Pixels, geometry) {
      if (direct) return pixels;
      const output = combine(pixels.length);
      add(output, group[0], pixels);
      for (const layer of group.slice(1)) {
        const volume = getOrCreateLabelmapVolume(layer.source);
        if (!volume || !aligned(volume, geometry))
          throw new Error('Selected labelmaps do not share a grid');
        const phase = getDynamicLabelmapDimensionGroup(volume, viewport);
        // This layer has no voxels at the phase on display.
        if (!phase && isDynamicLabelmapVolume(volume)) continue;
        const manager = phase?.voxelManager ?? volume.voxelManager;
        add(output, layer, manager.getCompleteScalarDataArray());
      }
      return output;
    },
    /**
     * Copies of the slices on which the segments have voxels, by their number.
     *
     * @param voxelManager - the volume of the first layer
     * @returns undefined when no image of that volume is in the cache
     */
    maskedSlices(voxelManager: VolumeVoxels, geometry) {
      const [columns, rows, count] = voxelManager.dimensions;
      const size = columns * rows;
      if (group.length === 1) {
        // Search for what is stored, and relabel only the slices that have it.
        const stored =
          direct || indices.includes(0)
            ? indices
            : [...labels.keys()].filter(Boolean);
        const masked = copyMaskedSlices(
          createSliceReader(voxelManager),
          count,
          stored
        );
        if (!direct)
          masked?.forEach((pixels, k) =>
            masked.set(k, this.volume(pixels, geometry) as Uint8Array)
          );
        return masked;
      }
      // Several layers join as whole volumes.
      const stored = voxelManager.getCompleteScalarDataArray();
      if (!stored.length) return;
      const joined = this.volume(stored, geometry) as Uint8Array | Uint32Array;
      return copyMaskedSlices(
        (k) => joined.subarray(k * size, (k + 1) * size),
        count,
        indices
      );
    },
    slice(pixels: Pixels, imageId: string) {
      const entries = frames.get(imageId) ?? [{ imageId, layer: group[0] }];
      if (direct && entries.length === 1) return pixels;
      const output = combine(pixels.length);
      for (const entry of entries) {
        if (entry.imageId === imageId) {
          add(output, entry.layer, pixels);
          continue;
        }
        const image = cache.getImage(entry.imageId);
        if (!isSameImagePlane(cache.getImage(imageId), image))
          throw new Error('Selected labelmaps do not share a grid');
        add(output, entry.layer, image.getPixelData());
      }
      return output;
    },
  };
}

const IMAGE_PLANE_TOLERANCE = 1e-3;

/** Whether two images lie on one plane with one pixel grid. */
export function isSameImagePlane(
  segImage: Types.IImage,
  image: Types.IImage
): boolean {
  if (!image) {
    return false;
  }

  const a = utilities.getImageDataMetadata(segImage);
  const b = utilities.getImageDataMetadata(image);

  return (
    a.dimensions[0] === b.dimensions[0] &&
    a.dimensions[1] === b.dimensions[1] &&
    utilities.isEqual(a.origin, b.origin, IMAGE_PLANE_TOLERANCE) &&
    utilities.isEqual(a.direction, b.direction, IMAGE_PLANE_TOLERANCE) &&
    utilities.isEqual(a.spacing, b.spacing, IMAGE_PLANE_TOLERANCE)
  );
}

function aligned(volume: Types.IImageVolume, geometry) {
  const matches = (a: ArrayLike<number>, b: ArrayLike<number>) =>
    a.length === b.length &&
    Array.from(a).every((value, i) => Math.abs(value - b[i]) < 1e-4);
  return (
    matches(volume.dimensions, geometry.getDimensions()) &&
    matches(volume.origin, geometry.getOrigin()) &&
    matches(volume.spacing, geometry.getSpacing()) &&
    matches(volume.direction, geometry.getDirection())
  );
}
