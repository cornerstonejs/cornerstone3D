import { display, annotation as mark, segmentation as masks } from '@cornerstonejs/tools';

display.setVisible({ annotationUID: lineId }, false);
mark.locking.setAnnotationLocked(lineId);
const wasLocked = mark.locking.isAnnotationLocked(lineId);
const visible = mark.visibility.isAnnotationVisible(lineId);
masks.segmentLocking.setSegmentIndexLocked(maskId, index, value);
const held = masks.segmentLocking.isSegmentIndexLocked(maskId, index);
