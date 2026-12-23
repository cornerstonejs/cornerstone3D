import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapLayer,
  SegmentLabelmapBindingState,
} from '../../../types/LabelmapTypes';
import {
  ensureLabelmapState,
  isReservedLayer,
  isSpareLayer,
  placeForEdit,
  resolveLabelmapForSegment,
} from './normalizeLabelmapSegmentationData';
import { getLabelmap, removeLabelmap } from './labelmapLayerStore';
import { syncLegacyLabelmapData } from './labelmapPrimaryLayerFields';

function getSegmentBinding(
  segmentation: Segmentation,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  return ensureLabelmapState(segmentation)?.segmentBindings?.[segmentIndex];
}

function setSegmentBinding(
  segmentation: Segmentation,
  segmentIndex: number,
  binding: SegmentLabelmapBindingState
): void {
  const labelmapState = ensureLabelmapState(segmentation);
  if (!labelmapState) {
    return;
  }

  const previousBinding = labelmapState.segmentBindings[segmentIndex];
  if (previousBinding) {
    const previousLayer = labelmapState.labelmaps[previousBinding.labelmapId];
    if (previousLayer?.labelToSegmentIndex) {
      delete previousLayer.labelToSegmentIndex[previousBinding.labelValue];
    }
  }

  labelmapState.segmentBindings[segmentIndex] = binding;
  const layer = labelmapState.labelmaps[binding.labelmapId];
  if (layer) {
    layer.labelToSegmentIndex ||= {};
    layer.labelToSegmentIndex[binding.labelValue] = segmentIndex;
  }
}

function getSegmentsOnLabelmap(
  segmentation: Segmentation,
  labelmapId: string
): number[] {
  const labelmapState = ensureLabelmapState(segmentation);
  if (!labelmapState) {
    return [];
  }

  return Object.entries(labelmapState.segmentBindings)
    .filter(([, binding]) => binding.labelmapId === labelmapId)
    .map(([segmentIndex]) => Number(segmentIndex))
    .sort((a, b) => a - b);
}

function getSegmentIndexForLabelValue(
  segmentation: Segmentation,
  labelmapId: string,
  labelValue: number
): number | undefined {
  const layer = getLabelmap(segmentation, labelmapId);
  if (!layer || labelValue == null) {
    return;
  }

  return layer.labelToSegmentIndex?.[labelValue] ?? labelValue;
}

/**
 * A copy of the label value to segment index map of one layer, to map many
 * voxels at a time. A label value that is not in the map is its own segment
 * index.
 */
function getLabelToSegmentIndex(
  segmentation: Segmentation,
  labelmapId: string
): Record<number, number> {
  return {
    ...(getLabelmap(segmentation, labelmapId)?.labelToSegmentIndex ?? {}),
  };
}

/** Where an edit stores the segment. A number without one gets a free label on a
 * shared layer. A sparse import can already be using label 1 for segment 27.
 * Undefined when every label is in use. `makePlace` then adds a layer. */
function bindingForEdit(
  segmentation: Segmentation,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  const place = placeForEdit(segmentation, segmentIndex);
  return place && { ...place };
}

/**
 * The label of a segment in the images of its layer. For an index without a
 * segment it is the label that the next edit would use. While no layer has a
 * free one it is the index itself, which those images cannot store. To write
 * voxels, add the segment first and read its binding.
 */
function getLabelValueForSegment(
  segmentation: Segmentation,
  segmentIndex: number
): number {
  return bindingForEdit(segmentation, segmentIndex)?.labelValue ?? segmentIndex;
}

function getLabelmapForSegment(
  segmentation: Segmentation,
  segmentIndex: number
): LabelmapLayer | undefined {
  const binding = getSegmentBinding(segmentation, segmentIndex);
  if (!binding) {
    return;
  }

  return getLabelmap(segmentation, binding.labelmapId);
}

function removeSegmentBinding(
  segmentation: Segmentation,
  segmentIndex: number
): void {
  const labelmapState = ensureLabelmapState(segmentation);
  const binding = labelmapState?.segmentBindings?.[segmentIndex];
  if (!labelmapState || !binding) {
    return;
  }

  const layer = labelmapState.labelmaps[binding.labelmapId];
  if (layer?.labelToSegmentIndex) {
    delete layer.labelToSegmentIndex[binding.labelValue];
  }

  delete labelmapState.segmentBindings[segmentIndex];

  if (
    binding.labelmapId !== labelmapState.primaryLabelmapId &&
    !isReservedLayer(labelmapState, binding.labelmapId) &&
    !isSpareLayer(labelmapState, binding.labelmapId) &&
    getSegmentsOnLabelmap(segmentation, binding.labelmapId).length === 0
  ) {
    removeLabelmap(segmentation, binding.labelmapId);
  }

  syncLegacyLabelmapData(segmentation);
}

export {
  bindingForEdit,
  getLabelmapForSegment,
  getLabelToSegmentIndex,
  getLabelValueForSegment,
  getSegmentBinding,
  getSegmentIndexForLabelValue,
  getSegmentsOnLabelmap,
  removeSegmentBinding,
  resolveLabelmapForSegment,
  setSegmentBinding,
};
