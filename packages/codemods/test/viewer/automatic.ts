import type { Types, PlanarViewport } from '@cornerstonejs/core';
import { annotation, Enums, LengthTool, segmentation } from '@cornerstonejs/tools';

export function viewer(viewport: PlanarViewport) {
  const segmentationId = 'liver';
  return {
    async open(imageIds: string[], points: Types.Point3[]) {
      segmentation.addSegmentations([
        { segmentationId, representation: {
          type: Enums.SegmentationRepresentations.Labelmap, data: { imageIds }
        }, label: 'Liver',
          activeSegmentIndex: 1, segments: { 1: { label: 'Rim' }, 2: { label: 'Core' } } }
      ]);
      // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
      // Only if this viewport needs another type: segmentation.get(segmentationId)?.display.forViewport(viewport).setRepresentation(type)
      LengthTool.hydrate(viewport.id, points, { annotationUID: 'prior' });
      annotation.locking.setAnnotationLocked('prior', true);
    },
    count() {
      return annotation.state.getAnnotations({ toolName: 'Length', FrameOfReferenceUID: viewport.getFrameOfReferenceUID() }).length;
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
