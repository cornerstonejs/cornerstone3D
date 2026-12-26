import uuidv4 from '../../utilities/uuidv4';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * The SVG filter that gives one slide or one video its window and its white
 * balance (`getMediaColorMatrix`).
 *
 * The filter is an element beside the picture and not a `data:` URL: Safari
 * ignores a filter of a URL, and a page whose Content Security Policy has no
 * `data:` images blocks it in every browser. A reference to it, `url(#id)`, is
 * looked up in the document or the shadow root of the picture, so the filter
 * moves with the pane that holds both. It is there only while it is in use, and
 * each one has an id of its own: panes share nothing, and Safari, which goes on
 * drawing a filter that left when another comes under its id, takes the new one.
 *
 * @internal
 */
export default class MediaColorFilter {
  private id = '';
  private svg?: SVGSVGElement;
  private matrix?: SVGFEColorMatrixElement;

  /**
   * @param picture - The element that the browser draws the picture in. The
   * filter goes to the end of its parent, after the layers of the tools.
   */
  constructor(private readonly picture: Element) {}

  /**
   * Shows the matrix on the elements of the picture, or none with undefined.
   *
   * @param targets - The elements to filter.
   * @param matrix - The matrix that `getMediaColorMatrix` gives.
   * @param more - CSS filters to apply after it.
   */
  apply(
    targets: Iterable<HTMLElement>,
    matrix: number[] | undefined,
    more = ''
  ): void {
    if (matrix) {
      this.attach().setAttribute('values', matrix.join(' '));
    }

    const filter = [matrix && `url(#${this.id})`, more]
      .filter(Boolean)
      .join(' ');

    for (const target of targets) {
      target.style.filter = filter;
    }

    // Firefox hides an element whose filter is missing, so it goes last.
    if (!matrix) {
      this.dispose();
    }
  }

  /** Takes the filter out of the document. The picture must go with it. */
  dispose(): void {
    this.svg?.remove();
    this.svg = undefined;
    this.matrix = undefined;
  }

  /** The matrix element of the filter, in the parent of the picture. */
  private attach(): SVGFEColorMatrixElement {
    if (!this.svg) {
      const { ownerDocument } = this.picture;
      const svg = ownerDocument.createElementNS(SVG_NAMESPACE, 'svg');
      const filter = ownerDocument.createElementNS(SVG_NAMESPACE, 'filter');
      const matrix = ownerDocument.createElementNS(
        SVG_NAMESPACE,
        'feColorMatrix'
      );

      // Without a size, and not `display: none`, which turns the filter off in
      // some browsers.
      svg.setAttribute('aria-hidden', 'true');
      Object.assign(svg.style, {
        position: 'absolute',
        width: '0',
        height: '0',
        overflow: 'hidden',
        pointerEvents: 'none',
      });
      this.id = `cornerstone-color-${uuidv4()}`;
      filter.id = this.id;
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      matrix.setAttribute('type', 'matrix');
      filter.append(matrix);
      svg.append(filter);
      this.svg = svg;
      this.matrix = matrix;
    }

    if (this.svg.parentNode !== this.picture.parentNode) {
      this.picture.parentNode?.appendChild(this.svg);
    }

    return this.matrix;
  }
}
