import { utilities } from '@cornerstonejs/core';
import type {
  Segment,
  Segmentation,
  SegmentationPatch,
} from '../../../types/SegmentationStateTypes';
import { validateMask } from '../../segmentationStore';
import {
  carryPlaces,
  ensureLabelmapState,
  syncLegacyLabelmapData,
} from '../labelmapModel';

/** Build the next snapshot without touching any live rows. Validation can
 * fail in a later item of the same batch. A patch never removes a row. */
export function applySegmentationPatch(
  current: Segmentation,
  patch: SegmentationPatch
): Segmentation {
  const { segments, ...rest } = patch;
  const next: Segmentation = {
    ...current,
    ...rest,
    segments: { ...current.segments },
  };
  if (patch.label !== undefined && patch.labelIsGenerated === undefined)
    next.labelIsGenerated = false;
  let inserted = false;
  for (const [key, fields] of Object.entries(segments ?? {})) {
    const segmentIndex = Number(key);
    const existing = current.segments[segmentIndex];
    if (existing) {
      if (
        fields.segmentUID !== undefined &&
        fields.segmentUID !== existing.segmentUID
      ) {
        throw new Error(
          'Remove the existing segment before replacing its segmentUID'
        );
      }
      if (fields.locked !== undefined && fields.locked !== existing.locked) {
        throw new Error(
          'Use the segment’s lock() or unlock() to change an existing lock'
        );
      }
    } else {
      inserted = true;
    }
    next.segments[key] = {
      label: 'Segment ' + key,
      locked: false,
      cachedStats: {},
      ...existing,
      ...fields,
      segmentIndex: fields.segmentIndex ?? segmentIndex,
      segmentUID:
        existing?.segmentUID ?? fields.segmentUID ?? utilities.uuidv4(),
    } as Segment;
  }
  if (inserted) {
    const order = [
      ...(patch.segmentOrder ??
        current.segmentOrder ??
        Object.keys(current.segments).map(Number)),
    ];
    for (const key of Object.keys(next.segments).map(Number)) {
      if (key > 0 && !order.includes(key)) order.push(key);
    }
    next.segmentOrder = order;
  }
  validateMask(next);
  if (
    next.representationData?.Labelmap &&
    (inserted || patch.representationData || patch.segmentOrder)
  ) {
    // The labelmap normalizer creates bindings and may change the layer maps.
    const { Labelmap } = next.representationData;
    const copy = utilities.deepClone(Labelmap);
    if (Labelmap === current.representationData?.Labelmap)
      carryPlaces(Labelmap, copy);
    next.representationData = { ...next.representationData, Labelmap: copy };
    ensureLabelmapState(next);
    syncLegacyLabelmapData(next);
  }
  return next;
}
