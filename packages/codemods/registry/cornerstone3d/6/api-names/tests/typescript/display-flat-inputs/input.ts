import { annotation, segmentation, Types as CST } from '@cornerstonejs/tools';

const mask = { segmentationId: 'ct' };
const input = { ...mask, collectionId: 'review', representation };
segmentation.addSegmentations([input]);
show(input);
segmentation.addSegmentations([{ ...mask, label: 'kidney', segments: { 1: {} }, representation }]);
segmentation.addSegmentations(['ct', 'pt'].map(segmentationId => ({ segmentationId, representation })));
function register(record: CST.SegmentationPublicInput) {
  segmentation.addSegmentations([record]);
}
segmentation.addSegmentations([{ ...unknown, representation }]);
segmentation.addSegmentations([{ ...mask, config: { label: 'must review' }, representation }]);
const read = annotation.state.getAnnotation(uid);
const visible = read?.isVisible ?? false;
const locked = annotation.state.getAnnotation(uid)?.isLocked ?? false;
if (read.isLocked === locked) notify(visible);
read.isLocked = false;
read.isVisible ||= true;
