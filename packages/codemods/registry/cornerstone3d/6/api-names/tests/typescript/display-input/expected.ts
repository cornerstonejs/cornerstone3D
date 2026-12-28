import { segmentation as seg } from '@cornerstonejs/tools';

seg.addSegmentations([
  { segmentationId, representation, label, segments, cachedStats: saved },
  { segmentationId: 'ct', label: 'CT', representation },
]);
const items = [{ segmentationId, segments, representation }];
seg.addSegmentations(items);
