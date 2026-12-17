import { annotation, segmentation } from '@cornerstonejs/tools';
annotation.visibility.setAnnotationVisibility('prior', false);
annotation.state.addAnnotation(prior);
const a = annotation.state.getAnnotation('prior');
a.isVisible = true;
a.isLocked = false;
const m = segmentation.state.getSegmentation(mask);
m.segments[1].locked = true;
const segment = m.segments[i];
segment.locked = false;
app.isVisible = true;
globalStore.getAnnotation(id).isLocked = true;
function unrelated(annotation) {
  annotation.state.getAnnotation(id).isVisible = true;
}
