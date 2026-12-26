import UltrasoundDirectionalTool from '../src/tools/annotation/UltrasoundDirectionalTool';

let mockAnnotations = [];
jest.mock('../src/stateManagement/annotation/toolAnnotations', () => ({
  ...jest.requireActual('../src/stateManagement/annotation/toolAnnotations'),
  getToolCandidates: () => mockAnnotations,
}));

describe('Ultrasound Directional measurements', () => {
  it('uses continuous indices for calibrated endpoint values', () => {
    const tool = new UltrasoundDirectionalTool();
    const targetId = 'imageId:test';
    const image = {
      calibration: {
        sequenceOfUltrasoundRegions: [
          {
            regionDataType: 1,
            regionLocationMinX0: 0,
            regionLocationMaxX1: 100,
            regionLocationMinY0: 0,
            regionLocationMaxY1: 100,
            physicalUnitsXDirection: 4,
            physicalUnitsYDirection: 7,
            physicalDeltaX: 2,
            physicalDeltaY: 3,
          },
        ],
      },
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageData: {
        worldToIndex: ([x, y, z]) => [x, y, z],
      },
    };
    const annotation = {
      data: {
        cachedStats: { [targetId]: {} },
        handles: {
          points: [
            [0.2, 0.3, 0],
            [10.7, 4.8, 0],
          ],
        },
      },
      invalidated: false,
    };
    const viewport = {
      element: document.createElement('div'),
      worldToCanvas: ([x, y]) => [x, y],
    };

    tool.getTargetImageData = () => image;

    tool._calculateCachedStats(annotation, {}, { viewport });

    const { xValues, yValues, isHorizontal, units, isUnitless } =
      annotation.data.cachedStats[targetId];

    expect(xValues[0]).toBeCloseTo(0.4);
    expect(xValues[1]).toBeCloseTo(21.4);
    expect(yValues[0]).toBeCloseTo(0.9);
    expect(yValues[1]).toBeCloseTo(14.4);
    expect(isHorizontal).toBe(true);
    expect(units).toEqual(['seconds', 'cm/sec']);
    expect(isUnitless).toBe(false);
  });
});

describe('Ultrasound Directional measurements between two regions', () => {
  it('compares the physical values, each from the reference of its region', () => {
    // Two parts of one trace, 0.1 seconds per column: the left one starts at
    // 0 seconds and the right one at 25 seconds.
    const region = {
      regionDataType: 3,
      regionLocationMinY0: 0,
      regionLocationMaxY1: 99,
      physicalUnitsXDirection: 4,
      physicalUnitsYDirection: 7,
      physicalDeltaX: 0.1,
      physicalDeltaY: -1,
      referencePixelX0: 0,
      referencePixelY0: 50,
    };
    const image = {
      calibration: {
        sequenceOfUltrasoundRegions: [
          { ...region, regionLocationMinX0: 0, regionLocationMaxX1: 99 },
          {
            ...region,
            regionLocationMinX0: 200,
            regionLocationMaxX1: 299,
            referencePhysicalPixelValueX: 25,
          },
        ],
      },
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageData: { worldToIndex: ([x, y, z]) => [x, y, z] },
    };
    const targetId = 'imageId:test';
    const annotation = {
      data: {
        cachedStats: { [targetId]: {} },
        handles: {
          points: [
            [10, 50, 0],
            [220, 50, 0],
          ],
        },
      },
      invalidated: false,
    };
    const tool = new UltrasoundDirectionalTool();
    tool.getTargetImageData = () => image;

    tool._calculateCachedStats(
      annotation,
      {},
      {
        viewport: {
          element: document.createElement('div'),
          worldToCanvas: ([x, y]) => [x, y],
        },
      }
    );

    // From 1 second in the left region to 27 seconds in the right one
    expect(
      tool.configuration.getTextLines(
        annotation.data,
        targetId,
        tool.configuration
      )
    ).toEqual(['26.0 seconds']);
  });
});

describe('Ultrasound Directional measurements on a rotated or flipped viewport', () => {
  const targetId = 'imageId:test';

  // An M-mode like region: x is time, y is velocity.
  const createImage = (
    direction = [1, 0, 0, 0, 1, 0, 0, 0, 1],
    worldToIndex = ([x, y, z]) => [x, y, z]
  ) => ({
    calibration: {
      sequenceOfUltrasoundRegions: [
        {
          regionDataType: 1,
          regionLocationMinX0: 0,
          regionLocationMaxX1: 100,
          regionLocationMinY0: 0,
          regionLocationMaxY1: 100,
          physicalUnitsXDirection: 4,
          physicalUnitsYDirection: 7,
          physicalDeltaX: 2,
          physicalDeltaY: 3,
        },
      ],
    },
    direction,
    imageData: { worldToIndex },
  });

  const createAnnotation = (points) => ({
    data: {
      cachedStats: { [targetId]: {} },
      handles: { points },
    },
    invalidated: false,
  });

  const computeStats = (points, worldToCanvas, image = createImage()) => {
    const tool = new UltrasoundDirectionalTool();
    const annotation = createAnnotation(points);
    const viewport = {
      element: document.createElement('div'),
      worldToCanvas,
    };
    tool.getTargetImageData = () => image;
    tool._calculateCachedStats(annotation, {}, { viewport });
    const stats = annotation.data.cachedStats[targetId];
    const textLines = tool.configuration.getTextLines(
      annotation.data,
      targetId,
      tool.configuration
    );
    return { stats, textLines };
  };

  // Canvas mappings of the image for a few view presentations.
  const identity = ([x, y]) => [x, y];
  const rotated90 = ([x, y]) => [200 - y, x];
  const rotated270 = ([x, y]) => [y, 200 - x];
  const rotated180 = ([x, y]) => [200 - x, 200 - y];
  const flippedHorizontal = ([x, y]) => [200 - x, y];
  const flippedVertical = ([x, y]) => [x, 200 - y];
  // Zoomed and panned, rotated by 90 degrees
  const rotated90Zoomed = ([x, y]) => [3.5 * (200 - y) + 12, 3.5 * x - 7];

  // A line along the image columns: 30 rows down, 2 columns across.
  const verticalImageLine = [
    [10, 10, 0],
    [12, 40, 0],
  ];
  // A line along the image rows: 30 columns across, 2 rows down.
  const horizontalImageLine = [
    [10, 10, 0],
    [40, 12, 0],
  ];

  it.each([
    ['rotated by 90 degrees', rotated90],
    ['rotated by 270 degrees', rotated270],
    ['rotated by 90 degrees and zoomed', rotated90Zoomed],
  ])(
    'measures the velocity of a line along the image columns on a viewport %s',
    (_name, worldToCanvas) => {
      const { stats, textLines } = computeStats(
        verticalImageLine,
        worldToCanvas
      );
      // 30 rows * 3 cm/sec
      expect(textLines).toEqual(['90.0 cm/sec']);
      expect(stats.isHorizontal).toBe(false);
    }
  );

  it.each([
    ['rotated by 90 degrees', rotated90],
    ['rotated by 270 degrees', rotated270],
    ['rotated by 90 degrees and zoomed', rotated90Zoomed],
  ])(
    'measures the time of a line along the image rows on a viewport %s',
    (_name, worldToCanvas) => {
      const { stats, textLines } = computeStats(
        horizontalImageLine,
        worldToCanvas
      );
      // 30 columns * 2 seconds
      expect(textLines).toEqual(['60.0 seconds']);
      expect(stats.isHorizontal).toBe(true);
    }
  );

  it.each([
    ['not rotated', identity],
    ['rotated by 180 degrees', rotated180],
    ['flipped horizontally', flippedHorizontal],
    ['flipped vertically', flippedVertical],
  ])('keeps the measured axis on a viewport %s', (_name, worldToCanvas) => {
    const vertical = computeStats(verticalImageLine, worldToCanvas);
    expect(vertical.textLines).toEqual(['90.0 cm/sec']);
    expect(vertical.stats.isHorizontal).toBe(false);

    const horizontal = computeStats(horizontalImageLine, worldToCanvas);
    expect(horizontal.textLines).toEqual(['60.0 seconds']);
    expect(horizontal.stats.isHorizontal).toBe(true);
  });

  it('uses the on-screen size of each image axis when the canvas scales the axes differently', () => {
    // x is drawn 10 times larger than y (like an ECG trace)
    const anisotropic = ([x, y]) => [10 * x, y];
    const { stats } = computeStats(
      [
        [10, 10, 0],
        [13, 30, 0],
      ],
      anisotropic
    );
    // 3 * 10 = 30 canvas px across, 20 canvas px down
    expect(stats.isHorizontal).toBe(true);
  });

  describe('with an image in real patient coordinates', () => {
    // The image rows run along world y and the columns along world x, with a
    // non-zero origin and a pixel spacing of 0.5 mm.
    const direction = [0, 1, 0, 1, 0, 0, 0, 0, -1];
    const worldToIndex = ([x, y, z]) => [
      (y - 20) / 0.5,
      (x + 50) / 0.5,
      -(z - 3),
    ];
    // How a stack viewport shows the image by default, rows to the right
    const notRotated = ([x, y]) => [(y - 20) * 4, (x + 50) * 4];
    const rotated = (worldPos) => {
      const [x, y] = notRotated(worldPos);
      return [400 - y, x];
    };
    // Index [10, 10] to index [12, 40]: along the image columns
    const columnLine = [
      [-45, 25, 3],
      [-30, 26, 3],
    ];

    it('measures the velocity of a line along the image columns on a rotated viewport', () => {
      const { stats, textLines } = computeStats(
        columnLine,
        rotated,
        createImage(direction, worldToIndex)
      );
      expect(textLines).toEqual(['90.0 cm/sec']);
      expect(stats.isHorizontal).toBe(false);
    });

    it('measures the velocity of a line along the image columns on a viewport that is not rotated', () => {
      const { stats, textLines } = computeStats(
        columnLine,
        notRotated,
        createImage(direction, worldToIndex)
      );
      expect(textLines).toEqual(['90.0 cm/sec']);
      expect(stats.isHorizontal).toBe(false);
    });
  });

  it('reports zero for a line of zero length on a rotated viewport', () => {
    const { stats, textLines } = computeStats(
      [
        [10, 10, 0],
        [10, 10, 0],
      ],
      rotated90
    );
    expect(stats.isHorizontal).toBe(false);
    expect(textLines).toEqual(['0 cm/sec']);
  });

  const drawnLines = (image) => {
    const tool = new UltrasoundDirectionalTool();
    const annotation = {
      annotationUID: 'us-directional-rotated',
      metadata: {},
      ...createAnnotation(verticalImageLine),
    };
    const viewport = {
      id: 'viewport',
      element: document.createElement('div'),
      worldToCanvas: rotated90,
      getRenderingEngine: () => ({}),
    };
    tool.getTargetImageData = () => image;
    tool.getTargetId = () => targetId;
    tool.filterInteractableAnnotationsForElement = (_element, annotations) =>
      annotations;
    tool.renderLinkedTextBoxAnnotation = () => true;
    mockAnnotations = [annotation];

    const lines = {};
    const svgDrawingHelper = {
      svgLayerElement: { id: 'svg-layer' },
      getSvgNode: () => undefined,
      appendNode: (node) => {
        if (node.tagName === 'line') {
          lines[node.getAttribute('data-id')] = [
            [Number(node.getAttribute('x1')), Number(node.getAttribute('y1'))],
            [Number(node.getAttribute('x2')), Number(node.getAttribute('y2'))],
          ];
        }
      },
      setNodeTouched: () => undefined,
    };

    tool.renderAnnotation({ viewport }, svgDrawingHelper);

    return lines;
  };

  it('draws the measured leg along the image columns on a rotated viewport', () => {
    const lines = drawnLines(createImage());

    // On the canvas the first point is at [190, 10] and the second at
    // [160, 12]. The image columns run along the canvas x axis, so the
    // measured (solid) leg ends at [160, 10], not at [190, 12].
    const solidLeg = lines['us-directional-rotated-line-1'];
    expect(solidLeg[0][0]).toBeCloseTo(190);
    expect(solidLeg[0][1]).toBeCloseTo(10);
    expect(solidLeg[1][0]).toBeCloseTo(160);
    expect(solidLeg[1][1]).toBeCloseTo(10);
  });

  it('draws the line itself when no image of the viewport is measured', () => {
    const lines = drawnLines(undefined);

    expect(lines).toEqual({
      'us-directional-rotated-line-1': [
        [190, 10],
        [160, 12],
      ],
    });
  });
});
