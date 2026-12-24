import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  Enums,
  imageLoader,
  init,
  metaData,
  RenderingEngine,
  type Types,
  type VideoViewport,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import {
  addTestVideoMetadata,
  TEST_VIDEO,
} from '../../utils/test/testUtilsVideo';
import { mouseClick, mouseDrag, mouseDragPath } from './harness';
import { drawnMount } from './harness/greyStepsVideo';

// A real video whose file gives the size of a pixel, another one along a row
// than along a column. Whatever that size is, a region measures the pixels
// that the browser draws under it, and its area is in millimetres.

const { MetadataModules, ViewportType } = Enums;
const {
  annotation: { state },
  BrushTool,
  cancelActiveManipulations,
  CircleROITool,
  EllipticalROITool,
  PlanarFreehandROITool,
  RectangleROITool,
  segmentation,
  ToolGroupManager,
  Enums: ToolEnums,
} = tools;
const REGIONS = [
  EllipticalROITool,
  CircleROITool,
  RectangleROITool,
  PlanarFreehandROITool,
];
const { width, height } = TEST_VIDEO;
/** The size of a pixel in millimetres, along a row and along a column. */
const [MM_X, MM_Y] = [0.5, 1.25];

let engine: RenderingEngine;
let viewport: VideoViewport;
let url: string;

const spacing = (type: string) =>
  type === MetadataModules.IMAGE_PLANE
    ? {
        rows: height,
        columns: width,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, 0],
        columnPixelSpacing: MM_X,
        rowPixelSpacing: MM_Y,
        frameOfReferenceUID: 'video',
      }
    : undefined;
const provider = (type: string, imageId: string) =>
  typeof imageId === 'string' &&
  imageId.startsWith(TEST_VIDEO.imageId.replace(/\/frames\/1$/, ''))
    ? spacing(type)
    : undefined;

beforeEach(async () => {
  init();
  tools.init();
  [...REGIONS, BrushTool].forEach((tool) => tools.addTool(tool));
  url = addTestVideoMetadata();
  metaData.addProvider(provider, 30000);
  engine = new RenderingEngine('spacing');

  const element = document.createElement('div');

  element.style.width = '320px';
  element.style.height = '240px';
  document.body.appendChild(element);
  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.VIDEO,
    element,
  });
  viewport = engine.getViewport('pane') as unknown as VideoViewport;
  await viewport.setDisplaySets({ displaySetId: TEST_VIDEO.imageId });
  await drawnMount();
  await viewport.setFrameNumber(6);
});

afterEach(() => {
  cancelActiveManipulations(viewport.element);
  engine.destroy();
  tools.destroy();
  metaData.removeProvider(provider);
  URL.revokeObjectURL(url);
  cache.purgeCache();
  document.body.innerHTML = '';
});

/** Gives the viewport one tool on the left mouse button. */
function activate(toolName: string, configuration = {}) {
  const group = ToolGroupManager.createToolGroup('spacing');

  group.addToolInstance('used', toolName, configuration);
  group.addViewport(viewport.id, 'spacing');
  group.setToolActive('used', {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });
}

/** The pixels of the frame on the screen, from the video element itself. */
function framePixels() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  Object.assign(canvas, { width, height });
  context.drawImage(viewport.element.querySelector('video'), 0, 0);

  return context.getImageData(0, 0, width, height).data;
}

/** The mean colour and the number of the pixels that pass a test. */
function meanOf(contains: (column: number, row: number) => boolean) {
  const pixels = framePixels();
  const sum = [0, 0, 0];
  let count = 0;

  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      if (contains(column, row)) {
        count++;
        sum.forEach((_, channel) => {
          sum[channel] += pixels[4 * (row * width + column) + channel];
        });
      }
    }
  }

  return { count, mean: sum.map((value) => value / count) };
}

/** Whether a point lies inside a drawn shape, both in pixels of the screen. */
const INSIDE = {
  [EllipticalROITool.toolName]: ([bottom, top, left, right], [x, y]) =>
    ((2 * (x - (left[0] + right[0]) / 2)) / (right[0] - left[0])) ** 2 +
      ((2 * (y - (top[1] + bottom[1]) / 2)) / (bottom[1] - top[1])) ** 2 <=
    1,
  [CircleROITool.toolName]: ([centre, end], [x, y]) =>
    Math.hypot(x - centre[0], y - centre[1]) <=
    Math.hypot(end[0] - centre[0], end[1] - centre[1]),
  [RectangleROITool.toolName]: ([a, , , b], [x, y]) =>
    (x - a[0]) * (x - b[0]) <= 0 && (y - a[1]) * (y - b[1]) <= 0,
  [PlanarFreehandROITool.toolName]: (outline, [x, y]) =>
    outline.reduce((inside, [x1, y1], index) => {
      const [x2, y2] = outline[(index + 1) % outline.length];

      return y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1
        ? !inside
        : inside;
    }, false),
} as Record<string, (shape: Types.Point2[], point: Types.Point2) => boolean>;

const VIEWS = {
  'at the fit': () => undefined,
  'turned and zoomed': () => {
    viewport.setViewState({ rotation: 90 });
    viewport.setZoom(1.6);
  },
};

describe.each(Object.keys(VIEWS))('on a video %s', (view) => {
  test.each(REGIONS.map(({ toolName }) => toolName))(
    '%s measures the pixels under it, and its area in millimetres',
    async (toolName) => {
      VIEWS[view]();
      activate(toolName);

      if (toolName === PlanarFreehandROITool.toolName) {
        mouseDragPath(viewport.element, [
          [111, 83],
          [181, 97],
          [217, 143],
          [152, 171],
          [103, 139],
          [109, 88],
          [111, 83],
        ]);
      } else {
        mouseDrag(viewport.element, [143, 103], [196, 141], { steps: 4 });
      }

      const measured = await vi.waitFor(() => {
        const [annotation] = state.getAllAnnotations();
        const [stats] = Object.values(annotation.data.cachedStats) as {
          mean: number[];
          area: number;
          areaUnit: string;
        }[];

        expect(stats.mean).toHaveLength(3);

        return { annotation, stats };
      });
      const { handles, contour } = measured.annotation.data;
      const shape = (contour?.polyline ?? handles.points).map(
        (point: Types.Point3) => viewport.worldToCanvas(point)
      );
      const { count, mean } = meanOf((column, row) =>
        INSIDE[toolName](shape, viewport.worldToCanvas([column, row, 0]))
      );

      expect(count).toBeGreaterThan(30);
      // A pixel on the outline can fall on either side.
      mean.forEach((value, channel) =>
        expect(Math.abs(measured.stats.mean[channel] - value)).toBeLessThan(1.5)
      );
      expect(measured.stats.areaUnit).toBe('mm²');

      if (toolName !== CircleROITool.toolName) {
        expect(measured.stats.area / (count * MM_X * MM_Y)).toBeCloseTo(1, 0);
      }
    }
  );
});

describe('a mask on a video', () => {
  const ID = 'mask';
  let images: Types.IImage[];

  const labelled = () => {
    const pixels: Types.Point2[] = [];
    const { voxelManager } = images[5];

    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        if (voxelManager.getAtIndex(row * width + column)) {
          pixels.push([column, row]);
        }
      }
    }

    return pixels;
  };

  beforeEach(() => {
    images = imageLoader.createAndCacheDerivedLabelmapImages(
      viewport.getImageIds()
    );
    segmentation.addSegmentations([
      {
        segmentationId: ID,
        representation: {
          type: ToolEnums.SegmentationRepresentations.Labelmap,
          data: { imageIds: images.map(({ imageId }) => imageId) },
        },
        segments: { 1: { label: 'One' } },
      },
    ]);
    tools.context.forViewport(viewport).configure({ activeSegmentationId: ID });
  });

  /** The value that the threshold brush compares. */
  const greyAt = (pixels: Uint8ClampedArray, [column, row]: number[]) =>
    Math.hypot(...pixels.slice(4 * (row * width + column)).slice(0, 3));

  test.each(['FILL_INSIDE_CIRCLE', 'THRESHOLD_INSIDE_CIRCLE'])(
    '%s paints the pixels under the brush',
    async (activeStrategy) => {
      const centre = [44, 32];
      const radius = 5;
      const pixels = framePixels();
      // The columns get brighter to the right: about half of the brush.
      const lowest = activeStrategy.startsWith('THRESHOLD')
        ? greyAt(pixels, centre) - 0.5
        : 0;

      activate(BrushTool.toolName, {
        activeStrategy,
        brushSize: radius,
        threshold: { range: [lowest, 1000] },
        preview: { enabled: false },
      });
      segmentation.segmentIndex.setActiveSegmentIndex(ID, 1);
      mouseClick(
        viewport.element,
        viewport.worldToCanvas([...centre, 0] as Types.Point3)
      );
      await vi.waitFor(() => expect(labelled().length).toBeGreaterThan(0));

      const painted = new Set(labelled().map(String));

      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          const distance = Math.hypot(column - centre[0], row - centre[1]);
          const isPainted = painted.has(String([column, row]));

          // The edge of the brush can fall on either side of a pixel.
          if (distance < radius - 0.5) {
            expect([column, row, isPainted]).toEqual([
              column,
              row,
              greyAt(pixels, [column, row]) >= lowest,
            ]);
          } else if (distance > radius + 0.5) {
            expect([column, row, isPainted]).toEqual([column, row, false]);
          }
        }
      }
    }
  );

  test('its statistics and its segment at a point are those of its pixels', async () => {
    for (let row = 20; row < 30; row++) {
      for (let column = 30; column < 42; column++) {
        images[5].voxelManager.setAtIndex(row * width + column, 1);
      }
    }

    const { mean, count } = await tools.utilities.segmentation.getStatistics({
      segmentationId: ID,
      segmentIndices: 1,
    });
    const expected = meanOf(
      (column, row) => column >= 30 && column < 42 && row >= 20 && row < 30
    );

    expect(count.value).toBe(expected.count);
    (mean.value as unknown as number[]).forEach((value, channel) =>
      expect(value).toBeCloseTo(expected.mean[channel], 4)
    );
    expect(
      tools.utilities.segmentation.getSegmentIndexAtWorldPoint(
        ID,
        [35, 25, 0],
        { viewport }
      )
    ).toBe(1);
  });
});
