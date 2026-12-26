import { display } from '@cornerstonejs/tools';
export function getViewportDisplay(viewport) {
  return display.forViewport(viewport);
}
export function hide(viewport, target) {
  const view = getViewportDisplay(viewport);
  view.setVisible(target, false);
}
