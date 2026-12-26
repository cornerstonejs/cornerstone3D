import { findContourBoundary } from '../../utilities/contours/region';
import type { CachedStats } from '../../types/AnnotationTypes';
import type {
  MeasurementValues,
  ToolMeasurements,
} from '../../types/MeasurementResultTypes';
import { areaValues } from '../../stateManagement/annotation/measurementValues';
import { beginDrawing, endDrawing, clearNodeRedo } from '../../display/drawing';
import { vec3 } from 'gl-matrix';
import {
  getEnabledElement,
  utilities as csUtils,
  triggerEvent,
  eventTarget,
} from '@cornerstonejs/core';
import type { Types, PlanarViewport } from '@cornerstonejs/core';

import { drawHandles as drawHandlesSvg } from '../../drawingSvg';
import { state } from '../../store/state';
import { Events, KeyboardBindings, ChangeTypes } from '../../enums';
import type {
  EventTypes,
  ToolHandle,
  PublicToolProps,
  ToolProps,
  SVGDrawingHelper,
  AnnotationRenderContext,
  TextBoxHandle,
} from '../../types';
import getMouseModifierKey from '../../eventDispatchers/shared/getMouseModifier';
import * as math from '../../utilities/math';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import findHandlePolylineIndex from '../../utilities/contours/findHandlePolylineIndex';
import type { LivewireContourAnnotation } from '../../types/ToolSpecificAnnotationTypes';
import { ContourWindingDirection } from '../../types/ContourAnnotation';
import { triggerAnnotationModified } from '../../stateManagement/annotation/helpers/state';
import { triggerContourAnnotationCompleted } from '../../stateManagement/annotation/helpers/completeContour';
import { startStatsPass } from '../../stateManagement/annotation/resultFreshness';

import {
  isLivewirePixel,
  LivewireScissors,
} from '../../utilities/livewire/LivewireScissors';
import { LivewirePath } from '../../utilities/livewire/LiveWirePath';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import ContourSegmentationBaseTool from '../base/ContourSegmentationBaseTool';
import type { AnnotationModifiedEventDetail } from '../../types/EventTypes';
import { throttle } from '../../utilities';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';
import { getViewportDrawing } from '../../internal/viewportDrawing';
import { reportCanceledTextBox } from '../../internal/reportCanceledTextBox';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.annotation.LivewireContourTool'
);

const CLICK_CLOSE_CURVE_SQR_DIST = 10 ** 2; // px

class LivewireContourTool extends ContourSegmentationBaseTool {
  public static toolName = 'LivewireContour';

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    const values: ToolMeasurements['LivewireContour'] = areaValues(stats);
    return values;
  }

  protected scissors: LivewireScissors;
  /** The scissors from the next handle, used for editing */
  protected scissorsNext: LivewireScissors;

  _throttledCalculateCachedStats: Function;
  editData: {
    annotation: LivewireContourAnnotation;
    viewportsToRender: Types.IViewport[];
    handleIndex?: number;
    movingTextBox?: boolean;
    newAnnotation?: boolean;
    hasMoved?: boolean;
    lastCanvasPoint?: Types.Point2;
    confirmedPath?: LivewirePath;
    currentPath?: LivewirePath;
    /** The next path segment, on the other side of the handle */
    confirmedPathNext?: LivewirePath;
    closed?: boolean;
    worldToSlice?: (point: Types.Point3) => Types.Point2;
    sliceToWorld?: (point: Types.Point2) => Types.Point3;
    originalPath?: Types.Point3[];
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
        getTextLines: defaultGetTextLines,
        calculateStats: true,
        preventHandleOutsideImage: false,
        /**
         * Specify which modifier key is used to add a hole to a contour. The
         * modifier must be pressed when the first point of a new contour is added.
         */
        contourHoleAdditionModifierKey: KeyboardBindings.Shift,

        /**
         * Configuring this to a value larger than 0 will snap handles to nearby
         * livewire points, within the given rectangle surrounding the clicked point.
         * If set to 0, then the exact clicked point will be used instead, which may
         * not be an edge and can result in jagged outlines.
         * The unit is image pixels (index).
         */
        snapHandleNearby: 2,

        /**
         * Distance in canvas pixels from the first control point within
         * which a tap closes the curve when drawing with touch. Mouse
         * clicks keep the default 10px target; finger taps get a larger
         * one, matching the 36px touch proximity used for handle grabs.
         */
        touchCloseCurveDistance: 36,

        /**
         * Interpolation is only available for segmentation versions of these
         * tools.  To use it on the segmentation tools, set enabled to true,
         * and create two livewire contours in the same segment index, separated
         * by at least one slice.
         */
        interpolation: {
          enabled: false,

          /**
           * Set the nearestEdge to snap interpolated handles to an edge within
           * the given number of pixels.  Setting to 0 disables snap to pixel
           * for interpolation and the interpolated point will be used directly.
           * Setting to too large a value may result in many points outside the contour
           * being chosen.
           */
          nearestEdge: 2,
          /**
           * Set to true to show the interpolated polyline, which can be useful
           * when understanding the nearest edge and
           */
          showInterpolationPolyline: false,
        },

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
      },
    }
  ) {
    super(toolProps, defaultToolProps);
    this._throttledCalculateCachedStats = throttle(
      this._calculateCachedStats,
      100,
      { trailing: true }
    );
  }

  protected setupBaseEditData(
    worldPos,
    element,
    annotation,
    nextPos?,
    contourHoleProcessingEnabled?
  ): boolean {
    const enabledElement = getEnabledElement(element);

    if (!enabledElement) {
      return false;
    }

    const viewport = enabledElement.viewport as PlanarViewport;
    // The pixels of a slice cut from a volume come from the volume.
    const isVolumeViewport = getViewportDrawing(viewport) === 'volume';

    if (
      isVolumeViewport &&
      typeof (viewport as { getResolvedView?: unknown }).getResolvedView !==
        'function'
    ) {
      cs3dLogger.warn(
        'LivewireContourTool: the viewport cannot give the pixels of its volume slice'
      );
      return false;
    }

    const viewportImageData = viewport.getImageData();
    const { imageData: vtkImageData } = viewportImageData;
    let worldToSlice: (point: Types.Point3) => Types.Point2;
    let sliceToWorld: (point: Types.Point2) => Types.Point3;
    let width;
    let height;
    let scalarData;

    if (!isVolumeViewport) {
      width = viewportImageData.dimensions[0];
      height = viewportImageData.dimensions[1];

      // Method only to simplify the code making stack and volume viewports code
      // similar and avoiding `if(stack)/else` whenever a coordinate needs to be
      // transformed because `worldToSlice` in this case returns the same IJK
      // coordinate from index space.
      worldToSlice = (point: Types.Point3) => {
        const ijkPoint = csUtils.transformWorldToIndex(vtkImageData, point);
        return [ijkPoint[0], ijkPoint[1]];
      };

      // Method only to simplify the code making stack and volume viewports code
      // similar and avoiding `if(stack)/else` whenever a coordinate needs to be
      // transformed because `sliceToWorld` in this case receives the same IJK
      // coordinate from index space.
      sliceToWorld = (point: Types.Point2) =>
        csUtils.transformIndexToWorld(vtkImageData, [point[0], point[1], 0]);
      scalarData = viewportImageData.scalarData;
    } else if (isVolumeViewport) {
      const sliceImageData = csUtils.getCurrentSliceData(
        viewport as PlanarViewport
      );
      const { sliceToIndexMatrix, indexToSliceMatrix } = sliceImageData;

      worldToSlice = (point: Types.Point3) => {
        const ijkPoint = csUtils.transformWorldToIndex(vtkImageData, point);
        const slicePoint = vec3.transformMat4(
          [0, 0, 0],
          ijkPoint,
          indexToSliceMatrix
        );

        return [Math.round(slicePoint[0]), Math.round(slicePoint[1])];
      };

      sliceToWorld = (point: Types.Point2) => {
        const ijkPoint = vec3.transformMat4(
          [0, 0, 0],
          [point[0], point[1], 0],
          sliceToIndexMatrix
        ) as Types.Point3;

        return csUtils.transformIndexToWorld(vtkImageData, ijkPoint);
      };

      scalarData = sliceImageData.scalarData;
      width = sliceImageData.width;
      height = sliceImageData.height;
    } else {
      throw new Error('Viewport not supported');
    }
    const startPos = worldToSlice(worldPos);
    const nextPixel = nextPos && worldToSlice(nextPos);
    if (
      !isLivewirePixel(startPos, width, height) ||
      (nextPixel && !isLivewirePixel(nextPixel, width, height))
    ) {
      return false;
    }

    scalarData = csUtils.convertToGrayscale(scalarData, width, height);

    if (scalarData.length !== width * height) {
      cs3dLogger.warn(
        `LivewireContourTool: a slice of ${width} x ${height} pixels has ${scalarData.length} values`
      );
      return false;
    }

    this.isDrawing = true;
    let voiRange: Types.VOIRange;
    const sourceViewport: Types.IViewport = viewport;
    if (csUtils.viewportSupportsDisplaySetAppearance(sourceViewport)) {
      const displaySetId = sourceViewport.getSourceDisplaySetId();
      voiRange = (
        displaySetId
          ? (
              sourceViewport.getEffectiveDisplaySetAppearance(displaySetId) as
                | { voiRange?: Types.VOIRange }
                | undefined
            )?.voiRange
          : undefined
      ) as Types.VOIRange;
    }
    this.scissors = LivewireScissors.createInstanceFromRawPixelData(
      scalarData as Float32Array,
      width,
      height,
      voiRange
    );
    if (nextPos) {
      this.scissorsNext = LivewireScissors.createInstanceFromRawPixelData(
        scalarData as Float32Array,
        width,
        height,
        voiRange
      );
      this.scissorsNext.startSearch(nextPixel);
    }

    // Scissors always start at the startPos for both editing handles and
    // for initial rendering
    this.scissors.startSearch(startPos);

    const newAnnotation = !nextPos;

    const confirmedPath = new LivewirePath();
    const currentPath = new LivewirePath();
    const currentPathNext = newAnnotation ? undefined : new LivewirePath();

    confirmedPath.addPoint(startPos);
    confirmedPath.addControlPoint(startPos);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    const lastCanvasPoint = viewport.worldToCanvas(worldPos);

    this.editData = {
      annotation,
      viewportsToRender,
      newAnnotation,
      hasMoved: false,
      lastCanvasPoint,
      confirmedPath,
      currentPath,
      confirmedPathNext: currentPathNext,
      closed: false,
      handleIndex:
        this.editData?.handleIndex ?? annotation.handles?.activeHandleIndex,
      worldToSlice,
      sliceToWorld,
      contourHoleProcessingEnabled,
    };

    return true;
  }

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a CircleROI Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @returns The annotation object.
   *
   */
  addNewAnnotation(
    evt: EventTypes.InteractionEventType
  ): LivewireContourAnnotation {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const { world: worldPos } = currentPoints;
    const annotation = this.createAnnotation(evt);
    const contourHoleProcessingEnabled =
      getMouseModifierKey(evt.detail.event) ===
      this.configuration.contourHoleAdditionModifierKey;

    if (
      !this.setupBaseEditData(
        worldPos,
        element,
        annotation,
        undefined,
        contourHoleProcessingEnabled
      )
    ) {
      return null;
    }
    this.addAnnotation(annotation, element);

    this.createMemo(element, annotation, { newAnnotation: true });
    beginDrawing(this, element, annotation, this.removeNode);
    this._activateDraw(element);
    evt.preventDefault();
    triggerAnnotationRender(this.editData.viewportsToRender);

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
    annotation: LivewireContourAnnotation,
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

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const proximitySquared = proximity * proximity;
    const canvasPoints = annotation.data.contour.polyline.map((p) =>
      viewport.worldToCanvas(p)
    );

    let startPoint = canvasPoints[canvasPoints.length - 1];

    for (let i = 0; i < canvasPoints.length; i++) {
      const endPoint = canvasPoints[i];
      const distanceToPointSquared = math.lineSegment.distanceToPointSquared(
        startPoint,
        endPoint,
        canvasCoords
      );

      if (distanceToPointSquared <= proximitySquared) {
        return true;
      }

      startPoint = endPoint;
    }

    return false;
  };

  toolSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: LivewireContourAnnotation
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
    annotation: LivewireContourAnnotation,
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

  _endCallback = (
    evt: EventTypes.InteractionEventType,
    clearAnnotation = false
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const {
      annotation,
      viewportsToRender,
      newAnnotation,
      contourHoleProcessingEnabled,
    } = this.editData;
    const { data } = annotation;

    // A render applies the path of a move, and the last one may not have been
    // drawn yet.
    this.updateAnnotation(this.editData.currentPath);
    endDrawing(annotation);
    data.handles.activeHandleIndex = null;

    this._deactivateModify(element);
    this._deactivateDraw(element);

    const enabledElement = getEnabledElement(element);

    if (
      !this.finishAnnotation(
        element,
        annotation,
        newAnnotation,
        clearAnnotation
      )
    ) {
      this.clearEditData();
      triggerAnnotationRender(viewportsToRender);
      return;
    }

    triggerAnnotationRender(viewportsToRender);

    const changeType = newAnnotation
      ? ChangeTypes.Completed
      : ChangeTypes.HandlesUpdated;

    this.triggerChangeEvent(
      annotation,
      enabledElement,
      changeType,
      contourHoleProcessingEnabled
    );
    this.doneEditMemo();
    this.clearEditData();
  };

  protected clearEditData() {
    this.editData = null;
    this.scissors = null;
    this.scissorsNext = null;
    this.isDrawing = false;
  }

  /**
   * Triggers an annotation complete or modified event based on changeType.
   */
  triggerChangeEvent = (
    annotation: LivewireContourAnnotation,
    enabledElement: Types.IEnabledElement,
    changeType = ChangeTypes.StatsUpdated,
    contourHoleProcessingEnabled = false
  ): void => {
    if (changeType === ChangeTypes.Completed) {
      triggerContourAnnotationCompleted(
        annotation,
        contourHoleProcessingEnabled
      );
    } else {
      triggerAnnotationModified(
        annotation,
        enabledElement.viewport.element,
        changeType
      );
    }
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

    // A drag that ends within tapMaxDistance of an active tap chain's start
    // is committed by the TOUCH_END path and still counted into the chain's
    // aggregated TOUCH_TAP; ignore that echo so the already-committed point
    // is not added again and the path is not force-closed.
    if (
      doubleTap &&
      this.isTouchTapEchoOfLiftCommit(evt.detail.currentPoints.canvas)
    ) {
      return;
    }

    const { annotation, viewportsToRender, worldToSlice, sliceToWorld } =
      this.editData;

    if (this.editData.closed) {
      return;
    }

    const eventDetail = evt.detail;
    const { element } = eventDetail;
    const { currentPoints } = eventDetail;
    const { canvas: canvasPos, world: worldPosOriginal } = currentPoints;
    const slicePoint = worldToSlice(worldPosOriginal);
    if (
      !isLivewirePixel(slicePoint, this.scissors.width, this.scissors.height)
    ) {
      return;
    }
    let worldPos = worldPosOriginal;
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const controlPoints = this.editData.currentPath.getControlPoints();
    let closePath = controlPoints.length >= 2 && doubleClick;

    clearNodeRedo();

    // Check if user clicked on the first point to close the curve
    if (controlPoints.length >= 2) {
      const closestHandlePoint = {
        index: -1,
        distSquared: Infinity,
      };
      const closeDistSquared = isTouchEvent
        ? this.configuration.touchCloseCurveDistance ** 2
        : CLICK_CLOSE_CURVE_SQR_DIST;

      // Check if there is a control point close to the cursor
      for (let i = 0, len = controlPoints.length; i < len; i++) {
        const controlPoint = controlPoints[i];
        const worldControlPoint = sliceToWorld(controlPoint);
        const canvasControlPoint = viewport.worldToCanvas(worldControlPoint);

        const distSquared = math.point.distanceToPointSquared(
          canvasPos,
          canvasControlPoint
        );

        if (
          distSquared <= closeDistSquared &&
          distSquared < closestHandlePoint.distSquared
        ) {
          closestHandlePoint.distSquared = distSquared;
          closestHandlePoint.index = i;
        }
      }

      if (closestHandlePoint.index === 0) {
        closePath = true;
      }
    }

    const { snapHandleNearby } = this.configuration;
    // Snap the handles as they get created, but not during edit
    if (snapHandleNearby && !this.editData.closed) {
      const currentPath = new LivewirePath();
      const snapPoint = this.scissors.findMinNearby(slicePoint, 1);
      const pathPoints = this.scissors.findPathToPoint(snapPoint);
      currentPath.addPoints(pathPoints);
      currentPath.prependPath(this.editData.confirmedPath);
      worldPos = sliceToWorld(snapPoint);
      this.editData.currentPath = currentPath;
    }

    this.editData.closed = this.editData.closed || closePath;
    this.editData.confirmedPath = this.editData.currentPath;

    // Add the current cursor position as a new control point after clicking
    const lastPoint = this.editData.currentPath.getLastPoint();

    this.editData.confirmedPath.addControlPoint(lastPoint);
    annotation.data.handles.points.push(sliceToWorld(lastPoint));

    // Start a new search starting at the last control point
    this.scissors.startSearch(worldToSlice(worldPos));

    annotation.invalidated = true;
    triggerAnnotationRender(viewportsToRender);

    if (this.editData.closed) {
      // Set isOpenUShapeContour to 'lineSegment' when the tool ends with a double-click
      if (closePath) {
        annotation.data.isOpenUShapeContour = 'lineSegment';
      }
      this._endCallback(evt);
    }

    evt.preventDefault();
  };

  private removeNode = () => {
    const data = this.editData;
    const { annotation, confirmedPath, viewportsToRender } = data;
    const point = annotation.data.handles.points.pop();
    const restore = confirmedPath.takeLastSegment();
    const refresh = () => {
      this.scissors.startSearch(confirmedPath.getLastControlPoint());
      data.currentPath = confirmedPath;
      this.updateAnnotation(confirmedPath);
      annotation.invalidated = true;
      triggerAnnotationRender(viewportsToRender);
    };
    refresh();
    return () => {
      restore();
      annotation.data.handles.points.push(point);
      refresh();
    };
  };

  private _mouseMoveCallback = (evt: EventTypes.InteractionEventType): void => {
    const { element, currentPoints } = evt.detail;
    const { world: worldPos, canvas: canvasPos } = currentPoints;
    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData.lastCanvasPoint = canvasPos;

    const { width: imgWidth, height: imgHeight } = this.scissors;
    const { worldToSlice } = this.editData;
    const slicePoint: Types.Point2 = worldToSlice(worldPos);

    if (!isLivewirePixel(slicePoint, imgWidth, imgHeight)) {
      return;
    }

    const pathPoints = this.scissors.findPathToPoint(slicePoint);
    const currentPath = new LivewirePath();
    currentPath.addPoints(pathPoints);

    // Merge the "confirmed" path that goes from the first control point to the
    // last one with the current path that goes from the last control point to
    // the cursor point
    currentPath.prependPath(this.editData.confirmedPath);

    // Store the new path
    this.editData.currentPath = currentPath;

    triggerAnnotationRender(viewportsToRender);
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
    if (dragDistance <= LivewireContourTool.TOUCH_TAP_MAX_CANVAS_DISTANCE) {
      return;
    }

    this.recordTouchLiftCommit(currentPoints.canvas);
    this._mouseDownCallback(evt);
  };

  public editHandle(
    worldPos: Types.Point3,
    element,
    annotation: LivewireContourAnnotation,
    handleIndex: number
  ) {
    const { data } = annotation;
    const { points: handlePoints } = data.handles;
    const { length: numHandles } = handlePoints;
    const previousHandle =
      handlePoints[(handleIndex - 1 + numHandles) % numHandles];
    const nextHandle = handlePoints[(handleIndex + 1) % numHandles];

    if (!this.editData?.confirmedPathNext) {
      if (
        !this.setupBaseEditData(previousHandle, element, annotation, nextHandle)
      ) {
        return;
      }
      const { polyline } = data.contour;
      const confirmedPath = new LivewirePath();
      const confirmedPathNext = new LivewirePath();
      const { worldToSlice } = this.editData;
      const previousIndex = findHandlePolylineIndex(
        annotation,
        handleIndex - 1
      );
      const nextIndex = findHandlePolylineIndex(annotation, handleIndex + 1);
      if (nextIndex === -1 || previousIndex === -1) {
        throw new Error(
          `Can't find handle index ${nextIndex === -1 && nextHandle} ${
            previousIndex === -1 && previousHandle
          }`
        );
      }
      if (handleIndex === 0) {
        // For this case, the next/previous indices are swapped, and the
        // path data gets inserted in between the newly generated data, so
        // handle this case specially
        confirmedPathNext.addPoints(
          polyline.slice(nextIndex + 1, previousIndex).map(worldToSlice)
        );
      } else {
        confirmedPath.addPoints(
          polyline.slice(0, previousIndex + 1).map(worldToSlice)
        );
        confirmedPathNext.addPoints(
          polyline.slice(nextIndex, polyline.length).map(worldToSlice)
        );
      }
      this.editData.confirmedPath = confirmedPath;
      this.editData.confirmedPathNext = confirmedPathNext;
    }
    const { editData, scissors } = this;
    const { worldToSlice, sliceToWorld } = editData;

    const { activeHandleIndex } = data.handles;
    if (activeHandleIndex === null || activeHandleIndex === undefined) {
      data.handles.activeHandleIndex = handleIndex;
    } else if (activeHandleIndex !== handleIndex) {
      throw new Error(
        `Trying to edit a different handle than the one currently being edited ${handleIndex}!==${data.handles.activeHandleIndex}`
      );
    }
    const slicePos = worldToSlice(worldPos);
    if (!isLivewirePixel(slicePos, scissors.width, scissors.height)) {
      return;
    }
    handlePoints[handleIndex] = sliceToWorld(slicePos);

    const pathPointsLeft = scissors.findPathToPoint(slicePos);
    const pathPointsRight = this.scissorsNext.findPathToPoint(slicePos);
    const currentPath = new LivewirePath();

    // Merge the "confirmed" path that goes from the first control point to the
    // last one with the current path that goes from the last control point to
    // the cursor point
    currentPath.prependPath(editData.confirmedPath);
    if (handleIndex !== 0) {
      currentPath.addPoints(pathPointsLeft);
    }
    currentPath.addPoints(pathPointsRight.reverse());
    currentPath.appendPath(editData.confirmedPathNext);
    if (handleIndex === 0) {
      currentPath.addPoints(pathPointsLeft);
    }

    // Store the new path
    editData.currentPath = currentPath;

    annotation.invalidated = true;
    editData.hasMoved = true;
    editData.closed = true;
  }

  protected _dragCallback = (evt: EventTypes.InteractionEventType): void => {
    this.isDrawing = true;
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const {
      annotation,
      viewportsToRender,
      movingTextBox,
      handleIndex,
      newAnnotation,
    } = this.editData;
    if (!this.createMemo(element, annotation, { newAnnotation })) return;
    const { data } = annotation;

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
      cs3dLogger.warn('Drag annotation not implemented');
    } else {
      // Move mode - after double click, and mouse move to draw
      const { currentPoints } = eventDetail;
      const worldPos = currentPoints.world;
      this.editHandle(worldPos, element, annotation, handleIndex);
    }

    this.editData.hasMoved = true;

    triggerAnnotationRender(viewportsToRender);
  };

  cancel = (element: HTMLDivElement) => {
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
      // The edit stays, so its handle and its path have to agree.
      this.updateAnnotation(this.editData.currentPath);
      reportCanceledTextBox(element, this.editData);
      this.doneEditMemo();
    }
    triggerAnnotationRender(viewportsToRender);
    this.clearEditData();
    return annotation.annotationUID;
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

  public renderAnnotation(
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  ): boolean {
    // Update the annotation that is in editData (being edited)
    this.updateAnnotation(this.editData?.currentPath);

    return super.renderAnnotation(enabledElement, svgDrawingHelper);
  }

  protected isContourSegmentationTool(): boolean {
    // Disable contour segmentation behavior because it shall be activated only
    // for LivewireContourSegmentationTool
    return false;
  }

  protected createAnnotation(evt: EventTypes.InteractionEventType) {
    const contourSegmentationAnnotation = super.createAnnotation(evt);
    const { world: worldPos } = evt.detail.currentPoints;

    const annotation = <LivewireContourAnnotation>csUtils.deepMerge(
      contourSegmentationAnnotation,
      {
        data: {
          handles: {
            points: [[...worldPos]],
          },
        },
      }
    );
    return annotation;
  }

  /**
   * Render an annotation instance
   * @param renderContext - Render context that contains the annotation, enabledElement, etc.
   * @returns True if the annotation is rendered or false otherwise
   */
  protected renderAnnotationInstance(
    renderContext: AnnotationRenderContext<LivewireContourAnnotation>
  ): boolean {
    const {
      annotation,
      enabledElement,
      svgDrawingHelper,
      annotationStyle,
      targetId,
    } = renderContext;

    const { viewport } = enabledElement;
    const { element } = viewport;
    const { worldToCanvas } = viewport;
    const { annotationUID, data, highlighted } = annotation;
    const { handles } = data;
    const newAnnotation = this.editData?.newAnnotation;
    const { lineWidth, lineDash, color } = annotationStyle;

    // Render the first control point only when the annotation is drawn for the
    // first time to make it easier to know where the user needs to click to
    // to close the ROI.
    if (
      highlighted ||
      (newAnnotation &&
        annotation.annotationUID === this.editData?.annotation?.annotationUID)
    ) {
      const handleGroupUID = '0';
      const canvasHandles = handles.points.map(worldToCanvas);

      drawHandlesSvg(
        svgDrawingHelper,
        annotationUID,
        handleGroupUID,
        canvasHandles,
        {
          color,
          lineDash,
          lineWidth,
        }
      );
    }

    // Let the base class render the contour
    super.renderAnnotationInstance(renderContext);

    if (
      !data.cachedStats[targetId] ||
      (data.cachedStats[targetId] as Record<string, unknown>)?.areaUnit === null
    ) {
      data.cachedStats[targetId] = {
        Modality: null,
        area: null,
        areaUnit: null,
      };

      this._calculateCachedStats(annotation, element);
    } else if (annotation.invalidated) {
      this._throttledCalculateCachedStats(annotation, element);
    }

    // A segmentation shows no statistics text, as a labelmap shows none.
    if (!this.isSegmentationContour(annotation))
      this._renderStats(annotation, enabledElement, svgDrawingHelper);

    return true;
  }

  private _calculateCachedStats = (
    annotation: LivewireContourAnnotation,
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

    // The pane can close before the last throttled call.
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

  private _renderStats = (annotation, enabledElement, svgDrawingHelper) => {
    const data = annotation.data;
    const { viewport } = enabledElement;
    const targetId = this.getTargetId(viewport);

    if (!data.contour.closed) {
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

  triggerAnnotationModified = (
    annotation: LivewireContourAnnotation,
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

  protected updateAnnotation(livewirePath: LivewirePath) {
    if (!this.editData || !livewirePath) {
      return;
    }

    const { annotation, sliceToWorld, worldToSlice, closed, newAnnotation } =
      this.editData;
    let { pointArray: imagePoints } = livewirePath;

    if (imagePoints.length > 1) {
      imagePoints = [...imagePoints, imagePoints[0]];
    }

    // Save the annotation in clockwise winding direction only after closing it
    // because reversing the handle points may cause some weird issues
    const targetWindingDirection =
      newAnnotation && closed ? ContourWindingDirection.Clockwise : undefined;

    this.updateContourPolyline(
      annotation,
      {
        points: imagePoints,
        closed,
        targetWindingDirection,
      },
      {
        canvasToWorld: sliceToWorld,
        worldToCanvas: worldToSlice,
      }
    );
  }
}

export default LivewireContourTool;

function defaultGetTextLines(data, targetId): string[] {
  const cachedVolumeStats = data.cachedStats[targetId];
  const { area, areaUnit } = cachedVolumeStats;
  const textLines: string[] = [];

  if (area) {
    const areaLine = `Area: ${csUtils.roundNumber(area)} ${areaUnit}`;

    textLines.push(areaLine);
  }

  return textLines;
}
