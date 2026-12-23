import { check } from '../../display/evaluation';
import { rejectChange } from '../../stateManagement/records';
import { getEnabledElement, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { distanceToPoint } from '../../utilities/math/point';
import type {
  Annotation,
  EventTypes,
  PublicToolProps,
  ToolProps,
  AnnotationRenderContext,
  Annotations,
} from '../../types';

import type { ContourSegmentationAnnotation } from '../../types/ContourSegmentationAnnotation';
import type {
  SplineContourSegmentationAnnotation,
  ContourAnnotation,
} from '../../types/ToolSpecificAnnotationTypes';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import { SegmentationRepresentations } from '../../enums';
import ContourBaseTool from './ContourBaseTool';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/triggerSegmentationEvents';
import InterpolationManager from '../../utilities/segmentation/InterpolationManager/InterpolationManager';

import { triggerAnnotationRender } from '../../utilities/triggerAnnotationRender';
import { getSegmentationRepresentation } from '../../stateManagement/segmentation/getSegmentationRepresentation';
import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import { getViewportsWithSegmentation } from '../../stateManagement/segmentation/getViewportIdsWithSegmentation';
import { getActiveSegmentIndex } from '../../stateManagement/segmentation/getActiveSegmentIndex';
import { getSVGStyleForSegment } from '../../utilities/segmentation/getSVGStyleForSegment';
import { drawsAsOutline } from '../../display/projectedContours';
import { enclosesRegion } from '../../stateManagement/segmentation/contourRegions';

/**
 * A base contour segmentation class responsible for rendering, registering
 * and unregister contour segmentation annotations.
 */
abstract class ContourSegmentationBaseTool extends ContourBaseTool {
  /**
   * Where and when a touch gesture was committed on TOUCH_END, used to
   * recognize and drop the trailing TOUCH_TAP echo. See
   * {@link ContourSegmentationBaseTool.isTouchTapEchoOfLiftCommit}.
   */
  private _touchLiftCommit?: { canvasPoint: Types.Point2; time: number };

  constructor(toolProps: PublicToolProps, defaultToolProps: ToolProps) {
    super(toolProps, defaultToolProps);
    if (this.configuration.interpolation?.enabled) {
      InterpolationManager.addTool(this.getToolName());
    }
  }

  /**
   * Records that a point was committed by the TOUCH_END path.
   *
   * A drag travels beyond the tap distance and so never emits its own
   * TOUCH_TAP, but if it *ends* within the tap distance of an active tap
   * chain's anchor the listener still folds it into that chain's aggregated
   * TOUCH_TAP. Point-placing contour tools therefore commit such a gesture on
   * TOUCH_END and record it here, so the tap that arrives a tolerance later
   * can be identified as an echo instead of committing the point a second
   * time (or force-closing the contour).
   */
  protected recordTouchLiftCommit(canvasPoint: Types.Point2): void {
    this._touchLiftCommit = { canvasPoint, time: Date.now() };
  }

  /**
   * Whether `canvasPoint` is the aggregated TOUCH_TAP echo of a gesture this
   * tool already committed via {@link recordTouchLiftCommit}, in which case
   * the caller should ignore the tap.
   *
   * The recorded commit is consumed (or discarded once it ages out) so a
   * stale entry cannot suppress a legitimate tap on a later contour.
   */
  protected isTouchTapEchoOfLiftCommit(canvasPoint: Types.Point2): boolean {
    if (!this._touchLiftCommit) {
      return false;
    }

    const { canvasPoint: committedPoint, time } = this._touchLiftCommit;
    // TOUCH_TAP is emitted one tap tolerance after the chain's last touchend,
    // so a lift-commit that ended the chain surfaces about one tolerance
    // later; double it to absorb timer jitter.
    const withinTime =
      Date.now() - time <=
      2 * ContourSegmentationBaseTool.TOUCH_TAP_TOLERANCE_MS;

    if (!withinTime) {
      this._touchLiftCommit = undefined;
      return false;
    }

    const withinDistance =
      distanceToPoint(canvasPoint, committedPoint) <=
      ContourSegmentationBaseTool.TOUCH_TAP_MAX_CANVAS_DISTANCE;

    if (!withinDistance) {
      return false;
    }

    this._touchLiftCommit = undefined;
    return true;
  }

  protected onSetToolConfiguration() {
    if (this.configuration.interpolation?.enabled) {
      InterpolationManager.addTool(this.getToolName());
    } else {
      InterpolationManager.removeTool(this.getToolName());
    }
  }

  /**
   * Allow children classes inherit from this one and disable contour segmentation
   * behavior and children classes shall work like a normal contour instance which
   * is useful for "hybrid" classes such as splineROI/splineSeg, livewire/livewireSeg,
   * freehandROI/freehandSeg. When this method returns false:
   *   - contour segmentation data is not added to new annotations
   *   - annotations are not registered/unregistered as segmentations
   *   - annotation style shall not contain any segmentation style
   * @returns True if it is a contour segmentation class or false otherwise
   */
  protected isContourSegmentationTool(): boolean {
    return true;
  }

  /**
   * Whether the annotation is a contour of a segmentation that this tool
   * draws. Such a contour takes its look from the display styles of its
   * segmentation only, as a labelmap does. The configuration of the tool
   * keeps the shape of the outline and what the tool draws while it edits.
   */
  protected isSegmentationContour(annotation: Annotation): boolean {
    return (
      this.isContourSegmentationTool() &&
      !!(annotation as ContourSegmentationAnnotation).data?.segmentation
    );
  }

  /**
   * A contour of a segmentation shows no statistics. Each render of a changed
   * one announces the change, so it must not stay marked as changed.
   */
  protected awaitsStatistics(annotation: Annotation): boolean {
    return (
      !this.isSegmentationContour(annotation) &&
      super.awaitsStatistics(annotation)
    );
  }

  public canStartAnnotation(element: HTMLDivElement): boolean {
    if (!this.isContourSegmentationTool())
      return super.canStartAnnotation(element);
    const viewport = getEnabledElement(element)?.viewport;
    if (!viewport) return false;
    const segmentationId = getActiveSegmentation(viewport)?.segmentationId;
    const segmentIndex =
      segmentationId && getActiveSegmentIndex(segmentationId);
    if (!segmentIndex) return rejectChange('noTarget', undefined, viewport);
    const target = { segmentationId, segmentIndex };
    const action =
      (this.constructor as typeof ContourSegmentationBaseTool)
        .annotationKind === 'toolState'
        ? 'paint'
        : 'addContour';
    const result = check(viewport, action, target);
    return 'reason' in result
      ? rejectChange(result.reason, target, viewport)
      : true;
  }

  /**
   * Creates a contour segmentation annotation
   */
  protected createAnnotation(
    evt: EventTypes.InteractionEventType
  ): ContourAnnotation {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const enabledElement = getEnabledElement(element);

    if (!enabledElement) {
      return;
    }
    const { viewport } = enabledElement;

    const contourAnnotation = super.createAnnotation(evt);

    if (!this.isContourSegmentationTool()) {
      return contourAnnotation;
    }

    const activeSeg = getActiveSegmentation(viewport);

    if (!activeSeg) {
      throw new Error(
        'No active segmentation detected, create one before using scissors tool'
      );
    }

    if (!activeSeg.representationData.Contour) {
      throw new Error(`A contour segmentation must be active`);
    }

    const { segmentationId } = activeSeg;
    const segmentIndex = getActiveSegmentIndex(segmentationId);

    return <ContourSegmentationAnnotation>utilities.deepMerge(
      contourAnnotation,
      {
        data: {
          segmentation: {
            segmentationId,
            segmentIndex,
          },
        },
      }
    );
  }

  /**
   * Get the annotation style that may or may not be merged with segmentation
   * style so that it can be used by ROI and contour segmentation annotations
   * when rendered on a canvas or svg layer.
   *
   * Segmentation style shall be a combination of four different configurations
   * from different levels (global, toolGroup, segmentation and segment) and it
   * shall not be used when isContourSegmentationTool() is overwritten and changed
   * by a child class to return `false` when that class should work only as an ROI.
   */
  protected getAnnotationStyle(context: {
    annotation: Annotation;
    styleSpecifier: StyleSpecifier;
  }) {
    const annotationStyle = super.getAnnotationStyle(context);

    if (!this.isContourSegmentationTool()) {
      return annotationStyle;
    }

    const contourSegmentationStyle = this._getContourSegmentationStyle(context);

    return utilities.deepMerge(annotationStyle, contourSegmentationStyle);
  }

  protected renderAnnotationInstance(
    renderContext: AnnotationRenderContext
  ): boolean {
    const { annotation } = renderContext;
    const { invalidated } = annotation;
    // Render the annotation before triggering events
    const renderResult = super.renderAnnotationInstance(renderContext);
    if (invalidated && this.isContourSegmentationTool()) {
      const { segmentationId } = (<SplineContourSegmentationAnnotation>(
        annotation
      )).data.segmentation;
      triggerSegmentationDataModified(segmentationId);

      // Every viewport that shows the segmentation draws the changed contour,
      // whether or not it belongs to a tool group.
      triggerAnnotationRender(getViewportsWithSegmentation(segmentationId));
    }

    return renderResult;
  }

  /**
   * @override We override this method so that the tool does not
   * render annotations that are not part of any segmentation representation
   * for the given viewport (element).
   */
  public filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: Annotations
  ): Annotations | undefined {
    if (!annotations || !annotations.length) {
      return;
    }

    const baseFilteredAnnotations =
      super.filterInteractableAnnotationsForElement(element, annotations);

    if (!baseFilteredAnnotations || !baseFilteredAnnotations.length) {
      return;
    }

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;
    const representedSegmentations = new Map<string, boolean>();

    return baseFilteredAnnotations.filter((annotation) => {
      const segmentationId = (annotation as ContourSegmentationAnnotation)?.data
        ?.segmentation?.segmentationId;

      // If there is no segmentationId, then we don't now how to filter it
      // here so we return true to keep it.
      if (!segmentationId) {
        return true;
      }

      if (!representedSegmentations.has(segmentationId)) {
        representedSegmentations.set(
          segmentationId,
          !!getSegmentationRepresentation(viewport, {
            segmentationId,
            type: SegmentationRepresentations.Contour,
          })
        );
      }

      return representedSegmentations.get(segmentationId);
    });
  }

  /** Whether this tool is drawing the contour now. It is open until the end. */
  private _isBeingDrawn(annotation: Annotation): boolean {
    const { isDrawing, commonData, editData } = this as unknown as {
      isDrawing?: boolean;
      commonData?: { annotation?: Annotation };
      editData?: { annotation?: Annotation };
    };

    return (
      !!isDrawing &&
      (commonData?.annotation === annotation ||
        editData?.annotation === annotation)
    );
  }

  /**
   * Return the annotation style based on global, AllSegments and perSegment
   * configurations. The style is used to render the contour segmentation
   */
  private _getContourSegmentationStyle(context: {
    annotation: Annotation;
    styleSpecifier: StyleSpecifier;
  }): Record<string, unknown> {
    const annotation = context.annotation as ContourSegmentationAnnotation;
    const { segmentationId, segmentIndex } = annotation.data.segmentation;
    const { viewportId, viewport } = context.styleSpecifier;
    const { autoGenerated } = annotation;
    const {
      color,
      fillColor,
      lineWidth,
      fillOpacity,
      lineDash,
      renderOnePointAsCrosshairs,
      visibility,
    } = getSVGStyleForSegment({
      segmentationId,
      segmentIndex,
      viewportId,
      viewport,
      autoGenerated,
    });

    // A line has no inside to fill: an open contour, a marker, or the lines of
    // a cut that do not form regions. Its mask is empty too.
    const isRegion =
      !drawsAsOutline(annotation) &&
      (annotation.data.contour?.closed !== false ||
        this._isBeingDrawn(annotation) ||
        enclosesRegion(annotation, viewport));

    return {
      color,
      fillColor,
      lineWidth,
      fillOpacity: isRegion ? fillOpacity : 0,
      lineDash,
      renderOnePointAsCrosshairs,
      textbox: {
        color,
      },
      visibility,
    };
  }
}

export { ContourSegmentationBaseTool as default, ContourSegmentationBaseTool };
