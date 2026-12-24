import { segmentationPlace } from './segmentationPlace';
import {
  cache,
  displaySetRegistry,
  Enums,
  type Types,
  utilities,
} from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { getLabelmaps } from '../labelmapModel/labelmapLayerStore';
import { getUnevenFramesForViewport } from '../labelmapModel/unevenLabelmapFrames';
import { StackLabelmapImageReferences } from '../labelmapModel/stackLabelmapImageReferences';
import {
  getSourceRenderPlanLayer,
  getRenderPlanLayer,
  isGpuDrawnVolumeSlice,
  isImageLayer,
  isVolumeLayer,
} from '../../../utilities/viewport/getRenderPlanLayer';

const DIRECTION_ALIGNMENT_TOLERANCE = 0.999;
export type VolumeViewportLabelmapImageMapperState = {
  key: string;
  sliceIndex: number;
  supported: boolean;
};

type SliceCamera = Pick<Types.ICamera, 'viewPlaneNormal' | 'viewUp'> &
  Partial<Pick<Types.ICamera, 'focalPoint'>>;

type SliceViewport = Types.IViewport & {
  canvas?: HTMLCanvasElement;
  getCurrentImageIdIndex?: () => number;
  getResolvedView?: () => { toICamera?: () => SliceCamera } | undefined;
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
 * nearest voxel). A labelmap referencing another series takes this path
 * even if both reconstructions have identical planes. Only a labelmap made
 * on these images keeps its frame pairing (see `isMadeOnStack`).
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

/**
 * Whether a planar viewport cuts its source from a volume, and can lay slices
 * of a labelmap over it: with WebGL each labelmap. The canvas draws a labelmap
 * from its volume, so there it is only one whose frames make no volume.
 */
function laysLabelmapOverVolumeSlice(
  viewport: Types.IViewport,
  segmentation: Segmentation | undefined
): viewport is SliceViewport {
  if (isPlanarVolumeSliceViewport(viewport)) {
    return true;
  }

  return (
    !!segmentation?.representationData?.Labelmap &&
    viewport.type === Enums.ViewportType.PLANAR &&
    isVolumeLayer(viewport, getSourceRenderPlanLayer(viewport)) &&
    getLabelmaps(segmentation).some((layer) =>
      getUnevenFramesForViewport(layer, viewport)
    )
  );
}

function getLabelmapImageMapperCamera(
  viewport: Types.IViewport
): SliceCamera | undefined {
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

function isPoint3Like(value: unknown): value is Types.Point3 {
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
 * (`cutsLabelmapOfOtherImages`), or one that draws a slice of a volume on the
 * canvas when the labelmap makes no volume (`laysLabelmapOverVolumeSlice`).
 */
export function canRenderVolumeViewportLabelmapAsImage(
  viewport: Types.IViewport,
  segmentation?: Segmentation
): viewport is SliceViewport {
  if (!laysLabelmapOverVolumeSlice(viewport, segmentation)) {
    return cutsLabelmapOfOtherImages(viewport, segmentation);
  }

  return sourceSlabThickness(viewport, segmentation) === 0;
}

/**
 * The state of the labelmap slice images of a viewport that draws its source
 * from its images: they show the plane of the image on display, which the
 * camera of the viewport reaches once that image is shown, after the request
 * that scrolls to it. Its key changes with that plane, so the slices are cut
 * again when the image arrives. Oblique cuts also follow the screen grid.
 */
function getImagesViewportLabelmapImageMapperState(
  viewport: SliceViewport,
  segmentation: Segmentation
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

  return {
    key: `supported:images:${planeKey(camera, sliceIndex)}${screenKey(viewport, camera, segmentation)}`,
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
  if (!laysLabelmapOverVolumeSlice(viewport, segmentation)) {
    return cutsLabelmapOfOtherImages(viewport, segmentation)
      ? getImagesViewportLabelmapImageMapperState(
          compatibilityViewport,
          segmentation
        )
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

  const sliceIndex = compatibilityViewport.getCurrentImageIdIndex?.();
  const slabThickness = sourceSlabThickness(viewport, segmentation);
  const key = planeKey(camera, sliceIndex);

  if (slabThickness > 0) {
    return {
      key: `unsupported:slab:${slabThickness.toFixed(3)}:${key}`,
      sliceIndex: sliceIndex ?? NaN,
      supported: false,
    };
  }

  return {
    key: `supported:${key}${screenKey(viewport, camera, segmentation)}`,
    sliceIndex: sliceIndex ?? NaN,
    supported: true,
  };
}

// An oblique mask is sampled at screen pixels, so its grid follows pan,
// rotation and zoom. Aligned masks reuse their original voxel grid.
function screenKey(
  viewport: SliceViewport,
  camera: SliceCamera,
  segmentation?: Segmentation
) {
  const canvas = viewport.canvas;
  if (!segmentation || !canvas?.width || !canvas.height) return '';
  const oblique = getLabelmaps(segmentation).some((layer) => {
    const id = layer.volumeId ?? layer.geometryVolumeId;
    const volume = id && cache.getVolume(id);
    return (
      volume &&
      utilities.getExactSliceAxis(volume, camera.viewPlaneNormal) === undefined
    );
  });
  if (!oblique) return '';
  const corners = [
    ...viewport.canvasToWorld([0, 0]),
    ...viewport.canvasToWorld([
      canvas.clientWidth || canvas.width,
      canvas.clientHeight || canvas.height,
    ]),
  ];
  return `:${canvas.width}x${canvas.height}:${corners.map((v) => v.toFixed(6)).join(',')}`;
}

// The source slice index can stay fixed while the plane crosses a mask
// voxel boundary. Its signed distance changes on scroll, but stays fixed
// through in-plane pan, rotation and zoom. Round only camera noise.
function planeKey(camera: SliceCamera, sliceIndex: number) {
  const normal = vec3.normalize([0, 0, 0], camera.viewPlaneNormal);
  const orientation = Array.from(normal, (value) => value.toFixed(6)).join(',');
  const depth = isPoint3Like(camera.focalPoint)
    ? vec3.dot(camera.focalPoint, normal).toFixed(6)
    : (sliceIndex ?? 0);
  return `${orientation}:${depth}`;
}

export { DIRECTION_ALIGNMENT_TOLERANCE };
