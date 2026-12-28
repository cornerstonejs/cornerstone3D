import type { Annotation } from '../../types/AnnotationTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { detach, isCurrent, keepPlace, type Entry } from '../records';
import { takeSegment } from './segmentRow';
import { triggerSegmentationModified } from './triggerSegmentationEvents';

/** The segment that came with an unfinished drawing. */
const rows = new WeakMap<Annotation, Entry>();

export function keepDrawnRow(drawing: Annotation, segment: Entry) {
  rows.set(drawing, segment);
}

/** The step that stores the drawing creates this segment too. */
export const drawnRow = (drawing: Annotation) => rows.get(drawing);

/** The drawing is over. When nothing was stored, its number is free again, also
 * for a segment that was deleted there before. */
export function dropDrawnRow(drawing: Annotation) {
  const entry = rows.get(drawing);
  rows.delete(drawing);
  if (!isCurrent(entry) || entry.children.size) return;
  const { segmentationId, segmentIndex } = entry.target;
  takeSegment(entry.parent.data() as Segmentation, segmentIndex);
  keepPlace(entry);
  detach(entry, true);
  triggerSegmentationModified(segmentationId);
}
