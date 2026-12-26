import { display, segmentation } from '@cornerstonejs/tools';

display.setReadOnly({ collectionId: 'signed' }, true);
segmentation.addSegmentations(records);
display.unload({ annotationUID });
const item = { segmentationId };
display.unload(item);
const pending = { collectionId };
display.setReadOnly(pending, true);
