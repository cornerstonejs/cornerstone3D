import { getEnabledElement, utilities } from '@cornerstonejs/core';
import type { Annotation, Annotations, PublicToolProps } from '../../types';
import PlanarFreehandROITool from '../annotation/PlanarFreehandROITool';
import BrushTool from './BrushTool';
import {
  matchesStroke,
  strokeTarget,
  trackStroke,
} from './labelmapContourStroke';

/**
 * Trace on a labelmap. Only the pixel change enters history. The trace is
 * local tool state, so it needs neither a Contour representation nor a reader.
 * Set autoFill to false to adjust outlines before calling
 * BrushTool.viewportContoursToLabelmap(viewport).
 */
class LabelMapEditWithContourTool extends PlanarFreehandROITool {
  static annotationKind = 'toolState' as const;
  static toolName = 'LabelMapEditWithContour';

  constructor(toolProps: PublicToolProps = {}) {
    super(
      utilities.deepMerge(
        {
          configuration: {
            calculateStats: false,
            allowOpenContours: false,
            autoFill: true,
          },
        },
        toolProps
      )
    );
  }

  public canStartAnnotation(element: HTMLDivElement) {
    const viewport = getEnabledElement(element)?.viewport;
    return !!viewport && !!strokeTarget(viewport);
  }

  protected addAnnotation(annotation: Annotation, element: HTMLDivElement) {
    const { viewport } = getEnabledElement(element);
    const uid = super.addAnnotation(annotation, element);
    if (uid) {
      trackStroke(
        viewport,
        annotation,
        this.configuration.autoFill
          ? () => {
              BrushTool.viewportContoursToLabelmap(viewport, {
                annotationFilter: (records) =>
                  records.filter((item) => item === annotation),
              });
            }
          : undefined
      );
    }
    return uid;
  }

  public filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: Annotations
  ) {
    const viewport = getEnabledElement(element)?.viewport;
    return super
      .filterInteractableAnnotationsForElement(element, annotations)
      ?.filter((item) => matchesStroke(item, viewport));
  }

  protected createMemo(): boolean {
    // The owning stroke tracks cancellation. Only the final fill enters history.
    return true;
  }
}

export default LabelMapEditWithContourTool;
