import type { Types } from '@cornerstonejs/core';
import type { Annotation } from './AnnotationTypes';
import type { InterpolationROIAnnotation } from './ToolSpecificAnnotationTypes';

/**
 * A base viewport and annotation information used to start interpolating
 * between slices.
 */
export type InterpolationViewportData = {
  /** The annotation that was just completed. */
  annotation: InterpolationROIAnnotation;
  /** The type of event, whether initializing the label or updating it. */
  interpolationUID: string;
  /** The viewport that this interpolation is occurring within */
  viewport: Types.IViewport;
  sliceData: Types.ImageSliceData;
  /** True if the interpolation data is being regenerated because of an update */
  isInterpolationUpdate?: boolean;
};

export type ImageInterpolationData = {
  sliceIndex: number;
  annotations?: Annotation[];
};

/**
 * The selector object for accepting interpolation results.  This object
 * can be specified to select a sub-set of interpolation results.
 */
export type InterpolationSource =
  | { viewport: Types.IViewport; FrameOfReferenceUID?: never }
  | { FrameOfReferenceUID: string; viewport?: never };

export type AcceptInterpolationSelector = {
  /** Only accept contours belonging to this interpolation. */
  interpolationUID?: string;
  /** Record acceptance as one reversible change. */
  recordHistory?: boolean;
  /**
   *  Specify the tool names to apply this to, defaulting to all
   *  interpolation tools registered
   */
  toolNames?: string[];
  /**
   * Applies just to the given segmentation
   */
  segmentationId?: string;
  /**
   * Applies just to the given segment index.
   */
  segmentIndex?: number;
  /**
   * Only apply to the given slice index
   */
  sliceIndex?: number;
};
