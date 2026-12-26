import { annotation as marks } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';
function paint(viewport: Types.IViewport, toolGroupId: string) {
  marks.config.style.setDefaultToolStyles({ global: { color: 'yellow' } });
  marks.config.style.setViewportToolStyles(viewport.id, { Length: styles });
  marks.config.style.setToolGroupToolStyles(toolGroupId, { CircleROI: style() });
  marks.config.style.setViewportToolStyles(id, { global: styles });
  marks.config.style.setDefaultToolStyles({ global: old, ...styles });
  marks.config.style.setDefaultToolStyles({ Length: old, CircleROI: next });
  marks.config.style.getDefaultToolStyles();
}
