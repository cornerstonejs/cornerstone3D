import { findContourBoundary } from '../../utilities/contours/region';
import type { CachedStats } from '../../types/AnnotationTypes';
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
import { getEnabledElement, utilities as csUtils } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';

import { getCalibratedLengthUnitsAndScale } from '../../utilities/getCalibratedUnits';
import * as math from '../../utilities/math';
import { polyline } from '../../utilities/math';
import throttle from '../../utilities/throttle';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import registerDrawLoop from './planarFreehandROITool/drawLoop';
import registerEditLoopCommon from './planarFreehandROITool/editLoopCommon';
import registerClosedContourEditLoop from './planarFreehandROITool/closedContourEditLoop';
import registerOpenContourEditLoop from './planarFreehandROITool/openContourEditLoop';
import registerOpenContourEndEditLoop from './planarFreehandROITool/openContourEndEditLoop';
import registerRenderMethods from './planarFreehandROITool/renderMethods';
import type {
  EventTypes,
  ToolHandle,
  Annotations,
  AnnotationStyle,
  PublicToolProps,
  ToolProps,
  SVGDrawingHelper,
  Annotation,
  AnnotationRenderContext,
  Statistics,
} from '../../types';
import { triggerAnnotationModified } from '../../stateManagement/annotation/helpers/state';
import { startStatsPass } from '../../stateManagement/annotation/resultFreshness';
import type {
  ContourAnnotation,
  PlanarFreehandROIAnnotation,
} from '../../types/ToolSpecificAnnotationTypes';
import type { PlanarFreehandROICommonData } from '../../utilities/math/polyline/planarFreehandROIInternalTypes';

import { isViewportPreScaled } from '../../utilities/viewport/isViewportPreScaled';
import { BasicStatsCalculator } from '../../utilities/math/basic';
import ContourSegmentationBaseTool from '../base/ContourSegmentationBaseTool';
import { KeyboardBindings, ChangeTypes, MeasurementType } from '../../enums';
import { getMeasuredUnit, trackSlices } from '../../internal/measuredUnit';
import sampleAreaAnnotationVoxels from '../../utilities/sampleAreaAnnotationVoxels';

const { createPolylineShape } = csUtils.voxelSlab;

const { pointCanProjectOnLine } = polyline;

/**
 * PlanarFreehandROITool lets you draw annotations that define an arbitrarily drawn region.
 * You can use the PlanarFreehandROITool in all perpendicular views (axial, sagittal, coronal),
 * support for oblique views is possible, but not yet supported, due to the implementation of
 * `getSubPixelSpacingAndXYDirections`.
 *
 * The resulting annotation's data and metadata (the
 * state of the viewport while drawing was happening) will get added to the
 * ToolState manager and can be accessed from the ToolState by calling getAnnotations
 * or similar methods.
 *
 * PlanarFreehandROITool annotation can be smoothed on drawing completion. This is a configured based approach.
 * The smoothing process uses b-spline algorithm and consider 4 configurations properties:
 * - smoothing.smoothOnAdd: to tell whether it should be smoothed or not (for editing it is considered the property smoothOnEdit) (default: false)
 * - smoothing.smoothOnEdit: to tell whether it should be smoothed or not when editing (default: false)
 * - smoothing.knotsRatioPercentageOnAdd: percentage of points from Segment that are likely to be considered knots during smoothing (for editing it is considered the property knotsRatioPercentageOnEdit) ( default: 40)
 * - smoothing.knotsRatioPercentageOnEdit: same as knotsRatioPercentageOnAdd but applicable only when editing the tool (default: 40)
 *
 * So, with that said the smoothing might occur when:
 * - drawing is done (i.e mouse is released) and smoothing.smoothOnAdd is true. smoothing algorithm uses knotsRatioPercentageOnAdd
 * - edit drawing is done (i.e mouse is released) and smoothing.smoothOnEdit is true. smoothing algorithm uses knotsRatioPercentageOnEdit and its only applied to changed segment
 * smoothing does not occur when:
 * - smoothing.smoothOnAdd is false and drawing is completed
 * - smoothing.smoothOnEdit is false and edit is completed
 * - drawing still happening (editing or not)
 *
 * The result of smoothing will be removal of some of the outliers
 * Changing tool configuration (see below) you can fine-tune the smoothing process by changing knotsRatioPercentageOnAdd and knotsRatioPercentageOnEdit value, which smaller values produces a more agressive smoothing.
 * A smaller value of knotsRatioPercentageOnAdd/knotsRatioPercentageOnEdit produces a more aggressive smoothing.
 *
 * ```js
 * cornerstoneTools.addTool(PlanarFreehandROITool)
 *
 * const toolGroup = ToolGroupManager.createToolGroup('toolGroupId')
 *
 * toolGroup.addTool(PlanarFreehandROITool.toolName)
 *
 * toolGroup.addViewport('viewportId', 'renderingEngineId')
 *
 * toolGroup.setToolActive(PlanarFreehandROITool.toolName, {
 *   bindings: [
 *    {
 *       mouseButton: MouseBindings.Primary, // Left Click
 *     },
 *   ],
 * })
 *
 * // set smoothing aggressiveness while adding new annotation (ps: this does not change if smoothing is ON or OFF)
 * toolGroup.setToolConfiguration(PlanarFreehandROITool.toolName, {
 *   smoothing: { knotsRatioPercentageOnAdd: 30 },
 * });
 *
 * // set smoothing to be ON while editing only
 * toolGroup.setToolConfiguration(PlanarFreehandROITool.toolName, {
 *   smoothing: { smoothOnAdd: false, smoothOnEdit: true  },
 * });
 * ```
 *
 *
 * Read more in the Docs section of the website.
 */

class PlanarFreehandROITool extends ContourSegmentationBaseTool {
  static toolName = 'PlanarFreehandROI';

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    const area = areaValues(stats);
    const length = finite(stats.length);
    const unit = text(stats.unit);
    let values: ToolMeasurements['PlanarFreehandROI'];
    if (area) {
      values = present({
        ...area,
        perimeter: finite(stats.perimeter),
        unit,
        ...intensityValues(stats),
      });
    } else if (length !== undefined && unit !== undefined) {
      values = { length, unit };
    }
    return values;
  }

  _throttledCalculateCachedStats: Function;
  private commonData?: PlanarFreehandROICommonData;
  isDrawing = false;
  isEditingClosed = false;
  isEditingOpen = false;

  protected activateDraw: (
    evt: EventTypes.InteractionEventType,
    annotation: PlanarFreehandROIAnnotation,
    viewportsToRender: Types.IViewport[]
  ) => void;
  private activateClosedContourEdit: (
    evt: EventTypes.InteractionEventType,
    annotation: PlanarFreehandROIAnnotation,
    viewportsToRender: Types.IViewport[]
  ) => void;
  private activateOpenContourEdit: (
    evt: EventTypes.InteractionEventType,
    annotation: PlanarFreehandROIAnnotation,
    viewportsToRender: Types.IViewport[]
  ) => void;
  private activateOpenContourEndEdit: (
    evt: EventTypes.InteractionEventType,
    annotation: PlanarFreehandROIAnnotation,
    viewportsToRender: Types.IViewport[],
    handle: ToolHandle | null
  ) => void;
  private deactivateDraw: (element: HTMLDivElement) => void;
  private deactivateClosedContourEdit: (element: HTMLDivElement) => void;
  private deactivateOpenContourEdit: (element: HTMLDivElement) => void;
  private cancelDrawing: (element: HTMLDivElement) => void;
  private cancelClosedContourEdit: (element: HTMLDivElement) => void;
  private cancelOpenContourEdit: (element: HTMLDivElement) => void;

  private renderContour: (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper,
    annotation: PlanarFreehandROIAnnotation
  ) => boolean;
  private renderContourBeingDrawn: (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper,
    annotation: PlanarFreehandROIAnnotation
  ) => void;
  private renderClosedContourBeingEdited: (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper,
    annotation: PlanarFreehandROIAnnotation
  ) => void;
  private renderOpenContourBeingEdited: (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper,
    annotation: PlanarFreehandROIAnnotation
  ) => void;

  private renderPointContourWithMarker: (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper,
    annotation: PlanarFreehandROIAnnotation
  ) => boolean;

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        // Whether to store point data in the annotation
        storePointData: false,
        shadow: true,
        preventHandleOutsideImage: false,
        /**
         * Specify which modifier key is used to add a hole to a contour. The
         * modifier must be pressed when the first point of a new contour is added.
         */
        contourHoleAdditionModifierKey: KeyboardBindings.Shift,
        alwaysRenderOpenContourHandles: {
          // When true, always render end points when you have an open contour, rather
          // than just rendering a line.
          enabled: false,
          // When enabled, use this radius to draw the endpoints whilst not hovering.
          radius: 2,
        },
        allowOpenContours: true,
        // Proximity in canvas coordinates used to join contours.
        closeContourProximity: 10,
        // The proximity at which we fallback to the simplest grabbing logic for
        // determining what index of the contour to start editing.
        checkCanvasEditFallbackProximity: 6,
        // For closed contours, make them clockwise
        // This can be useful if contours are compared between slices, eg for
        // interpolation, and does not cause problems otherwise so defaulting to true.
        makeClockWise: true,
        // The relative distance that points should be dropped along the polyline
        // in units of the image pixel spacing. A value of 1 means that nodes must
        // be placed no closed than the image spacing apart. A value of 4 means that 4
        // nodes should be placed within the space of one image pixel size. A higher
        // value gives more finesse to the tool/smoother lines, but the value cannot
        // be infinite as the lines become very computationally expensive to draw.
        subPixelResolution: 4,
        /**
         * Smoothing is used to remove jagged irregularities in the polyline,
         * as opposed to interpolation, which is used to create new polylines
         * between existing polylines.
         */
        smoothing: {
          smoothOnAdd: false,
          smoothOnEdit: false, // used for edit only
          knotsRatioPercentageOnAdd: 40,
          knotsRatioPercentageOnEdit: 40,
        },
        /**
         * Interpolation is the creation of new segmentations in between the
         * existing segmentations/indices.  Note that this does not apply to
         * ROI values, since those annotations are individual annotations, not
         * connected in any way to each other, whereas segmentations are intended
         * to be connected 2d + 1 dimension (time or space or other) volumes.
         */
        interpolation: {
          enabled: false,
          // Callback to update the annotation or perform other action when the
          // interpolation is complete.
          onInterpolationComplete: null,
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
        displayOnePointAsCrosshairs: false,
        calculateStats: true,
        getTextLines: defaultGetTextLines,
        statsCalculator: BasicStatsCalculator,
      },
    }
  ) {
    super(toolProps, defaultToolProps);

    // Register event loops and rendering logic, which are stored in different
    // Files due to their complexity/size.
    registerDrawLoop(this);
    registerEditLoopCommon(this);
    registerClosedContourEditLoop(this);
    registerOpenContourEditLoop(this);
    registerOpenContourEndEditLoop(this);
    registerRenderMethods(this);

    this._throttledCalculateCachedStats = throttle(
      this._calculateCachedStats,
      100,
      { trailing: true }
    );
  }

  /**
   * Based on the current position of the mouse and the current image, creates
   * a `PlanarFreehandROIAnnotation` and stores it in the annotationManager.
   *
   * @param evt - `EventTypes.NormalizedMouseEventType`
   * @returns The `PlanarFreehandROIAnnotation` object.
   */
  addNewAnnotation = (
    evt: EventTypes.InteractionEventType
  ): PlanarFreehandROIAnnotation => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const annotation = this.createAnnotation(
      evt
    ) as PlanarFreehandROIAnnotation;

    this.addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.activateDraw(evt, annotation, viewportsToRender);
    if (!this.isDrawing) {
      this.discardAnnotation(annotation);
      return null;
    }

    evt.preventDefault();

    triggerAnnotationRender(viewportsToRender);

    return annotation;
  };

  /**
   * Begins an edit of an open contour, when the mouse has selected a handle
   * (end) of the open contour.
   *
   * @param evt - `EventTypes.MouseDownEventType`
   * @param annotation - `PlanarFreehandROIAnnotation` annotation.
   * @param handle - The handle index, 0 for the start and 1 for the end.
   * @param interactionType - interaction type (mouse, touch)
   */
  handleSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: PlanarFreehandROIAnnotation,
    handle: ToolHandle
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.activateOpenContourEndEdit(evt, annotation, viewportsToRender, handle);
  };

  /**
   * Edits the open or closed contour when the line is grabbed and dragged.
   */
  toolSelectedCallback = (
    evt: EventTypes.InteractionEventType,
    annotation: PlanarFreehandROIAnnotation
  ): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    if (annotation.data.contour.closed) {
      this.activateClosedContourEdit(evt, annotation, viewportsToRender);
    } else {
      this.activateOpenContourEdit(evt, annotation, viewportsToRender);
    }

    evt.preventDefault();
  };

  /**
   * Returns if the canvas point is near the line of the given annotation in the
   * provided element or not. A proximity is passed to the function to determine the
   * proximity of the point to the annotation in number of pixels.
   *
   * @param element - HTML Element
   * @param annotation - The `PlanarFreehandROIAnnotation`.
   * @param canvasCoords - Canvas coordinates
   * @param proximity - Proximity to tool to consider
   * @returns Boolean, whether the canvas point is near tool
   */
  isPointNearTool = (
    element: HTMLDivElement,
    annotation: PlanarFreehandROIAnnotation,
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

    const { polyline: points } = annotation.data.contour;

    // NOTE: It is implemented this way so that we do not double calculate
    // points when number crunching adjacent line segments.
    let previousPoint = viewport.worldToCanvas(points[0]);

    for (let i = 1; i < points.length; i++) {
      const p1 = previousPoint;
      const p2 = viewport.worldToCanvas(points[i]);
      const canProject = pointCanProjectOnLine(canvasCoords, p1, p2, proximity);

      if (canProject) {
        return true;
      }

      previousPoint = p2;
    }

    if (!annotation.data.contour.closed) {
      // Contour is open, don't check last point to first point.
      return false;
    }

    // check last point to first point
    const pStart = viewport.worldToCanvas(points[0]);
    const pEnd = viewport.worldToCanvas(points[points.length - 1]);

    return pointCanProjectOnLine(canvasCoords, pStart, pEnd, proximity);
  };

  protected interruptEdit(element: HTMLDivElement) {
    if (this.isEditingOpen) this.deactivateOpenContourEdit(element);
    if (this.isEditingClosed) this.deactivateClosedContourEdit(element);
    if (!this.isEditingClosed && !this.isEditingOpen)
      this.deactivateDraw(element);
    this.isEditingOpen = this.isEditingClosed = this.isDrawing = false;
    this.editData = null;
    this.commonData = undefined;
  }

  public cancel = (element: HTMLDivElement) => {
    const uid = this.commonData?.annotation.annotationUID;
    const isDrawing = this.isDrawing;
    const isEditingOpen = this.isEditingOpen;
    const isEditingClosed = this.isEditingClosed;

    // The first move of the text box ends the drawing state
    if (isDrawing || this.commonData?.movingTextBox) {
      this.cancelDrawing(element);
    } else if (isEditingOpen) {
      this.cancelOpenContourEdit(element);
    } else if (isEditingClosed) {
      this.cancelClosedContourEdit(element);
    } else return;
    return uid;
  };

  /**
   * @override The annotations of the base filter: those that the viewport
   * shows (`filterAnnotationsForDisplay`), and of a contour segmentation only
   * those of a segmentation with a contour representation on the viewport,
   * in stack and in volume mode. An empty array when none is kept.
   */
  public filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: Annotations
  ): Annotations | undefined {
    if (!annotations?.length) {
      return [];
    }

    return (
      super.filterInteractableAnnotationsForElement(element, annotations) ?? []
    );
  }

  protected isContourSegmentationTool(): boolean {
    // Disable contour segmentation behavior because it shall be activated only
    // for PlanarFreehandContourSegmentationTool
    return false;
  }

  protected createAnnotation(
    evt: EventTypes.InteractionEventType
  ): ContourAnnotation {
    const worldPos = evt.detail.currentPoints.world;
    const contourAnnotation = super.createAnnotation(evt);

    const onInterpolationComplete = (annotation) => {
      // Clear out the handles because they aren't used for straight freeform
      annotation.data.handles.points.length = 0;
    };

    const annotation = <PlanarFreehandROIAnnotation>csUtils.deepMerge(
      contourAnnotation,
      {
        data: {
          contour: {
            polyline: [<Types.Point3>[...worldPos]],
          },
          label: '',
          cachedStats: {},
        },
        onInterpolationComplete,
      }
    );

    return annotation;
  }

  protected getAnnotationStyle(context) {
    // This method exists only because `super` cannot be called from
    // _getRenderingOptions() which is in an external file.
    return super.getAnnotationStyle(context);
  }

  protected renderAnnotationInstance(
    renderContext: AnnotationRenderContext
  ): boolean {
    const { enabledElement, targetId, svgDrawingHelper } = renderContext;
    const annotation = renderContext.annotation as PlanarFreehandROIAnnotation;

    let renderStatus = false;
    const { viewport, renderingEngine } = enabledElement;

    const isDrawing = this.isDrawing;
    const isEditingOpen = this.isEditingOpen;
    const isEditingClosed = this.isEditingClosed;
    const crosshairs = this.drawsOnePointAsCrosshairs(
      annotation,
      renderContext.annotationStyle
    );

    if (!(isDrawing || isEditingOpen || isEditingClosed)) {
      // No annotations are currently being modified, so we can just use the
      // render contour method to render all of them
      if (crosshairs) {
        renderStatus = this.renderPointContourWithMarker(
          enabledElement,
          svgDrawingHelper,
          annotation
        );
      } else {
        renderStatus = this.renderContour(
          enabledElement,
          svgDrawingHelper,
          annotation
        );
      }
    } else {
      // The active annotation will need special rendering treatment. Render all
      // other annotations not being interacted with using the standard renderContour
      // rendering path.
      const activeAnnotationUID = this.commonData.annotation.annotationUID;

      if (annotation.annotationUID === activeAnnotationUID) {
        if (isDrawing) {
          this.renderContourBeingDrawn(
            enabledElement,
            svgDrawingHelper,
            annotation
          );
        } else if (isEditingClosed) {
          this.renderClosedContourBeingEdited(
            enabledElement,
            svgDrawingHelper,
            annotation
          );
        } else if (isEditingOpen) {
          this.renderOpenContourBeingEdited(
            enabledElement,
            svgDrawingHelper,
            annotation
          );
        } else {
          throw new Error(
            `Unknown ${this.getToolName()} annotation rendering state`
          );
        }

        renderStatus = true;
      } else {
        if (crosshairs) {
          renderStatus = this.renderPointContourWithMarker(
            enabledElement,
            svgDrawingHelper,
            annotation
          );
        } else {
          renderStatus = this.renderContour(
            enabledElement,
            svgDrawingHelper,
            annotation
          );
        }
      }
    }

    if (!this.configuration.calculateStats) {
      return renderStatus;
    }

    this._calculateStatsIfActive(
      annotation,
      targetId,
      viewport,
      renderingEngine,
      enabledElement
    );
    // A segmentation shows no statistics text, as a labelmap shows none.
    if (!this.isSegmentationContour(annotation))
      this._renderStats(annotation, viewport, enabledElement, svgDrawingHelper);

    return renderStatus;
  }

  /** An open contour has a length, unlike the one of a spline or a livewire. */
  protected awaitsStatistics(annotation: Annotation): boolean {
    return (
      !!this.configuration.calculateStats &&
      !this.isSegmentationContour(annotation)
    );
  }

  /**
   * Whether a contour of one point draws as a circle with a cross. The
   * Contour style decides for a contour of a segmentation, the configuration
   * of the tool for any other contour.
   */
  private drawsOnePointAsCrosshairs(
    annotation: PlanarFreehandROIAnnotation,
    annotationStyle: AnnotationRenderContext['annotationStyle']
  ): boolean {
    if (annotation.data.contour.polyline.length !== 1) return false;
    const style = annotationStyle as { renderOnePointAsCrosshairs?: boolean };
    return this.isSegmentationContour(annotation)
      ? !!style.renderOnePointAsCrosshairs
      : !!this.configuration.displayOnePointAsCrosshairs;
  }

  _calculateStatsIfActive(
    annotation: PlanarFreehandROIAnnotation,
    targetId: string,
    viewport,
    renderingEngine,
    enabledElement
  ) {
    const activeAnnotationUID = this.commonData?.annotation.annotationUID;

    if (
      annotation.annotationUID === activeAnnotationUID &&
      !this.commonData?.movingTextBox
    ) {
      return;
    }

    if (!this.commonData?.movingTextBox) {
      const { data } = annotation;
      // An open contour has no area and no intensity statistics.
      const statKeys = data.contour.closed ? undefined : [];
      // Recompute a missing or incomplete entry (see statsNeedUpdate).
      if (this.statsNeedUpdate(data.cachedStats[targetId], 'unit', statKeys)) {
        const wasInvalidated = annotation.invalidated;
        data.cachedStats[targetId] = {
          Modality: null,
          area: null,
          max: null,
          mean: null,
          stdDev: null,
          areaUnit: null,
          unit: null,
        };

        this._calculateCachedStats(
          annotation,
          viewport,
          renderingEngine,
          enabledElement
        );
        if (
          !wasInvalidated &&
          !this.statsNeedUpdate(data.cachedStats[targetId], 'unit', statKeys)
        ) {
          triggerAnnotationModified(
            annotation,
            viewport.element,
            ChangeTypes.StatsUpdated
          );
        }
      } else if (annotation.invalidated) {
        this._throttledCalculateCachedStats(
          annotation,
          viewport,
          renderingEngine,
          enabledElement
        );
      }
    }
  }

  private _calculateCachedStats = (
    annotation,
    viewport,
    renderingEngine,
    enabledElement
  ) => {
    const { data } = annotation;
    const { cachedStats } = data;
    const { polyline: points, closed } = data.contour;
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

      const { imageData, metadata, voxelManager } = image;

      const modalityUnitOptions = {
        isPreScaled: isViewportPreScaled(viewport, targetId),
        isSuvScaled: this.isSuvScaled(
          viewport,
          targetId,
          annotation.metadata.referencedImageId
        ),
      };

      const getModalityUnit = (slices: ReadonlySet<number> = new Set()) =>
        getMeasuredUnit(
          metadata.Modality,
          annotation.metadata.referencedImageId,
          modalityUnitOptions,
          targetId,
          slices
        );
      // An open contour has no area, so it needs only the calibration.
      const { calibrate: calibratedScale, area } = closed
        ? this.getCalibratedContourArea(
            viewport,
            image,
            points,
            data.contour.holes
          )
        : { calibrate: this.getContourCalibration(image, points), area: null };

      const statsArgs = {
        targetId,
        viewport,
        points,
        imageData,
        // The volume geometry lives on the enclosing IImageData rather than on
        // imageData itself, because the CPU fallback's image data has no
        // getOrigin. See sampleVoxelsInContour.
        image,
        metadata,
        voxelManager,
        cachedStats,
        modalityUnit: getModalityUnit(),
        getModalityUnit,
        calibratedScale,
        area,
        // Voxel selection is driven by the annotation's own plane and
        // thickness, not by the viewport, so the annotation has to reach the
        // stats path. See updateClosedCachedStats.
        annotation,
      };
      if (closed) {
        this.updateClosedCachedStats(statsArgs);
      } else {
        this.updateOpenCachedStats(statsArgs);
      }
    }
    finishPass();

    const invalidated = annotation.invalidated;
    annotation.invalidated = false;

    // Dispatching annotation modified only if it was invalidated
    if (invalidated) {
      triggerAnnotationModified(
        annotation,
        enabledElement.viewport.element,
        ChangeTypes.StatsUpdated
      );
    }

    return cachedStats;
  };

  protected updateClosedCachedStats({
    points,
    imageData,
    image,
    metadata,
    voxelManager,
    cachedStats,
    targetId,
    modalityUnit,
    /** The unit of the values on some slices, by default the one unit. */
    getModalityUnit = (_slices: ReadonlySet<number>) => modalityUnit,
    calibratedScale,
    area,
    annotation,
  }) {
    const { areaUnit, unit } = calibratedScale;

    const indexPoints = points.map((point) => imageData.worldToIndex(point));

    const perimeter =
      PlanarFreehandROITool.calculateLengthInIndex(
        calibratedScale,
        indexPoints,
        true
      ) +
      (annotation.data?.contour?.holes ?? []).reduce(
        (sum, hole) =>
          sum +
          PlanarFreehandROITool.calculateLengthInIndex(
            calibratedScale,
            hole.polyline.map((p) => imageData.worldToIndex(p)),
            true
          ),
        0
      );

    // Rule M of #2889: a voxel belongs to this annotation when its centre is
    // within (T + T_v) / 2 of the annotation plane along the normal, and its
    // projection onto that plane is inside the contour.
    //
    // Nothing here reads the viewport. The plane, the normal and T all come
    // from the annotation, so the same annotation over the same volume selects
    // the same voxels at any zoom, pan, canvas size or slab thickness, and in
    // any orientation. Oblique is not a special case - it is the general one,
    // solved in closed form.
    //
    // Cost is proportional to the voxels selected plus the rows touched, so
    // this is also cheaper than sampling per canvas pixel: an ROI magnified 8x
    // costs the same as one at fit-to-window, where a canvas-driven sampler
    // pays ~64x.
    const { slices, onSample } = trackSlices(
      this.configuration.statsCalculator.statsCallback
    );
    const pointsInShape = this.sampleVoxelsInContour({
      annotation,
      points,
      image,
      voxelManager,
      onSample,
    });

    const stats = this.configuration.statsCalculator.getStatistics();

    const namedArea: Statistics = {
      name: 'area',
      value: area,
      unit: areaUnit,
      type: MeasurementType.Area,
    };
    const namedPerimeter: Statistics = {
      name: 'perimeter',
      value: perimeter,
      unit,
      type: MeasurementType.Linear,
    };
    cachedStats[targetId] = {
      Modality: metadata.Modality,
      area,
      perimeter,
      mean: stats.mean?.value,
      max: stats.max?.value,
      min: stats.min?.value,
      stdDev: stats.stdDev?.value,
      statsArray: [namedArea, namedPerimeter, ...stats.array],
      pointsInShape: pointsInShape,
      /**
       * areaUnit are sizing, eg mm^2 typically
       * modality units are pixel value units, eg HU or other
       * unit is linear measurement unit, eg mm
       */
      areaUnit,
      modalityUnit: getModalityUnit(slices),
      unit,
    };
  }

  /**
   * Selects the voxels this annotation covers and feeds them to the stats
   * calculator, per Rule M of
   * https://github.com/cornerstonejs/cornerstone3D/issues/2889
   *
   * This is the reference example of driving `sampleVoxelsInShape` from an
   * annotation tool. A tool with a different shape swaps `createPolylineShape`
   * for `createEllipseShape` or `createRectangleShape` and changes nothing
   * else: the plane, the thickness and the accumulation are common to every
   * area annotation, which is why they live in core.
   *
   * @param image - the target's `IImageData`, which is where the volume
   * geometry is read from. Not `image.imageData`: the CPU fallback's image data
   * exposes every geometry getter except `getOrigin`, so reading the four
   * fields off the enclosing object is what keeps this working on a
   * CPU-rendered stack viewport.
   * @returns the selected voxels when `storePointData` is set, otherwise an
   * empty array. Statistics are accumulated either way.
   */
  protected sampleVoxelsInContour({
    annotation,
    points,
    image,
    voxelManager,
    onSample = this.configuration.statsCalculator.statsCallback,
  }): { value: number; pointLPS: Types.Point3; pointIJK: Types.Point3 }[] {
    return sampleAreaAnnotationVoxels({
      annotation,
      image,
      voxelManager,
      // The outline bounds the shape, and points[0] anchors the plane.
      points,
      createShape: ({ volume, planePoint, viewPlaneNormal }) =>
        createPolylineShape({
          volume,
          planePoint,
          viewPlaneNormal,
          polyline: [
            points,
            ...(annotation.data?.contour?.holes ?? []).map((h) => h.polyline),
          ],
        }),
      // Fewer than three points is not a region, and the shape rejects it.
      minimumPoints: 3,
      // Statistics are accumulated regardless of storePointData; only the
      // returned list is conditional.
      onSample,
      storePointData: this.configuration.storePointData,
    });
  }

  protected updateOpenCachedStats({
    targetId,
    metadata,
    cachedStats,
    modalityUnit,
    calibratedScale,
    imageData,
    points,
  }) {
    const { unit } = calibratedScale;
    const indexPoints = points.map((point) => imageData.worldToIndex(point));
    const length = PlanarFreehandROITool.calculateLengthInIndex(
      calibratedScale,
      indexPoints
    );

    const namedLength: Statistics = {
      name: 'length',
      value: length,
      unit,
      type: MeasurementType.Linear,
    };

    cachedStats[targetId] = {
      Modality: metadata.Modality,
      length,
      modalityUnit,
      unit,
      statArray: [namedLength],
    };
  }

  private _renderStats = (
    annotation,
    viewport,
    enabledElement,
    svgDrawingHelper
  ) => {
    const { data } = <PlanarFreehandROIAnnotation>annotation;
    const targetId = this.getTargetId(viewport, data);

    const styleSpecifier: AnnotationStyle.StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewportId: enabledElement.viewport.id,
      annotationUID: annotation.annotationUID,
    };

    const textLines = this.configuration.getTextLines(data, targetId);

    const canvasCoordinates = data.contour.polyline.map((p) =>
      viewport.worldToCanvas(p)
    );
    this.renderLinkedTextBoxAnnotation({
      enabledElement,
      svgDrawingHelper,
      annotation,
      styleSpecifier,
      textLines,
      canvasCoordinates,
    });
  };
}

function defaultGetTextLines(data, targetId): string[] {
  const cachedVolumeStats = data.cachedStats[targetId];
  const {
    area,
    mean,
    stdDev,
    length,
    perimeter,
    max,
    min,
    isEmptyArea,
    unit,
    areaUnit,
    modalityUnit,
  } = cachedVolumeStats || {};

  const textLines: string[] = [];

  if (csUtils.isNumber(area)) {
    const areaLine = isEmptyArea
      ? `Area: Oblique not supported`
      : `Area: ${csUtils.roundNumber(area)} ${areaUnit}`;
    textLines.push(areaLine);
  }

  if (csUtils.isNumber(mean)) {
    textLines.push(`Mean: ${csUtils.roundNumber(mean)} ${modalityUnit}`);
  }

  if (csUtils.isNumber(max)) {
    textLines.push(`Max: ${csUtils.roundNumber(max)} ${modalityUnit}`);
  }
  if (csUtils.isNumber(min)) {
    textLines.push(`Min: ${csUtils.roundNumber(min)} ${modalityUnit}`);
  }

  if (csUtils.isNumber(stdDev)) {
    textLines.push(`Std Dev: ${csUtils.roundNumber(stdDev)} ${modalityUnit}`);
  }

  if (csUtils.isNumber(perimeter)) {
    textLines.push(`Perimeter: ${csUtils.roundNumber(perimeter)} ${unit}`);
  }

  if (csUtils.isNumber(length)) {
    // No need to show length prefix as there is just the single value
    textLines.push(`${csUtils.roundNumber(length)} ${unit}`);
  }

  return textLines;
}

export default PlanarFreehandROITool;
