import {
  getToolCandidates,
  getToolAnnotations,
} from '../stateManagement/annotation/toolAnnotations';
import { allRecords } from '../stateManagement/annotation/annotationIndex';
import { AnnotationTool } from './base';

import {
  cache,
  getEnabledElement,
  getEnabledElementByIds,
  utilities as csUtils,
  eventTarget,
  Enums,
  CONSTANTS,
} from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';

import {
  addAnnotation,
  removeAnnotation,
} from '../stateManagement/annotation/annotationState';
import { isAnnotationLocked } from '../stateManagement/annotation/annotationLocking';
import { triggerAnnotationCompleted } from '../stateManagement/annotation/helpers/state';
import {
  drawCircle as drawCircleSvg,
  drawHandles as drawHandlesSvg,
} from '../drawingSvg';
import { state } from '../store/state';
import {
  Events,
  MouseBindings,
  KeyboardBindings,
  Events as cstEvents,
  ToolModes,
} from '../enums';
import { getViewportsWithToolToRender } from '../utilities/viewportFilters';
import {
  resetElementCursor,
  hideElementCursor,
} from '../cursors/elementCursor';
import type {
  EventTypes,
  ToolHandle,
  PublicToolProps,
  ToolProps,
  SVGDrawingHelper,
  Annotation,
  Annotations,
  IToolGroup,
} from '../types';
import type { AdvancedMagnifyAnnotation } from '../types/ToolSpecificAnnotationTypes';

import triggerAnnotationRender from '../utilities/triggerAnnotationRender';
import getViewportICamera from '../utilities/getViewportICamera';
import { getNativeSourceProperties } from '../utilities/viewportToolHelpers';
import {
  canMagnify,
  getWorldHeightPerPixel,
  mountLoupeSource,
  syncLoupeWithSource,
} from '../utilities/magnifyLoupe';
import type { StyleSpecifier } from '../types/AnnotationStyle';
import { getCanvasCircleRadius } from '../utilities/math/circle';

import { vec2, vec3 } from 'gl-matrix';
import {
  destroyToolGroup,
  getToolGroupForViewport,
} from '../store/ToolGroupManager';
import debounce from '../utilities/debounce';
import type {
  AnnotationRemovedEventType,
  ToolModeChangedEventType,
} from '../types/EventTypes';
import { distanceToPoint } from '../utilities/math/point';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';
import { hasNoDisplaySet } from '../internal/viewportDrawing';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.AdvancedMagnifyTool'
);

const MAGNIFY_CLASSNAME = 'advancedMagnifyTool';
const MAGNIFY_VIEWPORT_INITIAL_RADIUS = 125;
const { Events: csEvents } = Enums;

export type AutoPanCallbackData = {
  points: {
    currentPosition: {
      canvas: Types.Point2;
      world: Types.Point3;
    };
    newPosition: {
      canvas: Types.Point2;
      world: Types.Point3;
    };
  };
  delta: {
    canvas: Types.Point2;
    world: Types.Point3;
  };
};

export type AutoPanCallback = (data: AutoPanCallbackData) => void;

enum AdvancedMagnifyToolActions {
  ShowZoomFactorsList = 'showZoomFactorsList',
}

// Defined the tool name internally instead of importing
// AdvancedMagnifyTool due to cyclic dependency
const ADVANCED_MAGNIFY_TOOL_NAME = 'AdvancedMagnify';

const PARALLEL_THRESHOLD = 1 - CONSTANTS.EPSILON;

export type MagnifyViewportInfo = {
  // Viewport id to be used or new v4 compliant GUID is used instead
  magnifyViewportId?: string;
  // Enabled element where the magnifying glass shall be added to
  sourceEnabledElement: Types.IEnabledElement;
  // Magnifying glass position (center)
  position: Types.Point2;
  // Magnifying glass radius (pixels)
  radius: number;
  // Amount of magnification applied to the magnifying glass image compared to the source viewport.
  zoomFactor: number;
  // Allow panning the viewport when moving an annotation point close to the border of the magnifying glass
  autoPan: {
    // Enable or disable auto pan
    enabled: boolean;
    // Minimum distance to the border before start auto panning
    padding: number;
    // Callback function responsible for updating the annotation (circle)
    // that contains the magnifying viewport
    callback: AutoPanCallback;
  };
};

/** The fields of an image that tell whether it needs new image data. */
type SourceImageSize = Pick<
  Types.IImage,
  'rows' | 'columns' | 'numberOfComponents'
>;

type MagnifyViewportsMapEntry = {
  annotation: AdvancedMagnifyAnnotation;
  /** The picture, while the source viewport is open and can have one. */
  magnifyViewport?: AdvancedMagnifyViewport;
  magnifyViewportInfo: Omit<MagnifyViewportInfo, 'sourceEnabledElement'>;
  /** The size of the image that the source viewport showed last. */
  sourceImageSize?: SourceImageSize;
};

/** The size of an image, or undefined without an image. */
function getSourceImageSize(image?: Types.IImage): SourceImageSize | undefined {
  if (!image) {
    return;
  }

  const { rows, columns, numberOfComponents } = image;

  return { rows, columns, numberOfComponents };
}

/** Whether a magnifying glass is on a viewport. A viewport that is opened again
 * under its IDs is a new object and gets the glasses of the former one. */
function isGlassOf(
  annotation: Annotation,
  viewport: Pick<Types.IViewport, 'id' | 'renderingEngineId'>
): boolean {
  const { sourceViewportId, sourceRenderingEngineId } =
    annotation.data as AdvancedMagnifyAnnotation['data'];

  return (
    sourceViewportId === viewport.id &&
    sourceRenderingEngineId === viewport.renderingEngineId
  );
}

/** The handles of a glass: the top, right, bottom and left of its circle. */
function getCanvasHandlePoints(
  [x, y]: Types.Point2,
  radius: number
): Types.Point2[] {
  return [
    [x, y - radius],
    [x + radius, y],
    [x, y + radius],
    [x - radius, y],
  ];
}

// New abstraction layer
interface MagnifyViewportManager {
  createViewport(
    annotation: AdvancedMagnifyAnnotation,
    viewportInfo: MagnifyViewportInfo
  ): AdvancedMagnifyViewport;
  getViewport(magnifyViewportId: string): AdvancedMagnifyViewport | undefined;
  showOnly(viewport: Types.IViewport, annotations: Annotation[]): void;
  destroyViewport(magnifyViewportId: string): void;
  dispose(): void;
}

class AdvancedMagnifyTool extends AnnotationTool {
  static annotationKind = 'toolState' as const;
  /** The user puts a glass on a pane, so the eraser and
   * `removeAllAnnotations` take it away. */
  static erasable = true;
  static toolName: string;
  static Actions = AdvancedMagnifyToolActions;

  magnifyViewportManager: MagnifyViewportManager;
  editData: {
    annotation: Annotation;
    viewportsToRender: Types.IViewport[];
    handleIndex?: number;
    newAnnotation?: boolean;
    hasMoved?: boolean;
  } | null;
  isDrawing: boolean;

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        shadow: true,
        magnifyingGlass: {
          radius: 125, // px
          zoomFactor: 3,
          zoomFactorList: [1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5],
          autoPan: {
            enabled: true,
            padding: 10, // px
          },
        },
        actions: {
          showZoomFactorsList: {
            method: 'showZoomFactorsList',
            bindings: [
              {
                mouseButton: MouseBindings.Secondary,
                modifierKey: KeyboardBindings.Shift,
              },
            ],
          },
        },
      },
    }
  ) {
    super(toolProps, defaultToolProps);
    this.magnifyViewportManager = AdvancedMagnifyViewportManager.getInstance();
  }

  /** A glass starts only on a viewport whose content it can show. */
  public canStartAnnotation(element: HTMLDivElement): boolean {
    return (
      canMagnify(getEnabledElement(element)?.viewport) &&
      super.canStartAnnotation(element)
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
  ): AdvancedMagnifyAnnotation => {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const enabledElement = getEnabledElement(element);
    const { viewport, renderingEngine } = enabledElement;
    const canvasPos = currentPoints.canvas;
    const { magnifyingGlass: config } = this.configuration;
    const { radius, zoomFactor, autoPan } = config;

    const worldHandlePoints = this._getWorldHandlePoints(
      viewport,
      canvasPos,
      radius
    ) as [Types.Point3, Types.Point3, Types.Point3, Types.Point3];

    // Native PLANAR ("next") source viewports have no getCamera; read the
    // orientation through the lane-agnostic getViewportICamera helper instead.
    const { viewPlaneNormal, viewUp } = getViewportICamera(viewport);

    // The base getReferencedImageId derives the image id by string-splitting the
    // targetId, which on a native viewport is a frameOfReference-prefixed id and
    // yields a bogus value. Read the current image id directly (mirrors MagnifyTool).
    // currentImageId may be undefined for a reconstructed/volume plane; it is only
    // stored as annotation metadata and tolerated (the loupe is built from
    // getImageIds()/getCurrentImageIdIndex()).
    const referencedImageId =
      getNativeSourceProperties(viewport).currentImageId;

    const annotationUID = csUtils.uuidv4();
    const magnifyViewportId = csUtils.uuidv4();
    const FrameOfReferenceUID = viewport.getFrameOfReferenceUID();

    const annotation: AdvancedMagnifyAnnotation = {
      annotationUID,
      highlighted: true,
      invalidated: true,
      metadata: {
        toolName: this.getToolName(),
        viewPlaneNormal: <Types.Point3>[...viewPlaneNormal],
        viewUp: <Types.Point3>[...viewUp],
        FrameOfReferenceUID,
        referencedImageId,
      },
      data: {
        sourceViewportId: viewport.id,
        sourceRenderingEngineId: viewport.renderingEngineId,
        magnifyViewportId,
        zoomFactor,
        isCanvasAnnotation: false,
        handles: {
          points: worldHandlePoints,
          activeHandleIndex: null,
        },
      },
    };

    this.magnifyViewportManager.createViewport(annotation, {
      magnifyViewportId,
      sourceEnabledElement: enabledElement,
      position: canvasPos,
      radius,
      zoomFactor,
      autoPan: {
        enabled: autoPan.enabled,
        padding: autoPan.padding,
        callback: (data: AutoPanCallbackData) => {
          const annotationPoints = annotation.data.handles.points;
          const { world: worldDelta } = data.delta;

          for (let i = 0, len = annotationPoints.length; i < len; i++) {
            const point = annotationPoints[i];
            point[0] += worldDelta[0];
            point[1] += worldDelta[1];
            point[2] += worldDelta[2];
          }

          annotation.invalidated = true;
        },
      },
    });

    addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    evt.preventDefault();
    triggerAnnotationRender(viewportsToRender);

    return annotation;
  };

  /** Removes the glasses of its tool group and those of closed viewports. */
  onSetToolDisabled = () => {
    for (const annotation of allRecords()) {
      if (annotation.metadata.toolName !== this.getToolName()) continue;
      const { sourceViewportId, sourceRenderingEngineId } = (
        annotation as AdvancedMagnifyAnnotation
      ).data;
      const toolGroup = getToolGroupForViewport(
        sourceViewportId,
        sourceRenderingEngineId
      );
      if (!toolGroup || toolGroup.id === this.toolGroupId)
        removeAnnotation(annotation.annotationUID);
    }
  };

  /** A glass is only on the viewport that it was placed on. */
  filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: Annotations
  ): Annotations {
    const { viewport } = getEnabledElement(element);

    return super.filterInteractableAnnotationsForElement(
      element,
      annotations?.filter((annotation) => isGlassOf(annotation, viewport))
    );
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
  public isPointNearTool = (
    element: HTMLDivElement,
    annotation: AdvancedMagnifyAnnotation,
    canvasCoords: Types.Point2,
    proximity: number,
    interactionType?: string
  ): boolean => {
    const { viewport } = getEnabledElement(element);
    const { points } = annotation.data.handles;

    const { radius, center } = this._getCanvasCircleData(viewport, points);
    const radiusPoint = getCanvasCircleRadius([center, canvasCoords]);

    if (Math.abs(radiusPoint - radius) < proximity * 2) {
      return true;
    }

    // On touch the glass interior is a whole-tool grab (move) as well:
    // fingers have no hover to discover the border band, and an unconsumed
    // touch inside the glass would fall through to addNewAnnotation and
    // stack another magnifier on top of this one.
    if (interactionType === 'touch' && radiusPoint < radius) {
      return true;
    }

    return false;
  };

  toolSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: AdvancedMagnifyAnnotation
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
    };

    hideElementCursor(element);

    this._activateModify(element);

    triggerAnnotationRender(viewportsToRender);

    evt.preventDefault();
  };

  handleSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: AdvancedMagnifyAnnotation,
    handle: ToolHandle
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;
    const { data } = annotation;

    annotation.highlighted = true;

    const { points } = data.handles;
    const handleIndex = points.findIndex((p) => p === handle);

    // Find viewports to render on drag.
    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      handleIndex,
    };
    this._activateModify(element);

    hideElementCursor(element);

    triggerAnnotationRender(viewportsToRender);

    evt.preventDefault();
  };

  _endCallback = (
    evt: EventTypes.InteractionEventType | EventTypes.TouchPressEventType
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const { annotation, viewportsToRender, newAnnotation } = this.editData;
    const { data } = annotation;

    data.handles.activeHandleIndex = null;

    this._deactivateModify(element);

    resetElementCursor(element);

    this.editData = null;
    this.isDrawing = false;

    triggerAnnotationRender(viewportsToRender);

    if (newAnnotation) {
      triggerAnnotationCompleted(annotation);
    }
  };

  _dragDrawCallback = (evt: EventTypes.InteractionEventType): void => {
    this.isDrawing = true;
    const eventDetail = evt.detail;
    const { element } = eventDetail;
    const { viewport } = getEnabledElement(element);
    const { deltaPoints } = eventDetail;
    const canvasDelta = deltaPoints?.canvas ?? [0, 0, 0];

    const { annotation, viewportsToRender } = this.editData;
    const { points } = annotation.data.handles;

    const worldDelta = this._getWorldDeltaFromCanvasDelta(
      viewport,
      points,
      canvasDelta as Types.Point2
    );

    this._applyWorldDelta(points, worldDelta);

    annotation.invalidated = true;
    this.editData.hasMoved = true;

    triggerAnnotationRender(viewportsToRender);
  };

  _dragModifyCallback = (evt: EventTypes.InteractionEventType): void => {
    this.isDrawing = true;
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const { annotation, viewportsToRender, handleIndex } = this.editData;
    const { data } = annotation;

    if (handleIndex === undefined) {
      // Moving tool
      const { deltaPoints } = eventDetail;
      const canvasDelta = deltaPoints.canvas ?? [0, 0, 0];

      const points = data.handles.points;
      const worldDelta = this._getWorldDeltaFromCanvasDelta(
        getEnabledElement(element).viewport,
        points,
        canvasDelta as Types.Point2
      );

      this._applyWorldDelta(points, worldDelta);
      annotation.invalidated = true;
    } else {
      this._dragHandle(evt);
      annotation.invalidated = true;
    }

    triggerAnnotationRender(viewportsToRender);
  };

  /**
   * TOUCH_PRESS listener active while a loupe is grabbed: touching down near
   * the loupe always starts a move/resize on TOUCH_START, which sets
   * state.isInteractingWithTool and makes the touchPress dispatcher drop the
   * event, so the press that opens the zoom-factor picker has to be handled
   * by the interaction itself. Ends the in-progress move before showing the
   * picker.
   */
  _pressModifyCallback = (evt: EventTypes.TouchPressEventType): void => {
    const { element, startPoints } = evt.detail;
    const annotation = this.editData.annotation as AdvancedMagnifyAnnotation;
    const proximity = AdvancedMagnifyTool.TOUCH_PROXIMITY;

    if (
      !this.isPointNearTool(element, annotation, startPoints.canvas, proximity)
    ) {
      return;
    }

    // Keep the touchPress dispatcher from re-opening the picker once
    // _endCallback clears state.isInteractingWithTool.
    evt.stopImmediatePropagation();
    this._endCallback(evt);
    this.showZoomFactorsList(evt, annotation);
  };

  _dragHandle = (evt: EventTypes.InteractionEventType): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;
    const { viewport } = getEnabledElement(element);

    const { annotation } = this.editData;
    const { data } = annotation;
    const { points } = data.handles;

    const { center: canvasCenter } = this._getCanvasCircleData(
      viewport,
      points
    );

    const { currentPoints } = eventDetail;
    const currentCanvasPoints = currentPoints.canvas;

    const newRadius = getCanvasCircleRadius([
      canvasCenter,
      currentCanvasPoints,
    ]);
    const newWorldHandlePoints = this._getWorldHandlePoints(
      viewport,
      canvasCenter,
      newRadius
    );

    // @ts-ignore
    points[0] = newWorldHandlePoints[0];
    // @ts-ignore
    points[1] = newWorldHandlePoints[1];
    // @ts-ignore
    points[2] = newWorldHandlePoints[2];
    // @ts-ignore
    points[3] = newWorldHandlePoints[3];
  };

  cancel = (element: HTMLDivElement) => {
    // If it is mid-draw or mid-modify
    if (!this.isDrawing) {
      return;
    }

    this.isDrawing = false;
    this._deactivateModify(element);
    resetElementCursor(element);

    const { annotation, viewportsToRender, newAnnotation } = this.editData;
    const { data } = annotation;

    annotation.highlighted = false;
    data.handles.activeHandleIndex = null;

    triggerAnnotationRender(viewportsToRender);

    if (newAnnotation) {
      triggerAnnotationCompleted(annotation);
    }

    this.editData = null;
    return annotation.annotationUID;
  };

  _activateModify = (element) => {
    state.isInteractingWithTool = true;

    element.addEventListener(Events.MOUSE_UP, this._endCallback);
    element.addEventListener(Events.MOUSE_DRAG, this._dragModifyCallback);
    element.addEventListener(Events.MOUSE_CLICK, this._endCallback);

    element.addEventListener(Events.TOUCH_END, this._endCallback);
    element.addEventListener(Events.TOUCH_DRAG, this._dragModifyCallback);
    element.addEventListener(Events.TOUCH_TAP, this._endCallback);
    element.addEventListener(Events.TOUCH_PRESS, this._pressModifyCallback);
  };

  _deactivateModify = (element) => {
    state.isInteractingWithTool = false;

    element.removeEventListener(Events.MOUSE_UP, this._endCallback);
    element.removeEventListener(Events.MOUSE_DRAG, this._dragModifyCallback);
    element.removeEventListener(Events.MOUSE_CLICK, this._endCallback);

    element.removeEventListener(Events.TOUCH_END, this._endCallback);
    element.removeEventListener(Events.TOUCH_DRAG, this._dragModifyCallback);
    element.removeEventListener(Events.TOUCH_TAP, this._endCallback);
    element.removeEventListener(Events.TOUCH_PRESS, this._pressModifyCallback);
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

    const filteredAnnotations = this.filterInteractableAnnotationsForElement(
      element,
      getToolCandidates(this.getToolName(), element)
    );

    // A picture without its circle would stay where the circle was last.
    this.magnifyViewportManager.showOnly(viewport, filteredAnnotations);

    if (!filteredAnnotations.length) {
      return renderStatus;
    }

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < filteredAnnotations.length; i++) {
      const annotation = filteredAnnotations[i] as AdvancedMagnifyAnnotation;
      const { annotationUID, data } = annotation;
      const { magnifyViewportId, zoomFactor, handles } = data;
      const { points, activeHandleIndex } = handles;
      const magnifyViewport =
        this.magnifyViewportManager.getViewport(magnifyViewportId);

      // The viewport was opened again and does not show its images yet.
      if (!magnifyViewport) {
        continue;
      }

      const { center, radius, canvasPoints } = this._getCanvasCircleData(
        viewport,
        points
      );

      styleSpecifier.annotationUID = annotationUID;

      const lineWidth = this.getStyle('lineWidth', styleSpecifier, annotation);
      const lineDash = this.getStyle('lineDash', styleSpecifier, annotation);
      const color = this.getStyle('color', styleSpecifier, annotation);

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
        // Not locked or creating and hovering over handle, so render handle.
        const activeHandle = canvasPoints[activeHandleIndex];
        activeHandleCanvasCoords = [
          <Types.Point3>[activeHandle[0], activeHandle[1], 0],
        ];
      }

      if (activeHandleCanvasCoords) {
        const handleGroupUID = '0';
        drawHandlesSvg(
          svgDrawingHelper,
          annotationUID,
          handleGroupUID,
          activeHandleCanvasCoords,
          {
            color,
          }
        );
      }

      const dataId = `${annotationUID}-advancedMagnify`;
      const circleUID = '0';
      drawCircleSvg(
        svgDrawingHelper,
        annotationUID,
        circleUID,
        center,
        radius,
        {
          color,
          lineWidth: 5,
        },
        dataId
      );

      magnifyViewport.position = center;
      magnifyViewport.radius = radius;
      magnifyViewport.zoomFactor = zoomFactor;
      magnifyViewport.update();

      renderStatus = true;
    }

    return renderStatus;
  };

  // Basic dropdown component that allows the user to select a different zoom factor.
  // configurations.actions may be changed to use a customized dropdown.
  public showZoomFactorsList(
    evt: EventTypes.InteractionEventType | EventTypes.TouchPressEventType,
    annotation: AdvancedMagnifyAnnotation
  ) {
    const { element } = evt.detail;
    // TOUCH_PRESS events carry no currentPoints; use the press start point.
    const currentPoints =
      'currentPoints' in evt.detail
        ? evt.detail.currentPoints
        : evt.detail.startPoints;
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const { canvas: canvasPoint } = currentPoints;
    const viewportElement = element.querySelector(':scope .viewport-element');
    const currentZoomFactor = annotation.data.zoomFactor;
    // Element.remove() rather than parentElement.removeChild(): the dropdown
    // may already be detached (blur fires as it is torn down), and the latter
    // throws on a null parent.
    const remove = () => dropdown.remove();

    const dropdown = this._getZoomFactorsListDropdown(
      currentZoomFactor,
      (newZoomFactor) => {
        if (newZoomFactor !== undefined) {
          annotation.data.zoomFactor = Number.parseFloat(newZoomFactor);
          annotation.invalidated = true;
        }

        remove();
        viewport.render();
      }
    );

    Object.assign(dropdown.style, {
      left: `${canvasPoint[0]}px`,
      top: `${canvasPoint[1]}px`,
    });

    viewportElement.appendChild(dropdown);
    dropdown.focus();
  }

  /**
   * Touch counterpart of the Secondary+Shift zoom-factor action: a
   * long-press (TOUCH_PRESS) near the magnifying glass border opens the
   * same picker. The touchPress dispatcher calls the first active tool that
   * implements this callback, without any proximity check, so the hit-test
   * happens here (and an earlier tool in the group implementing
   * touchPressCallback would shadow this one). When TOUCH_START has already
   * grabbed the loupe the dispatcher drops the event entirely and
   * _pressModifyCallback delivers the press instead.
   */
  touchPressCallback = (evt: EventTypes.TouchPressEventType): void => {
    const { element, startPoints } = evt.detail;
    const enabledElement = getEnabledElement(element);

    if (!enabledElement) {
      return;
    }

    const { viewport } = enabledElement;
    const canvasPoint = startPoints.canvas;
    const proximity = AdvancedMagnifyTool.TOUCH_PROXIMITY;

    const annotations = (getToolAnnotations(this.getToolName(), element) ??
      []) as AdvancedMagnifyAnnotation[];
    const annotation = annotations
      .filter((a) => isGlassOf(a, viewport))
      .find(
        (a) =>
          !isAnnotationLocked(a.annotationUID) &&
          this.isPointNearTool(element, a, canvasPoint, proximity)
      );

    if (!annotation) {
      return;
    }

    this.showZoomFactorsList(evt, annotation);
  };

  private _getZoomFactorsListDropdown(currentZoomFactor, onChangeCallback) {
    const { zoomFactorList } = this.configuration.magnifyingGlass;
    const dropdown = document.createElement('select');

    dropdown.size = 5;
    Object.assign(dropdown.style, {
      width: '50px',
      position: 'absolute',
    });

    [
      'mousedown',
      'mouseup',
      'mousemove',
      'click',
      'touchstart',
      'touchend',
      'touchmove',
    ].forEach((eventName) => {
      dropdown.addEventListener(eventName, (evt) => evt.stopPropagation());
    });

    // `change` only fires when the value actually differs, so picking the
    // factor that is already selected used to leave the picker stranded on the
    // canvas with no way to dismiss it. Committing from several paths fixes
    // that, but onChangeCallback tears the dropdown down, so the paths are
    // funnelled through a one-shot guard rather than allowed to race.
    let committed = false;
    const commit = (value?: string) => {
      if (committed) {
        return;
      }

      committed = true;
      onChangeCallback(value);
    };

    dropdown.addEventListener('change', (evt) => {
      evt.stopPropagation();
      commit(dropdown.value);
    });

    // Selecting the current value: the click lands on the option even though
    // no change event follows. Clicks on the listbox chrome (scrollbar,
    // padding) are deliberately ignored so scrolling the list cannot dismiss
    // it; those fall through to the blur handler instead.
    dropdown.addEventListener('click', (evt) => {
      evt.stopPropagation();

      if ((evt.target as HTMLElement)?.tagName === 'OPTION') {
        commit(dropdown.value);
      }
    });

    // Click-away, and the safety net for platforms that render <select> as a
    // native modal picker (iOS) where neither of the above reliably fires when
    // the value is unchanged.
    dropdown.addEventListener('blur', () => commit(dropdown.value));

    dropdown.addEventListener('keydown', (evt) => {
      if (!evt.isComposing && (evt.key === 'Escape' || evt.keyCode === 27)) {
        evt.preventDefault();
        evt.stopPropagation();
        commit();
      }
    });

    zoomFactorList.forEach((zoomFactor) => {
      const option = document.createElement('option');

      option.label = zoomFactor;
      option.title = `Zoom factor ${zoomFactor.toFixed(1)}`;
      option.value = zoomFactor;
      option.defaultSelected = zoomFactor === currentZoomFactor;

      dropdown.add(option);
    });

    return dropdown;
  }

  private _getWorldHandlePoints = (
    viewport: Types.IViewport,
    canvasCenterPos: Types.Point2,
    canvasRadius: number
  ) => {
    return getCanvasHandlePoints(canvasCenterPos, canvasRadius).map(
      (handlePoint) => viewport.canvasToWorld(handlePoint)
    );
  };

  private _getCanvasCircleData = (
    viewport: Types.IViewport,
    points: Array<Types.Point3>
  ) => {
    const canvasPoints = points.map((point) => viewport.worldToCanvas(point));
    const canvasTop = canvasPoints[0];
    const canvasBottom = canvasPoints[2];
    const canvasLeft = canvasPoints[3];
    const radius = Math.abs(canvasBottom[1] - canvasTop[1]) * 0.5;
    const center: Types.Point2 = [
      canvasLeft[0] + radius,
      canvasTop[1] + radius,
    ];

    return { canvasPoints, center, radius };
  };

  private _getWorldDeltaFromCanvasDelta(
    viewport: Types.IViewport,
    points: Array<Types.Point3>,
    canvasDelta: Types.Point2
  ): Types.Point3 {
    if (!canvasDelta) {
      return <Types.Point3>[0, 0, 0];
    }

    const referencePoint = points[0];
    const referenceCanvasPoint = viewport.worldToCanvas(referencePoint);
    const movedWorldPoint = viewport.canvasToWorld(<Types.Point2>[
      referenceCanvasPoint[0] + canvasDelta[0],
      referenceCanvasPoint[1] + canvasDelta[1],
    ]);

    return <Types.Point3>[
      movedWorldPoint[0] - referencePoint[0],
      movedWorldPoint[1] - referencePoint[1],
      movedWorldPoint[2] - referencePoint[2],
    ];
  }

  private _applyWorldDelta(
    points: Array<Types.Point3>,
    worldDelta: Types.Point3
  ): void {
    if (!worldDelta) {
      return;
    }

    for (let i = 0, len = points.length; i < len; i++) {
      const point = points[i];
      point[0] += worldDelta[0];
      point[1] += worldDelta[1];
      point[2] += worldDelta[2];
    }
  }
}

/**
 * Manager responsible for creating, storing and destroying magnifying glass
 * viewports. There are no restrictions to create a new instance of it but it
 * should be accessed through getInstance() method.
 *
 * A glass belongs to the IDs of its source viewport. While that viewport is
 * closed, the glass has no picture. It gets a new one when the viewport is open
 * again, shows its images and has a tool group.
 */
class AdvancedMagnifyViewportManager {
  private static _singleton: AdvancedMagnifyViewportManager;
  private _magnifyViewportsMap = new Map<string, MagnifyViewportsMapEntry>();

  /**
   * Creates a new magnifying glass viewport manager instance when this method is
   * called for the first time or return the instance previously created for
   * any subsequent call (singleton pattern).
   * @returns A magnifying viewport manager instance
   */
  public static getInstance(): AdvancedMagnifyViewportManager {
    AdvancedMagnifyViewportManager._singleton =
      AdvancedMagnifyViewportManager._singleton ??
      new AdvancedMagnifyViewportManager();

    return AdvancedMagnifyViewportManager._singleton;
  }

  /**
   * Creates a new magnifying glass viewport instance
   * @param viewportInfo - Viewport data used when creating a new magnifying glass viewport
   * @returns A magnifying glass viewport instance
   */
  public createViewport = (
    annotation: AdvancedMagnifyAnnotation,
    { sourceEnabledElement, ...magnifyViewportInfo }: MagnifyViewportInfo
  ): AdvancedMagnifyViewport => {
    const { viewport: sourceViewport } = sourceEnabledElement;
    const { currentImageId } = getNativeSourceProperties(sourceViewport);
    const magnifyViewport = new AdvancedMagnifyViewport({
      ...magnifyViewportInfo,
      sourceEnabledElement,
      annotation,
    });

    this._addEventListeners();
    this._addSourceElementEventListener(sourceViewport.element);
    this._magnifyViewportsMap.set(magnifyViewport.viewportId, {
      annotation,
      magnifyViewport,
      magnifyViewportInfo,
      sourceImageSize: getSourceImageSize(
        currentImageId ? cache.getImage(currentImageId) : undefined
      ),
    });

    return magnifyViewport;
  };

  /**
   * Find and return a magnifying glass viewport based on its id
   * @param magnifyViewportId - Magnifying glass viewport id
   * @returns A magnifying glass viewport instance, or undefined while its
   * source viewport is closed
   */
  public getViewport(
    magnifyViewportId: string
  ): AdvancedMagnifyViewport | undefined {
    return this._magnifyViewportsMap.get(magnifyViewportId)?.magnifyViewport;
  }

  /** Hides the pictures of a source viewport whose annotation it does not draw. */
  public showOnly(source: Types.IViewport, annotations: Annotation[]): void {
    for (const { annotation, magnifyViewport } of this._forSource(source)) {
      if (magnifyViewport && !annotations.includes(annotation))
        magnifyViewport.hide();
    }
  }

  /**
   * Release all magnifying glass viewport instances and remove all event
   * listeners making all objects available to be garbage collected.
   */
  public dispose() {
    for (const magnifyViewportId of [...this._magnifyViewportsMap.keys()])
      this.destroyViewport(magnifyViewportId);
  }

  public destroyViewport(magnifyViewportId: string) {
    const entry = this._magnifyViewportsMap.get(magnifyViewportId);

    if (!entry) {
      return;
    }

    const { sourceViewportId, sourceRenderingEngineId } = entry.annotation.data;
    const source = getEnabledElementByIds(
      sourceViewportId,
      sourceRenderingEngineId
    )?.viewport;

    this._removePicture(entry);
    this._magnifyViewportsMap.delete(magnifyViewportId);

    if (source && !this._forSource(source).length)
      this._removeSourceElementEventListener(source.element);
    if (!this._magnifyViewportsMap.size) this._removeEventListeners();
  }

  /** Takes the picture off a glass and keeps the place where it was. */
  private _removePicture(entry: MagnifyViewportsMapEntry) {
    const { magnifyViewport } = entry;

    if (!magnifyViewport) {
      return;
    }

    const { position, radius, zoomFactor } = magnifyViewport;

    Object.assign(entry.magnifyViewportInfo, { position, radius, zoomFactor });
    entry.magnifyViewport = undefined;
    entry.sourceImageSize = undefined;
    magnifyViewport.dispose();
  }

  private _annotationRemovedCallback = (evt: AnnotationRemovedEventType) => {
    const { annotation } = evt.detail;

    if (annotation.metadata.toolName !== ADVANCED_MAGNIFY_TOOL_NAME) {
      return;
    }

    this.destroyViewport(
      (annotation as AdvancedMagnifyAnnotation).data.magnifyViewportId
    );
  };

  /** The pictures go with their source viewport. The glasses wait for one that
   * opens under its IDs. */
  private _leave(source: Types.IViewport) {
    this._removeSourceElementEventListener(source.element);
    for (const entry of this._forSource(source)) {
      if (entry.magnifyViewport?.sourceEnabledElement.viewport === source)
        this._removePicture(entry);
    }
  }

  private _elementDisabledCallback = (
    evt: Types.EventTypes.ElementDisabledEvent
  ) => this._leave(evt.detail.viewport);

  private _elementEnabledCallback = (
    evt: Types.EventTypes.ElementEnabledEvent
  ) => {
    const { element, viewportId, renderingEngineId } = evt.detail;
    const glasses = this._forSource({ id: viewportId, renderingEngineId });

    // An application can open a viewport under the same IDs, in a new engine,
    // before it closes the old one.
    for (const { magnifyViewport } of glasses) {
      if (magnifyViewport)
        this._leave(magnifyViewport.sourceEnabledElement.viewport);
    }

    if (glasses.length) this._addSourceElementEventListener(element);
  };

  /** A viewport can join its tool group before and after it shows its images. */
  private _toolGroupViewportAddedCallback = (
    evt: CustomEvent<Types.IViewportId>
  ) => {
    const { viewportId, renderingEngineId } = evt.detail;
    const source = getEnabledElementByIds(
      viewportId,
      renderingEngineId
    )?.viewport;

    if (
      source &&
      this._forSource(source).some(({ magnifyViewport }) => !magnifyViewport)
    )
      this._reset(source);
  };

  private _forSource(
    source: Pick<Types.IViewport, 'id' | 'renderingEngineId'>
  ): MagnifyViewportsMapEntry[] {
    return [...this._magnifyViewportsMap.values()].filter(({ annotation }) =>
      isGlassOf(annotation, source)
    );
  }

  /**
   * Whether the image that a source viewport now shows needs its magnifying
   * glasses to be made again: when the rows, the columns or the number of components differ from those
   * of the image that it showed before. An event without an image, as a new
   * slice of a volume, changes nothing.
   */
  private _showsImageOfNewSize(
    viewport: Types.IViewport,
    image: Types.IImage | undefined,
    magnifyViewportsMapEntries: MagnifyViewportsMapEntry[]
  ): boolean {
    const size = getSourceImageSize(image);

    if (!size) {
      return false;
    }

    let differs = false;

    magnifyViewportsMapEntries.forEach((entry) => {
      const previous = entry.sourceImageSize;

      differs ||=
        !!previous &&
        (previous.rows !== size.rows ||
          previous.columns !== size.columns ||
          previous.numberOfComponents !== size.numberOfComponents);
      entry.sourceImageSize = size;
    });

    return differs;
  }

  /**
   * Runs when the source viewport shows another image: another image of a
   * stack or another slice of a volume.
   *
   * An image of another size makes the magnifying glasses again: they are
   * destroyed and made for the new image. Each glass then references the
   * image on display. Its handles move onto the plane of that image, so that
   * the glass stays visible, unless the view was rotated away from the plane
   * that the glass was drawn on. A next viewport gives its view plane normal
   * through `getViewportICamera`, since it has no `getCamera`.
   */
  private _newImageCallback = (evt: Types.EventTypes.NewImageEvent) => {
    const { imageId, image } = evt.detail;
    const { viewport } = getEnabledElement(evt.currentTarget as HTMLDivElement);
    const magnifyViewportsMapEntries = this._forSource(viewport);

    if (
      this._showsImageOfNewSize(viewport, image, magnifyViewportsMapEntries)
    ) {
      this._reset(viewport);
    }

    const { viewPlaneNormal: currentViewPlaneNormal } =
      getViewportICamera(viewport);

    magnifyViewportsMapEntries.forEach(({ annotation }) => {
      annotation.metadata.referencedImageId = imageId;
      annotation.invalidated = true;

      if (!currentViewPlaneNormal) {
        return;
      }

      const { viewPlaneNormal } = annotation.metadata;
      const isParallel =
        Math.abs(vec3.dot(viewPlaneNormal, currentViewPlaneNormal)) >
        PARALLEL_THRESHOLD;

      if (!isParallel) {
        return;
      }

      const { handles } = annotation.data;
      const worldImagePlanePoint = viewport.canvasToWorld([0, 0]);
      const vecHandleToImagePlane = vec3.sub(
        vec3.create(),
        worldImagePlanePoint,
        handles.points[0]
      );
      const worldDist = vec3.dot(vecHandleToImagePlane, currentViewPlaneNormal);
      const worldDelta = vec3.scale(
        vec3.create(),
        currentViewPlaneNormal,
        worldDist
      );

      for (let i = 0, len = handles.points.length; i < len; i++) {
        const point = handles.points[i];

        point[0] += worldDelta[0];
        point[1] += worldDelta[1];
        point[2] += worldDelta[2];
      }
    });
  };

  private _displaySetsChangedCallback = (
    evt: Types.EventTypes.DisplaySetsChangedEvent
  ) => {
    if (evt.detail.sourceChanged)
      this._reset(
        getEnabledElement(evt.currentTarget as HTMLDivElement).viewport
      );
  };

  /** Makes the pictures of a source viewport again for what it shows now. */
  private _reset(source: Types.IViewport) {
    const sourceEnabledElement = getEnabledElement(source.element);
    if (sourceEnabledElement?.viewport !== source) return;
    const toolGroup = getToolGroupForViewport(
      source.id,
      source.renderingEngineId
    );
    const canMagnify =
      toolGroup?.hasTool(ADVANCED_MAGNIFY_TOOL_NAME) &&
      source.type === Enums.ViewportType.PLANAR &&
      !hasNoDisplaySet(source);

    for (const entry of this._forSource(source)) {
      const { annotation, magnifyViewportInfo } = entry;

      this._removePicture(entry);
      if (!canMagnify) continue;
      this._moveToFrameOf(source, entry);
      this.createViewport(annotation, {
        ...magnifyViewportInfo,
        sourceEnabledElement,
      });
    }
  }

  /** World points mean nothing in another frame of reference. The glass then
   * keeps its place on the screen. */
  private _moveToFrameOf(
    source: Types.IViewport,
    { annotation, magnifyViewportInfo }: MagnifyViewportsMapEntry
  ) {
    const { metadata, data } = annotation;
    const FrameOfReferenceUID = source.getFrameOfReferenceUID();

    if (metadata.FrameOfReferenceUID === FrameOfReferenceUID) {
      return;
    }

    const { position, radius } = magnifyViewportInfo;
    const { viewPlaneNormal, viewUp } = getViewportICamera(source);

    Object.assign(metadata, {
      FrameOfReferenceUID,
      viewPlaneNormal: [...viewPlaneNormal],
      viewUp: [...viewUp],
      referencedImageId: getNativeSourceProperties(source).currentImageId,
    });
    data.handles.points = getCanvasHandlePoints(position, radius).map((point) =>
      source.canvasToWorld(point)
    ) as typeof data.handles.points;
    annotation.invalidated = true;
  }

  /** The event targets take a listener once, however often it is added. */
  private _addEventListeners() {
    eventTarget.addEventListener(
      cstEvents.ANNOTATION_REMOVED,
      this._annotationRemovedCallback
    );
    eventTarget.addEventListener(
      csEvents.ELEMENT_DISABLED,
      this._elementDisabledCallback
    );
    eventTarget.addEventListener(
      csEvents.ELEMENT_ENABLED,
      this._elementEnabledCallback
    );
    eventTarget.addEventListener(
      cstEvents.TOOLGROUP_VIEWPORT_ADDED,
      this._toolGroupViewportAddedCallback
    );
  }

  private _removeEventListeners() {
    eventTarget.removeEventListener(
      cstEvents.ANNOTATION_REMOVED,
      this._annotationRemovedCallback
    );
    eventTarget.removeEventListener(
      csEvents.ELEMENT_DISABLED,
      this._elementDisabledCallback
    );
    eventTarget.removeEventListener(
      csEvents.ELEMENT_ENABLED,
      this._elementEnabledCallback
    );
    eventTarget.removeEventListener(
      cstEvents.TOOLGROUP_VIEWPORT_ADDED,
      this._toolGroupViewportAddedCallback
    );
  }

  private _addSourceElementEventListener(element: HTMLDivElement) {
    element.addEventListener(
      csEvents.NEW_IMAGE,
      this._newImageCallback as EventListener
    );
    element.addEventListener(
      csEvents.DISPLAY_SETS_CHANGED,
      this._displaySetsChangedCallback as EventListener
    );
  }

  private _removeSourceElementEventListener(element: HTMLDivElement) {
    element.removeEventListener(
      csEvents.NEW_IMAGE,
      this._newImageCallback as EventListener
    );
    element.removeEventListener(
      csEvents.DISPLAY_SETS_CHANGED,
      this._displaySetsChangedCallback as EventListener
    );
  }
}

class AdvancedMagnifyViewport {
  private _viewportId: string;
  private _sourceEnabledElement: Types.IEnabledElement;
  private _enabledElement: Types.IEnabledElement = null;
  private _sourceToolGroup: IToolGroup = null;
  private _magnifyToolGroup: IToolGroup = null;
  private _isViewportReady = false;
  private _radius = 0;
  private _resized = false;
  private _resizeViewportAsync: () => void;
  private _canAutoPan = false;
  private _annotation: AdvancedMagnifyAnnotation;
  private _autoPan: {
    enabled: boolean;
    padding: number;
    callback: AutoPanCallback;
  };
  public position: Types.Point2;
  public zoomFactor: number;

  constructor({
    magnifyViewportId,
    sourceEnabledElement,
    radius = MAGNIFY_VIEWPORT_INITIAL_RADIUS,
    position = [0, 0],
    zoomFactor,
    autoPan,
    annotation,
  }: {
    magnifyViewportId?: string;
    sourceEnabledElement: Types.IEnabledElement;
    radius?: number;
    position?: Types.Point2;
    zoomFactor: number;
    autoPan: {
      enabled: boolean;
      padding: number;
      callback: AutoPanCallback;
    };
    annotation?: AdvancedMagnifyAnnotation;
  }) {
    // Private properties
    this._viewportId = magnifyViewportId ?? csUtils.uuidv4();
    this._sourceEnabledElement = sourceEnabledElement;
    this._autoPan = autoPan;
    this._annotation = annotation;

    // Public properties
    this.radius = radius;
    this.position = position;
    this.zoomFactor = zoomFactor;

    this._browserMouseDownCallback = this._browserMouseDownCallback.bind(this);
    this._browserMouseUpCallback = this._browserMouseUpCallback.bind(this);
    this._browserTouchStartCallback =
      this._browserTouchStartCallback.bind(this);
    this._browserTouchEndCallback = this._browserTouchEndCallback.bind(this);
    this._touchPressCallback = this._touchPressCallback.bind(this);
    this._handleToolModeChanged = this._handleToolModeChanged.bind(this);
    this._mouseDragCallback = this._mouseDragCallback.bind(this);
    this._resizeViewportAsync = <() => void>(
      debounce(this._resizeViewport.bind(this), 1)
    );

    this._initialize();
  }

  public get sourceEnabledElement() {
    return this._sourceEnabledElement;
  }

  public get viewportId() {
    return this._viewportId;
  }

  public get radius() {
    return this._radius;
  }

  public set radius(radius: number) {
    // Just moving the magnifying glass around may change its radius
    // by very small amount due to floating number precision
    if (Math.abs(this._radius - radius) > 0.00001) {
      this._radius = radius;
      this._resized = true;
    }
  }

  public update() {
    const { radius, position } = this;
    const { viewport } = this._enabledElement;
    const { element } = viewport;
    const size = 2 * radius;
    const [x, y] = position;

    if (this._resized) {
      this._resizeViewportAsync();
      this._resized = false;
    }

    Object.assign(element.style, {
      visibility: 'visible',
      width: `${size}px`,
      height: `${size}px`,
      left: `${-radius}px`,
      top: `${-radius}px`,
      transform: `translate(${x}px, ${y}px)`,
    });

    this._draw();
  }

  /** Hides the picture until the next `update`. */
  public hide() {
    this._enabledElement.viewport.element.style.visibility = 'hidden';
  }

  public dispose() {
    const { viewport } = this._enabledElement;
    const { element } = viewport;

    this._removeEventListeners(element);
    // The rendering engine can already have gone, with all of its viewports, and
    // its ID can name another one.
    if (!(viewport as PlanarViewport).isDestroyed)
      this._sourceEnabledElement.renderingEngine.disableElement(viewport.id);
    element.remove();
    destroyToolGroup(this._magnifyToolGroup.id);
  }

  private _handleToolModeChanged(evt: ToolModeChangedEventType) {
    const { _magnifyToolGroup: magnifyToolGroup } = this;
    const { toolGroupId, toolName, mode, toolBindingsOptions } = evt.detail;

    if (this._sourceToolGroup?.id !== toolGroupId) {
      return;
    }

    switch (mode) {
      case ToolModes.Active:
        magnifyToolGroup.setToolActive(toolName, toolBindingsOptions);
        break;
      case ToolModes.Passive:
        magnifyToolGroup.setToolPassive(toolName);
        break;
      case ToolModes.Enabled:
        magnifyToolGroup.setToolEnabled(toolName);
        break;
      case ToolModes.Disabled:
        magnifyToolGroup.setToolDisabled(toolName);
        break;
      default:
        throw new Error(`Unknow tool mode (${mode})`);
    }
  }

  // Children elements need to inherit border-radius otherwise the canvas will
  // trigger events when moving/dragging/clicking on the corners outside of the
  // border (circle) region.
  private _inheritBorderRadius(magnifyElement) {
    const viewport = magnifyElement.querySelector('.viewport-element');
    const canvas = magnifyElement.querySelector('.cornerstone-canvas');

    viewport.style.borderRadius = 'inherit';
    canvas.style.borderRadius = 'inherit';
  }

  private _createViewportNode(): HTMLDivElement {
    const magnifyElement = document.createElement('div');
    const { radius } = this;
    const size = radius * 2;

    magnifyElement.classList.add(MAGNIFY_CLASSNAME);

    // Update the style and move the element out of the screen with "transforms"
    // to make it "invisible" and preserving its size because when "display" is
    // set to "none" both "offsetWidth" and "offsetHeight" returns zero. Another
    // way would be setting "visibility" to "hidden" but "transforms" is used
    // because it is already being updated when update() is called
    Object.assign(magnifyElement.style, {
      display: 'block',
      width: `${size}px`,
      height: `${size}px`,
      position: 'absolute',
      overflow: 'hidden',
      borderRadius: '50%',
      boxSizing: 'border-box',
      left: `${-radius}px`,
      top: `${-radius}px`,
      transform: `translate(-1000px, -1000px)`,
    });

    return magnifyElement;
  }

  /**
   * The world distance of one pixel of the glass for a zoom factor, as the
   * legacy glass had it: the world height that the source viewport shows,
   * times the width of the glass over the width of the source, over the zoom
   * factor, spread over the height of the glass. On a source as wide as it is
   * high, one pixel of the source takes `zoomFactor` pixels of the glass.
   */
  private _getMagnifiedWorldPerPixel(
    sourceViewport: PlanarViewport,
    magnifyViewport: PlanarViewport,
    zoomFactor: number
  ): number {
    const sourceElement = sourceViewport.element;
    const magnifyElement = magnifyViewport.element;
    const sourceWorldHeight =
      getWorldHeightPerPixel(sourceViewport) * sourceElement.clientHeight;
    const canvasRatio = magnifyElement.clientWidth / sourceElement.clientWidth;

    return (
      (sourceWorldHeight * canvasRatio) /
      (zoomFactor * magnifyElement.clientHeight)
    );
  }

  private _cloneToolGroups(
    sourceViewport: Types.IViewport,
    magnifyViewport: Types.IViewport
  ) {
    const magnifyToolGroupId = `${magnifyViewport.id}-toolGroup`;
    const sourceToolGroup = getToolGroupForViewport(
      sourceViewport.id,
      sourceViewport.renderingEngineId
    );

    const magnifyToolGroup = sourceToolGroup.clone(
      magnifyToolGroupId,
      (toolName) => {
        const toolInstance = sourceToolGroup.getToolInstance(toolName);
        const isAnnotationTool =
          toolInstance instanceof AnnotationTool &&
          !(toolInstance instanceof AdvancedMagnifyTool);

        return isAnnotationTool;
      }
    );

    magnifyToolGroup.addViewport(
      magnifyViewport.id,
      magnifyViewport.renderingEngineId
    );

    return { sourceToolGroup, magnifyToolGroup };
  }

  /**
   * Makes the glass a next planar viewport that shows the source display set
   * of the source viewport: the images of a stack, or the volume in the
   * orientation of the source view. The glass is ready once it is mounted.
   */
  private _cloneViewport(sourceViewport, magnifyElement) {
    const { viewportId: magnifyViewportId } = this;
    const renderingEngine =
      sourceViewport.getRenderingEngine() as Types.IRenderingEngine;
    const viewportInput = {
      element: magnifyElement,
      viewportId: magnifyViewportId,
      type: Enums.ViewportType.PLANAR,
      defaultOptions: {},
    };

    renderingEngine.enableElement(viewportInput);

    const magnifyViewport = <Types.IViewport>(
      renderingEngine.getViewport(magnifyViewportId)
    );

    mountLoupeSource(
      sourceViewport as PlanarViewport,
      magnifyViewport as unknown as PlanarViewport
    ).then((mounted) => {
      if (!mounted) {
        return;
      }

      this._isViewportReady = true;
      this._draw();
      // The picture shows where, and only if, the circle is drawn.
      triggerAnnotationRender(sourceViewport.element);
    });

    // Prevent handling events outside of the magnifying glass because it has rounded border
    this._inheritBorderRadius(magnifyElement);

    const toolGroups = this._cloneToolGroups(sourceViewport, magnifyViewport);

    this._sourceToolGroup = toolGroups.sourceToolGroup;
    this._magnifyToolGroup = toolGroups.magnifyToolGroup;
  }

  private _cancelMouseEventCallback(evt): void {
    evt.stopPropagation();
    evt.preventDefault();
  }

  private _browserMouseUpCallback(evt) {
    const { element } = this._enabledElement.viewport;

    document.removeEventListener('mouseup', this._browserMouseUpCallback);

    // Restrict the scope of magnifying glass events again
    element.addEventListener('mouseup', this._cancelMouseEventCallback);
    element.addEventListener('mousemove', this._cancelMouseEventCallback);
  }

  private _browserMouseDownCallback(evt) {
    const { element } = this._enabledElement.viewport;

    // Enable auto pan only when user clicks inside of the magnifying glass
    // viewport otherwise it can move when interacting with annotations outside
    // of the magnifying glass or when trying to move/resize it.
    this._canAutoPan = !!evt.target?.closest('.advancedMagnifyTool');

    // Wait for the mouseup event to restrict the scope of magnifying glass events again
    document.addEventListener('mouseup', this._browserMouseUpCallback);

    // Allow mouseup and mousemove events to make it possible to manipulate the
    // tool when passing the mouse over the magnifying glass (dragging a handle).
    // Just relying on state.isInteractingWithTool does not work because there
    // is a 400ms delay to handle double click (see mouseDownListener) which
    // makes the magnifying glass unresponsive for that amount of time.
    element.removeEventListener('mouseup', this._cancelMouseEventCallback);
    element.removeEventListener('mousemove', this._cancelMouseEventCallback);
  }

  private _browserTouchEndCallback(evt: TouchEvent) {
    // Unlike mouse, touches end one finger at a time; only restore the
    // shielding once the last finger lifts, otherwise a remaining finger's
    // touchmove would be blocked from the document-level drag listeners.
    if (evt.touches?.length > 0) {
      return;
    }

    const { element } = this._enabledElement.viewport;

    document.removeEventListener('touchend', this._browserTouchEndCallback);
    document.removeEventListener('touchcancel', this._browserTouchEndCallback);

    // Restrict the scope of magnifying glass events again
    element.addEventListener('touchend', this._cancelMouseEventCallback, {
      passive: false,
    });
    element.addEventListener('touchmove', this._cancelMouseEventCallback, {
      passive: false,
    });
  }

  private _browserTouchStartCallback(evt: TouchEvent) {
    const { element } = this._enabledElement.viewport;

    // Enable auto pan only when the first finger lands inside of the
    // magnifying glass viewport (same rule as _browserMouseDownCallback);
    // additional fingers must not flip the decision mid-gesture.
    if (evt.touches?.length === 1) {
      this._canAutoPan = !!(evt.target as HTMLElement)?.closest(
        '.advancedMagnifyTool'
      );
    }

    // Wait for the gesture to end to restrict the scope of magnifying glass
    // events again ('touchcancel' covers OS-interrupted gestures)
    document.addEventListener('touchend', this._browserTouchEndCallback);
    document.addEventListener('touchcancel', this._browserTouchEndCallback);

    // Allow touchend and touchmove events so annotations can be manipulated
    // when the finger passes over the magnifying glass (dragging a handle).
    element.removeEventListener('touchend', this._cancelMouseEventCallback);
    element.removeEventListener('touchmove', this._cancelMouseEventCallback);
  }

  private _mouseDragCallback(evt: EventTypes.InteractionEventType) {
    if (!state.isInteractingWithTool) {
      return;
    }

    const { _autoPan: autoPan } = this;

    if (!autoPan.enabled || !this._canAutoPan) {
      return;
    }

    const { currentPoints } = evt.detail;
    const { viewport } = this._enabledElement;
    const { canvasToWorld } = viewport;
    const { canvas: canvasCurrent } = currentPoints;
    const { radius: magnifyRadius } = this;
    const canvasCenter: Types.Point2 = [magnifyRadius, magnifyRadius];
    const dist = distanceToPoint(canvasCenter, canvasCurrent);
    const maxDist = magnifyRadius - autoPan.padding;

    // No need to pan if it is not close to the border
    if (dist <= maxDist) {
      return;
    }

    const panDist = dist - maxDist;
    const canvasDeltaPos = vec2.sub(
      vec2.create(),
      canvasCurrent,
      canvasCenter
    ) as Types.Point2;

    vec2.normalize(canvasDeltaPos, canvasDeltaPos);
    vec2.scale(canvasDeltaPos, canvasDeltaPos, panDist);

    const newCanvasPosition = vec2.add(
      vec2.create(),
      this.position,
      canvasDeltaPos
    ) as Types.Point2;
    const currentWorldPos = canvasToWorld(this.position);
    const newWorldPos = canvasToWorld(newCanvasPosition);
    const worldDeltaPos = vec3.sub(
      vec3.create(),
      newWorldPos,
      currentWorldPos
    ) as Types.Point3;

    const autoPanCallbackData: AutoPanCallbackData = {
      points: {
        currentPosition: {
          canvas: this.position,
          world: currentWorldPos,
        },
        newPosition: {
          canvas: newCanvasPosition,
          world: newWorldPos,
        },
      },
      delta: {
        canvas: canvasDeltaPos,
        world: worldDeltaPos,
      },
    };

    autoPan.callback(autoPanCallbackData);
  }

  /**
   * A long-press inside the loupe opens the zoom-factor picker. TOUCH_PRESS
   * fires on the magnify element itself (its cloned tool group excludes
   * AdvancedMagnify, so the touch dispatcher can never route it there).
   */
  private _touchPressCallback(evt: EventTypes.TouchPressEventType) {
    if (state.isInteractingWithTool) {
      return;
    }

    const toolInstance = this._sourceToolGroup?.getToolInstance(
      ADVANCED_MAGNIFY_TOOL_NAME
    ) as AdvancedMagnifyTool;

    if (!toolInstance || !this._annotation) {
      return;
    }

    const { viewport: sourceViewport } = this._sourceEnabledElement;
    const pressCanvas = evt.detail.startPoints.canvas;
    // Loupe-local canvas to source-viewport canvas: the loupe's top-left
    // sits at (position - radius) in source canvas space (see update()).
    const sourceCanvasPoint: Types.Point2 = [
      pressCanvas[0] + this.position[0] - this.radius,
      pressCanvas[1] + this.position[1] - this.radius,
    ];

    // The dropdown must live on the SOURCE element: the loupe element has
    // overflow hidden and a 50% border radius that would clip it.
    toolInstance.showZoomFactorsList(
      {
        detail: {
          element: sourceViewport.element,
          startPoints: { canvas: sourceCanvasPoint },
        },
      } as unknown as EventTypes.TouchPressEventType,
      this._annotation
    );
  }

  private _addBrowserEventListeners(element) {
    // mousedown on document is handled in the capture phase because the other
    // mousedown event listener added to the magnifying glass element does not
    // allow the event to buble up and reach the document.
    document.addEventListener(
      'mousedown',
      this._browserMouseDownCallback,
      true
    );

    // All mouse events should not buble up avoiding the source viewport from
    // handling those events resulting in unexpected behaviors.
    element.addEventListener('mousedown', this._cancelMouseEventCallback);
    element.addEventListener('mouseup', this._cancelMouseEventCallback);
    element.addEventListener('mousemove', this._cancelMouseEventCallback);
    element.addEventListener('dblclick', this._cancelMouseEventCallback);

    // touchstart on document is handled in the capture phase for the same
    // reason as mousedown above (the element-level cancel stops bubbling).
    document.addEventListener(
      'touchstart',
      this._browserTouchStartCallback,
      true
    );

    // Touch events must not bubble up either: without this the source
    // viewport's touchstart listener also runs and clobbers the shared
    // touch-pipeline state, so gestures inside the loupe get attributed to
    // the source viewport. passive: false because the cancel callback calls
    // preventDefault (also suppresses synthesized mouse events / ghost
    // clicks for touches inside the loupe).
    element.addEventListener('touchstart', this._cancelMouseEventCallback, {
      passive: false,
    });
    element.addEventListener('touchend', this._cancelMouseEventCallback, {
      passive: false,
    });
    element.addEventListener('touchmove', this._cancelMouseEventCallback, {
      passive: false,
    });
  }

  private _removeBrowserEventListeners(element) {
    document.removeEventListener(
      'mousedown',
      this._browserMouseDownCallback,
      true
    );
    document.removeEventListener('mouseup', this._browserMouseUpCallback);

    element.removeEventListener('mousedown', this._cancelMouseEventCallback);
    element.removeEventListener('mouseup', this._cancelMouseEventCallback);
    element.removeEventListener('mousemove', this._cancelMouseEventCallback);
    element.removeEventListener('dblclick', this._cancelMouseEventCallback);

    document.removeEventListener(
      'touchstart',
      this._browserTouchStartCallback,
      true
    );
    document.removeEventListener('touchend', this._browserTouchEndCallback);
    document.removeEventListener('touchcancel', this._browserTouchEndCallback);

    element.removeEventListener('touchstart', this._cancelMouseEventCallback);
    element.removeEventListener('touchend', this._cancelMouseEventCallback);
    element.removeEventListener('touchmove', this._cancelMouseEventCallback);
  }

  private _addEventListeners(element) {
    eventTarget.addEventListener(
      cstEvents.TOOL_MODE_CHANGED,
      this._handleToolModeChanged
    );

    element.addEventListener(
      cstEvents.MOUSE_MOVE,
      this._mouseDragCallback as EventListener
    );

    element.addEventListener(
      cstEvents.MOUSE_DRAG,
      this._mouseDragCallback as EventListener
    );

    // Touch has no hover: TOUCH_DRAG alone drives autoPan (the callback only
    // reads currentPoints.canvas, which touch drags carry too).
    element.addEventListener(
      cstEvents.TOUCH_DRAG,
      this._mouseDragCallback as EventListener
    );

    element.addEventListener(
      cstEvents.TOUCH_PRESS,
      this._touchPressCallback as EventListener
    );

    this._addBrowserEventListeners(element);
  }

  private _removeEventListeners(element) {
    eventTarget.removeEventListener(
      cstEvents.TOOL_MODE_CHANGED,
      this._handleToolModeChanged
    );

    element.removeEventListener(
      cstEvents.MOUSE_MOVE,
      this._mouseDragCallback as EventListener
    );

    element.removeEventListener(
      cstEvents.MOUSE_DRAG,
      this._mouseDragCallback as EventListener
    );

    element.removeEventListener(
      cstEvents.TOUCH_DRAG,
      this._mouseDragCallback as EventListener
    );

    element.removeEventListener(
      cstEvents.TOUCH_PRESS,
      this._touchPressCallback as EventListener
    );

    this._removeBrowserEventListeners(element);
  }

  private _initialize() {
    const { _sourceEnabledElement: sourceEnabledElement } = this;
    const sourceViewport = sourceEnabledElement.viewport as PlanarViewport;
    const { canvas: sourceCanvas } = sourceViewport;
    const magnifyElement = this._createViewportNode();

    sourceCanvas.parentNode.appendChild(magnifyElement);

    this._addEventListeners(magnifyElement);
    this._cloneViewport(sourceViewport, magnifyElement);
    this._enabledElement = getEnabledElement(magnifyElement);
  }

  /** Draws the picture, once it has its images. */
  private _draw() {
    if (this._isViewportReady) {
      this._syncViewports();
      this._enabledElement.viewport.render();
    }
  }

  /**
   * Makes the glass show what the source shows around the world point under
   * the centre of the glass: the same slice and appearance, turned and
   * flipped as the source, magnified by the zoom factor.
   */
  private _syncViewports() {
    const sourceViewport = this._sourceEnabledElement
      .viewport as unknown as PlanarViewport;
    const magnifyViewport = this._enabledElement
      .viewport as unknown as PlanarViewport;

    if (hasNoDisplaySet(magnifyViewport)) {
      return;
    }

    syncLoupeWithSource(
      sourceViewport,
      magnifyViewport,
      sourceViewport.canvasToWorld(this.position),
      this._getMagnifiedWorldPerPixel(
        sourceViewport,
        magnifyViewport,
        this.zoomFactor
      )
    );
    magnifyViewport.render();
  }

  private _resizeViewport() {
    // This runs a little later. The glass can be gone by then.
    this._enabledElement.viewport.getRenderingEngine()?.resize();
  }
}

AdvancedMagnifyTool.toolName = 'AdvancedMagnify';

export { AdvancedMagnifyTool as default };
