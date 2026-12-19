import {
  cache,
  ImageVolume,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { getDrawnVolumeIds } from '../../../internal/viewportDrawing';
import { forEachLabelmapImageReference } from './labelmapImageIdMapping';

// An explicitly reconstructed series can have a missing or displaced slice.
// Its sampling grid belongs to the reconstruction. Native edits and exports
// must continue to use the original positions of the individual mask frames.
const projections = new WeakMap<
  Types.IImageVolume,
  WeakSet<Types.IImageVolume>
>();
const warned = new WeakMap<Types.IViewport, WeakSet<LabelmapLayer>>();

export function isReconstruction(volume: Types.IImageVolume) {
  return projections.has(volume);
}

function sameNumbers(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  count: number
) {
  if (!(a?.length >= count && b?.length >= count)) return false;
  for (let i = 0; i < count; i++) {
    if (!(Math.abs(a[i] - b[i]) <= 1e-5)) return false;
  }
  return true;
}

export function samePlane(maskId: string, sourceId: string) {
  const mask = metaData.get('imagePlaneModule', maskId);
  const source = metaData.get('imagePlaneModule', sourceId);
  return (
    mask &&
    source &&
    mask.frameOfReferenceUID === source.frameOfReferenceUID &&
    mask.rows === source.rows &&
    mask.columns === source.columns &&
    sameNumbers(mask.imagePositionPatient, source.imagePositionPatient, 3) &&
    sameNumbers(
      mask.imageOrientationPatient,
      source.imageOrientationPatient,
      6
    ) &&
    sameNumbers(mask.pixelSpacing, source.pixelSpacing, 2)
  );
}

const sameGrids = new WeakMap<
  Types.IImageVolume,
  WeakSet<Types.IImageVolume>
>();

/** Whether a pane draws a volume of `sources`, in order, on the grid of
 * `volume`. Its slice k then shows the image of frame k of `volume`. A pane
 * that draws the images as they are does not, though it has their volume. */
export function drawsSameGrid(
  volume: Types.IImageVolume,
  sources: string[],
  viewport?: Types.IViewport
): boolean {
  const ids = getDrawnVolumeIds(viewport);
  if (!ids?.length) return false;
  let matches = sameGrids.get(volume);
  for (const id of ids) {
    const source = cache.getVolume(id);
    if (!source || source.isDynamicVolume?.()) continue;
    if (matches?.has(source)) return true;
    if (
      source.imageIds?.length === sources.length &&
      source.imageIds.every((imageId, k) => imageId === sources[k]) &&
      sameNumbers(source.origin, volume.origin, 3) &&
      sameNumbers(source.direction, volume.direction, 9) &&
      sameNumbers(source.spacing, volume.spacing, 3) &&
      sameNumbers(source.dimensions, volume.dimensions, 3)
    ) {
      if (!matches) {
        matches = new WeakSet();
        sameGrids.set(volume, matches);
      }
      matches.add(source);
      return true;
    }
  }
  return false;
}

/** Only a complete, one-to-one match can share a source's reconstruction.
 * A cached volume in a different pane must never change this pane's mask.
 * ImageVolume reads the original images by ID, so there is no pixel copy. */
export function reconstructionForViewport(
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  cached?: Types.IImageVolume
): Types.IImageVolume | undefined {
  const ids = getDrawnVolumeIds(viewport);
  if (!ids?.length || !layer.imageIds?.length) return;
  const checked = projections.get(cached);
  let byReference: Map<string, string>;
  for (const id of ids) {
    const source = cache.getVolume(id);
    if (
      !source ||
      source.isDynamicVolume?.() ||
      source.imageIds?.length !== layer.imageIds.length ||
      source.dimensions?.[2] !== layer.imageIds.length
    )
      continue;
    if (checked?.has(source)) return cached;
    if (!byReference) {
      byReference = new Map();
      forEachLabelmapImageReference(layer, (ref, mask) =>
        byReference.set(ref, mask)
      );
      if (byReference.size !== layer.imageIds.length) break;
    }
    const imageIds = source.imageIds.map((ref) => byReference.get(ref));
    if (
      new Set(imageIds).size !== imageIds.length ||
      !imageIds.every((mask, k) => mask && samePlane(mask, source.imageIds[k]))
    )
      continue;
    if (cached) {
      if (
        imageIds.every((mask, k) => mask === cached.imageIds[k]) &&
        sameNumbers(source.origin, cached.origin, 3) &&
        sameNumbers(source.direction, cached.direction, 9) &&
        sameNumbers(source.spacing, cached.spacing, 3) &&
        sameNumbers(source.dimensions, cached.dimensions, 3)
      ) {
        checked.add(source);
        return cached;
      }
      continue;
    }
    const volumeId = layer.geometryVolumeId;
    const { dataType, metadata, dimensions } =
      utilities.generateVolumePropsFromImageIds(imageIds, volumeId);
    if (!sameNumbers(dimensions, source.dimensions, 3)) continue;
    const volume = new ImageVolume({
      volumeId,
      dataType,
      metadata,
      dimensions,
      origin: source.origin,
      spacing: source.spacing,
      direction: source.direction,
      imageIds,
      referencedImageIds: source.imageIds,
      referencedVolumeId: source.volumeId,
    });
    projections.set(volume, new WeakSet([source]));
    cache.putVolumeSync(volumeId, volume);
    return volume;
  }
  // Rendering and hit testing may both ask on every pointer move.
  let skipped = warned.get(viewport);
  if (!skipped) {
    skipped = new WeakSet();
    warned.set(viewport, skipped);
  }
  if (!skipped.has(layer)) {
    skipped.add(layer);
    utilities.logger.toolsLog
      .getLogger('labelmapReconstruction')
      .warn(
        'Cannot match every mask frame to the mounted reconstruction. Use the acquired images to view or edit this mask.'
      );
  }
}
