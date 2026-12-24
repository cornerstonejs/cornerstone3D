import { annotation } from '@cornerstonejs/tools';

export function initTools(annotationStyle) {
  const defaultStyles = { global: annotation.getDefaultStyle() };
  annotation.setDefaultStyle({
      ...defaultStyles.global,
      ...annotationStyle,
    });
}

export function styleOf(annotationStyle) {
  return {
    ...annotation.getDefaultStyle(),
    ...annotationStyle,
  };
}
