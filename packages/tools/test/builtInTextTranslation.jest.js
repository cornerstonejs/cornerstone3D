import {
  getConfiguration,
  init,
  resetInitialization,
  setConfiguration,
} from '@cornerstonejs/core';
import AngleTool from '../src/tools/annotation/AngleTool';
import ArrowAnnotateTool from '../src/tools/annotation/ArrowAnnotateTool';
import BidirectionalTool from '../src/tools/annotation/BidirectionalTool';
import CircleROITool from '../src/tools/annotation/CircleROITool';
import EllipticalROITool from '../src/tools/annotation/EllipticalROITool';
import KeyImageTool from '../src/tools/annotation/KeyImageTool';
import LabelTool from '../src/tools/annotation/LabelTool';
import LivewireContourTool from '../src/tools/annotation/LivewireContourTool';
import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';
import RectangleROITool from '../src/tools/annotation/RectangleROITool';
import SplineROITool from '../src/tools/annotation/SplineROITool';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';
import SegmentLabelTool from '../src/tools/segmentation/SegmentLabelTool';
import AdvancedMagnifyTool from '../src/tools/AdvancedMagnifyTool';
import { createGetTextLines } from '../src/utilities/defaultGetTextLines';
import { getStatisticLabel } from '../src/utilities/builtInText';
import { BasicStatsCalculator } from '../src/utilities/math/basic';

const targetId = 'imageId:test';
const stats = {
  area: 100,
  areaUnit: 'mm²',
  mean: 20,
  max: 30,
  min: 10,
  stdDev: 5,
  modalityUnit: 'HU',
  radius: 40,
  radiusUnit: 'mm',
  perimeter: 50,
  length: 60,
  width: 70,
  unit: 'mm',
};

const original = getConfiguration();

/** Marks each text with its key, so that a text without a key stands out. */
const markWithKey = (key) => `<${key}>`;

function useHook(translate) {
  setConfiguration({ ...original, translate });
}

function linesOf(Tool, cachedStats = stats) {
  const { getTextLines } = new Tool().configuration;

  return getTextLines(
    { cachedStats: { [targetId]: cachedStats, statistics: cachedStats } },
    Tool === CircleROITool || Tool === RectangleROITool ? [targetId] : targetId
  );
}

afterEach(() => {
  setConfiguration(original);
});

const area = ['area', '100 mm²'];
const mean = ['mean', '20.0 HU'];
const max = ['max', '30.0 HU'];
const min = ['min', '10.0 HU'];
const stdDev = ['stdDev', '5.00 HU'];

const ENGLISH = {
  area: 'Area',
  mean: 'Mean',
  max: 'Max',
  min: 'Min',
  stdDev: 'Std Dev',
  radius: 'Radius',
  perimeter: 'Perimeter',
  length: 'L',
  width: 'W',
};

describe('measurement text lines', () => {
  it.each([
    [RectangleROITool, [area, mean, max, min, stdDev]],
    [EllipticalROITool, [area, mean, max, min, stdDev]],
    [CircleROITool, [['radius', '40.0 mm'], area, mean, max, min, stdDev]],
    [SplineROITool, [area]],
    [LivewireContourTool, [area]],
    [
      BidirectionalTool,
      [
        ['length', '60.0 mm'],
        ['width', '70.0 mm'],
      ],
    ],
    [RectangleROIStartEndThresholdTool, [area, mean, max, stdDev]],
    [CircleROIStartEndThresholdTool, [area, mean, max, stdDev]],
  ])('%p: English by default, and translated by the hook', (Tool, expected) => {
    expect(linesOf(Tool)).toEqual(
      expected.map(([name, value]) => `${ENGLISH[name]}: ${value}`)
    );

    useHook(markWithKey);
    expect(linesOf(Tool)).toEqual(
      expected.map(([name, value]) => `<measurement.${name}>: ${value}`)
    );
  });

  it('translates the lines of a planar freehand ROI', () => {
    const { length, ...closed } = stats;
    expect(linesOf(PlanarFreehandROITool, closed)).toContain(
      'Perimeter: 50.0 mm'
    );

    useHook(markWithKey);
    expect(linesOf(PlanarFreehandROITool, closed)).toEqual([
      '<measurement.area>: 100 mm²',
      '<measurement.mean>: 20.0 HU',
      '<measurement.max>: 30.0 HU',
      '<measurement.min>: 10.0 HU',
      '<measurement.stdDev>: 5.00 HU',
      '<measurement.perimeter>: 50.0 mm',
    ]);
  });

  it.each([
    [EllipticalROITool, ['area']],
    [PlanarFreehandROITool, ['area']],
    [SplineROITool, ['area']],
    [CircleROITool, ['radius', 'area']],
  ])('%p: translates the text for an oblique view', (Tool, names) => {
    const oblique = { ...stats, isEmptyArea: true };
    expect(linesOf(Tool, oblique).slice(0, names.length)).toEqual(
      names.map((name) => `${ENGLISH[name]}: Oblique not supported`)
    );

    useHook(markWithKey);
    expect(linesOf(Tool, oblique).slice(0, names.length)).toEqual(
      names.map(
        (name) => `<measurement.${name}>: <measurement.obliqueNotSupported>`
      )
    );
  });

  it('follows a change of the language with the same annotation', () => {
    let language = 'en';
    useHook((key, defaultText) =>
      language === 'de' && key === 'measurement.area' ? 'Fläche' : defaultText
    );
    expect(linesOf(SplineROITool)).toEqual(['Area: 100 mm²']);

    language = 'de';
    expect(linesOf(SplineROITool)).toEqual(['Fläche: 100 mm²']);
  });

  it('shows a custom metric without a key as the application named it', () => {
    useHook(markWithKey);
    const getTextLines = createGetTextLines([
      { name: 'My area', attribute: 'area', unitAttribute: 'areaUnit' },
    ]);

    expect(
      getTextLines({ cachedStats: { [targetId]: stats } }, targetId)
    ).toEqual(['My area: 100 mm²']);
  });
});

describe('incomplete angle', () => {
  it('translates the text and leaves the cached stats as they are', () => {
    const tool = new AngleTool();
    tool.getTargetImageData = () => ({
      dimensions: [10, 10, 1],
      imageData: { worldToIndex: (point) => point },
    });
    const samePoint = [1, 1, 0];
    const annotation = {
      data: {
        cachedStats: { [targetId]: {} },
        handles: { points: [samePoint, samePoint, samePoint] },
      },
    };
    tool._calculateCachedStats(
      annotation,
      {},
      {
        viewport: { element: document.createElement('div') },
      }
    );
    const { cachedStats } = annotation.data;

    expect(linesOf(AngleTool, cachedStats[targetId])).toEqual([
      'Incomplete Angle',
    ]);

    useHook(markWithKey);
    expect(linesOf(AngleTool, cachedStats[targetId])).toEqual([
      '<measurement.incompleteAngle>',
    ]);
    expect(cachedStats[targetId].angle).toBe('Incomplete Angle');
  });
});

describe('stored text of an application for an angle', () => {
  it('shows as it is, with and without a hook', () => {
    const cachedStats = { angle: 'Unvollständiger Winkel' };
    expect(linesOf(AngleTool, cachedStats)).toEqual(['Unvollständiger Winkel']);

    useHook(markWithKey);
    expect(linesOf(AngleTool, cachedStats)).toEqual(['Unvollständiger Winkel']);
  });
});

describe('segment label', () => {
  it('translates the text for a segment without a label', () => {
    const drawnText = (hoveredSegmentLabel) => {
      const nodes = [];
      const tool = new SegmentLabelTool();
      tool.data = { handles: { textBox: {} } };
      tool._editData = {
        hoveredSegmentIndex: 1,
        hoveredSegmentLabel,
        canvasCoordinates: [10, 10],
        color: [255, 0, 0, 255],
      };
      tool.renderAnnotation(
        { viewport: { canvasToWorld: (point) => [...point, 0] } },
        {
          svgLayerElement: document.createElement('div'),
          getSvgNode: () => undefined,
          appendNode: (node) => nodes.push(node),
        }
      );
      return nodes[0].textContent;
    };
    const { getBBox } = SVGElement.prototype;
    SVGElement.prototype.getBBox = () => ({ x: 0, y: 0, width: 1, height: 1 });

    try {
      expect(drawnText(undefined)).toBe('(unnamed segment)');

      useHook(markWithKey);
      expect(drawnText(undefined)).toBe('<segmentation.unnamedSegment>');
      expect(drawnText('Liver')).toBe('Liver');
    } finally {
      SVGElement.prototype.getBBox = getBBox;
    }
  });
});

describe('annotation prompts', () => {
  const originalPrompt = window.prompt;

  afterEach(() => {
    window.prompt = originalPrompt;
  });

  it.each([LabelTool, ArrowAnnotateTool, KeyImageTool])(
    '%p: translates both default prompts',
    (Tool) => {
      window.prompt = jest.fn(() => 'text');
      const { getTextCallback, changeTextCallback } = new Tool().configuration;
      const done = jest.fn();

      getTextCallback(done);
      expect(window.prompt).toHaveBeenLastCalledWith('Enter your annotation:');

      useHook(markWithKey);
      getTextCallback(done);
      expect(window.prompt).toHaveBeenLastCalledWith('<annotation.enterText>');
      changeTextCallback({}, {}, done);
      expect(window.prompt).toHaveBeenLastCalledWith('<annotation.enterText>');
      expect(done).toHaveBeenCalledTimes(3);
      expect(done).toHaveBeenLastCalledWith('text');
    }
  );
});

describe('zoom factor list', () => {
  it('translates the tooltip with the zoom factor', () => {
    const tool = new AdvancedMagnifyTool();
    const firstTitle = () =>
      tool._getZoomFactorsListDropdown(1.5, () => {}).options[0].title;
    expect(firstTitle()).toBe('Zoom factor 1.5');

    useHook((key, defaultText, { zoomFactor }) => `${key} ${zoomFactor}`);
    expect(firstTitle()).toBe('magnify.zoomFactor 1.5');
  });
});

describe('getStatisticLabel', () => {
  it('translates by the name, and the statistic keeps its English label', () => {
    useHook(markWithKey);
    BasicStatsCalculator.statsInit({ storePointData: false });
    BasicStatsCalculator.statsCallback({ value: 5 });
    const { max } = BasicStatsCalculator.getStatistics();

    expect(max.label).toBe('Max Pixel');
    expect(getStatisticLabel(max)).toBe('<statistics.max>');
  });

  it('gives the label without a hook, or the name without a label', () => {
    expect(getStatisticLabel({ name: 'max', label: 'Max Pixel' })).toBe(
      'Max Pixel'
    );
    expect(getStatisticLabel({ name: 'area' })).toBe('area');
  });
});

describe('init', () => {
  it('takes the hook from the configuration of core', () => {
    resetInitialization();
    init({ translate: markWithKey });

    expect(linesOf(SplineROITool)).toEqual(['<measurement.area>: 100 mm²']);
  });
});
