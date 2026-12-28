import { Enums, utilities as csUtils, type Types } from '@cornerstonejs/core';
import { getViewportFraming } from './viewportFraming';
import { getImageIdAtPoint } from '../internal/imageAtPoint';
import { hasNoDisplaySet } from '../internal/viewportDrawing';

/**
 * The full depth in mm that a viewport's slab shows, or undefined when the
 * viewport shows no slab of its own.
 *
 * Read the reference of the displayed plane. This keeps editing and
 * annotation statistics on the same physical interval as rendering.
 */
export function getViewSlabDepthOfViewport(
  viewport: Types.IViewport
): number | undefined {
  return viewport.getViewReference?.()?.planeRestriction
    ?.referencePlaneThickness;
}

/**
 * Navigates a viewport to a focal point via its view reference.
 * Native PLANAR has no setCamera; navigating by view reference snaps to the
 * nearest slice along the view-plane normal. Where a planar viewport draws
 * its images as they are, it goes to the image nearest to the point when one
 * lies within a slice of it; `navigatePlanarViewportToPoint` goes to the
 * nearest image wherever the point lies.
 */
export function jumpToFocalPoint(
  viewport: Types.IViewport,
  cameraFocalPoint: Types.Point3
): void {
  viewport.setViewReference({ cameraFocalPoint } as Types.ViewReference);
}

/**
 * Navigates a planar viewport so its displayed slice passes through (or as
 * close as possible to) the given world point, the same way whether it draws
 * its images as they are or cuts its slices from their volume:
 *
 * - in the plane of the images it goes to the image whose plane is closest
 *   to the point (`getImageIdAtPoint`), by the image that it names;
 * - in another plane it goes to the slice through the point
 *   (`cameraFocalPoint`), with the pan untouched.
 *
 * Only the distance of the point along the view counts, so a point beside the
 * data goes to the slice of its plane. A point before the first or past the
 * last slice goes to the first or the last slice.
 *
 * Returns true when a navigation was issued. A viewport with nothing mounted
 * gives false.
 */
export function navigatePlanarViewportToPoint(
  viewport: Types.IViewport,
  worldPoint: Types.Point3
): boolean {
  if (
    typeof viewport.setViewReference !== 'function' ||
    hasNoDisplaySet(viewport)
  ) {
    return false;
  }

  if (
    viewport.type === Enums.ViewportType.PLANAR &&
    csUtils.isInAcquisitionPlane(viewport)
  ) {
    let referencedImageId: string | undefined;

    try {
      referencedImageId = getImageIdAtPoint(viewport, worldPoint);
    } catch {
      return false;
    }

    if (!referencedImageId) {
      return false;
    }

    viewport.setViewReference({ referencedImageId } as Types.ViewReference);
    return true;
  }

  viewport.setViewReference({
    cameraFocalPoint: [worldPoint[0], worldPoint[1], worldPoint[2]],
  } as Types.ViewReference);
  return true;
}

export interface NativeSourceProperties {
  /** VOI/LUT properties read via getDisplaySetAppearance. */
  properties: Record<string, unknown>;
  rotation?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
  currentImageId?: string;
}

/**
 * Reads the VOI/LUT properties, the rotation and flips of the framing and the
 * current image id from a source viewport, which has none of the legacy
 * getProperties and getCamera calls.
 */
export function getNativeSourceProperties(
  viewport: Types.IViewport
): NativeSourceProperties {
  if (!csUtils.viewportSupportsDisplaySetAppearance(viewport)) {
    return { properties: {} };
  }
  const sourceDisplaySetId = viewport.getSourceDisplaySetId();
  const properties = {
    ...((sourceDisplaySetId
      ? (viewport.getDisplaySetAppearance(sourceDisplaySetId) as Record<
          string,
          unknown
        >)
      : {}) ?? {}),
  } as Record<string, unknown>;
  // Viewports expose the VOI LUT function as `voiLUTFunction`, but the
  // legacy viewport `setProperties` (used by the Magnify loupes) reads the
  // uppercase `VOILUTFunction`. Bridge the casing so a sigmoid source does not
  // silently render the loupe with a linear LUT.
  const voiLUTFunction = properties.VOILUTFunction ?? properties.voiLUTFunction;
  if (voiLUTFunction !== undefined) {
    properties.VOILUTFunction = voiLUTFunction;
  }
  const framing = (getViewportFraming(viewport) ?? {}) as {
    rotation?: number;
    flipHorizontal?: boolean;
    flipVertical?: boolean;
  };
  return {
    properties,
    rotation: framing.rotation,
    flipHorizontal: framing.flipHorizontal,
    flipVertical: framing.flipVertical,
    currentImageId: viewport.getCurrentImageId(),
  };
}
