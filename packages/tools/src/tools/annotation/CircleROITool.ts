import { getToolCandidates } from '../../stateManagement/annotation/toolAnnotations';
import type {
  MeasurementValues,
  ToolMeasurements,
} from '../../types/MeasurementResultTypes';
import {
  areaValues,
  finite,
  intensityValues,
  present,
  text,
} from '../../stateManagement/annotation/measurementValues';
import type { CachedStats, HydrateOptions } from '../../types/AnnotationTypes';
import type { ViewportSelector } from '../../display/types';
import { AnnotationTool, BaseTool, measurementTargetFilters } from '../base';
import { vec2, vec3 } from 'gl-matrix';

import { getEnabledElement, utilities as csUtils } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import { getCalibratedLengthUnitsAndScale } from '../../utilities/getCalibratedUnits';
import throttle from '../../utilities/throttle';
import { addAnnotation } from '../../stateManagement/annotation/annotationState';
import {
  dropResult,
  startStatsPass,
} from '../../stateManagement/annotation/resultFreshness';
import { isAnnotationLocked } from '../../stateManagement/annotation/annotationLocking';
import {
  triggerAnnotationCompleted,
  triggerAnnotationModified,
} from '../../stateManagement/annotation/helpers/state';
import {
  drawCircle as drawCircleSvg,
  drawHandles as drawHandlesSvg,
  drawEllipseByCoordinates,
} from '../../drawingSvg';
import { state } from '../../store/state';
import { ChangeTypes, Events, MeasurementType } from '../../enums';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import {
  resetElementCursor,
  hideElementCursor,
} from '../../cursors/elementCursor';
import type {
  EventTypes,
  ToolHandle,
  TextBoxHandle,
  PublicToolProps,
  ToolProps,
  SVGDrawingHelper,
  Annotation,
  Statistics,
} from '../../types';
import type { CircleROIAnnotation } from '../../types/ToolSpecificAnnotationTypes';

import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import { getMeasuredUnit, trackSlices } from '../../internal/measuredUnit';
import { isViewportPreScaled } from '../../utilities/viewport/isViewportPreScaled';
import {
  getCanvasCircleCorners,
  getCanvasCircleRadius,
} from '../../utilities/math/circle';
import { getCanvasEllipseCorners } from '../../utilities/math/ellipse';
import { BasicStatsCalculator } from '../../utilities/math/basic';
import { getStyleProperty } from '../../stateManagement/annotation/config/helpers';
import {
  createGetTextLines,
  type MetricDefinition,
} from '../../utilities/defaultGetTextLines';
import getEllipseWorldCoordinates from '../../utilities/getEllipseWorldCoordinates';
import sampleAreaAnnotationVoxels from '../../utilities/sampleAreaAnnotationVoxels';
import { hasValidAreaAnnotationDimensions } from '../../utilities/areaAnnotationShapeUtils';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.annotation.CircleROITool'
);

const { transformWorldToIndex } = csUtils;
const { createCircleShape } = csUtils.voxelSlab;

/**
 * CircleROITool let you draw annotations that measures the statistics
 * such as area, max, mean and stdDev of an elliptical region of interest.
 * You can use CircleROITool in all perpendicular views (axial, sagittal, coronal).
 * Note: annotation tools in cornerstone3DTools exists in the exact location
 * in the physical 3d space, as a result, by default, all annotations that are
 * drawing in the same frameOfReference will get shared between viewports that
 * are in the same frameOfReference. Circle tool's text box lines are dynamically
 * generated based on the viewport's underlying Modality. For instance, if
 * the viewport is displaying CT, the text box will shown the statistics in Hounsfield units,
 * and if the viewport is displaying PET, the text box will show the statistics in
 * SUV units.
 *
 * The resulting annotation's data (statistics) and metadata (the
 * state of the viewport while drawing was happening) will get added to the
 * ToolState manager and can be accessed from the ToolState by calling getAnnotations
 * or similar methods.
 *
 * Changing tool configuration (see below) you can make the tool to draw the center
 * point circle with a given radius.
 *
 * ```js
 * cornerstoneTools.addTool(CircleROITool)
 *
 * const toolGroup = ToolGroupManager.createToolGroup('toolGroupId')
 *
 * toolGroup.addTool(CircleROITool.toolName)
 *
 * toolGroup.addViewport('viewportId', 'renderingEngineId')
 *
 * toolGroup.setToolActive(CircleROITool.toolName, {
 *   bindings: [
 *    {
 *       mouseButton: MouseBindings.Primary, // Left Click
 *     },
 *   ],
 * })
 *
 * // draw a circle at the center point with 4px radius.
 * toolGroup.setToolConfiguration(CircleROITool.toolName, {
 *   centerPointRadius: 4,
 * });
 * ```
 *
 * Read more in the Docs section of the website.
 */

class CircleROITool extends AnnotationTool {
  static toolName = 'CircleROI';

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    const area = areaValues(stats);
    if (!area) return;
    const values: ToolMeasurements['CircleROI'] = present({
      ...area,
      radius: finite(stats.radius),
      radiusUnit: text(stats.radiusUnit),
      perimeter: finite(stats.perimeter),
      ...intensityValues(stats),
    });
    return values;
  }

  _throttledCalculateCachedStats: Function;
  editData: {
    annotation: Annotation;
    viewportsToRender: Types.IViewport[];
    handleIndex?: number;
    movingTextBox?: boolean;
    newAnnotation?: boolean;
    hasMoved?: boolean;
  } | null;
  isDrawing: boolean;
  isHandleOutsideImage = false;

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        shadow: true,
        preventHandleOutsideImage: false,
        // Whether to store point data in the annotation
        storePointData: false,
        // Radius of the circle to draw  at the center point of the circle.
        // Set this zero(0) in order not to draw the circle.
        centerPointRadius: 0,
        calculateStats: true,
        getTextLines: defaultGetTextLines,
        statsCalculator: BasicStatsCalculator,
        simplified: true, // If true, only 2 points are used for the handles, otherwise 5 points are used
        // By default show the statistics of every display set containing
        // pixel values (eg both CT and PT on a fusion viewport), but never
        // SEG and the like - see measurementTargetFilters for alternatives
        targetsFilter: measurementTargetFilters.allPixelData,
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

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a CircleROI Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @returns The annotation object.
   *
   */
  addNewAnnotation = (
    evt: EventTypes.InteractionEventType
  ): Annotation | null => {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const worldPos = currentPoints.world;

    this.isDrawing = true;

    let points;
    if (this.configuration.simplified) {
      points = [[...worldPos], [...worldPos]] as [Types.Point3, Types.Point3];
    } else {
      points = [
        [...worldPos],
        [...worldPos],
        [...worldPos],
        [...worldPos],
        [...worldPos],
      ] as [
        Types.Point3,
        Types.Point3,
        Types.Point3,
        Types.Point3,
        Types.Point3,
      ];
    }

    const annotation = <CircleROIAnnotation>this.createAnnotation(evt, points);

    addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      newAnnotation: true,
      hasMoved: false,
    };
    this._activateDraw(element);
    this.beginAnnotation(element, annotation);

    hideElementCursor(element);

    evt.preventDefault();

    triggerAnnotationRender(viewportsToRender);

    return annotation;
  };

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
    annotation: CircleROIAnnotation,
    canvasCoords: Types.Point2,
    proximity: number
  ): boolean => {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const { points } = annotation.data.handles;
    // Get the radius in world units from the drag distance
    const ellipseWorldCoordinates = getEllipseWorldCoordinates(
      points.slice(0, 2) as [Types.Point3, Types.Point3],
      viewport
    );

    const ellipseCanvasCoordinates = ellipseWorldCoordinates.map((p) =>
      viewport.worldToCanvas(p)
    ) as [Types.Point2, Types.Point2, Types.Point2, Types.Point2];
    const canvasCorners = getCanvasEllipseCorners(
      ellipseCanvasCoordinates as [
        Types.Point2,
        Types.Point2,
        Types.Point2,
        Types.Point2,
      ]
    );

    const [canvasPoint1, canvasPoint2] = canvasCorners;

    const minorEllipse = {
      left: Math.min(canvasPoint1[0], canvasPoint2[0]) + proximity / 2,
      top: Math.min(canvasPoint1[1], canvasPoint2[1]) + proximity / 2,
      width: Math.abs(canvasPoint1[0] - canvasPoint2[0]) - proximity,
      height: Math.abs(canvasPoint1[1] - canvasPoint2[1]) - proximity,
    };

    const majorEllipse = {
      left: Math.min(canvasPoint1[0], canvasPoint2[0]) - proximity / 2,
      top: Math.min(canvasPoint1[1], canvasPoint2[1]) - proximity / 2,
      width: Math.abs(canvasPoint1[0] - canvasPoint2[0]) + proximity,
      height: Math.abs(canvasPoint1[1] - canvasPoint2[1]) + proximity,
    };

    const pointInMinorEllipse = this._pointInEllipseCanvas(
      minorEllipse,
      canvasCoords
    );
    const pointInMajorEllipse = this._pointInEllipseCanvas(
      majorEllipse,
      canvasCoords
    );

    if (pointInMajorEllipse && !pointInMinorEllipse) {
      return true;
    }

    return false;
  };

  /**
   * This is a temporary function to use the old ellipse's canvas-based
   * calculation for isPointNearTool, we should move the the world-based
   * calculation to the tool's isPointNearTool function.
   *
   * @param ellipse - The ellipse object
   * @param location - The location to check
   * @returns True if the point is inside the ellipse
   */
  _pointInEllipseCanvas(ellipse, location: Types.Point2): boolean {
    const xRadius = ellipse.width / 2;
    const yRadius = ellipse.height / 2;

    if (xRadius <= 0.0 || yRadius <= 0.0) {
      return false;
    }

    const center = [ellipse.left + xRadius, ellipse.top + yRadius];
    const normalized = [location[0] - center[0], location[1] - center[1]];

    const inEllipse =
      (normalized[0] * normalized[0]) / (xRadius * xRadius) +
        (normalized[1] * normalized[1]) / (yRadius * yRadius) <=
      1.0;

    return inEllipse;
  }

  toolSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: CircleROIAnnotation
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

    hideElementCursor(element);

    this._activateModify(element);

    triggerAnnotationRender(viewportsToRender);

    evt.preventDefault();
  };

  handleSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: CircleROIAnnotation,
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

    hideElementCursor(element);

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
      hasMoved,
      movingTextBox,
    } = this.editData;
    const { data } = annotation;

    if (newAnnotation && !hasMoved) {
      return;
    }

    // Circle ROI tool should reset its highlight to false on mouse up (as opposed
    // to other tools that keep it highlighted until the user moves. The reason
    // is that we use top-left and bottom-right handles to define the circle,
    // and they are by definition not in the circle on mouse up.
    annotation.highlighted = false;
    data.handles.activeHandleIndex = null;

    this._deactivateModify(element);
    this._deactivateDraw(element);

    resetElementCursor(element);

    this.editData = null;
    this.isDrawing = false;

    if (!this.finishAnnotation(element, annotation, newAnnotation)) return;

    triggerAnnotationRender(viewportsToRender);

    if (newAnnotation) {
      triggerAnnotationCompleted(annotation);
    } else if (movingTextBox && hasMoved) {
      triggerAnnotationModified(
        annotation,
        element,
        ChangeTypes.HandlesUpdated
      );
    }
    this.doneEditMemo();
  };

  _dragDrawCallback = (evt: EventTypes.InteractionEventType): void => {
    this.isDrawing = true;
    const eventDetail = evt.detail;
    const { element, currentPoints } = eventDetail;
    const { world: worldPos, canvas: currentCanvasPoints } = currentPoints;
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const { canvasToWorld } = viewport;

    const { annotation, viewportsToRender, newAnnotation } = this.editData;
    if (!this.createMemo(element, annotation, { newAnnotation })) return;
    const { data } = annotation;
    const centerWorld = data.handles.points[0];
    const centerCanvas = viewport.worldToCanvas(centerWorld as Types.Point3);

    if (this.configuration.simplified) {
      data.handles.points[1] = worldPos;
    } else {
      const radiusCanvas = vec2.distance(centerCanvas, currentCanvasPoints);

      // Update other handles based on the new radius
      data.handles.points[0] = [...centerWorld];
      data.handles.points[1] = canvasToWorld([
        centerCanvas[0],
        centerCanvas[1] - radiusCanvas,
      ]);
      data.handles.points[2] = canvasToWorld([
        centerCanvas[0],
        centerCanvas[1] + radiusCanvas,
      ]);
      data.handles.points[3] = canvasToWorld([
        centerCanvas[0] - radiusCanvas,
        centerCanvas[1],
      ]);
      data.handles.points[4] = canvasToWorld([
        centerCanvas[0] + radiusCanvas,
        centerCanvas[1],
      ]);
    }

    annotation.invalidated = true;

    this.editData.hasMoved = true;

    triggerAnnotationRender(viewportsToRender);

    triggerAnnotationModified(annotation, element, ChangeTypes.HandlesUpdated);
  };

  _dragModifyCallback = (evt: EventTypes.InteractionEventType): void => {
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
    if (!this.createMemo(element, annotation, { newAnnotation })) return;
    const { data } = annotation;

    if (movingTextBox) {
      const { deltaPoints } = eventDetail;
      const worldPosDelta = deltaPoints.world;

      const { textBox } = data.handles;
      const { worldPosition } = textBox;

      worldPosition[0] += worldPosDelta[0];
      worldPosition[1] += worldPosDelta[1];
      worldPosition[2] += worldPosDelta[2];

      textBox.hasMoved = true;
      this.editData.hasMoved = true;
    } else if (handleIndex === undefined) {
      // Moving tool
      const { deltaPoints } = eventDetail;
      const worldPosDelta = deltaPoints.world;

      const points = data.handles.points;

      points.forEach((point) => {
        point[0] += worldPosDelta[0];
        point[1] += worldPosDelta[1];
        point[2] += worldPosDelta[2];
      });
      annotation.invalidated = true;
    } else {
      this._dragHandle(evt);
      annotation.invalidated = true;
    }

    triggerAnnotationRender(viewportsToRender);

    if (annotation.invalidated) {
      triggerAnnotationModified(
        annotation,
        element,
        ChangeTypes.HandlesUpdated
      );
    }
  };

  _dragHandle = (evt: EventTypes.InteractionEventType): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;
    const enabledElement = getEnabledElement(element);
    const { canvasToWorld, worldToCanvas } = enabledElement.viewport;

    const { annotation, handleIndex } = this.editData;
    const { data } = annotation;
    const { points } = data.handles;

    const { currentPoints, deltaPoints } = eventDetail;

    // If the handleIndex is 0, it means we are moving the whole ROI
    if (handleIndex === 0) {
      const worldPosDelta = deltaPoints.world;

      points.forEach((point) => {
        vec3.add(point, point, worldPosDelta);
      });
    } else {
      const centerWorld = points[0];
      const centerCanvas = worldToCanvas(centerWorld);
      const currentCanvasPoint = currentPoints.canvas;

      const newRadiusCanvas = vec2.distance(centerCanvas, currentCanvasPoint);
      //Update the handles based on the new radius
      points[1] = canvasToWorld([
        centerCanvas[0],
        centerCanvas[1] - newRadiusCanvas,
      ]); // Top
      points[2] = canvasToWorld([
        centerCanvas[0],
        centerCanvas[1] + newRadiusCanvas,
      ]); // Bottom
      points[3] = canvasToWorld([
        centerCanvas[0] - newRadiusCanvas,
        centerCanvas[1],
      ]); // Left
      points[4] = canvasToWorld([
        centerCanvas[0] + newRadiusCanvas,
        centerCanvas[1],
      ]); // Right
    }
    annotation.invalidated = true;
  };

  _activateModify = (element) => {
    state.isInteractingWithTool = true;
    element.addEventListener(Events.MOUSE_UP, this._endCallback);
    element.addEventListener(Events.MOUSE_DRAG, this._dragModifyCallback);
    element.addEventListener(Events.MOUSE_CLICK, this._endCallback);
    element.addEventListener(Events.TOUCH_END, this._endCallback);
    element.addEventListener(Events.TOUCH_DRAG, this._dragModifyCallback);
    element.addEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  _deactivateModify = (element) => {
    state.isInteractingWithTool = false;
    element.removeEventListener(Events.MOUSE_UP, this._endCallback);
    element.removeEventListener(Events.MOUSE_DRAG, this._dragModifyCallback);
    element.removeEventListener(Events.MOUSE_CLICK, this._endCallback);
    element.removeEventListener(Events.TOUCH_END, this._endCallback);
    element.removeEventListener(Events.TOUCH_DRAG, this._dragModifyCallback);
    element.removeEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  _activateDraw = (element) => {
    state.isInteractingWithTool = true;
    element.addEventListener(Events.MOUSE_UP, this._endCallback);
    element.addEventListener(Events.MOUSE_DRAG, this._dragDrawCallback);
    element.addEventListener(Events.MOUSE_MOVE, this._dragDrawCallback);
    element.addEventListener(Events.MOUSE_CLICK, this._endCallback);
    element.addEventListener(Events.TOUCH_END, this._endCallback);
    element.addEventListener(Events.TOUCH_DRAG, this._dragDrawCallback);
    element.addEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  _deactivateDraw = (element) => {
    state.isInteractingWithTool = false;
    element.removeEventListener(Events.MOUSE_UP, this._endCallback);
    element.removeEventListener(Events.MOUSE_DRAG, this._dragDrawCallback);
    element.removeEventListener(Events.MOUSE_MOVE, this._dragDrawCallback);
    element.removeEventListener(Events.MOUSE_CLICK, this._endCallback);
    element.removeEventListener(Events.TOUCH_END, this._endCallback);
    element.removeEventListener(Events.TOUCH_DRAG, this._dragDrawCallback);
    element.removeEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  /**
   * it is used to draw the circleROI annotation in each
   * request animation frame. It calculates the updated cached statistics if
   * data is invalidated and cache it.
   *
   * @param enabledElement - The Cornerstone's enabledElement.
   * @param svgDrawingHelper - The svgDrawingHelper providing the context for drawing.
   */
  renderAnnotation = (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  ): boolean => {
    let renderStatus = false;
    const { viewport } = enabledElement;
    const { element } = viewport;

    let annotations = getToolCandidates(this.getToolName(), element);

    if (!annotations?.length) {
      return renderStatus;
    }

    annotations = this.filterInteractableAnnotationsForElement(
      element,
      annotations
    );

    if (!annotations?.length) {
      return renderStatus;
    }

    const renderingEngine = viewport.getRenderingEngine();

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < annotations.length; i++) {
      const annotation = annotations[i] as CircleROIAnnotation;
      const { annotationUID, data } = annotation;
      const { handles } = data;
      const { points, activeHandleIndex } = handles;

      const targetIds = this.getMeasurementTargets(viewport, data);
      styleSpecifier.annotationUID = annotationUID;

      const { color, lineWidth, lineDash } = this.getAnnotationStyle({
        annotation,
        styleSpecifier,
      });

      const canvasCoordinates: Types.Point2[] = points.map((p) =>
        viewport.worldToCanvas(p)
      );
      const center = canvasCoordinates[0];
      const radius = getCanvasCircleRadius([center, canvasCoordinates[1]]);
      const canvasCorners = getCanvasCircleCorners([
        center,
        canvasCoordinates[1],
      ]);

      const { centerPointRadius } = this.configuration;

      // If cachedStats does not exist for one of the measurement targets, or
      // is incomplete (see statsNeedUpdate), force to recalculate the stats
      // from the points.  Every filtered target gets seeded here, so a single
      // (eg fusion) viewport computes the stats for all of them even when no
      // other viewport has done so.
      if (
        this.ensureCachedStatsTargets(data, targetIds, this.statsNeedUpdate)
      ) {
        const wasInvalidated = annotation.invalidated;
        this._calculateCachedStats(
          annotation,
          viewport,
          renderingEngine,
          enabledElement
        );
        if (
          !wasInvalidated &&
          targetIds.some((id) => !this.statsNeedUpdate(data.cachedStats[id]))
        ) {
          triggerAnnotationModified(
            annotation,
            element,
            ChangeTypes.StatsUpdated
          );
        }
      } else if (annotation.invalidated) {
        // A change - recompute (throttled, so slow stats are not recomputed
        // every frame during a drag).  Clearing stale targets and rebuilding
        // the cumulative key set is done inside _calculateCachedStats, gated
        // by the invalidated flag.
        this._throttledCalculateCachedStats(
          annotation,
          viewport,
          renderingEngine,
          enabledElement
        );
        // An edit makes stale the statistics that a pane of the same images
        // computed for the image of the annotation while it showed it: drop
        // them where a pane holds that image but shows another, so that it
        // computes them again when it shows it. The statistics of this pane
        // stay, however it draws.
        const { referencedImageId } = annotation.metadata;
        const ownTargetIds = this.getMeasurementTargets(viewport, data);

        if (referencedImageId) {
          // invalidate all the relevant stackViewports if they are not
          // at the referencedImageId
          for (const targetId in data.cachedStats) {
            if (
              targetId.startsWith('imageId') &&
              !ownTargetIds.includes(targetId)
            ) {
              const referencedImageURI =
                csUtils.imageIdToURI(referencedImageId);
              const viewports = csUtils
                .getViewportsWithImageURI(referencedImageURI)
                .filter((vp) => vp.renderingEngineId === renderingEngine.id);

              const invalidatedStack = viewports.find((vp) => {
                // The stack viewport that contains the imageId but is not
                // showing it currently
                const currentImageURI = csUtils.imageIdToURI(
                  vp.getCurrentImageId()
                );
                return currentImageURI !== referencedImageURI;
              });

              if (invalidatedStack) {
                dropResult(annotation, targetId);
              }
            }
          }
        }
      }

      // If rendering engine has been destroyed while rendering
      if (!viewport.getRenderingEngine()) {
        cs3dLogger.warn('Rendering Engine has been destroyed');
        return renderStatus;
      }

      let activeHandleCanvasCoords;

      if (
        !isAnnotationLocked(annotationUID) &&
        !this.editData &&
        activeHandleIndex !== null
      ) {
        if (this.configuration.simplified) {
          activeHandleCanvasCoords = [canvasCoordinates[activeHandleIndex]];
        } else {
          activeHandleCanvasCoords = canvasCoordinates;
        }
      }

      const showHandlesAlways = Boolean(
        getStyleProperty('showHandlesAlways', {} as StyleSpecifier)
      );
      if (activeHandleCanvasCoords || showHandlesAlways) {
        const handleGroupUID = '0';
        drawHandlesSvg(
          svgDrawingHelper,
          annotationUID,
          handleGroupUID,
          showHandlesAlways ? canvasCoordinates : activeHandleCanvasCoords,
          {
            color,
          }
        );
      }

      const dataId = `${annotationUID}-circle`;
      const circleUID = '0';

      // Get the radius in world units from the drag distance
      const ellipseWorldCoordinates = getEllipseWorldCoordinates(
        [points[0], points[1]],
        viewport
      );

      const ellipseCanvasCoordinates = ellipseWorldCoordinates.map((p) =>
        viewport.worldToCanvas(p)
      ) as [Types.Point2, Types.Point2, Types.Point2, Types.Point2];

      drawEllipseByCoordinates(
        svgDrawingHelper,
        annotationUID,
        circleUID,
        ellipseCanvasCoordinates as [
          Types.Point2,
          Types.Point2,
          Types.Point2,
          Types.Point2,
        ],
        {
          color,
          lineDash,
          lineWidth,
        },
        dataId
      );

      // draw center point, if "centerPointRadius" configuration is valid.
      if (centerPointRadius > 0) {
        if (radius > 3 * centerPointRadius) {
          drawCircleSvg(
            svgDrawingHelper,
            annotationUID,
            `${circleUID}-center`,
            center,
            centerPointRadius,
            {
              color,
              lineDash,
              lineWidth,
            }
          );
        }
      }

      renderStatus = true;

      if (this.configuration.calculateStats) {
        const textLines = this.configuration.getTextLines(data, targetIds);
        if (!textLines || textLines.length === 0) {
          continue;
        }
        const linkAnchorPoints: Types.Point2[] = [center, canvasCoordinates[1]];
        if (
          !this.renderLinkedTextBoxAnnotation({
            enabledElement,
            svgDrawingHelper,
            annotation,
            styleSpecifier,
            textLines,
            canvasCoordinates: linkAnchorPoints,
            placementPoints: canvasCorners,
          })
        ) {
          continue;
        }
      }
    }

    return renderStatus;
  };

  _calculateCachedStats = (
    annotation,
    viewport,
    _renderingEngine,
    _enabledElement
  ) => {
    if (!this.configuration.calculateStats) {
      return;
    }
    const { data } = annotation;
    const { element } = viewport;

    const wasInvalidated = annotation.invalidated;
    const finishPass = startStatsPass(annotation);

    const { points } = data.handles;

    const canvasCoordinates = points.map((p) => viewport.worldToCanvas(p));
    const canvasCenter = canvasCoordinates[0] as Types.Point2;
    const canvasTop = canvasCoordinates[1] as Types.Point2;

    const [topLeftCanvas, bottomRightCanvas] = <Array<Types.Point2>>(
      getCanvasCircleCorners([canvasCenter, canvasTop])
    );

    const topLeftWorld = viewport.canvasToWorld(topLeftCanvas);
    const bottomRightWorld = viewport.canvasToWorld(bottomRightCanvas);
    const { cachedStats } = data;

    // On an actual change (invalidation) drop every cached target so stale
    // volumes are removed and the (fixed frame of reference) key set is
    // rebuilt from the current viewport's targets.  This is done at the seam
    // where the invalidated flag is consumed (and reset below), so during a
    // drag it only happens when the throttled calculation actually runs -
    // not every frame.  When not invalidated we keep the existing targets
    // (possibly seeded by other viewports) and just fill/refresh them.
    if (wasInvalidated) {
      // Capture the current targets first (reusing existing keys where the
      // volume already has stats) so this viewport's volumes keep stable
      // keys, then drop everything (removing stale/foreign volumes) and
      // reseed just those targets.
      const currentTargets = this.getMeasurementTargets(viewport, data);
      for (const key of Object.keys(cachedStats)) {
        delete cachedStats[key];
      }
      this.ensureCachedStatsTargets(data, currentTargets);
    }

    const targetIds = Object.keys(cachedStats);
    let isHandleOutsideAnyTarget = false;

    for (let i = 0; i < targetIds.length; i++) {
      const targetId = targetIds[i];
      const image = this.getTargetImageData(targetId);

      // If image does not exists for the targetId, skip. This can be due
      // to various reasons such as if the target was a volumeViewport, and
      // the volumeViewport has been decached in the meantime.
      if (!image) {
        // The key may have been created by another viewport that does have
        // this volume - leave it in place so that viewport can compute it.
        // Stale keys are cleared on annotation change, not here.
        continue;
      }

      const { dimensions, imageData, metadata, voxelManager } = image;

      const handles = points.map((point) => imageData.worldToIndex(point));
      const calibrate = getCalibratedLengthUnitsAndScale(image, handles);
      // Representation is either simplified 2 points or 5 points, so we need to slice the handles to get the correct handles
      const radius = CircleROITool.calculateLengthInIndex(
        calibrate,
        handles.slice(0, 2)
      );
      const area = Math.PI * radius * radius;
      const perimeter = 2 * Math.PI * radius;
      const isEmptyArea = radius === 0;
      const { unit, areaUnit } = calibrate;

      // Generates a basic cached stats.
      const namedArea: Statistics = {
        name: 'area',
        value: area,
        unit: areaUnit,
        type: MeasurementType.Area,
      };
      const namedCircumference: Statistics = {
        name: 'circumference',
        value: perimeter,
        unit,
        type: MeasurementType.Linear,
      };
      const namedRadius: Statistics = {
        name: 'radius',
        value: radius,
        unit,
        type: MeasurementType.Linear,
      };
      const statsArray = [namedArea, namedRadius, namedCircumference];

      cachedStats[targetId] = {
        Modality: metadata.Modality,
        area,
        isEmptyArea,
        areaUnit,
        radius,
        radiusUnit: unit,
        perimeter,
        statsArray,
      };

      const pos1Index = transformWorldToIndex(imageData, topLeftWorld);
      const pos2Index = transformWorldToIndex(imageData, bottomRightWorld);

      // Check if one of the indexes are inside the volume, this then gives us
      // Some area to do stats over.

      const isHandleOutsideTarget = !BaseTool.isInsideVolume(dimensions, [
        pos1Index,
        pos2Index,
      ]);
      isHandleOutsideAnyTarget ||= isHandleOutsideTarget;

      if (!isHandleOutsideTarget) {
        const pixelUnitsOptions = {
          isPreScaled: isViewportPreScaled(viewport, targetId),
          isSuvScaled: this.isSuvScaled(
            viewport,
            targetId,
            annotation.metadata.referencedImageId
          ),
        };

        const { slices, onSample } = trackSlices(
          this.configuration.statsCalculator.statsCallback
        );

        // A circle drawn on the viewport is a circle in the annotation
        // plane, whatever the orientation of that plane. The shared sampler
        // selects the voxels for it, so the selection matches the polyline
        // and rectangle tools, and it does not depend on the display.
        const worldRadius = vec3.distance(points[0], points[1]);
        const pointsInShape = sampleAreaAnnotationVoxels({
          annotation,
          image,
          // Statistics are over scalar values. A colour volume gives an
          // RGB triple, which no statistic here consumes.
          voxelManager: voxelManager as Types.IVoxelManager<number>,
          points: points as Types.Point3[],
          // The handles only touch the outline, and the `simplified`
          // representation keeps the centre and one handle, so the radius is
          // what bounds the disc.
          boundsMargin: worldRadius,
          createShape: ({ volume, planePoint, viewPlaneNormal }) => {
            if (!hasValidAreaAnnotationDimensions(worldRadius)) {
              return null;
            }

            return createCircleShape({
              volume,
              planePoint,
              viewPlaneNormal,
              centerWorld: points[0] as Types.Point3,
              radius: worldRadius,
            });
          },
          // A centre and one point on the circle are the whole definition.
          minimumPoints: 2,
          onSample,
          storePointData: this.configuration.storePointData,
        });
        const stats = this.configuration.statsCalculator.getStatistics();
        const modalityUnit = getMeasuredUnit(
          metadata.Modality,
          annotation.metadata.referencedImageId,
          pixelUnitsOptions,
          targetId,
          slices
        );

        cachedStats[targetId] = {
          ...cachedStats[targetId],
          Modality: metadata.Modality,
          mean: stats.mean?.value,
          max: stats.max?.value,
          min: stats.min?.value,
          pointsInShape,
          stdDev: stats.stdDev?.value,
          modalityUnit,
          statsArray: [...statsArray, ...stats.array],
        };
      }
    }

    finishPass();

    // With multiple selected measurement targets, preventHandleOutsideImage
    // should not depend on actor iteration order. The annotation is valid only
    // when its handles fit inside every target for which image data resolved.
    this.isHandleOutsideImage = isHandleOutsideAnyTarget;
    annotation.invalidated = false;

    // Dispatching annotation modified
    if (wasInvalidated) {
      triggerAnnotationModified(annotation, element, ChangeTypes.StatsUpdated);
    }

    return cachedStats;
  };

  static hydrate = (
    pane: ViewportSelector | string,
    points: Types.Point3[],
    options?: HydrateOptions<CircleROITool>
  ): CircleROIAnnotation | undefined => {
    const base = this.hydrateBase(CircleROITool, pane, points, options);
    if (!base) return;
    const { metadata, viewport, placement } = base;
    const annotation = {
      annotationUID: options?.annotationUID || csUtils.uuidv4(),
      data: {
        handles: {
          points,
          textBox: {
            hasMoved: false,
            worldPosition: <Types.Point3>[0, 0, 0],
            worldBoundingBox: {
              topLeft: <Types.Point3>[0, 0, 0],
              topRight: <Types.Point3>[0, 0, 0],
              bottomLeft: <Types.Point3>[0, 0, 0],
              bottomRight: <Types.Point3>[0, 0, 0],
            },
          },
          activeHandleIndex: null,
        },
        label: '',
        cachedStats: {},
      },
      highlighted: false,
      autoGenerated: false,
      invalidated: false,
      isLocked: false,
      isVisible: true,
      metadata,
    };
    if (!addAnnotation(annotation, placement)) return;
    triggerAnnotationRender(viewport);
    return annotation as CircleROIAnnotation;
  };

  static readonly CIRCLE_ROI_METRICS: MetricDefinition[] = [
    { name: 'Mean', attribute: 'mean', unitAttribute: 'modalityUnit' },
    { name: 'Max', attribute: 'max', unitAttribute: 'modalityUnit' },
    { name: 'Min', attribute: 'min', unitAttribute: 'modalityUnit' },
    { name: 'Std Dev', attribute: 'stdDev', unitAttribute: 'modalityUnit' },
  ];

  static getTextLines = createGetTextLines(CircleROITool.CIRCLE_ROI_METRICS);
}

function defaultGetTextLines(data, targetIds: string[]): string[] {
  const cachedVolumeStats = data.cachedStats[targetIds[0]];
  const textLines: string[] = [];
  if (!cachedVolumeStats) {
    return textLines;
  }
  const { radius, radiusUnit, area, isEmptyArea, areaUnit } = cachedVolumeStats;

  if (csUtils.isNumber(radius)) {
    const radiusLine = isEmptyArea
      ? `Radius: Oblique not supported`
      : `Radius: ${csUtils.roundNumber(radius)} ${radiusUnit}`;
    textLines.push(radiusLine);
  }

  if (csUtils.isNumber(area)) {
    const areaLine = isEmptyArea
      ? `Area: Oblique not supported`
      : `Area: ${csUtils.roundNumber(area)} ${areaUnit}`;
    textLines.push(areaLine);
  }

  const standardTextLines = CircleROITool.getTextLines(data, targetIds);
  if (standardTextLines) {
    textLines.push(...standardTextLines);
  }

  return textLines;
}

export default CircleROITool;
