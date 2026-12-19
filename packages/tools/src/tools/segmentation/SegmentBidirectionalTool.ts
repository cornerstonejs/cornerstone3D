import { getToolCandidates } from '../../stateManagement/annotation/toolAnnotations';
import type { MeasurementValues } from '../../types/MeasurementResultTypes';
import { check } from '../../display/evaluation';
import { rejectChange } from '../../stateManagement/records';
import type { ViewportSelector } from '../../display/types';
import type { CachedStats, HydrateOptions } from '../../types/AnnotationTypes';
import { triggerAnnotationModified } from '../../stateManagement/annotation/helpers/state';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import { segmentColor as getSegmentColor } from '../../display/colors';
import {
  getEnabledElement,
  utilities as csUtils,
  utilities,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import {
  addAnnotation,
  getAllAnnotations,
} from '../../stateManagement/annotation/annotationState';
import { isAnnotationLocked } from '../../stateManagement/annotation/annotationLocking';
import {
  drawLine as drawLineSvg,
  drawHandles as drawHandlesSvg,
} from '../../drawingSvg';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import { hideElementCursor } from '../../cursors/elementCursor';
import type {
  EventTypes,
  PublicToolProps,
  SVGDrawingHelper,
  Annotation,
} from '../../types';
import type {
  BidirectionalAnnotation,
  SegmentBidirectionalAnnotation,
} from '../../types/ToolSpecificAnnotationTypes';

import getViewportICamera from '../../utilities/getViewportICamera';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import BidirectionalTool from '../annotation/BidirectionalTool';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.segmentation.SegmentBidirectionalTool'
);

class SegmentBidirectionalTool extends BidirectionalTool {
  static toolName = 'SegmentBidirectional';

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    return BidirectionalTool.readMeasurement(stats);
  }

  editData: {
    annotation: Annotation;
    viewportsToRender: Types.IViewport[];
    handleIndex?: number;
    movingTextBox: boolean;
    newAnnotation?: boolean;
    hasMoved?: boolean;
  } | null;
  isDrawing: boolean;
  isHandleOutsideImage: boolean;
  preventHandleOutsideImage: boolean;

  constructor(toolProps: PublicToolProps = {}) {
    super(toolProps);
  }

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a Bidirectional Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @returns The annotation object.
   *
   */
  addNewAnnotation(
    evt: EventTypes.InteractionEventType
  ): BidirectionalAnnotation {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const worldPos = currentPoints.world;
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    this.isDrawing = true;

    // Native ("next") viewports expose no getCamera; read orientation via the bridge.
    const camera = getViewportICamera(viewport);
    const { viewPlaneNormal, viewUp } = camera;

    const referencedImageId = this.getReferencedImageId(
      viewport,
      worldPos,
      viewPlaneNormal,
      viewUp
    );

    const FrameOfReferenceUID = viewport.getFrameOfReferenceUID();

    const annotation: BidirectionalAnnotation = {
      highlighted: true,
      invalidated: true,
      metadata: {
        toolName: this.getToolName(),
        viewPlaneNormal: <Types.Point3>[...viewPlaneNormal],
        viewUp: <Types.Point3>[...viewUp],
        FrameOfReferenceUID,
        referencedImageId,
        ...viewport.getViewReference({ points: [worldPos] }),
      },
      data: {
        handles: {
          points: [
            // long
            <Types.Point3>[...worldPos],
            <Types.Point3>[...worldPos],
            // short
            <Types.Point3>[...worldPos],
            <Types.Point3>[...worldPos],
          ],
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
    };

    addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      handleIndex: 1,
      movingTextBox: false,
      newAnnotation: true,
      hasMoved: false,
    };
    this._activateDraw(element);
    this.beginAnnotation(element, annotation);

    hideElementCursor(element);

    evt.preventDefault();

    triggerAnnotationRender(viewportsToRender);

    return annotation;
  }

  static hydrate = (
    pane: ViewportSelector | string,
    axis: [[Types.Point3, Types.Point3], [Types.Point3, Types.Point3]],
    options?: HydrateOptions<SegmentBidirectionalTool> & {
      segmentIndex?: number;
      segmentationId?: string;
    }
  ): SegmentBidirectionalAnnotation | undefined => {
    const points = axis.flat();
    const base = this.hydrateBase(
      SegmentBidirectionalTool,
      pane,
      points,
      options
    );
    if (!base) return;
    const { metadata, instance, viewport, placement } = base;
    const { FrameOfReferenceUID } = metadata;
    const { segmentationId, segmentIndex } = options ?? {};
    if (segmentationId && segmentIndex) {
      const target = { segmentationId, segmentIndex };
      const status = check(viewport, 'edit', target);
      if ('reason' in status) {
        rejectChange(status.reason, target, viewport);
        return;
      }
    }

    const annotation = {
      annotationUID: options?.annotationUID || utilities.uuidv4(),
      data: {
        handles: {
          points,
          activeHandleIndex: null,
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
        },
        cachedStats: {},
      },
      highlighted: false,
      autoGenerated: false,
      invalidated: false,
      isLocked: false,
      isVisible: true,
      metadata: { ...metadata, segmentIndex, segmentationId },
    };
    // Recalculating a measurement must leave other display sets and phases alone.
    const previous =
      segmentationId &&
      segmentIndex &&
      (getAllAnnotations().find(
        (item) =>
          item.metadata.toolName === instance.getToolName() &&
          item.metadata.segmentationId === segmentationId &&
          item.metadata.segmentIndex === segmentIndex &&
          item.metadata.FrameOfReferenceUID === FrameOfReferenceUID &&
          item.metadata.displaySetId === metadata.displaySetId &&
          item.metadata.dimensionGroupNumber ===
            metadata.dimensionGroupNumber &&
          (!options.annotationUID ||
            item.annotationUID === options.annotationUID)
      ) as SegmentBidirectionalAnnotation);
    if (previous) {
      const target = { annotationUID: previous.annotationUID };
      const status = check(viewport, 'edit', target);
      if ('reason' in status) {
        rejectChange(status.reason, target, viewport);
        return;
      }
      previous.data.handles.points = points;
      previous.data.cachedStats = {};
      previous.invalidated = true;
      Object.assign(previous.metadata, annotation.metadata);
      triggerAnnotationModified(previous, viewport.element);
      triggerAnnotationRender(viewport.element);
      return previous;
    }
    if (!addAnnotation(annotation, placement)) return;
    triggerAnnotationRender(viewport.element);

    return annotation as SegmentBidirectionalAnnotation;
  };

  /**
   * it is used to draw the bidirectional annotation in each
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
    let renderStatus = true;
    const { viewport } = enabledElement;
    const { element } = viewport;
    const viewportId = viewport.id;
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

    const targetId = this.getTargetId(viewport);

    const renderingEngine = viewport.getRenderingEngine();

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < annotations.length; i++) {
      const annotation = annotations[i] as SegmentBidirectionalAnnotation;
      const { annotationUID, data } = annotation;
      const { points, activeHandleIndex } = data.handles;
      const canvasCoordinates = points.map((p) => viewport.worldToCanvas(p));

      styleSpecifier.annotationUID = annotationUID;

      const { segmentIndex, segmentationId } = annotation.metadata;

      const { lineWidth, lineDash, shadow } = this.getAnnotationStyle({
        annotation,
        styleSpecifier,
      });
      const colorArray = getSegmentColor(
        viewport,
        segmentationId,
        segmentIndex
      );

      const color = `rgb(${colorArray.slice(0, 3).join(',')})`;

      // If cachedStats does not exist, or the unit is missing (as part of import/hydration etc.),
      // force to recalculate the stats from the points
      if (
        !data.cachedStats[targetId] ||
        data.cachedStats[targetId].unit == null
      ) {
        data.cachedStats[targetId] = {
          length: null,
          width: null,
          unit: null,
        };

        this._calculateCachedStats(annotation, renderingEngine, enabledElement);
      } else if (annotation.invalidated) {
        this._throttledCalculateCachedStats(
          annotation,
          renderingEngine,
          enabledElement
        );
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
        // Not locked or creating and hovering over handle, so render handle.
        activeHandleCanvasCoords = [canvasCoordinates[activeHandleIndex]];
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

      const dataId1 = `${annotationUID}-line-1`;
      const dataId2 = `${annotationUID}-line-2`;

      const lineUID = '0';
      drawLineSvg(
        svgDrawingHelper,
        annotationUID,
        lineUID,
        canvasCoordinates[0],
        canvasCoordinates[1],
        {
          color,
          lineWidth,
          lineDash,
          shadow,
        },
        dataId1
      );

      const secondLineUID = '1';
      drawLineSvg(
        svgDrawingHelper,
        annotationUID,
        secondLineUID,
        canvasCoordinates[2],
        canvasCoordinates[3],
        {
          color,
          lineWidth,
          lineDash,
          shadow,
        },
        dataId2
      );

      renderStatus = true;

      const textLines = this.configuration.getTextLines(data, targetId);
      if (!textLines || textLines.length === 0) {
        continue;
      }
      if (
        !this.renderLinkedTextBoxAnnotation({
          enabledElement,
          svgDrawingHelper,
          annotation,
          styleSpecifier,
          textLines,
          canvasCoordinates,
        })
      ) {
        continue;
      }
    }

    return renderStatus;
  };
}

export default SegmentBidirectionalTool;
