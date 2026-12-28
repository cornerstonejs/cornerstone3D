import { segmentation, context } from '@cornerstonejs/tools';

export function migrate(viewport: import('@cornerstonejs/core').Types.IViewport) {
  const local = context.forViewport(viewport);
  local.setDefaultStyle('Labelmap', { fillAlpha: segmentation.getDefaultStyle('Labelmap').fillAlpha });
  local.setDefaultStyle('Contour', { outlineWidth: local.getDefaultStyle('Contour').outlineWidth });
  local.setDefaultStyle('Labelmap', { fillAlpha: local.snapshot().defaultRepresentation === 'Labelmap' ? 0.4 : 0.6 });
  local.setDefaultStyle('Labelmap', { fillAlpha: segmentation.getDefaultStyle('Labelmap').fillAlpha });
  return local.list('annotation');
}
