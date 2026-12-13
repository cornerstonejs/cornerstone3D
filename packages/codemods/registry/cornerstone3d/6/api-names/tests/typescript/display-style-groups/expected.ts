import { display, annotation as marks } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';
function paint(viewport: Types.IViewport, toolGroupId: string) {
  display.setStyle({ toolName: '*' }, { color: 'yellow' });
  display.forViewport(viewport).setStyle({ toolName: "Length" }, styles);
  display.setStyle({ toolName: "CircleROI", toolGroupId }, style());
  marks.config.style.setViewportToolStyles(id, { global: styles });
  marks.config.style.setDefaultToolStyles({ global: old, ...styles });
  marks.config.style.setDefaultToolStyles({ Length: old, CircleROI: next });
  marks.config.style.getDefaultToolStyles();
}
