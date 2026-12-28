import { ViewportType } from '../../../enums';
import type { ICamera, Point2, Point3 } from '../../../types';
import type { WSIMapViewLike } from '../../../utilities/WSIUtilities';
import type {
  ProjectionMetrics,
  ProjectionRequest,
  ProjectionSnapshot,
} from '../ViewportProjectionTypes';
import type { WSIViewState } from './WSIViewportTypes';

export const WSI_PROJECTION_ID = 'wsi';

export type WSIResolvedViewLike = {
  state?: {
    canvasHeight?: number;
    canvasWidth?: number;
    view?: WSIMapViewLike;
    viewState: WSIViewState;
    /** The map resolution at which the microscopy viewer fits the slide. */
    fitResolution?: number;
  };
  /** The pan in canvas pixels: the centre of the slide from the centre of the canvas. */
  pan?: Point2;
  /** The size of a canvas pixel in world units along each canvas axis. */
  canvasPixelSize?: Point2;
  canvasToWorld(canvasPos: Point2): Point3;
  worldToCanvas(worldPos: Point3): Point2;
  getFrameOfReferenceUID(): string | undefined;
  toICamera(): ICamera;
  withZoom(zoom: number, canvasPoint?: Point2): WSIResolvedViewLike;
  withResolution?(
    resolution: number,
    canvasPoint?: Point2
  ): WSIResolvedViewLike;
  withPan?(pan: Point2): WSIResolvedViewLike;
  /** The view turned to a rotation in degrees, about the centre of the canvas. */
  withRotation?(rotation: number): WSIResolvedViewLike;
};

export type WSIProjectionViewport = {
  type: ViewportType | string;
  element?: HTMLDivElement;
  getFrameOfReferenceUID?(): string | undefined;
  getResolvedView?(): WSIResolvedViewLike | undefined;
  getViewState?(): WSIViewState;
};

export interface WSIProjectionMetrics extends ProjectionMetrics<never> {
  /**
   * The pan in pixels of the canvas now: where the centre of the slide
   * shows, less the centre of the canvas.
   */
  canvasPan: Point2;
}

export interface WSIProjectionSnapshot
  extends ProjectionSnapshot<WSIViewState, WSIProjectionMetrics> {
  canvasHeight: number;
  canvasWidth: number;
  resolvedView?: WSIResolvedViewLike;
}

export interface WSIProjectionRequest
  extends ProjectionRequest<WSIProjectionViewport> {
  canvasHeight?: number;
  canvasWidth?: number;
  frameOfReferenceUID?: string;
  resolvedView?: WSIResolvedViewLike;
  viewState?: WSIViewState;
}
