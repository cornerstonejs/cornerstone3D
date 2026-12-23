import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation, Segment, Segmentation } from '../../../types';
import type { SegmentTarget, SegmentationTarget } from '../../../display/types';
import {
  attach,
  destinationEntry,
  detach,
  getEntry,
  keepPlace,
  rejectChange,
  segmentationEntry,
} from '../../records';
import { syncSegments } from '../../segmentationStore';
import { drawnRow } from '../drawnRows';
import { insertSegment, takeSegment } from '../segmentRow';
import { makePlace } from '../../../utilities/segmentation/separateLayers';
import { editable } from './contourEdits';

/** Call after computing and checking the entire operation. The row and its
 * contents share a lifetime on undo, including when the index is reused. A row
 * that came with the `stroke` is a part of this edit too. */
export function contourDestination(
  to: SegmentTarget | SegmentationTarget,
  viewport?: Types.IViewport,
  {
    stroke,
    ...properties
  }: Partial<Pick<Segment, 'color' | 'label'>> & { stroke?: Annotation } = {}
) {
  const { segmentationId } = to;
  const parent = segmentationEntry(segmentationId);
  if (!parent) return rejectChange('noTarget', to, viewport);
  const mask = () => parent.data() as Segmentation;
  const segmentIndex =
    to.segmentIndex ??
    Math.max(0, ...Object.keys(mask().segments).map(Number)) + 1;
  const target = { segmentationId, segmentIndex };
  const existing = getEntry(target);
  const created = !existing || (!!stroke && drawnRow(stroke) === existing);
  if (!editable(existing ? target : { segmentationId }, viewport)) return false;
  const record: Segment = existing
    ? (existing.data() as Segment)
    : {
        segmentIndex,
        segmentUID: utilities.uuidv4(),
        label: properties.label ?? 'Segment ' + segmentIndex,
        color: properties.color,
        locked: false,
        cachedStats: {},
      };
  if (!existing) {
    makePlace(destinationEntry(target));
    insertSegment(mask(), record);
    syncSegments(parent);
  }
  const entry = getEntry(target);
  // Undo of this edit frees the number again for an older delete.
  if (created) keepPlace(entry);
  return {
    target,
    entry,
    created,
    restore() {
      if (!created) return;
      insertSegment(mask(), record);
      attach(entry);
    },
    remove() {
      if (!created) return;
      takeSegment(mask(), segmentIndex);
      detach(entry, true);
    },
  };
}
