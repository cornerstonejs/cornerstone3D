import { coreLog } from '../../../utilities/logger';
import { isImageDisplaySet, labelmapDescriptor } from '../displaySetAccess';
import type {
  PlanarDisplaySetDescriptor,
  PlanarMountedDisplaySet,
  PlanarMountOptions,
} from './PlanarViewportTypes';

const log = coreLog.getLogger('RenderingEngine', 'PlanarViewport');

// A derived slice may have no registry entry or cached image. Carry its
// mount through getDisplaySets without serializing pixels or vtk objects.
export const localImage = Symbol('localImage');

export type OverlayOptions = PlanarMountOptions & {
  [localImage]?: { id: string; descriptor: PlanarDisplaySetDescriptor };
};

export function overlayDescriptor(
  displaySetId: string,
  options: OverlayOptions,
  role = options.role
) {
  const image = options[localImage];
  if (!image && !options.segmentationOverlay) return;
  if (role !== 'overlay') {
    throw new Error(
      'A segmentation overlay cannot replace the source display set'
    );
  }
  if (image) {
    if (image.id !== displaySetId)
      throw new Error('A derived image belongs to a different display set');
    return image.descriptor;
  }
  return labelmapDescriptor(options.volumeId, options.segmentationOverlay);
}

export function isPlanarDisplaySetDescriptor(
  value: unknown
): value is PlanarDisplaySetDescriptor {
  if (!isImageDisplaySet(value) || value.imageIds.length === 0) {
    return false;
  }

  return value.volumeId === undefined || typeof value.volumeId === 'string';
}

/**
 * The index of the image that the `initialViewReference` of a source names,
 * when it is one of the images of the display set, so the first image that a
 * stack loads is that image, as `setViewReference` shows it.
 */
export function getImageIdIndexOfInitialViewReference(
  imageIds: string[],
  options: PlanarMountOptions
): number | undefined {
  const referencedImageId = options.initialViewReference?.referencedImageId;

  if (options.role !== 'source' || !referencedImageId) {
    return;
  }

  const index = imageIds.indexOf(referencedImageId);

  return index >= 0 ? index : undefined;
}

let warnedOfMountMode = false;

/**
 * Warns once on the page when a mount passes `mode`, an option of the 6.0
 * betas that 6.0 ignores: the application says what a pane shows and where,
 * and the library decides whether it draws the images or their volume.
 */
export function warnOfMountMode(options: PlanarMountOptions): void {
  if (warnedOfMountMode || !options || !('mode' in options)) {
    return;
  }

  warnedOfMountMode = true;
  log.warn(
    '[PlanarViewport] A mount passes "mode", which 6.0 ignores: a planar viewport decides by itself whether it draws the images of a display set or their volume. Delete the option; to show another plane, name its orientation in the mount options or in the viewport options'
  );
}

/**
 * The options that a mount keeps: the options that it was given, without
 * the appearance (applied once, at the mount) and, on the volume path, with
 * the id of the volume that it shows in place of the `volumeId` that it was
 * given. A display set that is drawn from its images shows no volume, so
 * its options name none.
 */
export function getMountedOptions(
  options: PlanarMountOptions,
  onVolumePath: boolean,
  volumeId: string | undefined
): PlanarMountedDisplaySet['options'] {
  const mounted: PlanarMountOptions = { ...options };

  delete mounted.appearance;
  delete mounted.segmentationOverlay;
  delete mounted.volumeId;

  if (onVolumePath && volumeId) {
    mounted.volumeId = volumeId;
  }

  return mounted;
}

/**
 * Whether a display set that is no source is drawn from its own volume, when
 * its images form one, whatever the path of the source: a display set
 * registered with its image ids, as the PT of a fusion. Its slice is cut on
 * its own voxel grid at the plane of the source image on display, so it is
 * placed by its position and not by its index in a list; a source drawn from
 * its images keeps that path. An overlay registered with its image
 * (`addImages`, as the labelmap image of a slice) is drawn as that image on
 * either path, and an image overlay in world coordinates too.
 */
export function drawsFromOwnVolume(
  dataSet: PlanarDisplaySetDescriptor,
  role: PlanarMountOptions['role']
): boolean {
  return (
    role !== 'source' &&
    !dataSet.image &&
    !dataSet.imageData &&
    !dataSet.useWorldCoordinateImageData
  );
}

/**
 * The order in which `setDisplaySets` loads its entries: the source first,
 * then the others in their order.
 */
export function getSourceFirstOrder(
  count: number,
  sourceIndex: number
): number[] {
  const order = Array.from({ length: count }, (_, index) => index);

  return sourceIndex > 0
    ? [sourceIndex, ...order.filter((index) => index !== sourceIndex)]
    : order;
}
