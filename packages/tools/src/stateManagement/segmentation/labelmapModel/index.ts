export {
  SOURCE_REPRESENTATION_NAME,
  carryPlaces,
  ensureLabelmapState,
  getPrimaryLabelmapId,
  getSegmentOrder,
} from './normalizeLabelmapSegmentationData';
export type { LabelmapSegmentationWithState } from './normalizeLabelmapSegmentationData';
export {
  getLabelmap,
  getLabelmapDataById,
  getLabelmapForImageId,
  getLabelmapForVolumeId,
  getLabelmapIds,
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
  getScalarArrayLengthFromLabelmap,
  registerLabelmap,
  removeLabelmap,
} from './labelmapLayerStore';
export { hasMultipleLabelmapImagesPerReferencedImageId } from './labelmapImageIdMapping';
export {
  getReferencedImageIdToCurrentImageIdMap,
  syncLegacyLabelmapData,
} from './labelmapPrimaryLayerFields';
export {
  getLabelmapForSegment,
  getLabelToSegmentIndex,
  getLabelValueForSegment,
  bindingForEdit,
  getSegmentBinding,
  getSegmentIndexForLabelValue,
  getSegmentsOnLabelmap,
  removeSegmentBinding,
  resolveLabelmapForSegment,
  setSegmentBinding,
} from './labelmapSegmentBindings';
export {
  addSpareLabelmap,
  createPrivateLabelmap,
  moveSegmentToPrivateLabelmap,
} from './privateLabelmap';
export { getLabelmapLayerImageId } from './matchingFrames';
export { default as LabelmapImageReferenceResolver } from './labelmapImageReferenceResolver';
