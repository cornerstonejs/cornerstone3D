import { segmentation as seg } from '@cornerstonejs/tools';

seg.addSegmentations([
  { segmentationId, representation, config: { label, segments, cachedStats: saved } },
  { segmentationId: 'ct', config: { label: 'CT', }, representation },
]);
const items = [{ segmentationId, config: { segments }, representation }];
seg.addSegmentations(items);
