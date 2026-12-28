import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import getMediaColorMatrix from '../src/RenderingEngine/Viewports/mediaColorMatrix';
import MediaColorFilter from '../src/RenderingEngine/Viewports/MediaColorFilter';

// The picture of the filter on the screen is covered in
// `tests/vitest-browser/mediaColor.browser.test.ts`.

const grey = (value) => [value, value, value];

/** What a matrix makes of a colour of 0 to 255, as `feColorMatrix` does. */
function apply(matrix, color) {
  if (!matrix) {
    return color;
  }

  return color.map((_, channel) => {
    const row = matrix.slice(channel * 5, channel * 5 + 5);
    const sum = [...color, 255].reduce(
      (total, input, index) => total + (row[index] * input) / 255,
      row[4]
    );

    return Math.round(Math.min(Math.max(sum, 0), 1) * 255);
  });
}

describe('The colour matrix of a slide or a video', () => {
  it.each([
    [{ lower: 0, upper: 255 }, [25, 90, 160, 230]],
    [{ lower: 50, upper: 200 }, [0, 68, 187, 255]],
    [{ lower: 100, upper: 150 }, [0, 0, 255, 255]],
    [{ lower: -100, upper: 300 }, [80, 121, 166, 210]],
    [{ lower: 90, upper: 90 }, [0, 0, 255, 255]],
    [{ lower: 90, upper: 20 }, [0, 0, 255, 255]],
  ])('maps the window %j to black and white', (voiRange, expected) => {
    const matrix = getMediaColorMatrix(voiRange);

    [25, 90, 160, 230].forEach((value, index) =>
      expect(apply(matrix, grey(value))).toEqual(grey(expected[index]))
    );
  });

  it('makes the average white equal in all channels, before the window', () => {
    const white = [255, 200, 100];
    const balance = getMediaColorMatrix(undefined, white);
    const both = getMediaColorMatrix({ lower: 50, upper: 200 }, white);

    expect(apply(balance, white)).toEqual(grey(255));
    expect(apply(balance, [51, 40, 20])).toEqual(grey(51));
    expect(apply(both, [160, 160 * (200 / 255), 160 * (100 / 255)])).toEqual(
      grey(187)
    );
  });

  it('is undefined when nothing changes', () => {
    expect(getMediaColorMatrix()).toBeUndefined();
    expect(getMediaColorMatrix({ lower: 0, upper: 255 })).toBeUndefined();
    expect(getMediaColorMatrix(undefined, [180, 180, 180])).toBeUndefined();
  });

  it.each([
    [[0, 0, 0]],
    [[255, 0, 255]],
    [[255, NaN, 255]],
    [[255, Infinity, 255]],
    [[255, -10, 255]],
    [[255, '1"/><script>', 255]],
  ])('keeps the window and ignores the white %j', (white) => {
    const voiRange = { lower: 50, upper: 200 };

    expect(getMediaColorMatrix(voiRange, white)).toEqual(
      getMediaColorMatrix(voiRange)
    );
    expect(getMediaColorMatrix(undefined, white)).toBeUndefined();
  });

  it('has only finite numbers, and none that Firefox cannot hold', () => {
    const matrix = getMediaColorMatrix({ lower: 120, upper: 120 });

    matrix.forEach((value) => expect(Number.isFinite(value)).toBe(true));
    expect(Math.max(...matrix)).toBeLessThanOrEqual(255);
  });
});

describe('The colour filter of a slide or a video', () => {
  const MATRIX = getMediaColorMatrix({ lower: 50, upper: 200 });
  const OTHER = getMediaColorMatrix({ lower: 100, upper: 150 });
  let layer;
  let picture;
  let filter;

  const filters = (root = document) => [...root.querySelectorAll('filter')];
  const valuesOf = (element) =>
    element.querySelector('feColorMatrix').getAttribute('values');

  /** The filter that the style of an element names, in its own document. */
  function filterOf(element) {
    const [, id] = element.style.filter.match(/url\("?#([^")]+)"?\)/);

    return element.getRootNode().getElementById(id);
  }

  beforeEach(() => {
    layer = document.createElement('div');
    picture = document.createElement('video');
    layer.append(
      picture,
      document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    );
    document.body.append(layer);
    filter = new MediaColorFilter(picture);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('is in the document only while a matrix is on', () => {
    expect(filters()).toHaveLength(0);
    filter.apply([picture], undefined);
    expect(filters()).toHaveLength(0);
    expect(picture.style.filter).toBe('');

    filter.apply([picture], MATRIX);
    expect(filters()).toHaveLength(1);
    expect(valuesOf(filterOf(picture))).toBe(MATRIX.join(' '));

    filter.apply([picture], undefined);
    expect(filters()).toHaveLength(0);
    expect(picture.style.filter).toBe('');
    expect(layer.children).toHaveLength(2);
  });

  it('comes back under a new id, for Safari draws the old one under the same', () => {
    filter.apply([picture], MATRIX);

    const { filter: style } = picture.style;

    filter.apply([picture], undefined);
    filter.apply([picture], OTHER);
    expect(picture.style.filter).not.toBe(style);
    expect(valuesOf(filterOf(picture))).toBe(OTHER.join(' '));
  });

  it('is never missing while a style names it, for Firefox hides the picture then', () => {
    const observer = new MutationObserver(() => undefined);
    const steps = () =>
      observer
        .takeRecords()
        .map(({ type, target }) => (target === picture ? 'style' : type));

    observer.observe(layer, {
      attributes: true,
      attributeFilter: ['style'],
      childList: true,
      subtree: true,
    });
    filter.apply([picture], MATRIX);
    expect(steps()).toEqual(['childList', 'style']);
    filter.apply([picture], undefined);
    expect(steps()).toEqual(['style', 'childList']);
    observer.disconnect();
  });

  it('changes its values in place', () => {
    filter.apply([picture], MATRIX);

    const [element] = filters();
    const { filter: style } = picture.style;

    filter.apply([picture], OTHER);
    expect(filters()).toEqual([element]);
    expect(picture.style.filter).toBe(style);
    expect(valuesOf(element)).toBe(OTHER.join(' '));
  });

  it('goes before the other filters, which work without it too', () => {
    filter.apply([picture], MATRIX, 'invert(1)');
    expect(picture.style.filter).toMatch(/^url\(.*\) invert\(1\)$/);
    filter.apply([picture], undefined, 'invert(1)');
    expect(picture.style.filter).toBe('invert(1)');
    expect(filters()).toHaveLength(0);
  });

  it('comes after the layers of the pane, so that the first svg stays the first', () => {
    const [drawings] = layer.querySelectorAll('svg');

    filter.apply([picture], MATRIX);
    expect(layer.querySelector('svg')).toBe(drawings);
    expect(layer.lastElementChild).toBe(filters()[0].parentNode);
    expect(picture.nextElementSibling).toBe(drawings);
  });

  it('takes no room and no input, whatever the style sheet of the page says of an svg', () => {
    const style = document.createElement('style');

    style.textContent = 'svg { width: 100%; height: 100%; position: static }';
    document.head.append(style);
    filter.apply([picture], MATRIX);
    expect(getComputedStyle(filters()[0].parentNode)).toMatchObject({
      position: 'absolute',
      width: '0px',
      height: '0px',
      pointerEvents: 'none',
    });
    style.remove();
  });

  it('has an id of its own, and does not touch those of others', () => {
    const second = document.createElement('video');

    layer.prepend(second);

    const other = new MediaColorFilter(second);

    filter.apply([picture], MATRIX);
    other.apply([second], OTHER);
    expect(new Set(filters().map(({ id }) => id)).size).toBe(2);
    filter.dispose();
    expect(valuesOf(filterOf(second))).toBe(OTHER.join(' '));
    other.dispose();
    other.dispose();
    expect(filters()).toHaveLength(0);
  });

  it('is made in the document and the shadow root of its picture', () => {
    const frame = document.createElement('iframe');

    document.body.append(frame);

    const inFrame = frame.contentDocument.createElement('video');

    frame.contentDocument.body.append(inFrame);
    new MediaColorFilter(inFrame).apply([inFrame], MATRIX);
    expect(filters(frame.contentDocument)).toHaveLength(1);
    expect(filters(frame.contentDocument)[0].ownerDocument).toBe(
      frame.contentDocument
    );

    const root = layer.attachShadow({ mode: 'open' });
    const inShadow = document.createElement('video');

    root.append(inShadow);
    new MediaColorFilter(inShadow).apply([inShadow], MATRIX);
    expect(filters(root)).toHaveLength(1);
    expect(filterOf(inShadow)).toBe(filters(root)[0]);
    expect(filters()).toHaveLength(0);
  });

  it('follows a picture that went to another parent at the next change', () => {
    const elsewhere = document.createElement('div');

    document.body.append(elsewhere);
    filter.apply([picture], MATRIX);
    elsewhere.append(picture);
    filter.apply([picture], OTHER);
    expect(filters()).toHaveLength(1);
    expect(elsewhere.contains(filters()[0])).toBe(true);
  });
});
