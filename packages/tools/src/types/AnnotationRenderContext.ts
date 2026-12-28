import type { Types } from '@cornerstonejs/core';
import type { Annotation } from './AnnotationTypes';
import type SVGDrawingHelper from './SVGDrawingHelper';
import type { AnnotationStyle } from './AnnotationStyle';

type AnnotationRenderContext<T extends Annotation = Annotation> = {
  enabledElement: Types.IEnabledElement;
  targetId: string;
  annotation: T;
  /** Resolved for this draw. Only presentation properties are configurable. */
  annotationStyle: AnnotationStyle & {
    readonly locked: boolean;
    readonly visibility: boolean;
    lineOpacity?: number;
  };
  svgDrawingHelper: SVGDrawingHelper;
};

export type { AnnotationRenderContext as default };
