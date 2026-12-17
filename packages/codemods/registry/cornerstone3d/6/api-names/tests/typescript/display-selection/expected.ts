import { segmentation as seg } from '@cornerstonejs/tools';
seg.addSegmentations([
  { segmentationId, representation, label, activeSegmentIndex: 2, segments: { 1: { label }, 2: { label } } },
  { segmentationId, representation, activeSegmentIndex: 5, segments: { '5': {}, 7: {locked:true} } },
  { segmentationId, representation, segments: { 1: {active:true}, 2: {active:true} } },
  { segmentationId, representation, config: { segments: { [index]: {active:true} } } },
  { segmentationId, representation, config: { segments: { 3: {active:choose()} } } },
  { segmentationId, representation, activeSegmentIndex: 1, segments: { 3: {active:true} } },
  { segmentationId, representation, segments: { 3: {active:true}, ...other } },
]);
