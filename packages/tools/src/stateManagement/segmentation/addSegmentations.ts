import { outsideBatch } from '../batch';
import {
  prepareContourSets,
  registerContourSets,
} from './helpers/importContourSets';
import { triggerSegmentationAdded } from './events/triggerSegmentationAdded';
import { triggerAnnotationsAdded } from '../annotation/helpers/state';
import { selectInitialSegmentations } from '../../display/evaluation';
import { initialEye } from '../../display/settings';
import { collection, guard, segmentationEntry } from '../records';
import { validateMask } from '../segmentationStore';
import type { SegmentationPublicInput } from '../../types/SegmentationStateTypes';
import { defaultSegmentationStateManager } from './SegmentationStateManager';
import { triggerSegmentationModified } from './triggerSegmentationEvents';
import normalizeSegmentationInput from './helpers/normalizeSegmentationInput';

/**
 * It takes a segmentation input and adds it to the segmentation state manager
 * @param segmentationInput - The segmentation to add.
 * @param suppressEvents - If true, the event will not be triggered.
 */
export function addSegmentations(
  segmentationInputArray: SegmentationPublicInput[],
  suppressEvents?: boolean
): boolean {
  outsideBatch();
  const segmentationStateManager = defaultSegmentationStateManager;

  for (const { visible } of segmentationInputArray)
    if (visible !== undefined && typeof visible !== 'boolean')
      throw new TypeError('Expected a boolean for visible');
  const prepared = segmentationInputArray.map(normalizeSegmentationInput);
  const seen = new Set<string>();
  for (const segmentation of prepared) {
    validateMask(segmentation);
    const { segmentationId, collectionId } = segmentation;
    if (
      seen.has(segmentationId) ||
      segmentationStateManager.getSegmentation(segmentationId)
    ) {
      throw new Error('Duplicate segmentation ' + segmentationId);
    }
    if (!guard(collection(collectionId))) return false;
    seen.add(segmentationId);
  }
  const contours = prepared.map(prepareContourSets);
  prepared.forEach((segmentation, i) => {
    const input = segmentationInputArray[i];
    segmentationStateManager.addSegmentation(
      segmentation,
      input.readOnly,
      true
    );
    if (input.visible !== undefined)
      initialEye(segmentationEntry(input.segmentationId), input.visible);
    registerContourSets(contours[i]);
  });
  if (prepared.length) selectInitialSegmentations(suppressEvents);
  if (!suppressEvents) {
    for (const { segmentationId } of prepared) {
      triggerSegmentationAdded(segmentationId);
      triggerSegmentationModified(segmentationId);
    }
    triggerAnnotationsAdded(contours.flat());
  }
  return true;
}

export default addSegmentations;
