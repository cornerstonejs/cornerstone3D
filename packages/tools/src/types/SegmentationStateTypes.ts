import type { Enums as coreEnums, Types } from '@cornerstonejs/core';
import type * as Enums from '../enums';
import type { ContourSegmentationData } from './ContourTypes';
import type { LabelmapSegmentationData } from './LabelmapTypes';
import type { SurfaceSegmentationData } from './SurfaceTypes';
import type vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import type vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';

export type RepresentationsData = {
  [Enums.SegmentationRepresentations.Labelmap]?: LabelmapSegmentationData;
  [Enums.SegmentationRepresentations.Contour]?: ContourSegmentationData;
  [Enums.SegmentationRepresentations.Surface]?: SurfaceSegmentationData;
};

export type RepresentationData =
  | LabelmapSegmentationData
  | ContourSegmentationData
  | SurfaceSegmentationData;

export type Segment = {
  /** Stable across index and label changes. */
  segmentUID?: string;
  /** segment index */
  segmentIndex: number;
  /** Default segment color, overridden by viewport presentation. */
  color?: Types.RGB | [number, number, number, number];
  /** segment label */
  label: string;
  /** is segment locked for editing */
  locked: boolean;
  /** cached stats for the segment, e.g., pt suv mean, max etc. */
  cachedStats: { [key: string]: unknown };
};

/**
 * Global Segmentation Data which is used for the segmentation
 */
export type Segmentation = {
  /** The selected index can precede the first stroke that creates a segment. */
  activeSegmentIndex?: number;
  /** The editable representation as supplied on import. */
  sourceRepresentation?: Enums.SegmentationRepresentations;
  /** The owning collection, shared by all segments and their contours. */
  collectionId?: string;
  /** Source for an empty segmentation or a representation without image references. */
  source?: import('../display/types').ScopePlace;
  /** segmentation id  */
  segmentationId: string;
  /** segmentation label */
  label: string;
  fallbackLabel?: string;
  /**
   * The creator invented the label, so no user has named this segmentation.
   * A generated name must not become a default offered for a later one.
   */
  labelIsGenerated?: boolean;
  /**
   * The instance this segmentation was loaded from, or was last stored as.
   * A save writes a new revision of it. See `Annotation.predecessorImageId`.
   */
  predecessorImageId?: string;
  segments: {
    [segmentIndex: number]: Segment;
  };
  /**
   * Explicit segment order for display and iteration. When omitted, the
   * normalized insertion/numeric order is used.
   */
  segmentOrder?: number[];
  /**
   * Representations of the segmentation. Each segmentation "can" be viewed
   * in various representations. For instance, if a DICOM SEG is loaded, the main
   * representation is the labelmap. However, for DICOM RT the main representation
   * is contours, and other representations can be derived from the contour (currently
   * only labelmap representation is supported)
   */
  representationData: RepresentationsData;
  /**
   * Segmentation level stats, Note each segment can have its own stats
   * This is used for caching stats for the segmentation level
   */
  cachedStats: { [key: string]: unknown };
};

/** Omitted fields keep their value. Supply only the rows and fields being changed. */
export type SegmentationPatch = Partial<
  Omit<
    Segmentation,
    | 'activeSegmentIndex'
    | 'segments'
    | 'collectionId'
    | 'segmentationId'
    | 'sourceRepresentation'
  >
> & {
  segments?: Record<number, Partial<Segment>>;
};

export type LabelmapRenderingConfig = {
  cfun?: vtkColorTransferFunction;
  ofun?: vtkPiecewiseFunction;
  // segmentation blend mode if desired
  blendMode?: coreEnums.BlendModes;
};

export type ContourRenderingConfig = {};

export type SurfaceRenderingConfig = {};

export type RenderingConfig =
  | LabelmapRenderingConfig
  | ContourRenderingConfig
  | SurfaceRenderingConfig;

type BaseSegmentationRepresentation = {
  // identifier for the segmentation representation
  segmentationId: string;
  type: Enums.SegmentationRepresentations;
  // settings
  visible: boolean;
  active: boolean;
  segments: {
    [segmentIndex: number]: {
      visible: boolean;
    };
  };
};

export type LabelmapRepresentation = BaseSegmentationRepresentation & {
  config: LabelmapRenderingConfig;
};

export type ContourRepresentation = BaseSegmentationRepresentation & {
  config: ContourRenderingConfig;
};

export type SurfaceRepresentation = BaseSegmentationRepresentation & {
  config: SurfaceRenderingConfig;
};

export type SegmentationRepresentation =
  | LabelmapRepresentation
  | ContourRepresentation
  | SurfaceRepresentation;

export type SegmentationState = {
  segmentations: Segmentation[];
};

type SegmentationOptions = {
  collectionId?: string;
  source?: import('../display/types').ScopePlace;
  readOnly?: boolean;
  segments?: { [segmentIndex: number]: Partial<Segment> };
  activeSegmentIndex?: number;
  segmentOrder?: number[];
  label?: string;
  fallbackLabel?: string;
  labelIsGenerated?: boolean;
  predecessorImageId?: string;
  cachedStats?: { [key: string]: unknown };
};

export type SegmentationPublicInput = SegmentationOptions & {
  /** Initial shared eye. Not a property on the stored segmentation. */
  visible?: boolean;
  segmentationId: string;
  representation: {
    type: Enums.SegmentationRepresentations;
    data?: RepresentationData;
  };
};
