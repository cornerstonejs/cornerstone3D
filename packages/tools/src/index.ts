import { init, destroy } from './init';
import {
  addTool,
  removeTool,
  ToolGroupManager,
  SynchronizerManager,
  Synchronizer,
  cancelActiveManipulations,
} from './store';
import { state } from './store/state';
import * as store from './store';
import { version } from './version';

// Name spaces
import * as synchronizers from './synchronizers';
import * as drawing from './drawingSvg';
import * as utilities from './utilities';
import * as cursors from './cursors';
import * as Types from './types';
import * as annotation from './stateManagement/annotation';
import * as segmentation from './stateManagement/segmentation';
import * as splines from './tools/annotation/splines';

import {
  BaseTool,
  AnnotationTool,
  AnnotationDisplayTool,
  measurementTargetFilters,
  PanTool,
  TrackballRotateTool,
  VolumeCroppingTool,
  VolumeCroppingControlTool,
  DragProbeTool,
  WindowLevelTool,
  ZoomTool,
  StackScrollTool,
  SegmentBidirectionalTool,
  PlanarRotateTool,
  MIPJumpToClickTool,
  LabelTool,
  LengthTool,
  HeightTool,
  ProbeTool,
  RectangleROITool,
  EllipticalROITool,
  CircleROITool,
  ETDRSGridTool,
  SplineROITool,
  SplineContourSegmentationTool,
  BidirectionalTool,
  PlanarFreehandROITool,
  PlanarFreehandContourSegmentationTool,
  LivewireContourTool,
  LivewireContourSegmentationTool,
  ArrowAnnotateTool,
  KeyImageTool,
  CrosshairsTool,
  WorldCrosshairTool,
  SliceIntersectionTool,
  ReferenceLinesTool,
  RectangleScissorsTool,
  CircleScissorsTool,
  SphereScissorsTool,
  RectangleROIThresholdTool,
  RectangleROIStartEndThresholdTool,
  CircleROIStartEndThresholdTool,
  BrushTool,
  AngleTool,
  CobbAngleTool,
  UltrasoundDirectionalTool,
  UltrasoundPleuraBLineTool,
  MagnifyTool,
  AdvancedMagnifyTool,
  ReferenceCursors,
  PaintFillTool,
  ScaleOverlayTool,
  OrientationMarkerTool,
  OrientationControllerTool,
  OverlayGridTool,
  SegmentationIntersectionTool,
  EraserTool,
  SculptorTool,
  SegmentSelectTool,
  WindowLevelRegionTool,
  VolumeRotateTool,
  RegionSegmentPlusTool,
  RegionSegmentTool,
  ClickSegmentTool,
  WholeBodySegmentTool,
  LabelmapBaseTool,
  SegmentLabelTool,
  LabelMapEditWithContourTool,
} from './tools';

import VideoRedactionTool from './tools/annotation/VideoRedactionTool';

import * as Enums from './enums';

export {
  VideoRedactionTool,
  //
  init,
  destroy,
  addTool,
  removeTool,
  cancelActiveManipulations,
  // Base Tools
  BaseTool,
  AnnotationTool,
  AnnotationDisplayTool,
  measurementTargetFilters,
  // Manipulation Tools
  PanTool,
  SegmentBidirectionalTool,
  TrackballRotateTool,
  VolumeCroppingTool,
  VolumeCroppingControlTool,
  DragProbeTool,
  WindowLevelTool,
  WindowLevelRegionTool,
  ZoomTool,
  StackScrollTool,
  PlanarRotateTool,
  MIPJumpToClickTool,
  // Annotation Tools
  LabelTool,
  LengthTool,
  HeightTool,
  CrosshairsTool,
  WorldCrosshairTool,
  SliceIntersectionTool,
  ReferenceLinesTool,
  OverlayGridTool,
  SegmentationIntersectionTool,
  ProbeTool,
  RectangleROITool,
  EllipticalROITool,
  CircleROITool,
  ETDRSGridTool,
  SplineROITool,
  SplineContourSegmentationTool,
  BidirectionalTool,
  PlanarFreehandROITool,
  PlanarFreehandContourSegmentationTool,
  LivewireContourTool,
  LivewireContourSegmentationTool,
  ArrowAnnotateTool,
  AngleTool,
  CobbAngleTool,
  UltrasoundDirectionalTool,
  UltrasoundPleuraBLineTool,
  KeyImageTool,
  MagnifyTool,
  AdvancedMagnifyTool,
  ReferenceCursors,
  ScaleOverlayTool,
  SculptorTool,
  EraserTool,
  // Segmentation Display
  // Segmentation Editing Tools
  RectangleScissorsTool,
  CircleScissorsTool,
  SphereScissorsTool,
  RectangleROIThresholdTool,
  RectangleROIStartEndThresholdTool,
  CircleROIStartEndThresholdTool,
  BrushTool,
  OrientationMarkerTool,
  OrientationControllerTool,
  SegmentSelectTool,
  SegmentLabelTool,
  // Synchronizers
  synchronizers,
  Synchronizer,
  SynchronizerManager,
  PaintFillTool,
  Types,
  state,
  // ToolGroups
  ToolGroupManager,
  // tools,
  store,
  // Enums
  Enums,
  // Constants
  // Drawing API
  drawing,
  // Annotation
  annotation,
  // Segmentations
  segmentation,
  // Utilities
  utilities,
  cursors,
  VolumeRotateTool,
  RegionSegmentPlusTool,
  RegionSegmentTool,
  ClickSegmentTool,
  WholeBodySegmentTool,
  LabelmapBaseTool,
  LabelMapEditWithContourTool,
  // Spline classes
  splines,
  // Version
  version,
};
export { display, context } from './display';

export { batch, type BatchResult } from './stateManagement/batch';
export { setReadOnly } from './stateManagement/records';
export {
  collections,
  type Lockable,
  type LiveCollection,
  type LiveSegment,
  type LiveSegmentation,
  type LiveAnnotation,
} from './stateManagement/locking';
export { unload } from './stateManagement/unload';

/** Augment these interfaces with your application rules and their parameter types. */
export interface SourceScopeKeys {}
export interface RecordScopeKeys {}
export interface CustomToolStyles {}
/** Augment with the values that a custom tool's `readMeasurement` returns,
 * by tool name, to narrow its results of `getMeasurements()`. */
export interface CustomToolMeasurements {}

export { hotkeys } from './hotkeys';
