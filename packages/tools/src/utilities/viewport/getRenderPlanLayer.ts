import { Enums, getEffectiveRenderBackend } from '@cornerstonejs/core';
import type { RenderPlanLayer, Types } from '@cornerstonejs/core';
import { getViewportDrawing } from '../../internal/viewportDrawing';

type RenderPlanViewport = Types.IViewport & {
  getRenderPlan?: () => RenderPlanLayer[];
  getSourceDisplaySetId?: () => string | undefined;
};

/**
 * The layer of `viewport.getRenderPlan()` that draws a display set, such as
 * the `displaySetId` of an actor entry. Undefined on a viewport that has no
 * render plan (only a planar viewport has one), and for a display set that the
 * viewport does not show.
 */
function getRenderPlanLayer(
  viewport: Types.IViewport,
  displaySetId: string | undefined
): RenderPlanLayer | undefined {
  if (!displaySetId) {
    return;
  }

  return (viewport as RenderPlanViewport)
    .getRenderPlan?.()
    .find((layer) => layer.displaySetId === displaySetId);
}

/**
 * The layer of `viewport.getRenderPlan()` of the source display set of a
 * planar viewport. Undefined on a viewport that has no render plan, or no
 * source.
 */
function getSourceRenderPlanLayer(
  viewport: Types.IViewport
): RenderPlanLayer | undefined {
  const planarViewport = viewport as RenderPlanViewport;
  const plan = planarViewport.getRenderPlan?.();

  if (!plan) {
    return;
  }

  const sourceDisplaySetId = planarViewport.getSourceDisplaySetId?.();

  return sourceDisplaySetId
    ? plan.find((layer) => layer.displaySetId === sourceDisplaySetId)
    : plan.find((layer) => layer.role === 'source');
}

/**
 * Whether a viewport draws on the CPU, where WebGL draws no vtk.js widget or
 * prop of a tool: a planar viewport whose source layer is drawn on a canvas.
 * A planar viewport with no source layer yet draws on the CPU when the
 * display sets mounted on it will: when the render backend resolves to
 * `'cpu'`, as the rendering engine reads it for a planar viewport, which then
 * waits for WebGL. A viewport with no render plan, as a 3D viewport, draws
 * with WebGL.
 */
function drawsOnCpu(viewport: Types.IViewport): boolean {
  if (typeof (viewport as RenderPlanViewport).getRenderPlan !== 'function') {
    return false;
  }

  const source = getSourceRenderPlanLayer(viewport);

  if (source) {
    return source.draw === 'canvas';
  }

  return (
    getEffectiveRenderBackend(undefined, viewport.renderingEngineId) ===
    Enums.RenderBackends.CPU
  );
}

/**
 * Whether a planar viewport draws the layer of a render plan from the volume
 * of its display set (`getViewportDrawing`), not from its images. The plan
 * does not say it: a volume in the plane of its images reads
 * `reslice: 'none'` as its images do. False for no layer.
 */
function isVolumeLayer(
  viewport: Types.IViewport,
  layer: RenderPlanLayer | undefined
): boolean {
  return (
    !!layer && getViewportDrawing(viewport, layer.displaySetId) === 'volume'
  );
}

/**
 * Whether a planar viewport draws the layer of a render plan from the images
 * of its display set (`getViewportDrawing`). False for no layer.
 */
function isImageLayer(
  viewport: Types.IViewport,
  layer: RenderPlanLayer | undefined
): boolean {
  return (
    !!layer && getViewportDrawing(viewport, layer.displaySetId) === 'stack'
  );
}

/**
 * Whether a layer draws a slice of a volume with WebGL, as a
 * `vtkImageSlice`: cut on the GPU from the 3D texture (`reslice:
 * 'texture3d'`) or read on the CPU.
 */
function isGpuDrawnVolumeSlice(
  viewport: Types.IViewport,
  layer: RenderPlanLayer | undefined
): boolean {
  return layer?.draw === 'webgl' && isVolumeLayer(viewport, layer);
}

export {
  drawsOnCpu,
  getRenderPlanLayer,
  getSourceRenderPlanLayer,
  isGpuDrawnVolumeSlice,
  isImageLayer,
  isVolumeLayer,
};
