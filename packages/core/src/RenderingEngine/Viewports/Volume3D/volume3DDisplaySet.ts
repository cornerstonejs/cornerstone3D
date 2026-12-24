import {
  getDisplaySetDescriptor,
  getVolumeOrImageDisplaySet,
  isImageDisplaySet,
  labelmapDescriptor,
} from '../displaySetAccess';
import type {
  Volume3DDisplaySetDescriptor,
  Volume3DMountOptions,
} from './VolumeViewport3DTypes';

/** Keep the segmentation identity with its binding even across a round trip
 * through getDisplaySets(). Other viewports can use the same id independently.
 */
export function overlayDescriptor(
  displaySetId: string,
  options: Volume3DMountOptions
): Volume3DDisplaySetDescriptor | undefined {
  const overlay = options.segmentationOverlay;
  if (!overlay) return;
  if (options.role !== 'overlay') {
    throw new Error(
      'A segmentation overlay cannot replace the source display set'
    );
  }
  return options.volumeId
    ? labelmapDescriptor(options.volumeId, overlay)
    : { geometryId: displaySetId, reference: { ...overlay } };
}

/**
 * The registered display set of `displaySetId`: one with image ids, or a
 * geometry display set with a `geometryId` and no image ids.
 */
export function getVolume3DDisplaySet(
  displaySetId: string
): Volume3DDisplaySetDescriptor | undefined {
  const dataSet =
    getVolumeOrImageDisplaySet(displaySetId) ??
    getDisplaySetDescriptor(displaySetId);

  if (!isVolume3DDisplaySetDescriptor(dataSet)) {
    return;
  }

  return dataSet;
}

/**
 * Whether a registered value is a display set that a 3D viewport loads: a
 * record with image ids, or a record with a `geometryId` and no image ids.
 */
function isVolume3DDisplaySetDescriptor(
  value: unknown
): value is Volume3DDisplaySetDescriptor {
  if (!isImageDisplaySet(value) && !isGeometryDataSet(value)) {
    return false;
  }

  return (
    (value.geometryId === undefined || typeof value.geometryId === 'string') &&
    (value.volumeId === undefined || typeof value.volumeId === 'string') &&
    (value.geometryLoadOptions === undefined ||
      (typeof value.geometryLoadOptions === 'object' &&
        !Array.isArray(value.geometryLoadOptions)))
  );
}

/** Whether a registered value is a record that names a geometry and no images. */
function isGeometryDataSet(
  value: unknown
): value is Record<string, unknown> & { geometryId: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).geometryId === 'string' &&
    (value as Record<string, unknown>).imageIds === undefined
  );
}
