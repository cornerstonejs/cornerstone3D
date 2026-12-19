import { getToolCandidates } from '../stateManagement/annotation/toolAnnotations';
import { AnnotationTool } from './base';
import getViewportICamera from '../utilities/getViewportICamera';

import { getEnabledElement, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { addAnnotation, removeAnnotation } from '../stateManagement';
import { triggerAnnotationCompleted } from '../stateManagement/annotation/helpers/state';
import { drawRect as drawRectSvg } from '../drawingSvg';
import { state } from '../store/state';
import { Events } from '../enums';
import { getViewportsWithToolToRender } from '../utilities/viewportFilters';
import {
  resetElementCursor,
  hideElementCursor,
} from '../cursors/elementCursor';
import triggerAnnotationRender from '../utilities/triggerAnnotationRender';

import type {
  EventTypes,
  ToolProps,
  PublicToolProps,
  SVGDrawingHelper,
  Annotation,
} from '../types';
import type { RectangleROIAnnotation } from '../types/ToolSpecificAnnotationTypes';
import type { StyleSpecifier } from '../types/AnnotationStyle';

import { windowLevel } from '../utilities/voi';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.WindowLevelRegionTool'
);

/**
 * WindowLevelRegion tool manipulates the windowLevel applied to a viewport. It
 * provides a way to set the windowCenter and windowWidth of a viewport
 * by dragging mouse over the image to draw a rectangle region which is used to calculate
 * the windowCenter and windowWidth based on the ROI
 *
 */

class WindowLevelRegionTool extends AnnotationTool {
  static annotationKind = 'toolState' as const;
  static toolName;

  editData: {
    annotation: Annotation;
    viewportsToRender: Types.IViewport[];
  } | null;
  isDrawing: boolean;

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        // The minimum window width to be applied to the viewport regardless of the calculated value
        minWindowWidth: 10,
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a RectangleROI Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @returns The annotation object.
   *
   */
  addNewAnnotation = (evt: EventTypes.InteractionEventType): Annotation => {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const worldPos = currentPoints.world;

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    this.isDrawing = true;

    const camera = getViewportICamera(viewport);
    const { viewPlaneNormal, viewUp } = camera;

    const referencedImageId = this.getReferencedImageId(
      viewport,
      worldPos,
      viewPlaneNormal,
      viewUp
    );

    const FrameOfReferenceUID = viewport.getFrameOfReferenceUID();

    const annotation = {
      invalidated: true,
      highlighted: true,
      metadata: {
        toolName: this.getToolName(),
        viewPlaneNormal: <Types.Point3>[...viewPlaneNormal],
        viewUp: <Types.Point3>[...viewUp],
        FrameOfReferenceUID,
        referencedImageId,
      },
      data: {
        handles: {
          points: [
            <Types.Point3>[...worldPos],
            <Types.Point3>[...worldPos],
            <Types.Point3>[...worldPos],
            <Types.Point3>[...worldPos],
          ],
        },
        cachedStats: {},
      },
    };

    addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
    };
    this._activateDraw(element);

    hideElementCursor(element);

    evt.preventDefault();

    triggerAnnotationRender(viewportsToRender);

    return annotation;
  };

  _endCallback = (evt: EventTypes.InteractionEventType): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const { annotation, viewportsToRender } = this.editData;

    this._deactivateDraw(element);

    resetElementCursor(element);

    this.editData = null;
    this.isDrawing = false;

    removeAnnotation(annotation.annotationUID);

    triggerAnnotationRender(viewportsToRender);

    triggerAnnotationCompleted(annotation);

    this.applyWindowLevelRegion(annotation, element);
  };

  _dragCallback = (evt: EventTypes.InteractionEventType): void => {
    this.isDrawing = true;

    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const { annotation, viewportsToRender } = this.editData;
    const { data } = annotation;
    const { currentPoints } = eventDetail;
    const enabledElement = getEnabledElement(element);
    const { worldToCanvas, canvasToWorld } = enabledElement.viewport;
    const worldPos = currentPoints.world;

    const { points } = data.handles;
    const DEFAULT_HANDLE_INDEX = 3;
    points[DEFAULT_HANDLE_INDEX] = [...worldPos];

    const bottomLeftCanvas = worldToCanvas(points[0]);
    const topRightCanvas = worldToCanvas(points[3]);

    const bottomRightCanvas = <Types.Point2>[
      topRightCanvas[0],
      bottomLeftCanvas[1],
    ];
    const topLeftCanvas = <Types.Point2>[
      bottomLeftCanvas[0],
      topRightCanvas[1],
    ];

    const bottomRightWorld = canvasToWorld(bottomRightCanvas);
    const topLeftWorld = canvasToWorld(topLeftCanvas);

    points[1] = bottomRightWorld;
    points[2] = topLeftWorld;

    annotation.invalidated = true;

    triggerAnnotationRender(viewportsToRender);
  };

  /**
   * Add event handlers for the modify event loop, and prevent default event prapogation.
   */
  _activateDraw = (element) => {
    state.isInteractingWithTool = true;

    element.addEventListener(Events.MOUSE_UP, this._endCallback);
    element.addEventListener(Events.MOUSE_DRAG, this._dragCallback);
    element.addEventListener(Events.MOUSE_MOVE, this._dragCallback);
    element.addEventListener(Events.MOUSE_CLICK, this._endCallback);

    element.addEventListener(Events.TOUCH_END, this._endCallback);
    element.addEventListener(Events.TOUCH_DRAG, this._dragCallback);
    element.addEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  /**
   * Add event handlers for the modify event loop, and prevent default event prapogation.
   */
  _deactivateDraw = (element) => {
    state.isInteractingWithTool = false;

    element.removeEventListener(Events.MOUSE_UP, this._endCallback);
    element.removeEventListener(Events.MOUSE_DRAG, this._dragCallback);
    element.removeEventListener(Events.MOUSE_MOVE, this._dragCallback);
    element.removeEventListener(Events.MOUSE_CLICK, this._endCallback);

    element.removeEventListener(Events.TOUCH_END, this._endCallback);
    element.removeEventListener(Events.TOUCH_DRAG, this._dragCallback);
    element.removeEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  /**
   * it is used to draw the rectangleROI annotation in each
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

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < annotations.length; i++) {
      const annotation = annotations[i] as RectangleROIAnnotation;
      const { annotationUID, data } = annotation;
      const { points } = data.handles;

      const canvasCoordinates = points.map((p) => viewport.worldToCanvas(p));

      styleSpecifier.annotationUID = annotationUID;

      const { color, lineWidth, lineDash } = this.getAnnotationStyle({
        annotation,
        styleSpecifier,
      });

      // If rendering engine has been destroyed while rendering
      if (!viewport.getRenderingEngine()) {
        cs3dLogger.warn('Rendering Engine has been destroyed');
        return renderStatus;
      }

      const dataId = `${annotationUID}-rect`;
      const rectangleUID = '0';
      drawRectSvg(
        svgDrawingHelper,
        annotationUID,
        rectangleUID,
        canvasCoordinates[0],
        canvasCoordinates[3],
        {
          color,
          lineDash,
          lineWidth,
        },
        dataId
      );

      renderStatus = true;
    }

    return renderStatus;
  };

  applyWindowLevelRegion = (annotation, element): void => {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const imageData = windowLevel.extractWindowLevelRegionToolData(viewport);

    // No slice pixel data available (e.g. a reformatted/oblique native volume
    // plane); skip applying the region window level rather than dereferencing
    // undefined below.
    if (!imageData) {
      return;
    }

    const { data } = annotation;
    const { points } = data.handles;

    const canvasCoordinates = points.map((p) => viewport.worldToCanvas(p));
    const startCanvas = canvasCoordinates[0];
    const endCanvas = canvasCoordinates[3];

    let left = Math.min(startCanvas[0], endCanvas[0]);
    let top = Math.min(startCanvas[1], endCanvas[1]);
    let width = Math.abs(startCanvas[0] - endCanvas[0]);
    let height = Math.abs(startCanvas[1] - endCanvas[1]);

    left = utilities.clip(left, 0, imageData.width);
    top = utilities.clip(top, 0, imageData.height);
    width = Math.floor(Math.min(width, Math.abs(imageData.width - left)));
    height = Math.floor(Math.min(height, Math.abs(imageData.height - top)));
    // Get the pixel data in the rectangular region
    const pixelLuminanceData = windowLevel.getLuminanceFromRegion(
      imageData,
      Math.round(left),
      Math.round(top),
      width,
      height
    );

    // Calculate the minimum and maximum pixel values
    const minMaxMean = windowLevel.calculateMinMaxMean(
      pixelLuminanceData,
      imageData.minPixelValue,
      imageData.maxPixelValue
    );

    // Adjust the viewport window width and center based on the calculated values
    if (this.configuration.minWindowWidth === undefined) {
      this.configuration.minWindowWidth = 10;
    }

    const windowWidth = Math.max(
      Math.abs(minMaxMean.max - minMaxMean.min),
      this.configuration.minWindowWidth
    );
    const windowCenter = minMaxMean.mean;

    // Native ("next") viewports expose no get/setProperties; the VOI lives in the
    // per-display-set appearance. Bridge both read (VOI LUT function) and write
    // (the computed VOI range) so the region tool applies the window level on
    // native viewports.
    const appearanceViewport = utilities.viewportSupportsDisplaySetAppearance(
      viewport
    )
      ? viewport
      : undefined;
    const sourceDisplaySetId = appearanceViewport?.getSourceDisplaySetId();

    const voiLutFunction = sourceDisplaySetId
      ? (
          appearanceViewport.getEffectiveDisplaySetAppearance(
            sourceDisplaySetId
          ) as { voiLUTFunction?: unknown } | undefined
        )?.voiLUTFunction
      : undefined;

    const voiRange = utilities.windowLevel.toLowHighRange(
      windowWidth,
      windowCenter,
      voiLutFunction as Parameters<
        typeof utilities.windowLevel.toLowHighRange
      >[2]
    );

    if (appearanceViewport) {
      if (sourceDisplaySetId) {
        appearanceViewport.setDisplaySetAppearance(sourceDisplaySetId, {
          voiRange,
        });
      } else {
        // No resolvable source binding id (e.g. getSourceDisplaySetId() is undefined).
        // The single-argument form targets the current binding, so the window
        // level is applied rather than silently dropped; it is a no-op only when
        // the viewport has no bound data at all.
        appearanceViewport.setDisplaySetAppearance({ voiRange });
      }
    }
    viewport.render();
  };

  cancel = (): void => {
    return null;
  };

  isPointNearTool = () => {
    return null;
  };

  toolSelectedCallback = (): void => {
    return null;
  };

  handleSelectedCallback = (): void => {
    return null;
  };

  _activateModify = (): void => {
    return null;
  };

  _deactivateModify = (): void => {
    return null;
  };
}

WindowLevelRegionTool.toolName = 'WindowLevelRegion';
export default WindowLevelRegionTool;
