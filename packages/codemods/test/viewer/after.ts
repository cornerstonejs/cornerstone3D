import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  annotation,
  display,
  Enums,
  LengthTool,
  segmentation,
  unload,
} from '@cornerstonejs/tools';

/** The viewer's choices after reviewing the report for before.ts. */
export function viewer(viewport: PlanarViewport) {
  const view = display.forViewport(viewport);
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
      // The mask uses the default representation on eligible viewports.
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
      return view.setVisible(
        [{ segmentationId }, { segmentationId, segmentIndex }],
        true
      );
    },
    hideMasks() {
      // Keep the rows available in the viewer's panel.
      return view.setVisible(
        view.list('segmentation').map((row) => row.target),
        false
      );
    },
    isVisible(annotationUID?: string) {
      return !!annotationUID && !!display.inspect({ annotationUID })?.eye;
    },
    recolor(annotationUID: string) {
      display.setStyle({ annotationUID }, null);
      display.setStyle({ annotationUID }, { color: 'gold' });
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
