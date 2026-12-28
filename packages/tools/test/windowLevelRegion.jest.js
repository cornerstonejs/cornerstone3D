import { getEnabledElement, utilities } from '@cornerstonejs/core';
import WindowLevelRegionTool from '../src/tools/WindowLevelRegionTool';
import { windowLevel } from '../src/utilities/voi';
import { getRegionPixels } from '../src/utilities/voi/windowlevel/getRegionPixels';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

const { extractWindowLevelRegionToolData, getLuminanceFromRegion } =
  windowLevel;

/** The corners of a rectangle, as the handles of the tool order them. */
const cornersOf = ([left, top], [right, bottom], degrees = 0) => {
  const [cos, sin] = [Math.cos, Math.sin].map((f) =>
    f((degrees * Math.PI) / 180)
  );

  return [
    [left, top],
    [right, top],
    [left, bottom],
    [right, bottom],
  ].map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
};

/** The pixels of a region as `column,row`. */
const pixelsOf = ({ x, y, width, height, isInRegion }) =>
  Array.from({ length: width * height }, (_, n) => [
    x + (n % width),
    y + Math.floor(n / width),
  ])
    .filter(([column, row]) => isInRegion?.(column, row) ?? true)
    .map(String);

describe('getRegionPixels', () => {
  it.each([
    // Pixel 2 reaches from 1.5 to 2.5.
    [
      [2.4, 1],
      [4.6, 1.2],
      ['2,1', '3,1', '4,1', '5,1'],
    ],
    [
      [2.6, 1],
      [4.4, 1.2],
      ['3,1', '4,1'],
    ],
    // Drawn from the lower right to the upper left.
    [
      [4.4, 2],
      [2.6, 1],
      ['3,1', '4,1', '3,2', '4,2'],
    ],
    // Within one pixel, as after a click or far zoomed in.
    [[3, 2], [3, 2], ['3,2']],
    [[2.9, 1.9], [3.1, 2.1], ['3,2']],
    // Over the edge of an image of 8 columns and 6 rows, and beside it.
    [
      [-3, -3],
      [1.2, 0.2],
      ['0,0', '1,0'],
    ],
    [[6.8, 4.8], [30, 30], ['7,5']],
    [[-9, 1], [-3, 4], []],
    [[9, 1], [12, 4], []],
  ])('from %j to %j is %j', (from, to, expected) => {
    expect(pixelsOf(getRegionPixels(cornersOf(from, to), 8, 6))).toEqual(
      expected
    );
  });

  it.each([10, 30, 45, 80, 200])(
    'is every pixel that a rectangle turned by %d degrees touches',
    (degrees) => {
      const [from, to] = [
        [-6.3, -3.1],
        [5.2, 4.4],
      ];
      const corners = cornersOf(from, to, degrees).map(([x, y]) => [
        x + 15,
        y + 15,
      ]);
      const pixels = pixelsOf(getRegionPixels(corners, 32, 32));
      const [origin, right, down] = corners;
      const touched = new Set();
      const steps = 400;

      for (let a = 0; a <= steps; a++) {
        for (let b = 0; b <= steps; b++) {
          touched.add(
            String(
              origin.map((value, n) =>
                Math.round(
                  value +
                    ((right[n] - value) * a) / steps +
                    ((down[n] - value) * b) / steps
                )
              )
            )
          );
        }
      }

      // The walk can pass by a corner that it touches, and never finds more.
      expect(pixels).toEqual(expect.arrayContaining([...touched]));
      expect(pixels.length - touched.size).toBeLessThanOrEqual(1);
    }
  );

  it('stays a line for a line drawn on a turned view', () => {
    const corners = cornersOf([0, 0], [10, 0], 30);

    // The box around it has 10 x 6 pixels.
    expect(pixelsOf(getRegionPixels(corners, 32, 32)).length).toBeLessThan(18);
  });
});

describe('getLuminanceFromRegion', () => {
  const imageOf = (scalarData, color, columns = 3, rows = 2) => ({
    scalarData,
    color,
    columns,
    rows,
  });

  it('reads the rows and columns of a grey image', () => {
    expect(
      getLuminanceFromRegion(imageOf([1, 2, 3, 4, 5, 6], false), 1, 0, 2, 2)
    ).toEqual([2, 3, 5, 6]);
  });

  it.each([3, 4])('reads a colour image of %d values per pixel', (size) => {
    const pixels = Array.from({ length: 6 }, (_, n) =>
      [10 * n, 20 * n, 30 * n, 255].slice(0, size)
    );

    const values = getLuminanceFromRegion(
      imageOf(pixels.flat(), true),
      1,
      1,
      2,
      1
    );

    expect(values).toHaveLength(2);
    values.forEach((value, n) =>
      expect(value).toBeCloseTo((2.126 + 14.304 + 2.166) * (n + 4), 5)
    );
  });

  it('leaves out other pixels, and those without a number', () => {
    expect(
      getLuminanceFromRegion(
        imageOf([1, NaN, 3, 4, 5, 6], false),
        0,
        0,
        3,
        2,
        (column, row) => !(column === 2 && row === 1)
      )
    ).toEqual([1, 3, 4, 5]);
  });
});

describe('WindowLevelRegionTool', () => {
  const COLUMNS = 8;
  const ROWS = 6;
  let appearance;

  /** A pane of a stack whose pixels are 2 mm wide and 20 canvas pixels. */
  function paneOf(members = {}) {
    const scalarData = Int16Array.from(
      { length: COLUMNS * ROWS },
      (_, n) => 100 * (n % COLUMNS) + 10 * Math.floor(n / COLUMNS)
    );

    return {
      getCurrentMode: () => 'stack',
      setDisplaySets() {},
      setViewState() {},
      getDefaultVOIRange() {},
      getSourceDisplaySetId: () => 'shown',
      getEffectiveDisplaySetAppearance: () => ({}),
      setDisplaySetAppearance: jest.fn((id, props) => {
        appearance = { [id]: props };
      }),
      worldToCanvas: ([x, y]) => [10 * x, 10 * y],
      render: jest.fn(),
      getImageData: () => ({
        dimensions: [COLUMNS, ROWS, 1],
        scalarData,
        imageData: { worldToIndex: ([x, y]) => [x / 2, y / 2, 0] },
      }),
      ...members,
    };
  }

  function apply(viewport, from, to) {
    appearance = undefined;
    getEnabledElement.mockReturnValue({ viewport });

    const points = cornersOf(from, to).map(([x, y]) => [x, y, 0]);

    new WindowLevelRegionTool().applyWindowLevelRegion(
      { data: { handles: { points } } },
      document.createElement('div')
    );

    return (
      appearance &&
      utilities.windowLevel.toWindowLevel(
        appearance.shown.voiRange.lower,
        appearance.shown.voiRange.upper
      )
    );
  }

  it('takes the window from pixels of the image, not of the canvas', () => {
    // Columns 2 to 4 and rows 1 to 2.
    expect(apply(paneOf(), [4, 2], [8, 4])).toEqual({
      windowWidth: 210,
      windowCenter: 315,
    });
  });

  it('keeps the smallest window for a region of one value', () => {
    const flat = paneOf();
    const image = flat.getImageData();

    flat.getImageData = () => ({
      ...image,
      scalarData: new Int16Array(COLUMNS * ROWS).fill(50),
    });

    expect(apply(flat, [4, 2], [8, 4])).toEqual({
      windowWidth: 10,
      windowCenter: 50,
    });
  });

  it.each([
    ['beside the image', [30, 2], [40, 8], {}],
    ['above the image', [2, -30], [8, -20], {}],
    ['over pixels without a number', [4, 2], [8, 4], { fill: NaN }],
    ['over an image without pixels', [4, 2], [8, 4], { length: 0 }],
  ])('does nothing for a region %s', (_name, from, to, { fill, length }) => {
    const pane = paneOf();
    const image = pane.getImageData();

    pane.getImageData = () => ({
      ...image,
      ...(fill !== undefined && {
        scalarData: new Float32Array(COLUMNS * ROWS).fill(fill),
      }),
      ...(length !== undefined && { scalarData: new Float32Array(length) }),
    });

    expect(apply(pane, from, to)).toBeUndefined();
    expect(pane.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(pane.render).not.toHaveBeenCalled();
  });

  it('leaves pixels without a number out of the window', () => {
    const pane = paneOf();
    const image = pane.getImageData();
    const scalarData = Float32Array.from(image.scalarData);

    // One under the region, and one elsewhere on the slice.
    scalarData[COLUMNS + 3] = NaN;
    scalarData[0] = Infinity;
    pane.getImageData = () => ({ ...image, scalarData });

    expect(apply(pane, [4, 2], [8, 4]).windowWidth).toBe(210);
    // A click gives the range of the slice.
    expect(apply(pane, [8, 4], [8, 4]).windowWidth).toBe(740);
  });

  it('gives the whole range of the image for a click', () => {
    expect(apply(paneOf(), [4, 2], [4, 2])).toEqual({
      windowWidth: 750,
      windowCenter: 375,
    });
  });

  it.each(['video', 'wholeSlide', 'volume3d', 'empty', undefined])(
    'leaves a pane of the kind %s as it is',
    (mode) => {
      const pane = paneOf({ getCurrentMode: () => mode });

      expect(apply(pane, [4, 2], [8, 4])).toBeUndefined();
      expect(pane.render).not.toHaveBeenCalled();
      expect(extractWindowLevelRegionToolData(pane)).toBeUndefined();
    }
  );

  it('leaves a pane that has no image yet as it is', () => {
    expect(
      apply(paneOf({ getImageData: () => undefined }), [4, 2], [8, 4])
    ).toBeUndefined();
  });
});
