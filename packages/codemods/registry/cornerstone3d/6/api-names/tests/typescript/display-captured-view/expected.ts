import { context as cornerstoneContext } from '@cornerstonejs/tools';
export function setup(viewport, context) {
  const pane = cornerstoneContext.forViewport(viewport);
  const { display: local } = item;
  pane.setVisible([{ segmentationId }], false);
  pane.setStyle({ toolName: 'Length', toolGroupId }, style);
  pane.setStyle({ collectionId }, style);
  pane.setVisible({ annotationUID }, compute());
  pane.setStyle({ segmentationId }, { color: getColor() });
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
