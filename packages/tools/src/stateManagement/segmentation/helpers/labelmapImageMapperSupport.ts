import { segmentationPlace } from './segmentationPlace';
import { displaySetRegistry, Enums, type Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { getLabelmaps } from '../labelmapModel/labelmapLayerStore';
import { StackLabelmapImageReferences } from '../labelmapModel/stackLabelmapImageReferences';
import {
  getSourceRenderPlanLayer,
  getRenderPlanLayer,
  isGpuDrawnVolumeSlice,
  isImageLayer,
} from '../../../utilities/viewport/getRenderPlanLayer';

const DIRECTION_ALIGNMENT_TOLERANCE = 0.999;
export type VolumeViewportLabelmapImageMapperState = {
  key: string;
  sliceIndex: number;
  supported: boolean;
};

type SliceViewport = Types.IViewport & {
  getCurrentImageIdIndex?: () => number;
  getResolvedView?: () =>
    | { toICamera?: () => Pick<Types.ICamera, 'viewPlaneNormal' | 'viewUp'> }
    | undefined;
};

/**
 * The labelmap images of the images of the stack of a viewport, by
 * segmentation, made again when the image ids of the stack or of the layers
 * change (`StackLabelmapImageReferences.isFor`).
 */
const stackReferencesByViewport = new WeakMap<
  object,
  Map<string, StackLabelmapImageReferences>
>();

/**
 * Whether the source follows the geometry of the frame on display.
 */
function isPlanarImagesViewport(viewport: Types.IViewport): boolean {
  if ((viewport as SliceViewport).type !== Enums.ViewportType.PLANAR) {
    return false;
  }

  const layer = getSourceRenderPlanLayer(viewport);

  return !!layer && isImageLayer(viewport, layer);
}

/**
 * Whether a planar viewport that draws its source from its images draws the
 * labelmap of a segmentation cut out of the labelmap volume at the plane of
 * the image on display, as a viewport that draws its source from a volume
 * does (`createPlanarSliceImageData`: a copy of a slice of voxels, else the
 * nearest voxel): the labelmap is of other images, as the segmentation of
 * another series of the frame of reference, none of whose images is made
 * on, lies on, or pairs by index with an image of the viewport
 * (`StackLabelmapImageReferences.isMadeOnStack`). A labelmap made on the
 * images of the viewport keeps the pairing of its images with them.
 */
export function cutsLabelmapOfOtherImages(
  viewport: Types.IViewport,
  segmentation: Segmentation | undefined
): boolean {
  if (
    !segmentation?.representationData?.Labelmap ||
    !isPlanarImagesViewport(viewport)
  ) {
    return false;
  }

  const stackImageIds =
    (viewport as { getImageIds?: () => string[] }).getImageIds?.() ?? [];
  const layers = getLabelmaps(segmentation);

  if (!stackImageIds.length || !layers.length) {
    return false;
  }

  let bySegmentation = stackReferencesByViewport.get(viewport);

  if (!bySegmentation) {
    bySegmentation = new Map();
    stackReferencesByViewport.set(viewport, bySegmentation);
  }

  let references = bySegmentation.get(segmentation.segmentationId);

  if (!references?.isFor(stackImageIds, layers)) {
    references = new StackLabelmapImageReferences(stackImageIds, layers);
    bySegmentation.set(segmentation.segmentationId, references);
  }

  return !references.isMadeOnStack();
}

function isPlanarVolumeSliceViewport(
  viewport: Types.IViewport
): viewport is SliceViewport {
  return (
    viewport.type === Enums.ViewportType.PLANAR &&
    isGpuDrawnVolumeSlice(viewport, getSourceRenderPlanLayer(viewport))
  );
}

function getLabelmapImageMapperCamera(
  viewport: Types.IViewport
): Pick<Types.ICamera, 'viewPlaneNormal' | 'viewUp'> | undefined {
  const compatibilityViewport = viewport as SliceViewport;
  const resolvedCamera = compatibilityViewport
    .getResolvedView?.()
    ?.toICamera?.();

  return isLabelmapImageMapperCamera(resolvedCamera)
    ? resolvedCamera
    : undefined;
}

function isLabelmapImageMapperCamera(
  camera: unknown
): camera is Pick<Types.ICamera, 'viewPlaneNormal' | 'viewUp'> {
  const candidate = camera as Partial<Types.ICamera> | undefined;

  return Boolean(
    candidate &&
      isPoint3Like(candidate.viewPlaneNormal) &&
      isPoint3Like(candidate.viewUp)
  );
}

function isPoint3Like(value: unknown): value is ArrayLike<number> {
  const candidate = value as ArrayLike<number> | undefined;

  return Boolean(
    candidate &&
      typeof candidate.length === 'number' &&
      candidate.length >= 3 &&
      Number.isFinite(Number(candidate[0])) &&
      Number.isFinite(Number(candidate[1])) &&
      Number.isFinite(Number(candidate[2]))
  );
}

/** A mask follows its own reference series in a fusion. A mask without
 * a mounted reference follows the source, as it does with one series. */
export function sourceSlabThickness(
  viewport: Types.IViewport,
  segmentation?: Segmentation
): number {
  const source = getSourceRenderPlanLayer(viewport);
  if (!source) return 0;
  const shown =
    segmentation && viewport.getDisplaySets?.({ includeSegmentations: false });
  if (!shown || shown.length < 2) return source.slab ?? 0;

  const place = segmentationPlace(segmentation);
  let reference = shown.find(
    ({ displaySetId }) => displaySetId === place.displaySetId
  );
  if (!reference && place.volumeId) {
    reference = shown.find(
      ({ options }) =>
        (options as { volumeId?: string })?.volumeId === place.volumeId
    );
  }
  if (!reference) {
    for (const id of [place.referencedImageId, place.volumeId]) {
      if (!id) continue;
      const ids = new Set(displaySetRegistry.findIds(id));
      reference = shown.find(({ displaySetId }) => ids.has(displaySetId));
      if (reference) break;
    }
  }
  return (
    getRenderPlanLayer(viewport, reference?.displaySetId)?.slab ??
    source.slab ??
    0
  );
}

/**
 * Whether a viewport can draw a labelmap as labelmap slice images cut at its
 * plane: a viewport that draws its source as a slice of a volume while it
 * shows no slab, and, for the labelmap of `segmentation`, a viewport that
 * draws its source from its images when that labelmap is of other images
 * (`cutsLabelmapOfOtherImages`).
 */
export function canRenderVolumeViewportLabelmapAsImage(
  viewport: Types.IViewport,
  segmentation?: Segmentation
): viewport is SliceViewport {
  if (!isPlanarVolumeSliceViewport(viewport)) {
    return cutsLabelmapOfOtherImages(viewport, segmentation);
  }

  return sourceSlabThickness(viewport, segmentation) === 0;
}

/**
 * The state of the labelmap slice images of a viewport that draws its source
 * from its images: they show the plane of the image on display, which the
 * camera of the viewport reaches once that image is shown, after the request
 * that scrolls to it. Its key changes with that plane, so the slices are cut
 * again when the image arrives, and not at a pan or a zoom.
 */
function getImagesViewportLabelmapImageMapperState(
  viewport: SliceViewport
): VolumeViewportLabelmapImageMapperState {
  const camera = viewport.getResolvedView?.()?.toICamera?.() as
    | Pick<Types.ICamera, 'focalPoint' | 'viewPlaneNormal' | 'viewUp'>
    | undefined;
  const sliceIndex = viewport.getCurrentImageIdIndex?.() ?? NaN;

  if (
    !isLabelmapImageMapperCamera(camera) ||
    !isPoint3Like(camera.focalPoint)
  ) {
    return { key: 'unsupported:camera', sliceIndex, supported: false };
  }

  const normal = vec3.normalize(
    vec3.create(),
    camera.viewPlaneNormal as unknown as vec3
  );
  const planeKey = vec3
    .dot(camera.focalPoint as unknown as vec3, normal)
    .toFixed(3);
  const orientationKey = Array.from(normal)
    .map((value) => value.toFixed(3))
    .join(',');

  return {
    key: `supported:images:${orientationKey}:${planeKey}`,
    sliceIndex,
    supported: true,
  };
}

/**
 * The state of the labelmap slice images of a viewport: whether it can draw
 * them, and a key that changes when they must be cut again. A viewport that
 * draws its source from its images has one for the labelmap of other images
 * of `segmentation` (`getImagesViewportLabelmapImageMapperState`).
 */
export function getVolumeViewportLabelmapImageMapperState(
  viewport: Types.IViewport,
  segmentation?: Segmentation
): VolumeViewportLabelmapImageMapperState {
  const compatibilityViewport = viewport as SliceViewport;
  if (!isPlanarVolumeSliceViewport(viewport)) {
    return cutsLabelmapOfOtherImages(viewport, segmentation)
      ? getImagesViewportLabelmapImageMapperState(compatibilityViewport)
      : {
          key: 'unsupported:viewport',
          sliceIndex: NaN,
          supported: false,
        };
  }

  const camera = getLabelmapImageMapperCamera(viewport);

  if (!camera) {
    return {
      key: 'unsupported:camera',
      sliceIndex: NaN,
      supported: false,
    };
  }

  const normalizedNormal = vec3.normalize(
    vec3.create(),
    camera.viewPlaneNormal as unknown as vec3
  ) as Types.Point3;
  const sliceIndex = compatibilityViewport.getCurrentImageIdIndex?.();
  const slabThickness = sourceSlabThickness(viewport, segmentation);

  // The planar slice image lies in world coordinates and does not depend on
  // viewUp, so a turn of the view in its own plane needs no new slice.
  const orientationKey = normalizedNormal
    .map((value) => value.toFixed(3))
    .join(',');

  if (slabThickness > 0) {
    return {
      key: `unsupported:slab:${slabThickness.toFixed(3)}:${orientationKey}`,
      sliceIndex: sliceIndex ?? NaN,
      supported: false,
    };
  }

  return {
    // Use the discrete slice index instead of focal-point-derived world position.
    // Zoom and pan can move camera/focal point without changing the extracted
    // labelmap slice, and using world position here causes redundant renders.
    key: `supported:${orientationKey}:${sliceIndex ?? 0}`,
    sliceIndex: sliceIndex ?? NaN,
    supported: true,
  };
}

export { DIRECTION_ALIGNMENT_TOLERANCE };
