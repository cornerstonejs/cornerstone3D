type StyledElement = Pick<HTMLElement, 'style'> | null | undefined;

/**
 * Remembers inline styles of elements that a viewport is about to set, and
 * gives the function that puts them back when the viewport ends. An element
 * outlives its viewport: the next one enabled on it draws on the same canvas.
 *
 * @param styles - Each element, or null for one that is not there, with the
 * CSS names of the properties.
 * @returns Puts the remembered values back.
 */
export function keepInlineStyles(
  styles: Array<[StyledElement, string[]]>
): () => void {
  const kept = styles.flatMap(([element, names]) =>
    element
      ? names.map((name) => ({
          style: element.style,
          name,
          value: element.style.getPropertyValue(name),
        }))
      : []
  );

  return () => {
    kept.forEach(({ style, name, value }) => {
      if (value) {
        style.setProperty(name, value);
      } else {
        style.removeProperty(name);
      }
    });
  };
}
