import {
  display as ui,
  segmentation as masks,
  annotation,
  context,
} from '@cornerstonejs/tools';

export function show(viewport, annotationUID, segmentationId, segmentIndex) {
  const view = context.forViewport(viewport);
  view.configure({ editing: false });
  annotation.get(annotationUID)?.display.setVisible(false);
  annotation.get(annotationUID)?.display.forViewport(viewport).resetVisibility();
  annotation.setDefaultStyle('Length', { color: 'yellow' });
  masks.get(segmentationId)?.segment(segmentIndex)?.display.forViewport(viewport).setStyle({ color: 'red' });
  masks.get(segmentationId)?.display.forViewport(viewport).resetStyle(undefined, 'Contour');
  masks.get(segmentationId)?.display.forViewport(viewport).setRepresentation('Contour');
  masks.get(segmentationId)?.display.forViewport(viewport).resetRepresentation();
  const color = masks.get(segmentationId)?.segment(segmentIndex)?.display.forViewport(viewport).getColor();
  masks.get(segmentationId)?.display.forViewport(viewport).resetVisibility();
  ui.addScopeKey('study', rule);
  return [color, ui.inspect({ annotationUID })];
}
