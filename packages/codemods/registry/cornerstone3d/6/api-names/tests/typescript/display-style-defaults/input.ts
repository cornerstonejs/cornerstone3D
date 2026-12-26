import { annotation } from '@cornerstonejs/tools';

export function initTools(annotationStyle) {
  const defaultStyles = annotation.config.style.getDefaultToolStyles();
  annotation.config.style.setDefaultToolStyles({
    global: {
      ...defaultStyles.global,
      ...annotationStyle,
    },
  });
}

export function styleOf(annotationStyle) {
  return {
    ...annotation.config.style.getDefaultToolStyles().global,
    ...annotationStyle,
  };
}
