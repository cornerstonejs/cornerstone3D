import type { Types } from '@cornerstonejs/core';
import { annotation, Enums, LengthTool, segmentation } from '@cornerstonejs/tools';

export function viewer(viewport: Types.IStackViewport) {
  const segmentationId = 'liver';
  return {
    async open(imageIds: string[], points: Types.Point3[]) {
      segmentation.addSegmentations([
        { segmentationId, representation: {
          type: Enums.SegmentationRepresentations.Labelmap, data: { imageIds }
        }, config: {
          label: 'Liver',
          segments: { 1: { label: 'Rim', active: true }, 2: { label: 'Core', active: false } }
        } }
      ]);
      await segmentation.addSegmentationRepresentations(viewport.id, [
        { segmentationId, type: Enums.SegmentationRepresentations.Labelmap },
      ]);
      LengthTool.hydrate(viewport.id, points, { annotationUID: 'prior' });
      annotation.locking.setAnnotationLocked('prior', true);
    },
    count() {
      return annotation.state.getNumberOfAnnotations('Length', viewport.getFrameOfReferenceUID());
    },
    exportLengths() {
      return annotation.state.getAnnotations('Length', viewport.element);
    },
    showOne(index: number) {
      segmentation.config.visibility.setSegmentIndexVisibility(viewport.id, { segmentationId }, index, true);
    },
    hideMasks() {
      segmentation.removeSegmentationRepresentations(viewport.id, {});
    },
    isVisible(uid?: string) {
      return uid && annotation.visibility.isAnnotationVisible(uid);
    },
    recolor(uid: string) {
      annotation.config.style.setAnnotationStyles(uid, { color: 'gold' });
    },
    userDelete() {
      segmentation.removeSegmentation(segmentationId);
    },
    close() {
      annotation.state.removeAnnotation('prior');
    },
  };
}
