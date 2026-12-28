import { annotation } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

const { config } = annotation;

export function lengthFromDefaults(style) {
  const defaults = annotation.config.style.getDefaultToolStyles();
  annotation.config.style.setDefaultToolStyles({
    Length: { ...defaults.Length, ...style },
  });
}

export function sharedFromDefaults(style) {
  const defaults = annotation.config.style.getDefaultToolStyles();
  annotation.config.style.setDefaultToolStyles({
    global: { ...defaults.global, ...style },
  });
}

export function nested(style) {
  config.style.setDefaultToolStyles({
    global: { ...config.style.getDefaultToolStyles().global, ...style },
  });
}

export function literal() {
  annotation.config.style.setDefaultToolStyles({ global: { color: 'red' } });
}

export function local(viewport: Types.IViewport, style) {
  const styles = annotation.config.style.getViewportToolStyles(viewport.id);
  annotation.config.style.setViewportToolStyles(viewport.id, {
    global: { ...styles.global, ...style },
  });
}
