import { cache, utilities, volumeLoader } from '@cornerstonejs/core';
import { drawCircle, drawHandles, drawRect } from '../src/drawingSvg';
import * as annotation from '../src/stateManagement/annotation';
import { getToolAnnotations } from '../src/stateManagement/annotation/toolAnnotations';
import CircleROIStartEndThresholdTool from '../src/tools/segmentation/CircleROIStartEndThresholdTool';
import RectangleROIStartEndThresholdTool from '../src/tools/segmentation/RectangleROIStartEndThresholdTool';

// Lets renderAnnotation run without a rendering engine and an SVG layer.
jest.mock('../src/stateManagement/annotation/toolAnnotations', () => ({
  ...jest.requireActual('../src/stateManagement/annotation/toolAnnotations'),
  getToolAnnotations: jest.fn(),
}));
jest.mock('../src/drawingSvg', () => ({
  ...jest.requireActual('../src/drawingSvg'),
  drawCircle: jest.fn(),
  drawHandles: jest.fn(),
  drawRect: jest.fn(),
}));

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const SPACING = 2;
const DRAWN = 8;
const PROPAGATE = 4;

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a, b) => a.map((value, axis) => value - b[axis]);

/**
 * A series of 40 x 40 pixels of 1 mm and slices 2 mm apart, acquired with a
 * gantry tilt around the patient x axis, and a pane that looks along its
 * normal or against it.
 */
function createSeries(degrees, reversed) {
  const tilt = (degrees * Math.PI) / 180;
  const row = [1, 0, 0];
  const column = [0, Math.cos(tilt), Math.sin(tilt)];
  const normal = cross(row, column);
  const origin = [-20, 30, -100];
  const volume = volumeLoader.createLocalVolume('tilted', {
    dimensions: [40, 40, 17],
    spacing: [1, 1, SPACING],
    origin,
    direction: [...row, ...column, ...normal],
    scalarData: new Int16Array(40 * 40 * 17).fill(100),
    metadata: { Modality: 'CT', FrameOfReferenceUID: 'frame' },
  });
  const at = (i, j, k) =>
    origin.map(
      (value, axis) =>
        value + row[axis] * i + column[axis] * j + normal[axis] * k * SPACING
    );
  const viewPlaneNormal = reversed ? normal.map((value) => -value) : normal;
  const viewUp = column.map((value) => -value);
  const focalPoint = at(20, 20, DRAWN);
  const viewport = {
    id: 'pane',
    getVolumeId: () => volume.volumeId,
    getViewReference: () => ({}),
    getResolvedView: () => ({
      toICamera: () => ({ viewPlaneNormal, viewUp, focalPoint }),
    }),
    worldToCanvas: (point) => {
      const offset = minus(point, focalPoint);
      return [dot(offset, row), dot(offset, column)];
    },
    canvasToWorld: ([x, y]) =>
      focalPoint.map((value, axis) => value + row[axis] * x + column[axis] * y),
  };
  return {
    volume,
    viewport,
    viewPlaneNormal,
    viewUp,
    at,
    /** Pixel and slice of a world point. */
    indexOf: (point) => {
      const offset = minus(point, origin);
      return [
        dot(offset, row),
        dot(offset, column),
        dot(offset, normal) / SPACING,
      ].map((value) => +value.toFixed(6) + 0);
    },
    /** The step from one slice to the next in the direction of the view. */
    onward: reversed ? -1 : 1,
  };
}

/** Draws an ROI on the slice `DRAWN` and releases the mouse. */
function draw(Tool, series, corners, propagate = PROPAGATE) {
  const { volume, viewport, viewPlaneNormal, viewUp, at } = series;
  const tool = new Tool({
    configuration: { numSlicesToPropagate: propagate, storePointData: true },
  });
  tool.getTargetImageData = () => ({
    imageData: volume.imageData,
    dimensions: volume.dimensions,
    spacing: volume.spacing,
    hasPixelSpacing: true,
  });
  tool.isSuvScaled = () => false;
  tool.getTargetVolume = () => ({
    targetId: `volumeId:${volume.volumeId}`,
    imageVolume: volume,
  });
  // Jest has no rendering engine that could give the pane of the element.
  const measure = tool._computePointsInsideVolume;
  tool._computePointsInsideVolume = (...args) =>
    measure.call(tool, ...args.slice(0, 3), { viewport });

  const points = corners.map(([i, j]) => at(i, j, DRAWN));
  const circle = Tool === CircleROIStartEndThresholdTool;
  const record = {
    annotationUID: 'roi',
    invalidated: true,
    metadata: {
      toolName: Tool.toolName,
      FrameOfReferenceUID: 'frame',
      viewPlaneNormal,
      viewUp,
      spacingInNormal: SPACING,
      volumeId: volume.volumeId,
    },
    data: {
      startCoordinate: circle
        ? tool._getStartCoordinate(points[0], SPACING, viewPlaneNormal)
        : tool._getStartCoordinate(points[0], viewPlaneNormal),
      endCoordinate: tool._getEndCoordinate(
        points[0],
        SPACING,
        viewPlaneNormal
      ),
      handles: { points, textBox: {} },
      cachedStats: { projectionPoints: [], statistics: [] },
    },
  };
  annotation.state.addAnnotation(record);

  const release = (newAnnotation = false) => {
    tool.editData = {
      annotation: record,
      viewportsToRender: [],
      newAnnotation,
      hasMoved: true,
    };
    tool._endCallback({ detail: { element: document.createElement('div') } });
  };
  release(true);

  /** Where a pane shows the ROI: slices with an outline and with a handle. */
  const shownOn = ([i, j] = [20, 20]) => {
    record.invalidated = false;
    record.data.handles.activeHandleIndex = 1;
    getToolAnnotations.mockReturnValue([record]);
    const slices = Array.from({ length: 17 }, (_, slice) => slice);
    const drawnOn = (drawing) =>
      slices.filter((slice) => {
        drawing.forEach((draw) => draw.mockClear());
        const camera = {
          viewPlaneNormal,
          viewUp,
          focalPoint: at(i, j, slice),
        };
        tool.renderAnnotation(
          {
            viewport: {
              ...viewport,
              getResolvedView: () => ({ toICamera: () => camera }),
              getRenderingEngine: () => ({}),
            },
          },
          {}
        );
        return drawing.some((draw) => draw.mock.calls.length);
      });
    return {
      outline: drawnOn([drawRect, drawCircle]),
      handles: drawnOn([drawHandles]),
    };
  };

  return {
    tool,
    record,
    release,
    shownOn,
    handles: () => record.data.handles.points.map(series.indexOf),
    projections: () =>
      record.data.cachedStats.projectionPoints.map((plane) =>
        plane.map(series.indexOf)
      ),
    voxels: () =>
      record.data.cachedStats.pointsInVolume.map((plane) => plane.length),
    area: () => record.data.cachedStats.statistics.area,
  };
}

const RECTANGLE = [
  [10.5, 10.5],
  [19.5, 10.5],
  [10.5, 19.5],
  [19.5, 19.5],
];
const CIRCLE = [
  [20, 20],
  [28, 20],
];
const SERIES = [0, 15, 30].flatMap((degrees) => [
  [degrees, 'along', false],
  [degrees, 'against', true],
]);
/** The corners of an ROI on a slice, as `indexOf` gives them. */
const on = (corners, slice) => corners.map(([i, j]) => [i, j, slice]);

beforeEach(() => history.clear());
afterEach(() => {
  annotation.state.removeAllAnnotations();
  cache.purgeCache();
});

describe.each(SERIES)(
  'start/end threshold ROIs on a series tilted by %s degrees, seen %s its normal',
  (degrees, _direction, reversed) => {
    it('keeps the rectangle and all its slices when the mouse is released', () => {
      const series = createSeries(degrees, reversed);
      const roi = draw(RectangleROIStartEndThresholdTool, series, RECTANGLE);

      expect(roi.handles()).toEqual(on(RECTANGLE, DRAWN));
      expect(roi.projections()).toEqual(
        [0, 1, 2, 3, 4].map((slice) =>
          on(RECTANGLE, DRAWN + slice * series.onward)
        )
      );
      expect(roi.area()).toBeCloseTo(81, 3);
      expect(roi.voxels()).toEqual([100, 100, 100, 100, 100]);
    });

    it('keeps the circle and all its slices when the mouse is released', () => {
      const series = createSeries(degrees, reversed);
      const roi = draw(CircleROIStartEndThresholdTool, series, CIRCLE);

      // The tool rounds the middle of the range to a thousandth of a mm.
      const [i, j, slice] = roi.handles()[0];
      expect([i, j]).toEqual([20, 20]);
      expect(slice).toBeCloseTo(DRAWN, 3);
      expect(roi.projections()).toEqual(
        [-2, -1, 0, 1, 2].map((slice) =>
          on(CIRCLE, DRAWN + slice * series.onward)
        )
      );
      expect(roi.area()).toBeCloseTo(Math.PI * 64, 3);
      expect(roi.voxels()).toHaveLength(5);
    });

    it('moves the rectangle along the normal to a new range, and back on undo', () => {
      const series = createSeries(degrees, reversed);
      const roi = draw(RectangleROIStartEndThresholdTool, series, RECTANGLE);
      const { data, metadata } = roi.record;
      const before = utilities.deepClone(data.handles.points);
      const planes = roi.projections();
      const slice = SPACING * metadata.viewPlaneNormal[2];

      expect(
        annotation.state.setSliceRange('roi', {
          start: data.startCoordinate + slice,
          end: data.endCoordinate - slice,
        })
      ).toBe(true);
      const moved = [1, 2, 3].map((step) =>
        on(RECTANGLE, DRAWN + step * series.onward)
      );
      expect(roi.handles()).toEqual(moved[0]);
      expect(roi.projections()).toEqual(moved);

      expect(history.undo()).toBe(true);
      expect(data.handles.points).toEqual(before);
      expect(roi.projections()).toEqual(planes);
    });

    it.each([
      ['rectangle', RectangleROIStartEndThresholdTool, RECTANGLE],
      ['circle', CircleROIStartEndThresholdTool, CIRCLE],
    ])(
      'keeps the %s on its slices when it is dragged',
      (_name, Tool, corners) => {
        const series = createSeries(degrees, reversed);
        const roi = draw(Tool, series, corners);
        const before = roi.projections().map(([[, , slice]]) => slice);
        const { points } = roi.record.data.handles;
        const drag = minus(series.at(4, 12, 0), series.at(0, 0, 0));

        // Results are measured during the drag too.
        for (let step = 0; step < 4; step++) {
          points.forEach((point) =>
            point.forEach((value, axis) => {
              point[axis] = value + drag[axis] / 4;
            })
          );
          if (step === 1) roi.tool._computeProjectionPoints(roi.record);
        }
        roi.release();

        const moved = corners.map(([i, j]) => [i + 4, j + 12]);
        expect(roi.projections()).toEqual(
          before.map((slice) => on(moved, slice))
        );
        expect(roi.handles()[0][2]).toBeCloseTo(DRAWN, 3);
        expect(roi.voxels()).toHaveLength(5);
      }
    );

    it('takes any point of a slice as a boundary', () => {
      const series = createSeries(degrees, reversed);
      const roi = draw(RectangleROIStartEndThresholdTool, series, RECTANGLE);

      expect(
        annotation.state.setSliceRange('roi', {
          start: series.at(35, 2, 5),
          end: series.at(3, 38, 7),
        })
      ).toBe(true);
      expect(roi.projections()).toEqual([5, 6, 7].map((k) => on(RECTANGLE, k)));
    });

    it('leaves a range that an update gives with the handles as it is', () => {
      const series = createSeries(degrees, reversed);
      const roi = draw(RectangleROIStartEndThresholdTool, series, RECTANGLE);
      const { data } = roi.record;
      const moved = RECTANGLE.map(([i, j]) => [i + 4, j + 12]);
      const points = moved.map(([i, j]) => series.at(i, j, 4));

      annotation.state.updateAnnotationData('roi', {
        handles: { ...data.handles, points },
        startCoordinate: points[0][2],
        endCoordinate: series.at(...moved[0], 6)[2],
      });
      roi.tool._computeProjectionPoints(roi.record);
      expect(roi.projections()).toEqual([4, 5, 6].map((k) => on(moved, k)));
    });

    it('shows the rectangle on its slices, wherever the pane is centred', () => {
      const series = createSeries(degrees, reversed);
      const roi = draw(RectangleROIStartEndThresholdTool, series, RECTANGLE);
      const slices = [0, 1, 2, 3, 4]
        .map((slice) => DRAWN + slice * series.onward)
        .sort((a, b) => a - b);

      for (const centre of [
        [20, 20],
        [20, 2],
        [5, 38],
      ]) {
        expect(roi.shownOn(centre)).toEqual({
          outline: slices,
          handles: [slices[0], slices[4]],
        });
      }
    });

    it.each([
      ['the middle one of five', 4, [0], [-2, -1, 0, 1, 2]],
      ['the middle two of six', 5, [-1, 0], [-3, -2, -1, 0, 1, 2]],
    ])(
      'shows the handles of the circle on %s slices',
      (_name, propagate, middle, range) => {
        const series = createSeries(degrees, reversed);
        const roi = draw(
          CircleROIStartEndThresholdTool,
          series,
          CIRCLE,
          propagate
        );
        const slices = (steps) =>
          steps
            .map((step) => DRAWN + step * series.onward)
            .sort((a, b) => a - b);

        for (const centre of [
          [20, 20],
          [5, 38],
        ]) {
          expect(roi.shownOn(centre)).toEqual({
            outline: slices(range),
            handles: slices(middle),
          });
        }
      }
    );
  }
);
