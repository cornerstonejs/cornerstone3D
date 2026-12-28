import { segmentation as seg } from '@cornerstonejs/tools';
seg.addSegmentations([
  { segmentationId, representation, config: { label, segments: { 1: { active: false, label }, 2: { label, active: true } } } },
  { segmentationId, representation, segments: { '5': {active:true}, 7: {locked:true} } },
  { segmentationId, representation, segments: { 1: {active:true}, 2: {active:true} } },
  { segmentationId, representation, config: { segments: { [index]: {active:true} } } },
  { segmentationId, representation, config: { segments: { 3: {active:choose()} } } },
  { segmentationId, representation, activeSegmentIndex: 1, segments: { 3: {active:true} } },
  { segmentationId, representation, segments: { 3: {active:true}, ...other } },
]);
