import { Enums, utilities, getEnabledElement } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import BaseTool from './BaseTool';
import { getImageIdAtPoint } from '../../internal/imageAtPoint';
import { getAnnotations } from '../../stateManagement/annotation/annotationState';
import type {
  Annotation,
  Annotations,
  EventTypes,
  SVGDrawingHelper,
} from '../../types';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import filterAnnotationsForDisplay from '../../utilities/planar/filterAnnotationsForDisplay';
import getViewportICamera from '../../utilities/getViewportICamera';
import { getStyleProperty } from '../../stateManagement/annotation/config/helpers';
import { getState } from '../../stateManagement/annotation/config';
import type { StyleSpecifier } from '../../types/AnnotationStyle';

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
abstract class AnnotationDisplayTool extends BaseTool {
  static toolName: string;

  // ===================================================================
  // Abstract Methods - Must be implemented.
  // ===================================================================

  /**
   * @abstract renderAnnotation it used to draw the tool's annotation in each
   * request animation frame
   *
   * @param enabledElement - The Cornerstone's enabledElement.
   * @param svgDrawingHelper - The svgDrawingHelper providing the context for drawing.
   */
  abstract renderAnnotation(
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  );

  /**
   * @virtual Given the element and annotations which is an array of annotation, it
   * filters the annotations array to only include the annotation based on the viewportType.
   * In stack mode, it filters based on the current imageId of the viewport,
   * in volume mode, it only returns those that are within the
   * same slice as the current rendered slice.
   * imageId as the enabledElement.
   * @param element - The HTML element
   * @param annotations - The annotations to filter (array of annotation)
   * @returns The filtered annotations
   */
  filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: Annotations
  ): Annotations | undefined {
    if (!annotations?.length) {
      // Some tools don't check the return value, so return an empty array
      // Which is in fact the correct value here.
      return [];
    }

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    return filterAnnotationsForDisplay(viewport, annotations);
  }

  /** Calibration only invalidates measurements of the affected image. */
  public onImageSpacingCalibrated = (
    evt: Types.EventTypes.ImageSpacingCalibratedEvent
  ) => {
    const { element, imageId } = evt.detail;
    const imageURI = utilities.imageIdToURI(imageId);
    const records = getAnnotations({ toolName: this.getToolName() });
    let changed = false;
    for (const record of records) {
      const source = record.metadata.referencedImageId;
      if (!source || utilities.imageIdToURI(source) !== imageURI) continue;
      record.invalidated = true;
      record.data.cachedStats = {};
      changed = true;
    }
    if (changed) triggerAnnotationRender(element);
  };

  /**
   * Creates a base annotation object, adding in any annotation base data provided
   *
   * NOTE: This is the static version of this method and doesn't know about
   * adding any of the dynamic data.  Use this version to create a general
   * annotation, and then extend it appropriately with the tool specific data.
   * See this.createAnnotation for details.
   */
  public static createAnnotation(...annotationBaseData): Annotation {
    let annotation: Annotation = {
      annotationUID: null as string,
      highlighted: true,
      invalidated: true,
      isLocked: false,
      isVisible: true,
      metadata: {
        toolName: this.toolName,
      },
      data: {
        handles: {
          points: new Array<Types.Point3>(),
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
        label: '',
      },
    } as unknown as Annotation;
    for (const baseData of annotationBaseData) {
      annotation = utilities.deepMerge(annotation, baseData);
    }
    return annotation;
  }

  /**
   * Creates an annotation containing the basic data set.
   */
  protected createAnnotation(
    evt: EventTypes.InteractionEventType,
    points?: Types.Point3[],
    ...annotationBaseData
  ): Annotation {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const { world: worldPos } = currentPoints;

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const viewReference = viewport.getViewReference({ points: [worldPos] });
    const {
      viewPlaneNormal,
      viewUp,
      position: cameraPosition,
    } = getViewportICamera(viewport, viewReference);
    const referencedImageId =
      viewReference.referencedImageId ||
      (viewPlaneNormal
        ? this.getReferencedImageId(viewport, worldPos, viewPlaneNormal, viewUp)
        : undefined);

    const annotation = AnnotationDisplayTool.createAnnotation(
      {
        metadata: {
          toolName: this.getToolName(),
          ...viewReference,
          ...(referencedImageId ? { referencedImageId } : {}),
          ...(viewUp ? { viewUp } : {}),
          ...(cameraPosition ? { cameraPosition } : {}),
        },
        data: {
          handles: {
            points: points || [],
          },
        },
      },
      ...annotationBaseData
    );

    return annotation;
  }

  /**
   * The image that an annotation at a world point references. On a planar
   * viewport it is the image whose plane is closest to the point while the
   * view is in the plane of its images (`getImageIdAtPoint`), the same
   * whether the viewport draws them as they are or cuts them from their
   * volume, and none in a plane across them. Another viewport gives the
   * image of its measurement target.
   */
  protected getReferencedImageId(
    viewport: Types.IViewport,
    worldPos: Types.Point3,
    _viewPlaneNormal?: Types.Point3,
    _viewUp?: Types.Point3
  ): string | undefined {
    if (viewport.type === Enums.ViewportType.PLANAR) {
      return getImageIdAtPoint(viewport, worldPos);
    }

    return this.getTargetId(viewport)?.split(/^[a-zA-Z]+:/)[1];
  }

  /**
   * It takes the property (color, lineDash, etc.) and based on the state of the
   * annotation (selected, highlighted etc.) it returns the appropriate value
   * based on the central toolStyle settings for each level of specification.
   * @param property - The name of the style property to get.
   * @param styleSpecifier - An object containing the specifications such as viewportId,
   * toolGroupId, toolName and annotationUID which are used to get the style if the level of specificity is
   * met (hierarchy is checked from most specific to least specific which is
   * annotationLevel -> viewportLevel -> toolGroupLevel -> default.
   * @param annotation - The annotation for the tool that is
   * currently active.
   * @returns The value of the property.
   */
  public getStyle(
    property: string,
    specifications: StyleSpecifier,
    annotation?: Annotation
  ): unknown {
    return getStyleProperty(
      property,
      annotation && !specifications.annotationUID
        ? { ...specifications, annotationUID: annotation.annotationUID }
        : specifications,
      getState(annotation),
      this.mode
    );
  }

  /** Text and link settings for the annotation in its viewport. */
  public getLinkedTextBoxStyle(
    specifications: StyleSpecifier,
    annotation?: Annotation
  ): Record<string, unknown> {
    return {
      visibility: this.getStyle(
        'textBoxVisibility',
        specifications,
        annotation
      ),
      fontFamily: this.getStyle(
        'textBoxFontFamily',
        specifications,
        annotation
      ),
      fontSize: this.getStyle('textBoxFontSize', specifications, annotation),
      color: this.getStyle('textBoxColor', specifications, annotation),
      shadow: this.getStyle('textBoxShadow', specifications, annotation),
      background: this.getStyle(
        'textBoxBackground',
        specifications,
        annotation
      ),
      lineWidth: this.getStyle(
        'textBoxLinkLineWidth',
        specifications,
        annotation
      ),
      lineDash: this.getStyle(
        'textBoxLinkLineDash',
        specifications,
        annotation
      ),
      textBoxBorderRadius: this.getStyle(
        'textBoxBorderRadius',
        specifications,
        annotation
      ),
      textBoxMargin: this.getStyle('textBoxMargin', specifications, annotation),
      textBoxLinkLineColor: this.getStyle(
        'textBoxLinkLineColor',
        specifications,
        annotation
      ),
    };
  }
}

AnnotationDisplayTool.toolName = 'AnnotationDisplayTool';
export default AnnotationDisplayTool;
