import type { ICamera, Point2, Point3 } from '../../../types';
import { clamp } from '../../../utilities/clamp';
import ResolvedViewportView from '../ResolvedViewportView';
import type {
  WSIImageDataMetadata,
  WSIMapViewLike,
} from '../../../utilities/WSIUtilities';
import {
  canvasToIndexForWSI,
  indexToCanvasForWSI,
  indexToWorldWSIMetadata,
  worldToIndexWSIMetadata,
  type WSIMapPose,
} from './wsiTransformUtils';
import type { WSIViewState } from './WSIViewportTypes';

type WSIResolvedViewState = {
  viewState: WSIViewState;
  canvasHeight: number;
  canvasWidth: number;
  frameOfReferenceUID?: string | null;
  metadata?: WSIImageDataMetadata;
  view: WSIMapViewLike;
  /**
   * The rotation in radians that the microscopy viewer gives the slide. The
   * rotation of the view state turns the map on top of it.
   */
  slideRotation?: number;
  /**
   * The rotation of the map in radians when it is not the one of `view`: that
   * of a view state that the map does not show yet (`withRotation`).
   */
  mapRotation?: number;
  /**
   * The map resolution at which the microscopy viewer fits the slide to the
   * canvas. The zoom of the projection is this over the resolution of the
   * map: 1 at the fit, 2 when the slide shows twice as large.
   */
  fitResolution?: number;
};

class WSIResolvedView extends ResolvedViewportView<WSIResolvedViewState> {
  /**
   * The slide point at a canvas point. The microscopy viewer puts the pixel
   * of column x and row y of the total pixel matrix on the map point
   * `[x, -y]`, so the y of the map point is negated to give the row before
   * the image orientation and the origin of the metadata place it on the
   * slide, as the legacy WSI viewport does.
   */
  canvasToWorld(canvasPos: Point2): Point3 {
    const mapPoint = canvasToIndexForWSI({
      canvasHeight: this.state.canvasHeight,
      canvasPos,
      canvasWidth: this.state.canvasWidth,
      view: this.getMapPose(),
    });

    return indexToWorldWSIMetadata(this.state.metadata, [
      mapPoint[0],
      -mapPoint[1],
      0,
    ]);
  }

  /**
   * The canvas point of a slide point: the inverse of `canvasToWorld`. The
   * row of the pixel is negated to give the y of its map point.
   */
  worldToCanvas(worldPos: Point3): Point2 {
    const indexPoint = worldToIndexWSIMetadata(this.state.metadata, worldPos);

    return indexToCanvasForWSI({
      canvasHeight: this.state.canvasHeight,
      canvasWidth: this.state.canvasWidth,
      indexPos: [indexPoint[0], -indexPoint[1], 0],
      view: this.getMapPose(),
    });
  }

  /**
   * The pan in canvas pixels on the screen: where the centre of the slide
   * shows, less the centre of the canvas. It is `[0, 0]` for a slide that is
   * centred on the canvas, as the microscopy viewer fits it, and without
   * the size of the slide.
   */
  get pan(): Point2 {
    const centre = this.getSlideCentre();

    if (!centre) {
      return [0, 0];
    }

    const canvasPoint = indexToCanvasForWSI({
      canvasHeight: this.state.canvasHeight,
      canvasWidth: this.state.canvasWidth,
      indexPos: [centre[0], centre[1], 0],
      view: this.getMapPose(),
    });

    return [
      canvasPoint[0] - this.state.canvasWidth / 2,
      canvasPoint[1] - this.state.canvasHeight / 2,
    ];
  }

  /**
   * The view with the centre moved so that the centre of the slide shows at
   * the given pan, at the zoom of this view state and the rotation of this
   * view. The map applies the zoom after the resolution, so the zoom gives
   * the resolution; a view state without a zoom, as `withResolution` gives
   * it, has its resolution.
   */
  withPan(pan: Point2): WSIResolvedView {
    const centre = this.getSlideCentre();

    if (!centre) {
      return this;
    }

    const { resolution, zoom } = this.state.viewState;

    return this.cloneWithViewState({
      ...this.state.viewState,
      centerIndex: this.getCenterIndexForCanvasPoint({
        canvasPoint: [
          this.state.canvasWidth / 2 + pan[0],
          this.state.canvasHeight / 2 + pan[1],
        ],
        indexPoint: centre,
        resolution: this.limitResolution(
          typeof zoom === 'number'
            ? this.getResolutionForZoom(zoom)
            : (resolution ?? this.getResolution())
        ),
      }),
    });
  }

  /**
   * The size of a canvas pixel in world units along each canvas axis: the
   * resolution of the map, in pixels of the slide, times the spacing of the
   * slide along that axis at the rotation of this view. It is worked out from
   * the view and the metadata, not through the transforms of the slide,
   * which keep single precision.
   */
  get canvasPixelSize(): Point2 {
    const resolution = this.getResolution();
    const rotation = this.getMapRotation();
    const [spacingX, spacingY] = this.state.metadata?.spacing ?? [1, 1];
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);

    return [
      resolution * Math.hypot(cos * spacingX, sin * spacingY),
      resolution * Math.hypot(sin * spacingX, cos * spacingY),
    ];
  }

  getFrameOfReferenceUID(): string | undefined {
    return this.state.frameOfReferenceUID || undefined;
  }

  /**
   * The view turned to a rotation in degrees, as the view state has it, about
   * the centre of the canvas. The zoom and the pan of the views made from it
   * are those of the turned slide.
   */
  withRotation(rotation: number): WSIResolvedView {
    const { slideRotation = 0, viewState } = this.state;

    return new WSIResolvedView({
      ...this.state,
      viewState: { ...viewState, rotation },
      mapRotation: slideRotation + (rotation * Math.PI) / 180,
    });
  }

  /**
   * The view at a zoom level of the map, about a canvas point when one is
   * given: the slide point under it stays there.
   */
  withZoom(zoom: number, canvasPoint?: Point2): WSIResolvedView {
    return this.withMapResolution(
      this.limitResolution(this.getResolutionForZoom(zoom)),
      zoom,
      canvasPoint
    );
  }

  /**
   * The view at a resolution of the map, about a canvas point when one is
   * given: the slide point under it stays there. The view state has the
   * resolution and no zoom level, so the map takes the resolution as it is.
   * It stays between the finest and the coarsest resolution of the map.
   */
  withResolution(resolution: number, canvasPoint?: Point2): WSIResolvedView {
    return this.withMapResolution(
      this.limitResolution(Math.max(resolution, 0.000001)),
      undefined,
      canvasPoint
    );
  }

  /**
   * The view at a resolution and a zoom level of the map, about a canvas
   * point when one is given.
   */
  private withMapResolution(
    resolution: number,
    zoom: number | undefined,
    canvasPoint?: Point2
  ): WSIResolvedView {
    if (!canvasPoint) {
      return this.cloneWithViewState({
        ...this.state.viewState,
        resolution,
        zoom,
      });
    }

    const indexPoint = this.canvasToIndex(canvasPoint);

    return this.cloneWithViewState({
      ...this.state.viewState,
      centerIndex: this.getCenterIndexForCanvasPoint({
        canvasPoint,
        indexPoint,
        resolution,
      }),
      resolution,
      zoom,
    });
  }

  /**
   * The camera of the view, as the legacy WSI viewport gives it: the focal
   * point at the centre of the canvas, a fixed view up and the canvas height
   * in world units as the parallel scale. The rotation is the one of the
   * view state, on top of the orientation of the slide.
   */
  protected buildICamera(): ICamera {
    const focalPoint = this.canvasToWorld([
      this.state.canvasWidth / 2,
      this.state.canvasHeight / 2,
    ]);
    const xSpacing = this.state.metadata?.spacing?.[0] || 1;
    const resolution = this.getResolution();

    return {
      parallelProjection: true,
      focalPoint,
      position: focalPoint,
      viewUp: [0, -1, 0],
      parallelScale: this.state.canvasHeight * resolution * xSpacing,
      viewPlaneNormal: [0, 0, 1],
      rotation: this.state.viewState.rotation ?? 0,
    };
  }

  /**
   * The centre of the slide as a point of the map, where the pixel of column
   * x and row y is `[x, -y]`. It is the origin of the pan. Undefined without
   * the size of the slide.
   */
  private getSlideCentre(): Point2 | undefined {
    const dimensions = this.state.metadata?.dimensions;

    return dimensions ? [dimensions[0] / 2, -dimensions[1] / 2] : undefined;
  }

  private canvasToIndex(canvasPos: Point2): Point2 {
    const indexPoint = canvasToIndexForWSI({
      canvasHeight: this.state.canvasHeight,
      canvasPos,
      canvasWidth: this.state.canvasWidth,
      view: this.getMapPose(),
    });

    return [indexPoint[0], indexPoint[1]];
  }

  /** The rotation of the map in radians, that of the slide included. */
  private getMapRotation(): number {
    return this.state.mapRotation ?? this.state.view.getRotation?.() ?? 0;
  }

  /** The map view, at the rotation of this view. */
  private getMapPose(): WSIMapPose {
    const { view } = this.state;

    return {
      getCenter: () => view.getCenter(),
      getResolution: () => view.getResolution(),
      getRotation: () => this.getMapRotation(),
    };
  }

  private getResolution(): number {
    return (
      this.state.view.getResolution?.() || this.state.viewState.resolution || 1
    );
  }

  /**
   * The resolution of a zoom level. The level of the map now has the
   * resolution of the map now, also when it is one that `getResolutionForZoom`
   * of the map gives no resolution for, as a level below 0.
   */
  private getResolutionForZoom(zoom: number): number {
    const viewZoom =
      this.state.view.getZoom?.() ?? this.state.viewState.zoom ?? 1;

    if (zoom === viewZoom) {
      return this.getResolution();
    }

    return (
      this.state.view.getResolutionForZoom?.(zoom) ??
      this.getResolution() / Math.pow(2, zoom - viewZoom)
    );
  }

  /**
   * A resolution kept between the finest and the coarsest one of the map view.
   * The map stops there but does not correct the centre, so a centre for the
   * resolution asked for would move the slide. Where the extent of the slide
   * stops the map sooner, the map centres the slide itself.
   * `getConstrainedResolution` would stop at the extent for the rotation that
   * the map has now, not for the one that is being set.
   */
  private limitResolution(resolution: number): number {
    const { view } = this.state;

    return clamp(
      resolution,
      view.getMinResolution?.() ?? 0,
      view.getMaxResolution?.() ?? Infinity
    );
  }

  private getCenterIndexForCanvasPoint(args: {
    canvasPoint: Point2;
    indexPoint: Point2;
    resolution: number;
  }): [number, number] {
    const { canvasPoint, indexPoint, resolution } = args;
    const halfCanvasX = Math.max(this.state.canvasWidth, 1) / 2;
    const halfCanvasY = Math.max(this.state.canvasHeight, 1) / 2;
    const deltaCanvasX = canvasPoint[0] - halfCanvasX;
    const deltaCanvasY = canvasPoint[1] - halfCanvasY;
    const rotation = this.getMapRotation();
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const rotatedDeltaX = cos * deltaCanvasX + sin * deltaCanvasY;
    const rotatedDeltaY = -sin * deltaCanvasX + cos * deltaCanvasY;

    return [
      indexPoint[0] - rotatedDeltaX * resolution,
      indexPoint[1] + rotatedDeltaY * resolution,
    ];
  }

  private cloneWithViewState(viewState: WSIViewState): WSIResolvedView {
    return new WSIResolvedView({
      ...this.state,
      viewState,
    });
  }
}

export type { WSIResolvedViewState };
export default WSIResolvedView;
