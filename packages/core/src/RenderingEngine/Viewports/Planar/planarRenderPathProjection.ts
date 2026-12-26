import { PlanarRenderModeId } from './planarRenderModeIds';
import type { IImageVolume, Point2, Point3 } from '../../../types';
import {
  canvasToWorldPlanarViewState,
  getCanvasCssDimensions,
  worldToCanvasPlanarViewState,
} from './planarAdapterCoordinateTransforms';
import {
  resolvePlanarStackImageIdIndex,
  resolvePlanarViewportView,
  type PlanarViewResolutionRenderContext,
} from './PlanarResolvedView';
import {
  getPlaneOfImage,
  type ImagesByPlace,
} from '../../../utilities/imagesByPlace';
import { getLayerViewState } from './planarLayerView';
import type { DerivedPlanarFraming } from './planarRenderCamera';
import type {
  PlanarActiveViewRuntime,
  PlanarPayload,
  PlanarResolvedICamera,
  PlanarViewState,
} from './PlanarViewportTypes';
import type { PlanarRendering } from './planarRuntimeTypes';

type PlanarRenderPathProjectionContext = PlanarViewResolutionRenderContext & {
  viewport: {
    isCurrentDisplaySetId(displaySetId: string): boolean;
  };
  view: PlanarActiveViewRuntime;
};

type PlanarProjectionResolvedView = NonNullable<
  ReturnType<typeof resolvePlanarViewportView>
>;

export type PlanarRenderPathProjectionCamera = PlanarResolvedICamera &
  Required<
    Pick<
      PlanarResolvedICamera,
      'focalPoint' | 'parallelScale' | 'viewPlaneNormal' | 'viewUp'
    >
  >;

export interface PlanarRenderPathProjection {
  activeSourceICamera: PlanarResolvedICamera;
  currentImageIdIndex: number;
  isSourceBinding: boolean;
  maxImageIdIndex: number;
  framing: DerivedPlanarFraming;
  resolvedICamera: PlanarResolvedICamera;
  resolvedView: PlanarProjectionResolvedView;
}

export { resolvePlanarStackImageIdIndex };

/**
 * The index of the image that a rendering drawn from its images shows for a
 * view state: the index of the view state for the source, and for a layer with
 * images of its own the one that lies on the plane of the source
 * (`ImagesByPlace`), undefined when none does.
 */
export function resolvePlanarFrameImageIdIndex(args: {
  ctx: PlanarRenderPathProjectionContext & {
    viewport: { getAwaitedSourceImageId?(): string | undefined };
  };
  displaySetId: string;
  projection?: PlanarRenderPathProjection;
  rendering: Pick<PlanarRendering, 'currentImageIdIndex' | 'renderMode'> & {
    layerImages?: ImagesByPlace;
  };
  viewState?: PlanarViewState;
}): number | undefined {
  const { ctx, displaySetId, rendering, viewState } = args;
  const imageIdIndex = resolvePlanarRenderPathCurrentImageIdIndex(args);

  if (
    !rendering.layerImages ||
    ctx.viewport.isCurrentDisplaySetId(displaySetId)
  ) {
    return imageIdIndex;
  }

  return rendering.layerImages.getImageIdIndex(
    getPlaneOfImage(ctx.viewport.getAwaitedSourceImageId?.()) ??
      ctx.view.activeSourceICamera,
    viewState,
    imageIdIndex
  );
}

export function resolvePlanarRenderPathCurrentImageIdIndex(args: {
  projection?: PlanarRenderPathProjection;
  rendering: Pick<PlanarRendering, 'currentImageIdIndex' | 'renderMode'>;
  viewState?: PlanarViewState;
}): number {
  const { projection, rendering, viewState } = args;

  if (projection) {
    return projection.currentImageIdIndex;
  }

  if (
    rendering.renderMode === PlanarRenderModeId.CANVAS_FRAME ||
    rendering.renderMode === PlanarRenderModeId.VTK_FRAME
  ) {
    return resolvePlanarStackImageIdIndex({
      fallbackImageIdIndex: rendering.currentImageIdIndex,
      viewState,
    });
  }

  return rendering.currentImageIdIndex;
}

export function getPlanarRenderPathActiveSourceICamera(args: {
  view: PlanarActiveViewRuntime;
}): PlanarRenderPathProjectionCamera | undefined {
  const activeSourceICamera = args.view.activeSourceICamera;

  if (
    !activeSourceICamera?.focalPoint ||
    typeof activeSourceICamera.parallelScale !== 'number' ||
    !activeSourceICamera.viewPlaneNormal ||
    !activeSourceICamera.viewUp
  ) {
    return;
  }

  return activeSourceICamera as PlanarRenderPathProjectionCamera;
}

export function canvasToWorldPlanarRenderPathProjection(args: {
  canvas: HTMLCanvasElement;
  canvasPos: Point2;
  ctx: Pick<PlanarRenderPathProjectionContext, 'view'>;
}): Point3 {
  const activeSourceICamera = getPlanarRenderPathActiveSourceICamera(args.ctx);

  if (!activeSourceICamera) {
    return [0, 0, 0];
  }

  const { canvasWidth, canvasHeight } = getCanvasCssDimensions(args.canvas);

  return canvasToWorldPlanarViewState({
    camera: activeSourceICamera,
    canvasWidth,
    canvasHeight,
    canvasPos: args.canvasPos,
  });
}

export function worldToCanvasPlanarRenderPathProjection(args: {
  canvas: HTMLCanvasElement;
  ctx: Pick<PlanarRenderPathProjectionContext, 'view'>;
  worldPos: Point3;
}): Point2 {
  const activeSourceICamera = getPlanarRenderPathActiveSourceICamera(args.ctx);

  if (!activeSourceICamera) {
    return [0, 0];
  }

  const { canvasWidth, canvasHeight } = getCanvasCssDimensions(args.canvas);

  return worldToCanvasPlanarViewState({
    camera: activeSourceICamera,
    canvasWidth,
    canvasHeight,
    worldPos: args.worldPos,
  });
}

/**
 * The view describes the CSS rectangle used for picking. Browser canvases
 * round the two backing dimensions independently. The renderers use the
 * backing aspect and a vertical parallel scale, so compensate horizontally
 * to keep the same world extent at a fractional device pixel ratio.
 */
export function cameraForPlanarRaster(
  view: PlanarProjectionResolvedView,
  ctx: PlanarViewResolutionRenderContext
): PlanarResolvedICamera {
  const camera = view.toICamera();
  const canvas = ctx.cpu?.canvas ?? ctx.vtk?.rasterSize ?? ctx.vtk?.canvas;
  const { canvasWidth, canvasHeight } = view.state;
  if (!(canvas?.width && canvas.height && canvasWidth && canvasHeight)) {
    return camera;
  }
  const ratio = (canvas.width * canvasHeight) / (canvas.height * canvasWidth);
  if (ratio === 1) return camera;
  const [x, y] = camera.framingScale ?? [1, 1];
  return { ...camera, framingScale: [x * ratio, y] };
}

export function resolvePlanarRenderPathProjection(args: {
  ctx: PlanarRenderPathProjectionContext;
  data?: PlanarPayload;
  displaySetId: string;
  frameOfReferenceUID?: string;
  imageIds?: string[];
  rendering: PlanarRendering;
  sliceIndex?: number;
  viewState?: PlanarViewState;
}): PlanarRenderPathProjection | undefined {
  const {
    ctx,
    data,
    displaySetId,
    frameOfReferenceUID,
    imageIds,
    rendering,
    sliceIndex,
    viewState = {},
  } = args;
  const isSourceBinding = ctx.viewport.isCurrentDisplaySetId(displaySetId);
  const resolvedView = resolvePlanarViewportView({
    viewState: isSourceBinding
      ? viewState
      : getLayerViewState(
          viewState,
          (rendering as { imageVolume?: IImageVolume }).imageVolume,
          getPlanarRenderPathActiveSourceICamera(ctx)
        ),
    data,
    frameOfReferenceUID,
    imageIds,
    rendering,
    renderContext: ctx,
    sliceIndex,
  });

  if (!resolvedView) {
    return;
  }

  const resolvedICamera = cameraForPlanarRaster(resolvedView, ctx);

  if (isSourceBinding) {
    ctx.view.activeSourceICamera = resolvedICamera;
  }

  const activeSourceICamera = isSourceBinding
    ? resolvedICamera
    : getPlanarRenderPathActiveSourceICamera(ctx) || resolvedICamera;

  return {
    activeSourceICamera,
    currentImageIdIndex: resolvedView.state.currentImageIdIndex,
    isSourceBinding,
    maxImageIdIndex: resolvedView.state.maxImageIdIndex,
    framing: getPlanarResolvedViewFraming(resolvedView),
    resolvedICamera,
    resolvedView,
  };
}

function getPlanarResolvedViewFraming(
  resolvedView: PlanarProjectionResolvedView
): DerivedPlanarFraming {
  return {
    pan: resolvedView.pan,
    zoom: resolvedView.zoom,
    scale: resolvedView.scale as Point2,
    rotation: resolvedView.rotation,
    flipHorizontal: resolvedView.state.viewState.flipHorizontal ?? false,
    flipVertical: resolvedView.state.viewState.flipVertical ?? false,
  };
}
