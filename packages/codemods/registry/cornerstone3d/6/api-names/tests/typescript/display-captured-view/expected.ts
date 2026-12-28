import { display } from '@cornerstonejs/tools';
export function setup(viewport, context) {
  const pane = display.forViewport(viewport);
  const { display: local } = item;
  pane.setVisible([{ segmentationId }], false);
  pane.setStyle({ toolName: 'Length', toolGroupId }, style);
  pane.setStyle({ collectionId }, style);
  pane.setVisible({ annotationUID }, compute());
  pane.setStyle({ segmentationId }, { color: getColor() });
  pane.update({ editing: false });
  pane.setStyle('Labelmap', { fillAlpha: 0.3 });
  return (viewport) => {
    pane.setVisible({ segmentationId }, true);
    item.display.forViewport(viewport).setVisible(true);
    local.forViewport(viewport);
    context.forViewport(viewport);
  };
}
function other(display, viewport) {
  return display.forViewport(viewport);
}
