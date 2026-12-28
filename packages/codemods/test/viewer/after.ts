import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  annotation,
  batch,
  context,
  display,
  Enums,
  LengthTool,
  segmentation,
  unload,
} from '@cornerstonejs/tools';

/** The viewer's choices after reviewing the report for before.ts. */
export function viewer(viewport: PlanarViewport) {
  const view = context.forViewport(viewport);
  const segmentationId = 'liver';
  const query = () => ({
    toolName: 'Length',
    FrameOfReferenceUID: viewport.getFrameOfReferenceUID(),
  });

  return {
    open(imageIds: string[], points: Types.Point3[]) {
      segmentation.addSegmentations([
        {
          segmentationId,
          label: 'Liver',
          activeSegmentIndex: 1,
          segments: { 1: { label: 'Rim' }, 2: { label: 'Core' } },
          representation: {
            type: Enums.SegmentationRepresentations.Labelmap,
            data: { imageIds },
          },
        },
      ]);
      // Display is automatic, and the pane makes its only segmentation the
      // brush target. Select one explicitly only when several qualify.
      // A signed import must remain protected through Undo.
      return LengthTool.hydrate(viewport, points, {
        annotationUID: 'prior',
        readOnly: true,
      });
    },
    count() {
      return annotation.state.getAnnotations(query()).length;
    },
    exportLengths() {
      return annotation.state.getAnnotations(query());
    },
    showOne(segmentIndex: number) {
      const mask = segmentation.get(segmentationId);
      const segment = mask?.segment(segmentIndex);
      if (!mask || !segment) return false;
      return batch(() => {
        mask.display.forViewport(viewport).setVisible(true);
        segment.display.forViewport(viewport).setVisible(true);
      }).ok;
    },
    hideMasks() {
      const rows = view.list('segmentation');
      return batch(() => {
        for (const { target } of rows) {
          segmentation
            .get(target.segmentationId)
            ?.display.forViewport(viewport)
            .setVisible(false);
        }
      }).ok;
    },
    isVisible(annotationUID?: string) {
      return !!annotationUID && !!display.inspect({ annotationUID })?.eye;
    },
    recolor(annotationUID: string) {
      const length = annotation.get(annotationUID);
      if (!length) return;
      batch(() => {
        length.display.resetStyle();
        length.display.setStyle({ color: 'gold' });
      });
    },
    userDelete() {
      return (
        view.check('delete', { segmentationId }).allowed &&
        segmentation.removeSegmentation(segmentationId)
      );
    },
    close() {
      return unload({ annotationUID: 'prior' });
    },
  };
}
