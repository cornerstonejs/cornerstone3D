import { display } from '@cornerstonejs/tools';

export function migrate(viewport: import('@cornerstonejs/core').Types.IViewport) {
  const local = display.forViewport(viewport);
  local.setStyle('Labelmap', { fillAlpha: display.getStyle('Labelmap').fillAlpha });
  local.setStyle('Contour', { outlineWidth: local.getStyle('Contour').outlineWidth });
  local.setStyle('Labelmap', { fillAlpha: local.snapshot().representation === 'Labelmap' ? 0.4 : 0.6 });
  local.setStyle('Labelmap', { useSliceRendering: true, fillAlpha: display.getStyle('Labelmap').fillAlpha });
  return local.list('measurement');
}
