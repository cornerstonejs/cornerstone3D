import { annotation as marks, context } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';
function paint(viewport: Types.IViewport, toolGroupId: string) {
  marks.setDefaultStyle({ color: 'yellow' });
  context.forViewport(viewport).setDefaultStyle({ toolName: "Length" }, styles);
  marks.config.style.setToolGroupToolStyles(toolGroupId, { CircleROI: style() });
  marks.config.style.setViewportToolStyles(id, { global: styles });
  marks.config.style.setDefaultToolStyles({ global: old, ...styles });
  marks.config.style.setDefaultToolStyles({ Length: old, CircleROI: next });
  marks.config.style.getDefaultToolStyles();
}
