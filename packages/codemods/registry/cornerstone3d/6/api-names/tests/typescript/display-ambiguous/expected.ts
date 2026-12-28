import { segmentation, annotation } from '@cornerstonejs/tools';
import { annotation as another } from 'my-app';

another.visibility.isAnnotationVisible(uid);
function scoped(annotation) { annotation.locking.setAnnotationLocked(uid); }
segmentation.config.visibility.setSegmentIndexVisibility(viewportId, {segmentationId}, 7, false);
segmentation.addSegmentationRepresentations(id, [{segmentationId,config:{colorLUTOrIndex: table}}]);
segmentation.addSegmentations([{segmentationId, representation, config:{...unknown}}]);
segmentation.addSegmentations([{segmentationId, representation, label, config:{label:other}}]);
segmentation.addSegmentations([{segmentationId, representation, config:{unknown:1}}]);
annotation.locking.setAnnotationLocked(...args);
annotation.visibility?.setAnnotationVisibility(uid, visible);
annotation.visibility.setAnnotationVisibility(uid, /* app */ value);
const call = annotation.visibility.setAnnotationVisibility;
app.annotation.visibility.setAnnotationVisibility(uid);
