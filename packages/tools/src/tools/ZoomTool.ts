import armVolume3DInteraction from '../utilities/armVolume3DInteraction';
import { getEnabledElement, type Types } from '@cornerstonejs/core';
import Events from '../enums/Events';
import { BaseTool } from './base';
import type {
  EventTypes,
  ITouchPoints,
  PublicToolProps,
  ToolProps,
} from '../types';
import {
  getViewportZoomPan,
  panViewportByCanvasDelta,
  zoomViewportAtCanvasPoint,
} from '../utilities/viewportFraming';

/** Mean span for the configured contacts. A two-finger pinch has one pair. */
function span(points: ITouchPoints[]): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i].canvas;
    for (let j = 0; j < i; j++) {
      const [u, v] = points[j].canvas;
      sum += Math.hypot(x - u, y - v);
      count++;
    }
  }
  return count ? sum / count : 0;
}

/**
 * ZoomTool tool manipulates the camera zoom applied to a viewport. It
 * provides a way to set the zoom of a viewport by dragging mouse over the image.
 *
 */
class ZoomTool extends BaseTool {
  static toolName: string;
  touchDragCallback: (evt: EventTypes.TouchDragEventType) => void;
  mouseDragCallback: (evt: EventTypes.InteractionEventType) => void;

  private readonly pinchStarts = new WeakMap<
    HTMLDivElement,
    {
      span: number;
      zoom: number;
      anchor: Types.Point2;
    }
  >();

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        // whether zoom to the center of the image OR zoom to the mouse position
        zoomToCenter: false,
        // Use large ranges to allow for microscopy viewing.
        // TODO: Change the definitions of these to be relative to 1:1 pixel and
        // relative to scale to fit sizing
        minZoomScale: 0.001,
        maxZoomScale: 3000,
        pinchToZoom: true,
        pan: true,
        invert: false,
      },
    }
  ) {
    super(toolProps, defaultToolProps);
    if (this.configuration.pinchToZoom) {
      this.touchDragCallback = this._pinchCallback.bind(this);
    } else {
      this.touchDragCallback = this._dragCallback.bind(this);
    }
    this.mouseDragCallback = this._dragCallback.bind(this);
  }

  preMouseDownCallback = (evt: EventTypes.InteractionEventType) => {
    armVolume3DInteraction(evt.detail.element);
    return false;
  };

  preTouchStartCallback = this.preMouseDownCallback;

  mouseWheelCallback(evt: EventTypes.MouseWheelEventType) {
    this._zoom(evt);
  }

  _pinchCallback(evt: EventTypes.TouchDragEventType) {
    const {
      element,
      currentPointsList,
      lastPointsList,
      lastPoints,
      deltaPoints,
    } = evt.detail;
    const { viewport } = getEnabledElement(element);
    const { pan, zoomToCenter, invert } = this.configuration;
    const current = span(currentPointsList);
    let changed = false;
    if (current > 0) {
      let start = this.pinchStarts.get(element);
      if (!start) {
        const initialSpan = span(lastPointsList);
        const zoom = getViewportZoomPan(viewport)?.zoom;
        if (initialSpan > 0 && zoom !== undefined) {
          start = { span: initialSpan, zoom, anchor: lastPoints.canvas };
          this.pinchStarts.set(element, start);
          // Also dispatched on interruption, including touchcancel and blur.
          element.addEventListener(
            Events.TOUCH_END,
            () => {
              this.pinchStarts.delete(element);
            },
            { once: true }
          );
        }
      }
      if (start) {
        const factor = invert ? start.span / current : current / start.span;
        // Scale around the previous midpoint, then translate that point by
        // the motion of the fingers. With pan off, keep the initial anchor.
        const anchor = zoomToCenter
          ? undefined
          : pan
            ? lastPoints.canvas
            : start.anchor;
        changed = zoomViewportAtCanvasPoint(
          viewport,
          this.clampZoom(start.zoom * factor, start.zoom),
          anchor
        );
      }
    }
    const [x, y] = deltaPoints.canvas;
    if (
      pan &&
      (x || y) &&
      panViewportByCanvasDelta(viewport, deltaPoints.canvas)
    ) {
      changed = true;
    }
    if (changed) viewport.render();
  }

  // Takes ICornerstoneEvent, Mouse or Touch
  _dragCallback(evt: EventTypes.InteractionEventType) {
    const { element } = evt.detail;
    const { viewport } = getEnabledElement(element);

    if (this._dragViewportZoom(evt, viewport)) {
      viewport.render();
    }
  }

  _zoom(evt: EventTypes.MouseWheelEventType): void {
    const { element, points } = evt.detail;
    const { viewport } = getEnabledElement(element);
    const direction = evt.detail.wheel.direction;
    const canvasPoint = this.configuration.zoomToCenter
      ? undefined
      : (points.canvas as Types.Point2);

    if (
      this._applyViewportZoomDelta(
        viewport,
        element,
        -direction * 5,
        canvasPoint
      )
    ) {
      viewport.render();
    }
  }

  _dragViewportZoom(
    evt: EventTypes.InteractionEventType,
    viewport: Types.IViewport
  ): boolean {
    const { element, deltaPoints, startPoints } = evt.detail;
    const canvasPoint = this.configuration.zoomToCenter
      ? undefined
      : startPoints?.canvas;
    const deltaY = deltaPoints.canvas[1];

    return this._applyViewportZoomDelta(viewport, element, deltaY, canvasPoint);
  }

  /**
   * Changes the zoom of a viewport by a vertical movement in canvas
   * pixels, inside `minZoomScale` and `maxZoomScale` of the configuration.
   * The zoom is the one of the projection service: 1 is the fit of the
   * viewport. With a canvas point the picture stays under it.
   *
   * @returns False when the viewport has no zoom in the projection service.
   */
  _applyViewportZoomDelta(
    viewport: Types.IViewport,
    element: HTMLDivElement,
    deltaY: number,
    canvasPoint?: Types.Point2
  ): boolean {
    const currentZoom = getViewportZoomPan(viewport)?.zoom;

    if (currentZoom === undefined) {
      return false;
    }

    const zoomScale = 5 / Math.max(element.clientHeight, 1);
    const k = deltaY * zoomScale * (this.configuration.invert ? -1 : 1);
    const denominator = Math.max(1 - k, 0.01);
    return zoomViewportAtCanvasPoint(
      viewport,
      this.clampZoom(currentZoom / denominator, currentZoom),
      canvasPoint
    );
  }

  /**
   * Keeps a zoom inside `minZoomScale` and `maxZoomScale`. A view can be past
   * one of them already, by a call or by a gesture that is not of this tool, as
   * the wheel on a large slide. It goes no further then and does not jump back.
   */
  private clampZoom(zoom: number, currentZoom: number): number {
    const { minZoomScale, maxZoomScale } = this.configuration;

    return Math.min(
      Math.max(zoom, Math.min(minZoomScale, currentZoom)),
      Math.max(maxZoomScale, currentZoom)
    );
  }
}

ZoomTool.toolName = 'Zoom';
export default ZoomTool;
