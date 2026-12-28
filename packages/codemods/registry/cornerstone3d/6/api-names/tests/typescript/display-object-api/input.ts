import { display as ui, segmentation as masks } from '@cornerstonejs/tools';

export function show(viewport, annotationUID, segmentationId, segmentIndex) {
  const view = ui.forViewport(viewport);
  view.configure({ editing: false });
  ui.setVisible({ annotationUID }, false);
  view.setVisible({ annotationUID }, null);
  ui.setStyle({ toolName: 'Length' }, { color: 'yellow' });
  view.setStyle({ segmentationId, segmentIndex }, { color: 'red' });
  view.setStyle({ segmentationId }, null, 'Contour');
  view.setRepresentation({ segmentationId }, 'Contour');
  ui.forViewport(viewport).setRepresentation({ segmentationId }, null);
  const color = view.getSegmentColor({ segmentationId, segmentIndex });
  masks.get(segmentationId)?.display.forViewport(viewport).resetVisibility();
  ui.addScopeKey('study', rule);
  return [color, ui.inspect({ annotationUID })];
}
