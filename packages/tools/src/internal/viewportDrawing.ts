/**
 * How a viewport draws what it shows, for the tools that must draw, read or
 * navigate the same way: a planar viewport draws the images of a display set
 * as they are or cuts its slices from their volume, and chooses by itself.
 * Core keeps the answer out of its declarations and exports: every viewport
 * has it at run time as the member `getCurrentMode`, which this module reads.
 *
 * Only rendering, reading pixels, navigation and cine timing ask it, and the
 * labelmap model, to find the frame whose picture a pane draws. What a
 * viewport shows is `viewport.getDisplaySets()`, its family `viewport.type`,
 * its plane `viewport.getViewReference()` and its volumes
 * `viewport.getVolumeIds()`, however it draws them; no selection or export
 * decision reads this module.
 *
 * - `stack`: a planar display set drawn from its images
 * - `volume`: a planar display set cut from its volume
 * - `volume3d`: a 3D viewport that renders a volume
 * - `geometry3d`: a 3D viewport whose source is a surface
 * - `video`, `wholeSlide`, `ecg`: the content of those families
 * - `empty`: nothing is mounted
 * - `unknown`: a family that does not say
 */
export type ViewportDrawing =
  | 'stack'
  | 'volume'
  | 'volume3d'
  | 'geometry3d'
  | 'video'
  | 'wholeSlide'
  | 'ecg'
  | 'empty'
  | 'unknown';

type DrawingReader = (displaySetId?: string) => ViewportDrawing;

/**
 * How a viewport draws its source, or one of its display sets on a planar
 * viewport; undefined for an object that is no viewport of Cornerstone.
 *
 * @param viewport - The viewport.
 * @param displaySetId - A display set of a planar viewport; the source when
 * not given.
 * @returns How it draws.
 */
export function getViewportDrawing(
  viewport: unknown,
  displaySetId?: string
): ViewportDrawing | undefined {
  const reader = (viewport as { getCurrentMode?: unknown } | undefined)
    ?.getCurrentMode;

  return typeof reader === 'function'
    ? (reader as DrawingReader).call(viewport, displaySetId)
    : undefined;
}

/**
 * Whether a viewport draws its source, or a display set, from a volume: a
 * planar display set cut from its volume, or a 3D viewport that renders one.
 */
export function drawsFromVolume(
  viewport: unknown,
  displaySetId?: string
): boolean {
  const drawing = getViewportDrawing(viewport, displaySetId);

  return drawing === 'volume' || drawing === 'volume3d';
}

/**
 * Whether a viewport draws from a volume itself, as slices cut from it or as
 * a texture, so that its pixels are the voxels of the volume: the display set
 * of that volume (`getDisplaySetIdForVolumeId`) is not drawn from its images.
 * `getVolumeId()` and `getVolumeIds()` also name the volume of images drawn
 * as they are, once the cache holds it.
 *
 * @param viewport - The viewport.
 * @param volumeId - The volume id.
 * @returns Whether the viewport draws from that volume.
 */
export function drawsVolume(viewport: unknown, volumeId: string): boolean {
  const displaySetId = (
    viewport as
      | { getDisplaySetIdForVolumeId?: (id: string) => string | undefined }
      | undefined
  )?.getDisplaySetIdForVolumeId?.(volumeId);

  return (
    displaySetId !== undefined &&
    getViewportDrawing(viewport, displaySetId) !== 'stack'
  );
}

/**
 * The volumes of `getVolumeIds()` that a viewport draws from
 * (`drawsVolume`), the source first; the labelmaps of segmentations are left
 * out.
 */
export function getDrawnVolumeIds(viewport: unknown): string[] {
  const volumeIds =
    (
      viewport as { getVolumeIds?: () => string[] } | undefined
    )?.getVolumeIds?.() ?? [];

  return volumeIds.filter((volumeId) => drawsVolume(viewport, volumeId));
}

/**
 * Whether a viewport has no display set mounted, by `getDisplaySets`, as an
 * application asks. An object that cannot say is not taken as empty.
 */
export function hasNoDisplaySet(viewport: unknown): boolean {
  const getDisplaySets = (
    viewport as { getDisplaySets?: () => unknown[] } | undefined
  )?.getDisplaySets;

  return (
    typeof getDisplaySets === 'function' &&
    !getDisplaySets.call(viewport)?.length
  );
}
