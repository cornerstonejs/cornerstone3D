import { display, annotation as mark, segmentation as masks } from '@cornerstonejs/tools';

display.setVisible({ annotationUID: lineId }, false);
display.setLocked({ annotationUID: lineId }, true);
const wasLocked = (display.inspect({ annotationUID: lineId })?.locked ?? false);
const visible = display.inspect({ annotationUID: lineId })?.eye;
display.setLocked({ segmentationId: maskId, segmentIndex: index }, value);
const held = (display.inspect({ segmentationId: maskId, segmentIndex: index })?.locked ?? false);
