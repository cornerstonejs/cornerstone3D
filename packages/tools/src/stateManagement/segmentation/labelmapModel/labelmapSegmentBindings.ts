import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapLayer,
  SegmentLabelmapBindingState,
} from '../../../types/LabelmapTypes';
import {
  availableLabel,
  ensureLabelmapState,
  isReservedLayer,
  reservedPlace,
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

/** The labels of numbers that have no segment yet. Strokes can wait on two of
 * them, so they cannot share one. */
const promised = new WeakMap<LabelmapLayer, Map<number, number>>();

function promisedLabel(layer: LabelmapLayer, segmentIndex: number) {
  const stored = layer.labelToSegmentIndex ?? {};
  let labels = promised.get(layer);
  if (!labels) promised.set(layer, (labels = new Map()));
  const known = labels.get(segmentIndex);
  if (known && !stored[known]) return known;
  labels.delete(segmentIndex);
  let label: number;
  try {
    label = availableLabel(layer, segmentIndex, new Set(labels.values()));
  } catch {
    // The others may never get a segment.
    label = availableLabel(layer, segmentIndex);
  }
  labels.set(segmentIndex, label);
  return label;
}

/** Choose a free label without changing the primary layer. A sparse import
 * can already be using label 1 for segment 27. */
function bindingForEdit(
  segmentation: Segmentation,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  const map = ensureLabelmapState(segmentation);
  if (!map) return;
  const binding =
    map.segmentBindings[segmentIndex] ?? reservedPlace(map, segmentIndex);
  if (binding) return { ...binding };
  const labelmapId = map.primaryLabelmapId;
  const labelValue = promisedLabel(map.labelmaps[labelmapId], segmentIndex);
  return { labelmapId, labelValue };
}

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
