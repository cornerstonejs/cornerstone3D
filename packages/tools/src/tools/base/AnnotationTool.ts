import { isBeingSculpted } from '../../stateManagement/annotation/sculptedAnnotation';
import {
  cache,
  displaySetRegistry,
  Enums,
  getEnabledElement,
  utilities as csUtils,
} from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';

import { vec2 } from 'gl-matrix';
import type { HydrateOptions } from '../../types/AnnotationTypes';
import type { ViewportSelector } from '../../display/types';
import { resolveViewport, uniqueViewport } from '../../display/mounted';
import { beginDrawing, endDrawing } from '../../display/drawing';
import { removeRecords } from '../../stateManagement/annotation/removeRecords';
import { dropDrawnRow } from '../../stateManagement/segmentation/drawnRows';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import { resetElementCursor } from '../../cursors/elementCursor';
import { released } from '../../display/lifetime';
import { check } from '../../display/evaluation';
import {
  annotationEntry,
  guard,
  rejectChange,
} from '../../stateManagement/records';
import { pendingAnnotationEdit } from '../../stateManagement/annotation/annotationEdit';

import AnnotationDisplayTool from './AnnotationDisplayTool';
import { getImageIdAtPoint } from '../../internal/imageAtPoint';
import { reportCanceledTextBox } from '../../internal/reportCanceledTextBox';
import { isAnnotationLocked } from '../../stateManagement/annotation/annotationLocking';
import { editableFinding } from '../../display/gesture';
import type {
  Annotation,
  Annotations,
  EventTypes,
  ToolHandle,
  InteractionTypes,
  ToolProps,
  PublicToolProps,
  AnnotationRenderContext,
} from '../../types';
import {
  addAnnotation,
  getAnnotation,
  removeAnnotation,
} from '../../stateManagement/annotation/annotationState';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import {
  triggerAnnotationCompleted,
  triggerAnnotationModified,
} from '../../stateManagement/annotation/helpers/state';
import { state } from '../../store/state';
import { Events } from '../../enums';
import { drawLinkedTextBox } from '../../drawingSvg';
import { getTextBoxCoordsCanvas } from '../../utilities/drawing';
import { isSuvScaledImage, isSuvScaledVolume } from '../../utilities/suvFactor';
import type { SVGDrawingHelper } from '../../types';
import getViewportICamera from '../../utilities/getViewportICamera';
const { DefaultHistoryMemo } = csUtils.HistoryMemo;
const log = csUtils.logger.toolsLog.getLogger('tools.base.AnnotationTool');

/**
 * Abstract class for tools which create and display annotations on the
 * cornerstone3D canvas. In addition, it provides a base class for segmentation
 * tools that require drawing an annotation before running the segmentation strategy
 * for instance threshold segmentation based on an area and a threshold.
 * Annotation tools make use of drawing utilities to draw SVG elements on the viewport.
 *
 * To create a new annotation tool, derive from this class and implement the
 * abstract methods.
 */
abstract class AnnotationTool extends AnnotationDisplayTool {
  /** Markers and guides are no findings. No access rule applies to them, and
   * they add no step to the history. */
  private get drawsToolState() {
    return (
      (this.constructor as typeof AnnotationTool).annotationKind === 'toolState'
    );
  }

  /** Check before the tool sets state or takes ownership of pointer events. */
  public canStartAnnotation(element: HTMLDivElement): boolean {
    if (this.drawsToolState) return true;
    const viewport = getEnabledElement(element)?.viewport;
    if (!viewport) return false;
    const result = check(viewport, 'create');
    return 'reason' in result
      ? rejectChange(result.reason, undefined, viewport)
      : true;
  }
  protected eventDispatchDetail: {
    viewportId: string;
    renderingEngineId: string;
  };
  isDrawing: boolean;
  isHandleOutsideImage: boolean;
  editData: {
    annotation: Annotation;
    viewportsToRender?: Types.IViewport[];
    newAnnotation?: boolean;
    handleIndex?: number;
    movingTextBox?: boolean;
    hasMoved?: boolean;
  } | null;

  /**
   * Creates a new annotation for the given viewport.  This just adds the
   * viewport reference data to the metadata, and otherwise returns the
   * static class createAnnotation data.
   */
  public static createAnnotationForViewport<T extends Annotation>(
    viewport,
    ...annotationBaseData
  ): T {
    // MPR based annotations are cross-FOR by default, while stack annotations
    // remain per-frame. Resolve the normal volume-specific reference first so
    // a volume view can populate referencedImageId, then remove only
    // the volume restriction that would prevent the annotation from applying
    // to other volumes in the same frame of reference.
    const metadata = viewport.getViewReference();
    delete metadata.volumeId;

    return this.createAnnotation({ metadata }, ...annotationBaseData) as T;
  }

  /**
   * Creates and adds an annotation of the given type, firing the annotation
   * modified event on the new annotation.
   * This implicitly uses the static class when you call it on the correct
   * base class.  For example, you can call the KeyImageTool.createAnnotation
   * method on KeyImageTool.toolName by calling KeyImageTool.createAndAddAnnotation
   *
   */
  public static createAndAddAnnotation(viewport, ...annotationBaseData) {
    const annotation = this.createAnnotationForViewport(
      viewport,
      ...annotationBaseData
    );
    if (!addAnnotation(annotation, { viewport })) return;
    triggerAnnotationModified(annotation, viewport.element);
    return annotation;
  }

  static toolName: string;
  // ===================================================================
  // Abstract Methods - Must be implemented.
  // ===================================================================

  constructor(toolProps: PublicToolProps, defaultToolProps: ToolProps) {
    super(toolProps, defaultToolProps);

    if (toolProps.configuration?.getTextLines) {
      this.configuration.getTextLines = toolProps.configuration.getTextLines;
    }

    if (toolProps.configuration?.statsCalculator) {
      this.configuration.statsCalculator =
        toolProps.configuration.statsCalculator;
    }
  }

  /**
   * @abstract addNewAnnotation Creates a new annotation based on the clicked mouse position
   *
   * A tool returns `null` when it creates no annotation, because it has
   * nothing to measure on this viewport - for example when a configured
   * `targetsFilter` selects no target there.  `null` is the only permitted
   * empty result: a tool must not return `undefined`, so that the caller can
   * tell a deliberate "nothing was created" from a missing return value.
   *
   * @param evt - The normalized mouse event
   * @param interactionType -  The interaction type used to add the annotation.
   * @returns The new annotation, or `null` when the tool creates none.
   */
  abstract addNewAnnotation(
    evt: EventTypes.InteractionEventType,
    interactionType: InteractionTypes
  ): Annotation | null;

  protected _deactivateDraw?: (element: HTMLDivElement) => void;

  /** Even a two-point measurement can span two clicks. The first click
   * owns Undo until completion, including the interval between presses. */
  protected beginAnnotation(element: HTMLDivElement, record: Annotation) {
    beginDrawing(this, element, record);
  }

  protected discardAnnotation(record: Annotation) {
    endDrawing(record);
    this.memo = null;
    if (getAnnotation(record.annotationUID) === record) removeRecords([record]);
    dropDrawnRow(record);
  }

  /** The tool has released its listeners. Do not publish a rejected drawing
   * or create an undo step for an annotation that never finished. */
  protected finishAnnotation(
    element: HTMLDivElement,
    record: Annotation,
    creating = false,
    discard = false
  ) {
    endDrawing(record);
    if (
      !discard &&
      !(
        // A click opens no edit. The flag follows the annotation that was
        // measured last, so it says nothing about the one under the pointer.
        (
          (creating || this.memo) &&
          this.isHandleOutsideImage &&
          this.configuration.preventHandleOutsideImage
        )
      )
    )
      return true;
    this.editData = null;
    this.isDrawing = false;
    if (creating) this.discardAnnotation(record);
    else
      removeAnnotation(record.annotationUID, {
        recordHistory: true,
        viewport: getEnabledElement(element)?.viewport,
      });
    return false;
  }

  /** End a drag. The legacy cancelActiveManipulations helper keeps simple
   * measurements at the last pointer position. Escape discards the drawing. */
  cancel(
    element: HTMLDivElement,
    { keepAnnotation = false } = {}
  ): string | void {
    if (!this.editData) return;
    const { editData } = this;
    const { annotation, viewportsToRender, newAnnotation } = editData;
    this.isDrawing = false;
    this._deactivateDraw?.(element);
    this._deactivateModify(element);
    resetElementCursor(element);
    this.editData = null;
    annotation.highlighted = false;
    if (annotation.data.handles)
      annotation.data.handles.activeHandleIndex = null;
    if (newAnnotation && keepAnnotation) {
      if (!this.createMemo(element, annotation, { newAnnotation: true })) {
        this.discardAnnotation(annotation);
      } else if (this.finishAnnotation(element, annotation, true)) {
        this.doneEditMemo();
        triggerAnnotationCompleted(annotation);
      }
    } else if (newAnnotation) {
      this.discardAnnotation(annotation);
    } else {
      reportCanceledTextBox(element, editData);
      this.doneEditMemo();
    }
    if (viewportsToRender) triggerAnnotationRender(viewportsToRender);
    return annotation.annotationUID;
  }

  /**
   * handleSelectedCallback Custom callback for when a handle is selected.
   *
   * @param evt - The normalized mouse event
   * @param annotation - The annotation selected.
   * @param handle - The selected handle (either Types.Point3 in space for annotations, or TextBoxHandle object for text boxes).
   * @param interactionType - The interaction type the handle was selected with.
   */
  abstract handleSelectedCallback(
    evt: EventTypes.InteractionEventType,
    annotation: Annotation,
    handle: ToolHandle,
    interactionType: InteractionTypes
  ): void;

  /**
   * Custom callback for when an annotation is selected
   *
   * @param evt - The normalized mouse event
   * @param annotation - The `Annotation` to check.
   * @param interactionType - The interaction type used to select the tool.
   */
  abstract toolSelectedCallback(
    evt: EventTypes.InteractionEventType,
    annotation: Annotation,
    interactionType: InteractionTypes,
    canvasCoords?: Types.Point2
  ): void;

  /**
   * Returns true if the provided canvas coordinate tool is near the annotation
   *
   * @param element - The HTML element
   * @param annotation - The annotation to check
   * @param canvasCoords - The canvas coordinate to check
   * @param proximity - The minimum proximity to consider the point near
   * @param interactionType - The interaction type used to select the tool.
   *
   * @returns boolean if the point is near.
   */
  abstract isPointNearTool(
    element: HTMLDivElement,
    annotation: Annotation,
    canvasCoords: Types.Point2,
    proximity: number,
    interactionType: string
  ): boolean;

  /**
   * Drag handler wired by `_activateModify`. Tools that use the shared
   * modify listeners assign this (typically as an arrow-function field).
   * Loosely typed on purpose: tools narrow the event parameter to the
   * interaction events they actually handle, and the base class only wires
   * the callback as an EventListener.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected _dragCallback?: (evt: any) => void;

  /**
   * End-of-interaction handler wired by `_activateModify`. Tools that use
   * the shared modify listeners assign this (typically as an arrow-function
   * field). Loosely typed for the same reason as `_dragCallback`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected _endCallback?: (evt: any) => void;

  /**
   * Wires the standard modify-interaction listeners (`_dragCallback` on
   * drag, `_endCallback` on mouse/touch end) on the element and flags the
   * global interaction state. Tools with tool-specific listener sets may
   * override this.
   */
  protected _activateModify = (element: HTMLDivElement): void => {
    state.isInteractingWithTool = true;

    element.addEventListener(
      Events.MOUSE_UP,
      this._endCallback as EventListener
    );
    element.addEventListener(
      Events.MOUSE_DRAG,
      this._dragCallback as EventListener
    );
    element.addEventListener(
      Events.MOUSE_CLICK,
      this._endCallback as EventListener
    );

    element.addEventListener(
      Events.TOUCH_END,
      this._endCallback as EventListener
    );
    element.addEventListener(
      Events.TOUCH_DRAG,
      this._dragCallback as EventListener
    );
    element.addEventListener(
      Events.TOUCH_TAP,
      this._endCallback as EventListener
    );
  };

  /**
   * Removes the listeners wired by `_activateModify` and clears the global
   * interaction state.
   */
  protected _deactivateModify = (element: HTMLDivElement): void => {
    state.isInteractingWithTool = false;

    element.removeEventListener(
      Events.MOUSE_UP,
      this._endCallback as EventListener
    );
    element.removeEventListener(
      Events.MOUSE_DRAG,
      this._dragCallback as EventListener
    );
    element.removeEventListener(
      Events.MOUSE_CLICK,
      this._endCallback as EventListener
    );

    element.removeEventListener(
      Events.TOUCH_END,
      this._endCallback as EventListener
    );
    element.removeEventListener(
      Events.TOUCH_DRAG,
      this._dragCallback as EventListener
    );
    element.removeEventListener(
      Events.TOUCH_TAP,
      this._endCallback as EventListener
    );
  };

  /**
   * @virtual Event handler for Cornerstone MOUSE_MOVE event.
   *
   *
   * @param evt - The normalized mouse event
   * @param filteredAnnotations - The annotations to check for hover interactions
   * @returns True if the annotation needs to be re-drawn by the annotationRenderingEngine.
   */
  public mouseMoveCallback = (
    evt: EventTypes.MouseMoveEventType,
    filteredAnnotations?: Annotations
  ): boolean => {
    if (!filteredAnnotations) {
      return false;
    }

    const { element, currentPoints } = evt.detail;
    const canvasCoords = currentPoints.canvas;
    let annotationsNeedToBeRedrawn = false;

    for (const annotation of filteredAnnotations) {
      if (!editableFinding(element, annotation)) {
        if (annotation.highlighted) {
          annotation.highlighted = false;
          annotationsNeedToBeRedrawn = true;
        }
        continue;
      }

      const { data } = annotation;
      const activateHandleIndex = data.handles
        ? data.handles.activeHandleIndex
        : undefined;

      // Perform tool specific imagePointNearToolOrHandle to determine if the mouse
      // is near the tool or its handles or its textBox.
      const near = this._imagePointNearToolOrHandle(
        element,
        annotation,
        canvasCoords,
        6 // Todo: This should come from the state
      );

      const nearToolAndNotMarkedActive = near && !annotation.highlighted;
      const notNearToolAndMarkedActive = !near && annotation.highlighted;
      if (nearToolAndNotMarkedActive || notNearToolAndMarkedActive) {
        annotation.highlighted = !annotation.highlighted;
        annotationsNeedToBeRedrawn = true;
      } else if (
        data.handles &&
        data.handles.activeHandleIndex !== activateHandleIndex
      ) {
        // Active handle index has changed, re-render.
        annotationsNeedToBeRedrawn = true;
      }
    }

    return annotationsNeedToBeRedrawn;
  };

  /**
   * It checks if the mouse click is near TextBoxHandle or AnnotationHandle itself, and
   * return either it. It prioritize TextBoxHandle over AnnotationHandle. If
   * the mouse click is not near any of the handles, it does not return anything.
   *
   * @param element - The element that the tool is attached to.
   * @param annotation - The annotation object associated with the annotation
   * @param canvasCoords - The coordinates of the mouse click on canvas
   * @param proximity - The distance from the mouse cursor to the point
   * that is considered "near".
   * @returns The handle that is closest to the cursor, or null if the cursor
   * is not near any of the handles.
   */
  getHandleNearImagePoint(
    element: HTMLDivElement,
    annotation: Annotation,
    canvasCoords: Types.Point2,
    proximity: number
  ): ToolHandle | undefined {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const { data } = annotation;
    const { isCanvasAnnotation } = data;
    const { points, textBox } = data.handles;

    if (textBox) {
      const { worldBoundingBox } = textBox;
      // The style can hide the text in one viewport and show it in another
      const visible = this.getStyle(
        'textBoxVisibility',
        {
          toolGroupId: this.toolGroupId,
          toolName: this.getToolName(),
          viewport,
          viewportId: viewport.id,
          annotationUID: annotation.annotationUID,
        },
        annotation
      );
      if (worldBoundingBox && visible) {
        const canvasBoundingBox = {
          topLeft: viewport.worldToCanvas(worldBoundingBox.topLeft),
          topRight: viewport.worldToCanvas(worldBoundingBox.topRight),
          bottomLeft: viewport.worldToCanvas(worldBoundingBox.bottomLeft),
          bottomRight: viewport.worldToCanvas(worldBoundingBox.bottomRight),
        };

        if (
          canvasCoords[0] >= canvasBoundingBox.topLeft[0] &&
          canvasCoords[0] <= canvasBoundingBox.bottomRight[0] &&
          canvasCoords[1] >= canvasBoundingBox.topLeft[1] &&
          canvasCoords[1] <= canvasBoundingBox.bottomRight[1]
        ) {
          data.handles.activeHandleIndex = null;
          return textBox as ToolHandle;
        }
      }
    }

    for (let i = 0; i < points?.length; i++) {
      const point = points[i];
      const annotationCanvasCoordinate = isCanvasAnnotation
        ? point.slice(0, 2)
        : viewport.worldToCanvas(point);

      const near =
        vec2.distance(
          canvasCoords,
          annotationCanvasCoordinate as Types.Point2
        ) < proximity;

      if (near === true) {
        data.handles.activeHandleIndex = i;
        return point;
      }
    }

    data.handles.activeHandleIndex = null;
  }

  /**
   * Renders a linked text box for an annotation using shared visibility, placement,
   * and worldBoundingBox logic. Call from renderAnnotation when the tool uses a
   * linked text box (e.g. Length, RectangleROI). The caller must supply textLines
   * and canvasCoordinates. Hidden or empty text retains its user-defined position.
   *
   * @param options.enabledElement - Cornerstone enabled element
   * @param options.svgDrawingHelper - SVG drawing helper
   * @param options.annotation - Annotation whose text box to render
   * @param options.styleSpecifier - Style specifier for getLinkedTextBoxStyle
   * @param options.textLines - Lines to display; without text neither the box nor its link line is drawn
   * @param options.canvasCoordinates - Canvas anchor points for the link line (and for placement when placementPoints omitted)
   * @param options.textBoxUID - Optional UID for the text box SVG group (default '1')
   * @param options.placementPoints - Optional; when provided, used for getTextBoxCoordsCanvas only (e.g. circle ROI uses corners for placement, center for link)
   * @returns true if the text box was drawn, false if visibility was off, there is no text or the annotation is being sculpted
   */
  protected renderLinkedTextBoxAnnotation(options: {
    enabledElement: Types.IEnabledElement;
    svgDrawingHelper: SVGDrawingHelper;
    annotation: Annotation;
    styleSpecifier: StyleSpecifier;
    textLines: string[] | undefined;
    canvasCoordinates: Types.Point2[];
    textBoxUID?: string;
    placementPoints?: Types.Point2[];
  }): boolean {
    const {
      enabledElement,
      svgDrawingHelper,
      annotation,
      styleSpecifier,
      textLines,
      canvasCoordinates,
      textBoxUID = '1',
      placementPoints,
    } = options;
    const { viewport } = enabledElement;
    const { element } = viewport;
    const { annotationUID, data } = annotation;

    const styleOptions = this.getLinkedTextBoxStyle(styleSpecifier, annotation);
    if (!styleOptions.visibility || isBeingSculpted(annotation)) return false;

    if (!textLines?.some((line) => line != null && line !== '')) {
      // Keep the position for a later text, but not the bounds of the last one
      if (data.handles.textBox) {
        data.handles.textBox.worldBoundingBox = undefined;
      }
      return false;
    }

    if (!data.handles.textBox) {
      data.handles.textBox = {
        hasMoved: false,
        worldPosition: <Types.Point3>[0, 0, 0],
        worldBoundingBox: {
          topLeft: <Types.Point3>[0, 0, 0],
          topRight: <Types.Point3>[0, 0, 0],
          bottomLeft: <Types.Point3>[0, 0, 0],
          bottomRight: <Types.Point3>[0, 0, 0],
        },
      };
    }

    const pointsForPlacement = placementPoints ?? canvasCoordinates;
    if (!data.handles.textBox.hasMoved) {
      const canvasTextBoxCoords = getTextBoxCoordsCanvas(
        pointsForPlacement,
        element,
        textLines
      );
      data.handles.textBox.worldPosition =
        viewport.canvasToWorld(canvasTextBoxCoords);
    }

    const textBoxPosition = viewport.worldToCanvas(
      data.handles.textBox.worldPosition
    );

    const boundingBox = drawLinkedTextBox(
      svgDrawingHelper,
      annotationUID,
      textBoxUID,
      textLines,
      textBoxPosition,
      canvasCoordinates,
      {},
      styleOptions
    );

    const { x: left, y: top, width, height } = boundingBox;
    data.handles.textBox.worldBoundingBox = {
      topLeft: viewport.canvasToWorld([left, top]),
      topRight: viewport.canvasToWorld([left + width, top]),
      bottomLeft: viewport.canvasToWorld([left, top + height]),
      bottomRight: viewport.canvasToWorld([left + width, top + height]),
    };

    return true;
  }

  /**
   * Returns true if the pixels of a target are in SUV: the loader applied a
   * factor to the image, or the scaling of the volume says so. The loader
   * ignores a factor of 0 or Infinity, as for a patient weight of 0, and leaves
   * the pixels in the units of the file.
   * @param viewport - The viewport
   * @param targetId - The annotation targetId
   * @param imageId - The annotation imageId, for a target that names no image
   * @returns
   */
  public static isSuvScaled(
    viewport: Types.IViewport,
    targetId: string,
    imageId?: string
  ): boolean {
    const volumeId = csUtils.getVolumeId(targetId);
    const volume = cache.getVolume(volumeId);

    // Planar viewports can also use cached volume targets. Prefer the
    // target volume's scaling whenever one exists, regardless of the viewport
    // class, so a secondary PT binding in a fused viewport reports SUV units.
    if (volume) {
      return isSuvScaledVolume(volume);
    }
    if (!targetId.startsWith('imageId:')) {
      return isSuvScaledImage(imageId);
    }
    const targetImageId = targetId.substring('imageId:'.length);
    // The cache can drop an image that is still on display.
    const image =
      cache.getImage(targetImageId) ??
      (viewport as PlanarViewport)?.getImageData?.();
    return isSuvScaledImage(targetImageId, image);
  }

  isSuvScaled = AnnotationTool.isSuvScaled;

  /**
   * Resolves the volume this tool measures on the given viewport, together
   * with the targetId its statistics are cached under.
   *
   * The target comes from the inherited {@link BaseTool.getTargetId}, so it
   * honours the `targetsFilter`/`targetPredicate` tool configuration (see
   * `measurementTargetFilters`): on a fusion viewport, configuring
   * `firstPixelData` with `forModality('PT')` measures the PT volume rather
   * than the viewport's default (first) one.  Without a configured filter the
   * viewport's default view reference is used.
   *
   * The annotation data is deliberately not passed to `getTargetId`. A tool
   * whose `cachedStats` is a flat `VolumeStats` (`pointsInVolume`,
   * `statistics`) rather than a map keyed by targetId holds no `volumeId:`
   * key that the target selection can reuse. The viewport alone decides the
   * target.
   *
   * @param viewport - the viewport to resolve the target on
   * @param annotation - when recalculating stored statistics, require the
   * same measurement, source and phase even if display scope is broader.
   */
  protected getTargetVolume(
    viewport: Types.IViewport,
    annotation?: Annotation
  ): { targetId: string; imageVolume: Types.IImageVolume } | null {
    if (!viewport || viewport.isDestroyed) return null;
    if (annotation && getAnnotation(annotation.annotationUID) !== annotation)
      return null;
    const targetId = this.getTargetId(viewport);
    const imageVolume = targetId
      ? cache.getVolume(csUtils.getVolumeId(targetId))
      : undefined;
    if (!imageVolume) return null;
    if (annotation) {
      const { volumeId, displaySetId, dimensionGroupNumber } =
        annotation.metadata;
      const reference = viewport.getViewReference({
        volumeId: imageVolume.volumeId,
      });
      if (
        displaySetId
          ? displaySetId !== reference.displaySetId
          : volumeId && volumeId !== imageVolume.volumeId
      )
        return null;
      if (
        dimensionGroupNumber != null &&
        dimensionGroupNumber !== reference.dimensionGroupNumber
      )
        return null;
    }
    return {
      targetId,
      imageVolume: csUtils.getViewportVolume(viewport, imageVolume),
    };
  }

  /**
   * Get the style that will be applied to all annotations such as length, cobb
   * angle, arrow annotate, etc. when rendered on a canvas or svg layer
   */
  protected getAnnotationStyle(context: {
    annotation: Annotation;
    styleSpecifier: StyleSpecifier;
  }): AnnotationRenderContext['annotationStyle'] {
    const { annotation, styleSpecifier } = context;
    const getStyle = (property) =>
      this.getStyle(property, styleSpecifier, annotation);
    const { annotationUID } = annotation;
    const visibility = true; // Visibility has already been resolved for this viewport.
    const locked = isAnnotationLocked(annotationUID);

    const lineWidth = getStyle('lineWidth') as string;
    const lineDash = getStyle('lineDash') as string;
    const angleArcLineDash = getStyle('angleArcLineDash') as string;
    const color = getStyle('color') as string;
    const markerSize = getStyle('markerSize') as string;
    const shadow = getStyle('shadow') as boolean;
    const textboxStyle = this.getLinkedTextBoxStyle(styleSpecifier, annotation);

    return {
      visibility,
      locked,
      color,
      lineWidth,
      lineDash,
      lineOpacity: 1,
      fillColor: color,
      fillOpacity: 0,
      shadow,
      textbox: textboxStyle,
      markerSize,
      angleArcLineDash,
    };
  }

  /**
   * Returns true if the `canvasCoords` are near a handle or selectable part of the tool
   *
   * @param element - The HTML element
   * @param annotation - The annotation to check
   * @param canvasCoords - The canvas coordinates to check
   * @param proximity - The proximity to consider
   *
   * @returns If the point is near.
   */
  private _imagePointNearToolOrHandle(
    element: HTMLDivElement,
    annotation: Annotation,
    canvasCoords: Types.Point2,
    proximity: number
  ): boolean {
    // Based on the tool instance type, check if the point is near the tool handles
    const handleNearImagePoint = this.getHandleNearImagePoint(
      element,
      annotation,
      canvasCoords,
      proximity
    );

    if (handleNearImagePoint) {
      return true;
    }

    // If the point is not near the handles, check if the point is near the tool
    const toolNewImagePoint = this.isPointNearTool(
      element,
      annotation,
      canvasCoords,
      proximity,
      'mouse'
    );

    if (toolNewImagePoint) {
      return true;
    }
  }

  /** Capture the initial state without adding a history entry. Push the
   * result only if commitMemo succeeds after the final change. A tool can
   * use createMemo and doneEditMemo to handle both steps. For deletion use
   * removeAnnotation(uid, { recordHistory: true }). */
  public static createAnnotationMemo(
    element: HTMLDivElement | null | undefined,
    annotation: Annotation,
    { newAnnotation = false }: { newAnnotation?: boolean } = {}
  ): Types.Memo | undefined {
    return AnnotationTool.prepareEdit(element, annotation, newAnnotation);
  }

  private static prepareEdit(
    element: HTMLDivElement | undefined,
    annotation: Annotation,
    newAnnotation: boolean,
    interrupt?: () => void
  ) {
    const entry = annotation && annotationEntry(annotation.annotationUID);
    if (!entry || entry.data() !== annotation || !guard(entry, true)) return;
    const viewport = element && getEnabledElement(element)?.viewport;
    if (viewport) {
      const result = check(viewport, 'edit', entry.target);
      if ('reason' in result) {
        rejectChange(result.reason, entry.target, viewport);
        return;
      }
    }
    return pendingAnnotationEdit(entry, viewport, newAnnotation, interrupt);
  }

  /**
   * Creates a memo on the given annotation. Returns whether the gesture may
   * go on, which needs no memo for tool state.
   */
  protected createMemo(
    element: HTMLDivElement,
    annotation: Annotation,
    options?: { newAnnotation?: boolean; interrupt?: () => void }
  ) {
    if (this.memo || this.drawsToolState) return true;
    const interrupt = () => {
      this.memo = null;
      if (options?.interrupt) options.interrupt();
      else this.interruptEdit(element);
    };
    this.memo = AnnotationTool.prepareEdit(
      element,
      annotation,
      !!options?.newAnnotation,
      interrupt
    );
    return !!this.memo;
  }

  protected interruptEdit(element: HTMLDivElement) {
    this.cancel(element);
  }

  protected startGroupRecording() {
    DefaultHistoryMemo.startGroupRecording();
  }

  /** Ends a group recording of history memo */
  protected endGroupRecording() {
    DefaultHistoryMemo.endGroupRecording();
  }

  protected static hydrateBase<T extends AnnotationTool>(
    ToolClass: new () => T,
    pane: ViewportSelector | string,
    points: Types.Point3[],
    options: HydrateOptions<T> = {}
  ) {
    const viewport =
      typeof pane === 'string' ? uniqueViewport(pane) : resolveViewport(pane);
    // Two rendering engines can each have a viewport with the same id.
    if (!viewport && typeof pane === 'string') {
      log.warn(
        `hydrate: no single enabled viewport has the id "${pane}". ` +
          'Pass the viewport, or { viewportId, renderingEngineId }.'
      );
    }
    if (!viewport || released(viewport) || !points.length) return;
    const camera = getViewportICamera(viewport);
    const normal = options.viewPlaneNormal ?? camera.viewPlaneNormal;
    const up = options.viewUp ?? camera.viewUp;
    const instance = options.toolInstance ?? new ToolClass();
    const referencedImageId =
      options.referencedImageId ??
      AnnotationTool.getImageIdOfPoint(viewport, points[0]);
    const reference = viewport.getViewReference({ points });
    const sourceIds =
      options.referencedImageId &&
      displaySetRegistry.findIds(referencedImageId);
    const own =
      !sourceIds?.length || sourceIds.includes(reference?.displaySetId);
    const displaySetId =
      options.displaySetId ?? (own ? reference?.displaySetId : sourceIds[0]);
    // The closest image can be on a different slice. Do not copy the slice
    // index or focal point of the image on screen into its measurement.
    const metadata = {
      toolName: instance.getToolName(),
      FrameOfReferenceUID:
        reference?.FrameOfReferenceUID ?? viewport.getFrameOfReferenceUID(),
      referencedImageId,
      displaySetId,
      dimensionGroupNumber:
        options.dimensionGroupNumber ??
        (options.referencedImageId
          ? csUtils.getImageDimensionGroup(
              displaySetRegistry.get(displaySetId)?.imageIds,
              referencedImageId
            )
          : undefined) ??
        (own ? reference?.dimensionGroupNumber : undefined),
      viewPlaneNormal: options.referencedImageId
        ? options.viewPlaneNormal
        : normal,
      viewUp: options.referencedImageId ? options.viewUp : up,
      ...(options.referencedImageId || !reference?.planeRestriction
        ? {}
        : { planeRestriction: reference.planeRestriction }),
    };
    const { collectionId, recordHistory, readOnly } = options;
    return {
      metadata,
      instance,
      viewport,
      placement: { viewport, collectionId, recordHistory, readOnly },
    };
  }

  /**
   * The image that an annotation hydrated at a world point references: on a
   * planar viewport the image whose plane is closest to the point while the
   * view is in the plane of its images (`getImageIdAtPoint`), however it
   * draws them, as on 5.x, and none in a plane across them. It is not the
   * image on display when the point is on another slice:
   * `getViewReference({ points })` keeps the image on display and takes only
   * its plane restriction from the points. Another viewport gives the image
   * of its view reference.
   */
  private static getImageIdOfPoint(
    viewport: Types.IViewport,
    point: Types.Point3
  ): string | undefined {
    if (viewport.type === Enums.ViewportType.PLANAR) {
      return getImageIdAtPoint(viewport, point);
    }

    return viewport.getViewReference({ points: [point] })?.referencedImageId;
  }
}

AnnotationTool.toolName = 'AnnotationTool';
export default AnnotationTool;
