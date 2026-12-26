import { getToolCandidates } from '../../stateManagement/annotation/toolAnnotations';
import { projectedContours } from '../../display/projectedContours';
import type { Types } from '@cornerstonejs/core';
import { addAnnotation } from '../../stateManagement/annotation/annotationState';
import type {
  Annotation,
  ContourAnnotation,
  EventTypes,
  PublicToolProps,
  ToolProps,
  SVGDrawingHelper,
  AnnotationRenderContext,
} from '../../types';
import { contourSequence } from '../../utilities/contours/rtContour';
import { drawPath as drawPathSvg } from '../../drawingSvg';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import AnnotationTool from './AnnotationTool';
import updateContourPolyline from '../../utilities/contours/updateContourPolyline';
import getContourHolesDataCanvas from '../../utilities/contours/getContourHolesDataCanvas';
import type { ContourWindingDirection } from '../../types/ContourAnnotation';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import * as math from '../../utilities/math';
import {
  getCalibratedLengthUnitsAndScale,
  getCalibratedWorldArea,
} from '../../utilities/getCalibratedUnits';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.base.ContourBaseTool'
);

/**
 * A contour base class responsible for rendering contour instances such as
 * spline, freehand and livewire.
 */
abstract class ContourBaseTool extends AnnotationTool {
  constructor(toolProps: PublicToolProps, defaultToolProps: ToolProps) {
    super(toolProps, defaultToolProps);
  }

  /**
   * Gets the calibration of a contour on one target image.
   *
   * The calibration comes from the index bounding box of the contour. An
   * ultrasound region is a rectangle on the index axes, so a region that
   * holds the two corners of this box holds every point of the contour, at
   * any rotation of the viewport. Each region thus needs only two tests.
   *
   * @param points - the contour polyline, in world coordinates
   * @returns the result of `getCalibratedLengthUnitsAndScale` for the
   *   bounding box of the contour
   */
  protected getContourCalibration(
    image: Types.IImageData | Types.CPUIImageData,
    points: Types.Point3[]
  ) {
    const { imageData } = image;
    const { minX, minY, maxX, maxY } = math.polyline.getAABB(
      points.map((point) => imageData.worldToIndex(point) as Types.Point3)
    );
    return getCalibratedLengthUnitsAndScale(image, [
      [minX, minY],
      [maxX, maxY],
    ]);
  }

  /**
   * Gets the calibration and the area of a closed contour on one target image.
   *
   * The area is in the `areaUnit` of the calibration, for example cm² inside
   * an ultrasound region or after a user calibration. The conversion is the
   * same one that `calculateLengthInIndex` applies to lengths, so the area
   * agrees with the perimeter and with the areas of the other ROI tools.
   * See `getContourCalibration` for the choice of the calibration region.
   *
   * @param points - the contour polyline, in world coordinates
   * @returns the result of `getContourCalibration`, and the calibrated area
   */
  protected getCalibratedContourArea(
    viewport: Types.IViewport,
    image: Types.IImageData | Types.CPUIImageData,
    points: Types.Point3[],
    holes: NonNullable<Annotation['data']['contour']>['holes'] = []
  ) {
    const calibrate = this.getContourCalibration(image, points);

    const canvasCoordinates = points.map((point) =>
      viewport.worldToCanvas(point)
    );

    // The world size of one canvas pixel, at the first point of the contour.
    const [x, y] = canvasCoordinates[0];
    const worldPoint = viewport.canvasToWorld([x, y]);
    const deltaInX = vec3.distance(
      worldPoint,
      viewport.canvasToWorld([x + 1, y])
    );
    const deltaInY = vec3.distance(
      worldPoint,
      viewport.canvasToWorld([x, y + 1])
    );
    const cutouts = holes.reduce(
      (area, { polyline }) =>
        area +
        math.polyline.getArea(
          polyline.map((point) => viewport.worldToCanvas(point))
        ),
      0
    );
    const worldArea =
      (math.polyline.getArea(canvasCoordinates) - cutouts) *
      deltaInX *
      deltaInY;

    const area = getCalibratedWorldArea(image, calibrate, worldArea);

    return { calibrate, area };
  }

  static getContourSequence(toolData, metadataProvider) {
    return contourSequence(toolData, metadataProvider);
  }

  /**
   * it is used to draw the annotation in each request animation frame. It
   * calculates the updated cached statistics if data is invalidated and cache it.
   * @param enabledElement - The Cornerstone's enabledElement.
   * @param svgDrawingHelper - The svgDrawingHelper providing the context for drawing.
   */
  public renderAnnotation(
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  ): boolean {
    let renderStatus = false;
    const { viewport } = enabledElement;
    const { element } = viewport;

    // If rendering engine has been destroyed while rendering
    if (!viewport.getRenderingEngine()) {
      cs3dLogger.warn('Rendering Engine has been destroyed');
      return renderStatus;
    }

    const name = this.getToolName();
    let annotations = getToolCandidates(name, element) ?? [];
    // Cross-sections are render-only. They are never hit-tested, saved or selected.
    const cuts = projectedContours(viewport, name);
    if (cuts.length) annotations = [...annotations, ...cuts];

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
    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < annotations.length; i++) {
      const annotation = annotations[i] as Annotation;

      styleSpecifier.annotationUID = annotation.annotationUID;

      const annotationStyle = this.getAnnotationStyle({
        annotation,
        styleSpecifier,
      });

      if (!annotationStyle.visibility) {
        continue;
      }

      const annotationRendered = this.renderAnnotationInstance({
        enabledElement,
        targetId,
        annotation,
        annotationStyle,
        svgDrawingHelper,
      });

      renderStatus ||= annotationRendered;
      // The statistics are throttled. The pass that measures the annotation
      // clears the flag, and sends the event that draws the new numbers.
      if (!this.awaitsStatistics(annotation)) annotation.invalidated = false;
    }

    return renderStatus;
  }

  /**
   * Whether the tool still measures an annotation that changed. A contour that
   * it does not measure is up to date once it is drawn.
   */
  protected awaitsStatistics(annotation: Annotation): boolean {
    return (
      !!this.configuration.calculateStats && !!annotation.data.contour?.closed
    );
  }

  /**
   * Extends the base annotation with contour annotation information, specifically
   * the contour object in the data, and the interpolation information.
   */
  protected createAnnotation(
    evt: EventTypes.InteractionEventType
  ): ContourAnnotation {
    const annotation = super.createAnnotation(evt);
    Object.assign(annotation.data, {
      contour: {
        polyline: [],
        closed: false,
      },
    });
    Object.assign(annotation, {
      interpolationUID: '',
      autoGenerated: false,
    });
    return annotation as ContourAnnotation;
  }
  /**
   * Add the annotation to the annotation manager.
   * @param annotation - Contour annotation that is being added
   * @param element - HTMLDivElement
   */
  protected addAnnotation(
    annotation: Annotation,
    element: HTMLDivElement
  ): string {
    // Just to give a chance for child classes to override it
    return addAnnotation(annotation, element);
  }

  /**
   * Cancel an annotation when drawing.
   * @param annotation - Contour annotation that is being added
   * @param element - HTMLDivElement
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected cancelAnnotation(annotation: Annotation): void {
    // noop method just to give a chance for child classes to override it
  }

  /**
   * Translate the region and all of its controls as one gesture.
   * @param annotation - Annotation
   * @param worldPosDelta - Delta in world space
   */
  protected moveAnnotation(
    annotation: Annotation,
    worldPosDelta: Types.Point3
  ): void {
    const { handles, contour } = annotation.data;
    const points = new Set<Types.Point3>([
      ...(handles?.points ?? []),
      ...(contour?.polyline ?? []),
    ]);
    for (const hole of contour?.holes ?? []) {
      for (const point of hole.polyline) points.add(point);
      for (const point of hole.handles?.points ?? []) points.add(point);
    }
    for (const point of points)
      for (let i = 0; i < 3; i++) point[i] += worldPosDelta[i];
    annotation.invalidated = true;
  }

  protected updateContourPolyline(
    annotation: ContourAnnotation,
    polylineData: {
      points: Types.Point2[];
      closed?: boolean;
      targetWindingDirection?: ContourWindingDirection;
    },
    transforms: {
      canvasToWorld: (point: Types.Point2) => Types.Point3;
      worldToCanvas: (point: Types.Point3) => Types.Point2;
    },
    options?: {
      updateWindingDirection?: boolean;
    }
  ) {
    const decimateConfig = this.configuration?.decimate || {};

    updateContourPolyline(annotation, polylineData, transforms, {
      decimate: {
        enabled: !!decimateConfig.enabled,
        epsilon: decimateConfig.epsilon,
      },
      updateWindingDirection: options?.updateWindingDirection,
    });
  }

  /**
   * Get polyline points in world space.
   * Just to give a chance for child classes to override it.
   * @param annotation - Contour annotation
   * @returns Polyline points in world space
   */
  protected getPolylinePoints(annotation: ContourAnnotation): Types.Point3[] {
    // Attention: `contour.polyline` is the new way to store a polyline but it
    // may be undefined because it was `data.polyline` before (fallback)
    return annotation.data.contour?.polyline ?? annotation.data.polyline;
  }

  /**
   * Render a contour segmentation instance
   */
  protected renderAnnotationInstance(
    renderContext: AnnotationRenderContext
  ): boolean {
    const { enabledElement, annotationStyle, svgDrawingHelper } = renderContext;
    const annotation = renderContext.annotation as ContourAnnotation;

    const { annotationUID } = annotation;
    const { viewport } = enabledElement;
    const { worldToCanvas } = viewport;
    const polylineCanvasPoints = this.getPolylinePoints(annotation).map(
      (point) => worldToCanvas(point)
    );
    const { lineWidth, lineDash, color, fillColor, fillOpacity } =
      annotationStyle;

    const innerContours = getContourHolesDataCanvas(annotation, viewport);
    const allContours = [polylineCanvasPoints, ...innerContours];

    drawPathSvg(
      svgDrawingHelper,
      annotationUID,
      'contourPolyline',
      allContours,
      {
        color: color as string,
        lineDash: lineDash as string,
        lineWidth: Math.max(0.1, lineWidth as number),
        fillColor: fillColor as string,
        fillOpacity: fillOpacity as number,
      }
    );

    return true;
  }
}

export { ContourBaseTool as default, ContourBaseTool };
