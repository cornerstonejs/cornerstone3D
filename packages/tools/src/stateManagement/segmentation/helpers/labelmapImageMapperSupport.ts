import { Enums, type Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { getLabelmaps } from '../labelmapModel/labelmapLayerStore';
import { StackLabelmapImageReferences } from '../labelmapModel/stackLabelmapImageReferences';
import {
  getSourceRenderPlanLayer,
  isGpuDrawnVolumeSlice,
  isImageLayer,
  isVolumeLayer,
} from '../../../utilities/viewport/getRenderPlanLayer';

const DIRECTION_ALIGNMENT_TOLERANCE = 0.999;
const MINIMUM_SLAB_THICKNESS = 0.1;
const SLAB_THICKNESS_EPSILON = 1e-3;
export const LABELMAP_IMAGE_MAPPER_URL_PARAM = 'labelmapImageMapper';

export type VolumeViewportLabelmapImageMapperState = {
  key: string;
  sliceIndex: number;
  supported: boolean;
};

type ViewportLabelmapImageMapperCompatibilityViewport = Types.IViewport<
  object,
  { blendMode?: Enums.BlendModes; slabThickness?: number }
> & {
  getCurrentImageIdIndex?: () => number;
  getDisplaySetAppearance?: (displaySetId: string) => {
    blendMode?: Enums.BlendModes;
    slabThickness?: number;
  };
  getDefaultActor?: () => Types.ActorEntry | undefined;
  getSourceDisplaySetId?: () => string | undefined;
  getVolumeId?: () => string | undefined;
  getResolvedView?: () =>
    | {
        toICamera?: () => Pick<Types.ICamera, 'viewPlaneNormal' | 'viewUp'>;
      }
    | undefined;
  type?: string;
};

function isPlanarGpuVolumeSliceViewport(
  viewport: Types.IViewport
): viewport is ViewportLabelmapImageMapperCompatibilityViewport {
  const compatibilityViewport =
    viewport as ViewportLabelmapImageMapperCompatibilityViewport;

  if (compatibilityViewport.type !== Enums.ViewportType.PLANAR) {
    return false;
  }

  const layer = getSourceRenderPlanLayer(viewport);

  return layer?.reslice === 'texture3d' && layer.draw === 'webgl';
}

/**
 * Whether a planar next viewport draws its source as a slice of a volume
 * read on the CPU and drawn by WebGL (`draw: 'webgl'` and a `reslice` other
 * than `'texture3d'` in its render plan, on its volume: `isVolumeLayer`).
 * Such a viewport makes no 3D texture for its source, so while
 * it shows no slab a labelmap on it is drawn as labelmap slice images with no
 * flag needed. With a slab the labelmap takes the plan it takes on the GPU
 * volume path with that slab.
 */
export function isPlanarCpuSliceViewport(
  viewport: Types.IViewport
): viewport is ViewportLabelmapImageMapperCompatibilityViewport {
  const compatibilityViewport =
    viewport as ViewportLabelmapImageMapperCompatibilityViewport;

  if (compatibilityViewport.type !== Enums.ViewportType.PLANAR) {
    return false;
  }

  const layer = getSourceRenderPlanLayer(viewport);

  return (
    layer?.draw === 'webgl' &&
    layer.reslice !== 'texture3d' &&
    isVolumeLayer(viewport, layer)
  );
}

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
 * Whether a planar viewport draws its source from its images with WebGL
 * (`draw: 'webgl'` and the layer drawn from its images, `isImageLayer`).
 */
function isPlanarImagesViewport(viewport: Types.IViewport): boolean {
  if (
    (viewport as ViewportLabelmapImageMapperCompatibilityViewport).type !==
    Enums.ViewportType.PLANAR
  ) {
    return false;
  }

  const layer = getSourceRenderPlanLayer(viewport);

  return layer?.draw === 'webgl' && isImageLayer(viewport, layer);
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

/**
 * Whether a planar next viewport draws its source as a slice of a volume, on
 * the GPU volume path or cut on the CPU, so that a labelmap on it can be
 * drawn as labelmap slice images.
 */
function isPlanarVolumeSliceViewport(
  viewport: Types.IViewport
): viewport is ViewportLabelmapImageMapperCompatibilityViewport {
  return (
    isPlanarGpuVolumeSliceViewport(viewport) ||
    isPlanarCpuSliceViewport(viewport)
  );
}

function getPlanarVolumeSliceMapper(
  viewport: ViewportLabelmapImageMapperCompatibilityViewport
) {
  return viewport.getDefaultActor?.()?.actor?.getMapper?.() as
    | {
        getBlendMode?: () => Enums.BlendModes;
        getSlabThickness?: () => number;
      }
    | undefined;
}

function getLabelmapImageMapperCamera(
  viewport: Types.IViewport
): Pick<Types.ICamera, 'viewPlaneNormal' | 'viewUp'> | undefined {
  const compatibilityViewport =
    viewport as ViewportLabelmapImageMapperCompatibilityViewport;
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

function getPlanarVolumeAppearance(
  viewport: ViewportLabelmapImageMapperCompatibilityViewport
) {
  if (!viewport.getDisplaySetAppearance) {
    return;
  }

  const primaryDisplaySetId = getSourceRenderPlanLayer(viewport)?.displaySetId;

  return primaryDisplaySetId
    ? viewport.getDisplaySetAppearance(primaryDisplaySetId)
    : undefined;
}

/**
 * The slab thickness that a viewport shows. A viewport that samples its slice
 * on the CPU keeps the slab only in the appearance of its source, since its
 * image mapper has no slab.
 */
function getCompatibilitySlabThickness(viewport: Types.IViewport): number {
  if (isPlanarCpuSliceViewport(viewport)) {
    return (
      getPlanarVolumeAppearance(viewport)?.slabThickness ??
      MINIMUM_SLAB_THICKNESS
    );
  }

  if (!isPlanarGpuVolumeSliceViewport(viewport)) {
    return MINIMUM_SLAB_THICKNESS;
  }

  const mapperSlabThickness =
    getPlanarVolumeSliceMapper(viewport)?.getSlabThickness?.();

  if (typeof mapperSlabThickness === 'number') {
    return mapperSlabThickness;
  }

  return (
    getPlanarVolumeAppearance(viewport)?.slabThickness ?? MINIMUM_SLAB_THICKNESS
  );
}

export function isSliceRenderingEnabled(options?: {
  useSliceRendering?: boolean;
}): boolean {
  if (options?.useSliceRendering) {
    return true;
  }

  if (typeof window === 'undefined') {
    return false;
  }

  const params = new URLSearchParams(window.location.search);

  if (!params.has(LABELMAP_IMAGE_MAPPER_URL_PARAM)) {
    return false;
  }

  const value = params.get(LABELMAP_IMAGE_MAPPER_URL_PARAM);

  if (value === null || value === '') {
    return true;
  }

  const normalizedValue = value.trim().toLowerCase();

  return (
    normalizedValue !== '0' &&
    normalizedValue !== 'false' &&
    normalizedValue !== 'off'
  );
}

/**
 * Whether a labelmap is drawn as labelmap slice images: when the
 * `useSliceRendering` option or the URL flag asks for it, when the
 * segmentation mixes stack and volume labelmap layers, on a viewport that
 * samples the slice of its source on the CPU (`isPlanarCpuSliceViewport`)
 * while it shows no slab, and on a viewport that draws its source from its
 * images for a labelmap of other images (`cutsLabelmapOfOtherImages`).
 */
export function shouldUseSliceRendering(
  segmentation?: Segmentation,
  options?: {
    useSliceRendering?: boolean;
  },
  viewport?: Types.IViewport
): boolean {
  if (isSliceRenderingEnabled(options)) {
    return true;
  }

  if (
    viewport &&
    isPlanarCpuSliceViewport(viewport) &&
    canRenderVolumeViewportLabelmapAsImage(viewport)
  ) {
    return true;
  }

  if (viewport && cutsLabelmapOfOtherImages(viewport, segmentation)) {
    return true;
  }

  if (!segmentation?.representationData?.Labelmap) {
    return false;
  }

  const layers = getLabelmaps(segmentation);

  return (
    layers.length > 1 && layers.some((layer) => layer.storageKind === 'stack')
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
): viewport is ViewportLabelmapImageMapperCompatibilityViewport {
  if (!isPlanarVolumeSliceViewport(viewport)) {
    return cutsLabelmapOfOtherImages(viewport, segmentation);
  }

  const slabThickness = getCompatibilitySlabThickness(viewport);

  return slabThickness <= MINIMUM_SLAB_THICKNESS + SLAB_THICKNESS_EPSILON;
}

/**
 * The state of the labelmap slice images of a viewport that draws its source
 * from its images: they show the plane of the image on display, which the
 * camera of the viewport reaches once that image is shown, after the request
 * that scrolls to it. Its key changes with that plane, so the slices are cut
 * again when the image arrives, and not at a pan or a zoom.
 */
function getImagesViewportLabelmapImageMapperState(
  viewport: ViewportLabelmapImageMapperCompatibilityViewport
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
  const compatibilityViewport =
    viewport as ViewportLabelmapImageMapperCompatibilityViewport;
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
  const slabThickness = getCompatibilitySlabThickness(viewport);

  // The planar slice image lies in world coordinates and does not depend on
  // viewUp, so a turn of the view in its own plane needs no new slice.
  const orientationKey = normalizedNormal
    .map((value) => value.toFixed(3))
    .join(',');

  if (slabThickness > MINIMUM_SLAB_THICKNESS + SLAB_THICKNESS_EPSILON) {
    return {
      key: `unsupported:slab:${slabThickness.toFixed(3)}:${orientationKey}`,
      sliceIndex: sliceIndex ?? NaN,
      supported: false,
    };
  }

  if (!isGpuDrawnVolumeSlice(viewport, getSourceRenderPlanLayer(viewport))) {
    return {
      key: `unsupported:renderMode:${orientationKey}`,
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
