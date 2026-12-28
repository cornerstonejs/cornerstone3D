import { vec3 } from 'gl-matrix';
import { completeContour } from '../../stateManagement/annotation/helpers/completeContour';
import type {
  MeasurementValues,
  ToolMeasurements,
} from '../../types/MeasurementResultTypes';
import { areaValues } from '../../stateManagement/annotation/measurementValues';
import { findContourBoundary } from '../../utilities/contours/region';
import { beginDrawing, endDrawing, clearNodeRedo } from '../../display/drawing';
import type { CachedStats, HydrateOptions } from '../../types/AnnotationTypes';
import type { ViewportSelector } from '../../display/types';
import {
  getEnabledElement,
  eventTarget,
  triggerEvent,
  utilities,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import {
  addAnnotation,
  removeAnnotation,
} from '../../stateManagement/annotation/annotationState';
import { startStatsPass } from '../../stateManagement/annotation/resultFreshness';
import {
  drawHandles as drawHandlesSvg,
  drawPolyline as drawPolylineSvg,
} from '../../drawingSvg';
import { state } from '../../store/state';
import {
  Events,
  MouseBindings,
  KeyboardBindings,
  ChangeTypes,
} from '../../enums';
import type {
  Annotation,
  EventTypes,
  ToolHandle,
  TextBoxHandle,
  PublicToolProps,
  ToolProps,
  AnnotationRenderContext,
} from '../../types';

import * as math from '../../utilities/math';
import throttle from '../../utilities/throttle';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import getMouseModifierKey from '../../eventDispatchers/shared/getMouseModifier';

import { ContourWindingDirection } from '../../types/ContourAnnotation';
import type {
  ContourAnnotation,
  SplineROIAnnotation,
} from '../../types/ToolSpecificAnnotationTypes';
import type { AnnotationModifiedEventDetail } from '../../types/EventTypes';
import type { ISpline } from '../../types/ISpline';
import { CardinalSpline } from './splines/CardinalSpline';
import { LinearSpline } from './splines/LinearSpline';
import { CatmullRomSpline } from './splines/CatmullRomSpline';
import { BSpline } from './splines/BSpline';
import ContourSegmentationBaseTool from '../base/ContourSegmentationBaseTool';
import { triggerAnnotationRender } from '../../utilities';
import { reportCanceledTextBox } from '../../internal/reportCanceledTextBox';
import { convertContourSegmentationAnnotation } from '../../utilities/contourSegmentation';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.annotation.SplineROITool'
);

const SPLINE_MIN_POINTS = 3;
const SPLINE_CLICK_CLOSE_CURVE_DIST = 10;

const DEFAULT_SPLINE_CONFIG = {
  resolution: 20,
  controlPointAdditionDistance: 6,
  controlPointDeletionDistance: 6,
  showControlPointsConnectors: false,
  controlPointAdditionEnabled: true,
  controlPointDeletionEnabled: true,
};

enum SplineTypesEnum {
  Cardinal = 'CARDINAL',
  Linear = 'LINEAR',
  CatmullRom = 'CATMULLROM',
  BSpline = 'BSPLINE',
}

enum SplineToolActions {
  AddControlPoint = 'addControlPoint',
  DeleteControlPoint = 'deleteControlPoint',
}

/** A copy, or a record from JSON, has only the data of the curve that drew the
 * original. */
const isCurve = (instance: unknown): instance is ISpline =>
  typeof (instance as ISpline)?.setControlPoints === 'function';

const splineToolNames = [
  'CatmullRomSplineROI',
  'LinearSplineROI',
  'BSplineROI',
  'CardinalSplineROI',
];

class SplineROITool extends ContourSegmentationBaseTool {
  static toolName = 'SplineROI';

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    const values: ToolMeasurements['SplineROI'] = areaValues(stats);
    return values;
  }
  protected splineToolNames = [
    'CatmullRomSplineROI',
    'LinearSplineROI',
    'BSplineROI',
    'CardinalSplineROI',
  ];

  static SplineTypes = SplineTypesEnum;
  static Actions = SplineToolActions;
  private annotationCompletedBinded;

  _throttledCalculateCachedStats: Function;
  editData: {
    annotation: SplineROIAnnotation;
    viewportsToRender: Types.IViewport[];
    handleIndex?: number;
    movingTextBox?: boolean;
    newAnnotation?: boolean;
    hasMoved?: boolean;
    lastCanvasPoint?: Types.Point2;
    /** Close-curve snap distance (canvas px) for the preview, per input source */
    closeCurveDistance?: number;
    contourHoleProcessingEnabled?: boolean;
  } | null;
  isDrawing: boolean;
  // Multi-part: points already placed must survive a pinch, so the extra
  // finger is ignored by _touchDragDuringDrawCallback rather than cancelling
  // the contour. See BaseTool.handlesMultiTouchGestures.
  handlesMultiTouchGestures = true;
  isHandleOutsideImage = false;

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        preventHandleOutsideImage: false,
        calculateStats: true,
        allowOpenSplines: false,
        simplifiedSpline: false, // if true, it will convert the annotations to free hand
        getTextLines: defaultGetTextLines,
        /**
         * Specify which modifier key is used to add a hole to a contour. The
         * modifier must be pressed when the first point of a new contour is added.
         */
        contourHoleAdditionModifierKey: KeyboardBindings.Shift,
        /**
         * The polyline may get processed in order to reduce the number of points
         * for better performance and storage.
         */
        decimate: {
          enabled: false,
          /** A maximum given distance 'epsilon' to decide if a point should or
           * shouldn't be added the resulting polyline which will have a lower
           * number of points for higher `epsilon` values.
           */
          epsilon: 0.1,
        },
        spline: {
          configuration: {
            [SplineTypesEnum.Cardinal]: {
              Class: CardinalSpline,
              scale: 0.5,
            },
            [SplineTypesEnum.CatmullRom]: {
              Class: CatmullRomSpline,
            },
            [SplineTypesEnum.Linear]: {
              Class: LinearSpline,
            },
            [SplineTypesEnum.BSpline]: {
              Class: BSpline,
              controlPointAdditionEnabled: false,
              controlPointDeletionEnabled: false,
              showControlPointsConnectors: true,
            },
          },
          type: SplineTypesEnum.CatmullRom,
          drawPreviewEnabled: true,
          /**
           * Enable preview with only two points (one control point + cursor position).
           * When enabled, shows a straight line preview from the first control point
           * to the cursor position before the second point is placed.
           */
          enableTwoPointPreview: false,
          /**
           * Distance in canvas pixels from the first control point within
           * which a tap closes the curve when drawing with touch. Mouse
           * clicks keep the default 10px target; finger taps get a larger
           * one, matching the 36px touch proximity used for handle grabs.
           */
          touchCloseCurveDistance: 36,
        },
        actions: {
          [SplineToolActions.AddControlPoint]: {
            method: 'addControlPointCallback',
            bindings: [
              {
                mouseButton: MouseBindings.Primary,
                modifierKey: KeyboardBindings.Shift,
              },
            ],
          },
          [SplineToolActions.DeleteControlPoint]: {
            method: 'deleteControlPointCallback',
            bindings: [
              {
                mouseButton: MouseBindings.Primary,
                modifierKey: KeyboardBindings.Ctrl,
              },
            ],
          },
        },
      },
    }
  ) {
    super(toolProps, defaultToolProps);

    this._throttledCalculateCachedStats = throttle(
      this._calculateCachedStats,
      100,
      { trailing: true }
    );
    this.annotationCompletedBinded = this.annotationCompleted.bind(this);
  }

  protected annotationCompleted(evt) {
    const { sourceAnnotation: annotation } = evt.detail;
    if (
      !this.splineToolNames.includes(annotation?.metadata?.toolName) ||
      !this.configuration.simplifiedSpline ||
      !this.isContourSegmentationTool() // if contour segmentation we need to wait the cut/merge completion
    ) {
      return;
    }
    convertContourSegmentationAnnotation(annotation);
  }

  /**
   * Initializes event listeners for the SplineROI tool.
   * This method sets up the necessary event listeners that the tool needs to function properly.
   * Currently, it listens for annotation completion events to handle post-completion processing
   * such as converting contour segmentation annotations when simplified spline mode is enabled.
   *
   * The listeners are attached to the global eventTarget to ensure they can receive events
   * from any viewport or rendering engine instance.
   */
  protected initializeListeners() {
    eventTarget.addEventListener(
      Events.ANNOTATION_COMPLETED,
      this.annotationCompletedBinded
    );
  }

  /**
   * Removes all event listeners that were previously set up by initializeListeners().
   * This method is responsible for cleaning up event listeners to prevent memory leaks
   * and unwanted event handling when the tool is no longer active or enabled.
   *
   * It removes the annotation completion event listener that was used for handling
   * post-completion processing of spline annotations.
   */
  protected removeListeners() {
    eventTarget.removeEventListener(
      Events.ANNOTATION_COMPLETED,
      this.annotationCompletedBinded
    );
  }

  /**
   * The method initializes the necessary event listeners to ensure the tool can respond
   * to relevant events such as annotation completion for processing spline annotations.
   */
  onSetToolEnabled(): void {
    this.initializeListeners();
  }

  /**
   * The method ensures that event listeners are properly initialized so the tool can
   * handle annotation completion events and perform necessary post-processing operations.
   *
   * Note: A tool can be enabled but not active. When active, it becomes the primary
   * tool for handling user interactions in the viewport.
   */
  onSetToolActive(): void {
    this.initializeListeners();
  }

  /**
   * The method removes all event listeners to ensure clean shutdown and prevent
   * memory leaks. This is crucial for proper resource management, especially in
   * applications where tools are frequently enabled/disabled or when multiple
   * tool instances exist.
   *
   * After this method is called, the tool will no longer process annotation
   * completion events or perform any background operations.
   */
  onSetToolDisabled(): void {
    this.removeListeners();
  }

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a CircleROI Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @returns The annotation object.
   *
   */
  addNewAnnotation(evt: EventTypes.InteractionEventType): SplineROIAnnotation {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const { canvas: canvasPos } = currentPoints;
    const contourHoleProcessingEnabled =
      getMouseModifierKey(evt.detail.event) ===
      this.configuration.contourHoleAdditionModifierKey;

    const annotation = this.createAnnotation(evt) as SplineROIAnnotation;

    this.isDrawing = true;
    this.addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      movingTextBox: false,
      newAnnotation: true,
      hasMoved: false,
      lastCanvasPoint: canvasPos,
      contourHoleProcessingEnabled,
    };

    this.createMemo(element, annotation, { newAnnotation: true });
    beginDrawing(this, element, annotation, this.removeNode);
    this._activateDraw(element);
    evt.preventDefault();
    triggerAnnotationRender(viewportsToRender);

    return annotation;
  }

  /**
   * It returns if the canvas point is near the provided annotation in the provided
   * element or not. A proximity is passed to the function to determine the
   * proximity of the point to the annotation in number of pixels.
   *
   * @param element - HTML Element
   * @param annotation - Annotation
   * @param canvasCoords - Canvas coordinates
   * @param proximity - Proximity to tool to consider
   * @returns Boolean, whether the canvas point is near tool
   */
  isPointNearTool = (
    element: HTMLDivElement,
    annotation: SplineROIAnnotation,
    canvasCoords: Types.Point2,
    proximity: number
  ): boolean => {
    if (annotation.data.contour?.holes?.length) {
      return !!findContourBoundary(
        annotation,
        getEnabledElement(element).viewport,
        canvasCoords,
        proximity
      );
    }

    // The first drawing makes the curve.
    if (!isCurve(annotation.data.spline.instance)) return false;
    return this._updateSplineInstance(element, annotation).isPointNearCurve(
      canvasCoords,
      proximity
    );
  };

  toolSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: SplineROIAnnotation
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    annotation.highlighted = true;

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      movingTextBox: false,
    };

    this._activateModify(element);
    triggerAnnotationRender(viewportsToRender);
    evt.preventDefault();
  };

  handleSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: SplineROIAnnotation,
    handle: ToolHandle
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;
    const { data } = annotation;

    annotation.highlighted = true;

    let movingTextBox = false;
    let handleIndex;

    if ((handle as TextBoxHandle).worldPosition) {
      movingTextBox = true;
    } else {
      const { points } = data.handles;

      handleIndex = points.findIndex((p) => p === handle);
    }

    // Find viewports to render on drag.
    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      handleIndex,
      movingTextBox,
    };
    this._activateModify(element);

    triggerAnnotationRender(viewportsToRender);

    evt.preventDefault();
  };

  _endCallback = (evt: EventTypes.InteractionEventType): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const {
      annotation,
      viewportsToRender,
      newAnnotation,
      contourHoleProcessingEnabled,
    } = this.editData;
    const { data } = annotation;
    endDrawing(annotation);
    annotation.autoGenerated = false;

    data.handles.activeHandleIndex = null;

    this._deactivateModify(element);
    this._deactivateDraw(element);

    const enabledElement = getEnabledElement(element);

    // Decide whether there's at least one point is outside image
    const image = this.getTargetImageData(
      this.getTargetId(enabledElement.viewport)
    );
    const { imageData, dimensions } = image;
    this.isHandleOutsideImage = data.handles.points
      .map((p) => utilities.transformWorldToIndex(imageData, p))
      .some((index) => !utilities.indexWithinDimensions(index, dimensions));

    if (!this.finishAnnotation(element, annotation, newAnnotation)) return;

    const changeType = newAnnotation
      ? ChangeTypes.Completed
      : ChangeTypes.HandlesUpdated;
    this.updateOutline(annotation, enabledElement.viewport);
    this.triggerChangeEvent(
      annotation,
      enabledElement,
      changeType,
      contourHoleProcessingEnabled
    );

    triggerAnnotationRender(viewportsToRender);

    this.doneEditMemo();
    this.editData = null;
    this.isDrawing = false;
  };

  private removeNode = () => {
    const { annotation, viewportsToRender } = this.editData;
    const { points } = annotation.data.handles;
    const point = points.pop();
    const refresh = () => {
      annotation.invalidated = true;
      triggerAnnotationRender(viewportsToRender);
    };
    refresh();
    return () => {
      points.push(point);
      refresh();
    };
  };

  private _mouseMoveCallback = (evt: EventTypes.InteractionEventType): void => {
    const { drawPreviewEnabled } = this.configuration.spline;

    // Does not force a re-render if preview is not enabled
    if (!drawPreviewEnabled) {
      return;
    }

    const { element } = evt.detail;
    const { renderingEngine } = getEnabledElement(element);
    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData.lastCanvasPoint = evt.detail.currentPoints.canvas;
    this.editData.closeCurveDistance =
      evt.type === Events.TOUCH_DRAG
        ? this.configuration.spline.touchCloseCurveDistance
        : SPLINE_CLICK_CLOSE_CURVE_DIST;

    triggerAnnotationRender(viewportsToRender);
    evt.preventDefault();
  };

  private _mouseDownCallback = (evt: EventTypes.InteractionEventType): void => {
    const isTouchEvent =
      evt.type === Events.TOUCH_TAP || evt.type === Events.TOUCH_END;
    // A double tap arrives as a single TOUCH_TAP event carrying the tap
    // count (see touchStartListener) and closes the curve exactly like a
    // mouse double click does.
    const doubleTap =
      evt.type === Events.TOUCH_TAP &&
      (evt.detail as unknown as EventTypes.TouchTapEventDetail).taps >= 2;
    const doubleClick = evt.type === Events.MOUSE_DOUBLE_CLICK || doubleTap;

    // The tap listener anchors an active tap chain at its first tap, so a
    // drag that ends near that anchor is counted as a tap even though it
    // travelled beyond the tap distance. Such a drag was already committed on
    // TOUCH_END; drop the trailing TOUCH_TAP or it would add a duplicate
    // point and close the curve.
    if (
      doubleTap &&
      this.isTouchTapEchoOfLiftCommit(evt.detail.currentPoints.canvas)
    ) {
      return;
    }

    const { annotation, viewportsToRender } = this.editData;
    const { data } = annotation;

    if (data.contour.closed) {
      return;
    }

    const eventDetail = evt.detail;
    const { currentPoints } = eventDetail;
    const { canvas: canvasPoint, world: worldPoint } = currentPoints;
    let closeContour =
      data.handles.points.length >= 2 &&
      doubleClick &&
      !this.configuration.allowOpenSplines;
    let addNewPoint = true;

    // Check if user clicked on the first point to close the curve
    if (data.handles.points.length >= 3) {
      const spline = this._updateSplineInstance(
        eventDetail.element,
        annotation
      );
      const closeCurveDistance = isTouchEvent
        ? this.configuration.spline.touchCloseCurveDistance
        : SPLINE_CLICK_CLOSE_CURVE_DIST;
      const closestControlPoint = spline.getClosestControlPointWithinDistance(
        canvasPoint,
        closeCurveDistance
      );

      if (closestControlPoint?.index === 0) {
        addNewPoint = false;
        closeContour = !this.configuration.allowOpenSplines;
      }
    }

    if (addNewPoint) {
      clearNodeRedo();
      data.handles.points.push(worldPoint);
    }

    data.contour.closed = data.contour.closed || closeContour;
    annotation.invalidated = true;
    triggerAnnotationRender(viewportsToRender);

    const allowOpenSplines =
      doubleClick &&
      this.configuration.allowOpenSplines &&
      data.handles.points.length >= 3;
    if (data.contour.closed || allowOpenSplines) {
      this._endCallback(evt);
    }

    evt.preventDefault();
  };

  private _touchDragDuringDrawCallback = (
    evt: EventTypes.TouchDragEventType
  ): void => {
    // Ignore multi-touch while drawing: the mean point of two fingers is
    // never where the user wants the preview.
    if (evt.detail.currentPointsList.length > 1) {
      return;
    }
    this._mouseMoveCallback(evt);
  };

  private _touchEndDuringDrawCallback = (
    evt: EventTypes.TouchEndEventType
  ): void => {
    const { startPointsList, currentPointsList, startPoints, currentPoints } =
      evt.detail;

    if (startPointsList.length > 1 || currentPointsList.length > 1) {
      return;
    }

    // Gestures that stay within the tap distance are committed by the
    // TOUCH_TAP path; committing them here as well would add the point twice.
    const dragDistance = math.point.distanceToPoint(
      startPoints.canvas,
      currentPoints.canvas
    );
    if (dragDistance <= SplineROITool.TOUCH_TAP_MAX_CANVAS_DISTANCE) {
      return;
    }

    this.recordTouchLiftCommit(currentPoints.canvas);
    this._mouseDownCallback(evt);
  };

  protected _dragCallback = (evt: EventTypes.InteractionEventType): void => {
    this.isDrawing = true;
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const {
      annotation,
      viewportsToRender,
      handleIndex,
      movingTextBox,
      newAnnotation,
    } = this.editData;
    const { data } = annotation;

    if (!this.createMemo(element, annotation, { newAnnotation })) return;

    if (movingTextBox) {
      // Drag mode - moving text box
      const { deltaPoints } = eventDetail as EventTypes.MouseDragEventDetail;
      const worldPosDelta = deltaPoints.world;

      const { textBox } = data.handles;
      const { worldPosition } = textBox;

      worldPosition[0] += worldPosDelta[0];
      worldPosition[1] += worldPosDelta[1];
      worldPosition[2] += worldPosDelta[2];

      textBox.hasMoved = true;
    } else if (handleIndex === undefined) {
      // Drag mode - moving handle
      const { deltaPoints } = eventDetail as EventTypes.MouseDragEventDetail;
      const worldPosDelta = deltaPoints.world;

      this.moveAnnotation(annotation, worldPosDelta);
    } else {
      // Move mode - after double click, and mouse move to draw
      const { currentPoints } = eventDetail;
      const worldPos = currentPoints.world;

      data.handles.points[handleIndex] = [...worldPos];
      annotation.invalidated = true;
    }

    this.editData.hasMoved = true;

    const enabledElement = getEnabledElement(element);
    const { renderingEngine } = enabledElement;

    triggerAnnotationRender(viewportsToRender);
  };

  cancel(element: HTMLDivElement) {
    // If it is not in mid-draw or mid-modify
    if (!this.isDrawing) {
      return;
    }

    this.isDrawing = false;
    this._deactivateDraw(element);
    this._deactivateModify(element);

    const { annotation, viewportsToRender, newAnnotation } = this.editData;

    endDrawing(annotation);
    if (newAnnotation) {
      this.discardAnnotation(annotation);
    } else {
      reportCanceledTextBox(element, this.editData);
      this.doneEditMemo();
    }
    super.cancelAnnotation(annotation);
    triggerAnnotationRender(viewportsToRender);

    this.editData = null;
    return annotation.annotationUID;
  }

  /**
   * Triggers an annotation completed event.
   */
  triggerAnnotationCompleted = (
    annotation: SplineROIAnnotation,
    contourHoleProcessingEnabled: boolean
  ): void => {
    completeContour({
      annotation,
      contourHoleProcessingEnabled,
      changeType: ChangeTypes.Completed,
    });
  };

  /**
   * Triggers an annotation modified event.
   */
  triggerAnnotationModified = (
    annotation: SplineROIAnnotation,
    enabledElement: Types.IEnabledElement,
    changeType = ChangeTypes.StatsUpdated
  ): void => {
    const { viewportId, renderingEngineId } = enabledElement;
    const eventType = Events.ANNOTATION_MODIFIED;
    const eventDetail: AnnotationModifiedEventDetail = {
      annotation,
      viewportId,
      renderingEngineId,
      changeType,
    };

    triggerEvent(eventTarget, eventType, eventDetail);
  };

  /**
   * Triggers an annotation complete or modified event based on changeType.
   */
  triggerChangeEvent = (
    annotation: SplineROIAnnotation,
    enabledElement: Types.IEnabledElement,
    changeType = ChangeTypes.StatsUpdated,
    contourHoleProcessingEnabled
  ): void => {
    if (changeType === ChangeTypes.Completed) {
      this.triggerAnnotationCompleted(annotation, contourHoleProcessingEnabled);
    } else {
      this.triggerAnnotationModified(annotation, enabledElement, changeType);
    }
  };

  private _activateDraw = (element) => {
    state.isInteractingWithTool = true;

    element.addEventListener(Events.MOUSE_MOVE, this._mouseMoveCallback);
    element.addEventListener(Events.MOUSE_DOWN, this._mouseDownCallback);
    element.addEventListener(
      Events.MOUSE_DOUBLE_CLICK,
      this._mouseDownCallback
    );

    element.addEventListener(Events.TOUCH_TAP, this._mouseDownCallback);
    element.addEventListener(
      Events.TOUCH_DRAG,
      this._touchDragDuringDrawCallback
    );
    element.addEventListener(
      Events.TOUCH_END,
      this._touchEndDuringDrawCallback
    );
  };

  protected _deactivateDraw = (element) => {
    state.isInteractingWithTool = false;

    element.removeEventListener(Events.MOUSE_MOVE, this._mouseMoveCallback);
    element.removeEventListener(Events.MOUSE_DOWN, this._mouseDownCallback);
    element.removeEventListener(
      Events.MOUSE_DOUBLE_CLICK,
      this._mouseDownCallback
    );

    element.removeEventListener(Events.TOUCH_TAP, this._mouseDownCallback);
    element.removeEventListener(
      Events.TOUCH_DRAG,
      this._touchDragDuringDrawCallback
    );
    element.removeEventListener(
      Events.TOUCH_END,
      this._touchEndDuringDrawCallback
    );
  };

  protected isContourSegmentationTool(): boolean {
    // Disable contour segmentation behavior because it shall be activated only
    // for SplineContourSegmentationTool
    return false;
  }

  /**
   * The recompute gate of the spline stats (see statsNeedUpdate).  A spline
   * has no intensity statistics, so a complete entry needs its area only.
   */
  protected updateCachedStats(
    annotation: SplineROIAnnotation,
    targetId: string,
    enabledElement: Types.IEnabledElement
  ): void {
    const { data } = annotation;
    const { element } = enabledElement.viewport;
    const statsNeedUpdate = () =>
      this.statsNeedUpdate(data.cachedStats[targetId], 'areaUnit', ['area']);

    if (statsNeedUpdate()) {
      const wasInvalidated = annotation.invalidated;
      data.cachedStats[targetId] = {
        Modality: null,
        area: null,
        areaUnit: null,
      };

      this._calculateCachedStats(annotation, element);
      if (!wasInvalidated && !statsNeedUpdate()) {
        this.triggerAnnotationModified(
          annotation,
          enabledElement,
          ChangeTypes.StatsUpdated
        );
      }
    } else if (annotation.invalidated) {
      this._throttledCalculateCachedStats(annotation, element);
    }
  }

  /**
   * Render an annotation instance
   * @param renderContext - Render context that contains the annotation, enabledElement, etc.
   * @returns True if the annotation is rendered or false otherwise
   */
  protected renderAnnotationInstance(
    renderContext: AnnotationRenderContext
  ): boolean {
    const { enabledElement, targetId, svgDrawingHelper, annotationStyle } =
      renderContext;
    const { viewport } = enabledElement;
    const { worldToCanvas } = viewport;
    const { element } = viewport;
    const annotation = renderContext.annotation as SplineROIAnnotation;
    const { annotationUID, data, highlighted } = annotation;
    const { handles } = data;
    const { points: controlPoints, activeHandleIndex } = handles;
    const newAnnotation = this.editData?.newAnnotation;

    const {
      lineWidth,
      lineDash,
      color,
      locked: annotationLocked,
    } = annotationStyle;

    const canvasCoordinates = controlPoints.map((p) =>
      worldToCanvas(p)
    ) as Types.Point2[];

    const { drawPreviewEnabled } = this.configuration.spline;

    const splineConfig = this._getSplineConfig(data.spline.type);

    if (this._isSplineROIAnnotation(annotation))
      this.updateOutline(annotation, viewport);
    const spline = data.spline.instance;
    super.renderAnnotationInstance(renderContext);

    this.updateCachedStats(annotation, targetId, enabledElement);

    let activeHandleCanvasCoords;

    if (!annotationLocked && !this.editData && activeHandleIndex !== null) {
      // Not locked or creating and hovering over handle, so render handle.
      activeHandleCanvasCoords = [canvasCoordinates[activeHandleIndex]];
    }
    const handlesShown = !!(
      activeHandleCanvasCoords ||
      newAnnotation ||
      highlighted
    );

    if (handlesShown) {
      const handleGroupUID = '0';

      // Move this call to the base class (contour seg) in the near future
      drawHandlesSvg(
        svgDrawingHelper,
        annotationUID,
        handleGroupUID,
        canvasCoordinates,
        {
          color,
          lineWidth,
          handleRadius: '3',
        }
      );
    }

    if (
      drawPreviewEnabled &&
      spline.numControlPoints >= 1 &&
      this.editData?.lastCanvasPoint &&
      !spline.closed
    ) {
      const { lastCanvasPoint } = this.editData;
      const { enableTwoPointPreview } = this.configuration.spline;

      // For splines with only 1 control point, draw a straight line to the cursor
      // only if enableTwoPointPreview is true
      if (spline.numControlPoints === 1 && enableTwoPointPreview) {
        const firstPoint = canvasCoordinates[0];
        const previewPolylinePoints = [firstPoint, lastCanvasPoint];

        drawPolylineSvg(
          svgDrawingHelper,
          annotationUID,
          'previewSplineChange',
          previewPolylinePoints,
          {
            color: '#9EA0CA',
            lineDash: lineDash as string,
            lineWidth: 1,
          }
        );
      } else if (spline.numControlPoints > 1) {
        // For splines with 2 or more control points, use the existing preview logic
        const previewPolylinePoints = spline.getPreviewPolylinePoints(
          lastCanvasPoint,
          this.editData?.closeCurveDistance ?? SPLINE_CLICK_CLOSE_CURVE_DIST
        );

        drawPolylineSvg(
          svgDrawingHelper,
          annotationUID,
          'previewSplineChange',
          previewPolylinePoints,
          {
            color: '#9EA0CA',
            lineDash: lineDash as string,
            lineWidth: 1,
          }
        );
      }
    }

    // The connectors help to edit. A spline of a segmentation shows them with
    // its handles; at rest it looks like every contour of its segmentation.
    if (
      splineConfig.showControlPointsConnectors &&
      (handlesShown || !this.isSegmentationContour(annotation))
    ) {
      const controlPointsConnectors = [...canvasCoordinates];

      // Connect the last point to the first one when the spline is closed
      if (spline.closed) {
        controlPointsConnectors.push(canvasCoordinates[0]);
      }

      drawPolylineSvg(
        svgDrawingHelper,
        annotationUID,
        'controlPointsConnectors',
        controlPointsConnectors,
        {
          color: 'rgba(255, 255, 255, 0.5)',
          lineWidth: 1,
        }
      );
    }

    // A segmentation shows no statistics text, as a labelmap shows none.
    if (!this.isSegmentationContour(annotation))
      this._renderStats(annotation, enabledElement, svgDrawingHelper);

    return true;
  }

  /**
   * Creates new interpolated handles for the spline control given the
   * polyline data.  This allows creating the spline from polyline data
   * directly.
   */
  protected createInterpolatedSplineControl(annotation) {
    if (annotation.data.handles.points?.length) {
      // The interpolation itself created the handles
      return;
    }
    const { polyline } = annotation.data.contour;
    if (!polyline || !polyline.length) {
      return;
    }
    annotation.data.handles.points = [];
    const { points } = annotation.data.handles;
    const increment = Math.max(10, Math.floor(polyline.length / 20));
    for (let i = 0; i < polyline.length - increment; i += increment) {
      points.push(polyline[i]);
    }
    points.push(polyline[polyline.length - 1]);
  }

  public isSplineAnnotation(annotation: ContourAnnotation): boolean {
    return splineToolNames.includes(annotation?.metadata?.toolName);
  }

  public createSplineObjectFromType(
    annotation: ContourAnnotation,
    splineType: string
  ) {
    const splineConfig = this._getSplineConfig(splineType);
    const spline = new splineConfig.Class();
    annotation.data.spline = {
      type: splineConfig.type,
      instance: spline,
      resolution: splineConfig.resolution,
    };
  }

  protected createAnnotation(
    evt: EventTypes.InteractionEventType
  ): ContourAnnotation {
    const contourAnnotation = super.createAnnotation(evt);
    const { world: worldPos } = evt.detail.currentPoints;
    const { type: splineType } = this.configuration.spline;
    const splineConfig = this._getSplineConfig(splineType);
    const spline = new splineConfig.Class();
    const createSpline = () => ({
      type: splineConfig.type,
      instance: spline,
      resolution: splineConfig.resolution,
    });

    // Add an action to create a new spline data on creating an interpolated
    // instance.
    let onInterpolationComplete;
    if (this.configuration.interpolation?.enabled) {
      onInterpolationComplete = (annotation) => {
        annotation.data.spline ||= createSpline();
        this.createInterpolatedSplineControl(annotation);
      };
    }

    return <SplineROIAnnotation>utilities.deepMerge(contourAnnotation, {
      data: {
        handles: {
          points: [[...worldPos]],
        },
        spline: createSpline(),
        cachedStats: {},
      },
      onInterpolationComplete,
    });
  }

  private _renderStats = (annotation, enabledElement, svgDrawingHelper) => {
    const data = annotation.data;
    const { viewport } = enabledElement;
    const targetId = this.getTargetId(viewport);

    if (!data.spline.instance.closed) {
      return;
    }

    const styleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
      annotationUID: annotation.annotationUID,
    };
    const textLines = this.configuration.getTextLines(data, targetId);
    const canvasCoordinates = data.handles.points.map((p) =>
      viewport.worldToCanvas(p)
    );
    this.renderLinkedTextBoxAnnotation({
      enabledElement,
      svgDrawingHelper,
      annotation,
      styleSpecifier,
      textLines,
      canvasCoordinates,
      textBoxUID: 'textBox',
    });
  };

  addControlPointCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: SplineROIAnnotation
  ) => {
    const { data } = annotation;
    const splineType = data.spline.type;
    const splineConfig = this._getSplineConfig(splineType);
    const maxDist = splineConfig.controlPointAdditionDistance;

    if (splineConfig.controlPointAdditionEnabled === false) {
      return;
    }

    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const enabledElement = getEnabledElement(element);
    const { renderingEngine, viewport } = enabledElement;
    const { canvasToWorld } = viewport;

    const spline = this._updateSplineInstance(element, annotation);
    const canvasPos = evt.detail.currentPoints.canvas;
    const closestPointInfo = spline.getClosestPoint(canvasPos);

    if (closestPointInfo.distance > maxDist) {
      return;
    }

    // Add a point at the `u` position from Parameter Space
    if (!this.createMemo(element, annotation)) return;
    if (!this.memo) return;
    const { index, point: canvasPoint } = spline.addControlPointAtU(
      closestPointInfo.uValue
    );

    data.handles.points.splice(index, 0, canvasToWorld(canvasPoint));
    this.updateOutline(annotation, viewport);
    this.triggerAnnotationModified(
      annotation,
      enabledElement,
      ChangeTypes.HandlesUpdated
    );
    this.doneEditMemo();
    annotation.invalidated = true;

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    triggerAnnotationRender(viewportsToRender);
  };

  private _deleteControlPointByIndex(
    element: HTMLDivElement,
    annotation: SplineROIAnnotation,
    controlPointIndex: number
  ) {
    const enabledElement = getEnabledElement(element);
    const { points: controlPoints } = annotation.data.handles;

    // There is no curve with only 2 points
    if (controlPoints.length === 3) {
      removeAnnotation(annotation.annotationUID, {
        viewport: enabledElement.viewport,
        recordHistory: true,
      });
    } else {
      if (!this.createMemo(element, annotation)) return;
      if (!this.memo) return;
      controlPoints.splice(controlPointIndex, 1);
      this.updateOutline(annotation, enabledElement.viewport);
      this.triggerAnnotationModified(
        annotation,
        enabledElement,
        ChangeTypes.HandlesUpdated
      );
      this.doneEditMemo();
    }
    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    annotation.invalidated = true;

    triggerAnnotationRender(viewportsToRender);
  }

  deleteControlPointCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: SplineROIAnnotation
  ) => {
    const splineType = annotation.data.spline.type;
    const splineConfig = this._getSplineConfig(splineType);
    const maxDist = splineConfig.controlPointDeletionDistance;

    if (splineConfig.controlPointDeletionEnabled === false) {
      return;
    }

    const eventDetail = evt.detail;
    const { element, currentPoints } = eventDetail;
    const { canvas: canvasPos } = currentPoints;
    const spline = this._updateSplineInstance(element, annotation);
    const closestControlPoint = spline.getClosestControlPointWithinDistance(
      canvasPos,
      maxDist
    );

    if (!closestControlPoint) {
      return;
    }

    this._deleteControlPointByIndex(
      element,
      annotation,
      closestControlPoint.index
    );
  };

  _isSplineROIAnnotation(
    annotation: Annotation
  ): annotation is SplineROIAnnotation {
    return !!(<SplineROIAnnotation>annotation).data?.spline;
  }

  /**
   * Get a spline config merged with the default settings.
   * @param type - Spline type (CARDINAL, CATMULLROM, LINEAR or BSPLINE)
   * @returns Spline configuration
   */
  private _getSplineConfig(type: string) {
    const { configuration: config } = this;
    const splineConfigs = config.spline.configuration;

    return Object.assign({ type }, DEFAULT_SPLINE_CONFIG, splineConfigs[type]);
  }

  private updateOutline(
    annotation: SplineROIAnnotation,
    viewport: Types.IViewport
  ) {
    const spline = this._updateSplineInstance(viewport.element, annotation);
    const closed = annotation.data.contour.closed;
    const { worldToCanvas } = viewport;
    const [anchor] = annotation.data.handles.points;
    const normal = annotation.metadata?.viewPlaneNormal;
    // A volume pane can cut the slice at another depth than the pane where the
    // points were set. The outline stays in the plane of its points, so that
    // two such panes do not move it back and forth.
    const canvasToWorld = (canvasPoint: Types.Point2): Types.Point3 => {
      const world = viewport.canvasToWorld(canvasPoint);
      if (!anchor || !normal) return world;
      const toAnchor = vec3.subtract([0, 0, 0], anchor, world);
      return vec3.scaleAndAdd(
        [0, 0, 0],
        world,
        normal,
        vec3.dot(toAnchor, normal)
      ) as Types.Point3;
    };
    this.updateContourPolyline(
      annotation,
      {
        points: spline.getPolylinePoints(),
        closed,
        targetWindingDirection: ContourWindingDirection.Clockwise,
      },
      { canvasToWorld, worldToCanvas },
      { updateWindingDirection: closed }
    );
  }

  /** The curve of a spline in the canvas space of one pane. All panes share the
   * curve object, so it holds the points of the pane that asked last. */
  private _updateSplineInstance(
    element: HTMLDivElement,
    annotation: SplineROIAnnotation
  ): ISpline {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const { worldToCanvas } = viewport;
    const { data } = annotation;
    const splineConfig = this._getSplineConfig(data.spline.type);
    // A record that was restored, copied or read from an SR gets its curve here.
    if (!isCurve(data.spline.instance))
      data.spline.instance = new splineConfig.Class();
    const spline = data.spline.instance;
    const worldPoints = data.handles.points;
    const canvasPoints = worldPoints.map(worldToCanvas);
    const resolution =
      splineConfig.resolution !== undefined
        ? parseInt(splineConfig.resolution)
        : undefined;
    const scale =
      splineConfig.scale !== undefined
        ? parseFloat(splineConfig.scale)
        : undefined;

    spline.setControlPoints(canvasPoints);
    spline.closed = !!data.contour.closed;

    // Update spline resolution in case it has changed
    if (
      !spline.fixedResolution &&
      resolution !== undefined &&
      spline.resolution !== resolution
    ) {
      spline.resolution = resolution;
      annotation.invalidated = true;
    }

    // Update Cardinal spline scale in case it has changed
    if (
      spline instanceof CardinalSpline &&
      !spline.fixedScale &&
      scale !== undefined &&
      spline.scale !== scale
    ) {
      spline.scale = scale;
      annotation.invalidated = true;
    }

    return spline;
  }

  private _calculateCachedStats = (
    annotation: SplineROIAnnotation,
    element: HTMLDivElement
  ) => {
    if (!this.configuration.calculateStats) {
      return;
    }
    const data = annotation.data;

    if (!data.contour.closed) {
      return;
    }

    const enabledElement = getEnabledElement(element);

    if (!enabledElement) {
      return;
    }

    const { viewport } = enabledElement;
    const { cachedStats } = data;
    const { polyline: points } = data.contour;
    const finishPass = startStatsPass(annotation);
    const targetIds = Object.keys(cachedStats);

    for (let i = 0; i < targetIds.length; i++) {
      const targetId = targetIds[i];
      const image = this.getTargetImageData(targetId);

      // If image does not exists for the targetId, skip. This can be due
      // to various reasons such as if the target was a volumeViewport, and
      // the volumeViewport has been decached in the meantime.
      if (!image) {
        continue;
      }

      const { metadata } = image;
      const { calibrate, area } = this.getCalibratedContourArea(
        viewport,
        image,
        points,
        annotation.data.contour.holes
      );

      cachedStats[targetId] = {
        Modality: metadata.Modality,
        area,
        areaUnit: calibrate.areaUnit,
      };
    }
    finishPass();

    const invalidated = annotation.invalidated;
    annotation.invalidated = false;

    // Dispatching annotation modified only if it was invalidated
    if (invalidated) {
      this.triggerAnnotationModified(
        annotation,
        enabledElement,
        ChangeTypes.StatsUpdated
      );
    }

    return cachedStats;
  };

  static hydrate = (
    pane: ViewportSelector | string,
    points: Types.Point3[],
    options?: HydrateOptions<SplineROITool> & { splineType?: SplineTypesEnum }
  ): SplineROIAnnotation | undefined => {
    if (points.length < SPLINE_MIN_POINTS) {
      cs3dLogger.warn('Spline requires at least 3 control points');
      return;
    }
    const base = this.hydrateBase(SplineROITool, pane, points, options);
    if (!base) return;
    const { metadata, viewport, placement, instance } = base;
    const splineType = options?.splineType ?? SplineTypesEnum.CatmullRom;
    const SplineClass = instance._getSplineConfig(splineType).Class;
    const splineInstance = new SplineClass();
    const annotation = {
      annotationUID: options?.annotationUID || utilities.uuidv4(),
      data: {
        handles: {
          points,
        },
        label: '',
        cachedStats: {},
        spline: {
          type: splineType,
          instance: splineInstance,
        },
        contour: {
          closed: true,
          // polyline: splinePolylineWorld,
        },
      },
      highlighted: false,
      autoGenerated: false,
      invalidated: true,
      isLocked: false,
      isVisible: true,
      metadata,
    };
    if (!addAnnotation(annotation, placement)) return;
    triggerAnnotationRender(viewport);
    return annotation as SplineROIAnnotation;
  };
}

function defaultGetTextLines(data, targetId): string[] {
  const cachedVolumeStats = data.cachedStats[targetId];
  const { area, isEmptyArea, areaUnit } = cachedVolumeStats;
  const textLines: string[] = [];

  if (area) {
    const areaLine = isEmptyArea
      ? `Area: Oblique not supported`
      : `Area: ${utilities.roundNumber(area)} ${areaUnit}`;

    textLines.push(areaLine);
  }

  return textLines;
}

export default SplineROITool;
