import { cache, Enums, type Types, utilities } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { getLabelmaps } from '../labelmapModel/labelmapLayerStore';
import { getLabelmapVolumeOfPane } from '../labelmapModel/shownLabelmap';
import { cutsLabelmapOfOtherImages } from '../labelmapModel/stackLabelmapImageReferences';
import { sourceSlabThickness } from './sourceSlabThickness';
import {
  getSourceRenderPlanLayer,
  isGpuDrawnVolumeSlice,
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
 * from its volume, so there it is only one whose images make none for the pane
 * (`getLabelmapVolumeOfPane`).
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
    getLabelmaps(segmentation).some(
      (layer) => !getLabelmapVolumeOfPane(segmentation, layer, viewport)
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

export {
  cutsLabelmapOfOtherImages,
  DIRECTION_ALIGNMENT_TOLERANCE,
  sourceSlabThickness,
};
