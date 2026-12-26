import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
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
import { mouseDrag } from './harness';
import {
  drawnMount,
  GREY_STEPS,
  greyOfFrame,
  registerGreyStepsVideo,
  type GreyStepsVideo,
} from './harness/greyStepsVideo';
import { readScreen } from './harness/screenPixels';
import { wait } from './harness/wait';

// What lies over a video, on the screen: masks and measurements on their place
// in the picture, and sizes that the video gives in millimetres.

const { ViewportType } = Enums;
const {
  LengthTool,
  RectangleROITool,
  ToolGroupManager,
  Enums: ToolEnums,
} = tools;
const ID = GREY_STEPS.imageId;

let engine: RenderingEngine;
let video: GreyStepsVideo;

beforeEach(() => {
  init();
  tools.init();
  [LengthTool, RectangleROITool].forEach((tool) => tools.addTool(tool));
  engine = new RenderingEngine('masks');
  video = registerGreyStepsVideo();
});

afterEach(() => {
  engine.destroy();
  tools.destroy();
  video.unregister();
  cache.purgeCache();
  document.body.innerHTML = '';
});

async function openVideo() {
  const element = document.createElement('div');

  element.style.width = '320px';
  element.style.height = '240px';
  document.body.appendChild(element);
  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.VIDEO,
    element,
  });

  const viewport = engine.getViewport('pane') as unknown as VideoViewport;

  await viewport.setDisplaySets({ displaySetId: ID });
  await drawnMount();
  await viewport.setFrameNumber(20);

  return viewport;
}

describe('a mask over a video', () => {
  /** The labelled pixels of the video: columns 60 to 99 and rows 30 to 49. */
  const INSIDE = [
    [62, 32],
    [97, 32],
    [80, 40],
    [62, 47],
    [97, 47],
  ];
  const OUTSIDE = [
    [57, 40],
    [103, 40],
    [80, 27],
    [80, 53],
  ];

  /** Draws the block over the video, in one opaque colour. */
  function addMask(
    viewport: VideoViewport,
    displaySetId: string,
    color: Types.Point3
  ) {
    const image = imageLoader.createAndCacheDerivedLabelmapImage(ID);

    for (let row = 30; row < 50; row++) {
      for (let column = 60; column < 100; column++) {
        image.voxelManager.setAtIndex(row * GREY_STEPS.width + column, 1);
      }
    }

    viewport.addImages([
      {
        imageId: image.imageId,
        displaySetId,
        callback: ({ imageActor }) => {
          const colors = vtkColorTransferFunction.newInstance();
          const opacities = vtkPiecewiseFunction.newInstance();

          colors.addRGBPoint(0, 0, 0, 0);
          colors.addRGBPoint(1, ...color);
          opacities.addPoint(0, 0);
          opacities.addPoint(1, 1);
          imageActor.getProperty().setRGBTransferFunction(0, colors);
          imageActor.getProperty().setScalarOpacity(0, opacities);
        },
      },
    ]);
  }

  /** The colours of the screen at points of the video. */
  async function colorsAt(viewport: VideoViewport, points: number[][]) {
    await wait(80);

    const at = await readScreen(viewport.element);

    return points.map(([x, y]) =>
      at(...viewport.worldToCanvas([x + 0.5, y + 0.5, 0]))
    );
  }

  async function expectMask(viewport: VideoViewport, color: number[]) {
    const grey = greyOfFrame(viewport.getFrameNumber());

    expect(await colorsAt(viewport, INSIDE)).toEqual(INSIDE.map(() => color));
    (await colorsAt(viewport, OUTSIDE)).forEach((shown) =>
      shown.forEach((value) =>
        expect(Math.abs(value - grey), `${shown}`).toBeLessThanOrEqual(3)
      )
    );
  }

  test('stays on its pixels of the picture at each zoom, pan, turn, size and shape', async () => {
    const viewport = await openVideo();
    const { element } = viewport;

    addMask(viewport, 'mask', [0, 1, 0]);
    await expectMask(viewport, [0, 255, 0]);

    viewport.setZoom(1.6, [60, 50]);
    await expectMask(viewport, [0, 255, 0]);

    viewport.resetViewState();
    viewport.setZoom(1.4);
    viewport.setPan([25, 10]);
    await expectMask(viewport, [0, 255, 0]);

    viewport.setViewState({ rotation: 90 });
    await expectMask(viewport, [0, 255, 0]);

    element.style.width = '300px';
    element.style.height = '260px';
    engine.resize(true, true);
    await expectMask(viewport, [0, 255, 0]);

    viewport.resetViewState();
    viewport.setDisplaySetAppearance(ID, { objectFit: 'fill' });
    await expectMask(viewport, [0, 255, 0]);
  });

  test('mixes with one over it, keeps its colour in any window, and goes with the video', async () => {
    const viewport = await openVideo();

    addMask(viewport, 'first', [0, 1, 0]);
    addMask(viewport, 'second', [1, 0, 0]);
    await expectMask(viewport, [128, 128, 0]);

    viewport.removeDisplaySet('second');
    await expectMask(viewport, [0, 255, 0]);

    viewport.setDisplaySetAppearance(ID, {
      voiRange: { lower: 0, upper: greyOfFrame(20) },
    });
    expect(await colorsAt(viewport, [INSIDE[2], OUTSIDE[0]])).toEqual([
      [0, 255, 0],
      [255, 255, 255],
    ]);

    await viewport.setDisplaySets({ displaySetId: ID });
    (await colorsAt(viewport, INSIDE)).forEach(([red, green]) =>
      expect(Math.abs(green - red)).toBeLessThanOrEqual(3)
    );
  });

  test('leaves the screen with the video: removed, while another one loads, and when that one fails', async () => {
    const viewport = await openVideo();
    const other = ID.replace('instances/3', 'instances/4');
    let url: string;
    const provider = (type: string, imageId: string) =>
      imageId !== other
        ? undefined
        : type === 'imageUrlModule'
          ? { rendered: url }
          : metaData.get(type, ID);
    const points = INSIDE.map(([x, y]) => viewport.worldToCanvas([x, y, 0]));
    const expectEmptyScreen = async () => {
      await wait(80);

      const at = await readScreen(viewport.element);

      expect(points.map((point) => at(...point))).toEqual(
        points.map(() => [0, 0, 0])
      );
    };

    metaData.addProvider(provider, 30000);

    try {
      addMask(viewport, 'mask', [0, 1, 0]);
      await expectMask(viewport, [0, 255, 0]);
      viewport.removeDisplaySet(ID);
      await expectEmptyScreen();

      await viewport.setDisplaySets({ displaySetId: ID });
      addMask(viewport, 'mask', [0, 1, 0]);
      await expectMask(viewport, [0, 255, 0]);
      // A source without data: the browser waits for the metadata.
      url = URL.createObjectURL(new MediaSource());
      void viewport.setDisplaySets({ displaySetId: other });
      await expectEmptyScreen();

      await viewport.setDisplaySets({ displaySetId: ID });
      addMask(viewport, 'mask', [0, 1, 0]);
      await expectMask(viewport, [0, 255, 0]);
      url = 'data:video/webm;base64,AAAA';
      await expect(
        viewport.setDisplaySets({ displaySetId: other })
      ).rejects.toThrow(other);
      await expectEmptyScreen();
    } finally {
      metaData.removeProvider(provider);
    }
  });
});

test('a length on a video stays on its place in the picture', async () => {
  const viewport = await openVideo();
  const { element } = viewport;
  const group = ToolGroupManager.createToolGroup('masks');

  group.addTool(LengthTool.toolName);
  group.setToolActive(LengthTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });
  group.addViewport(viewport.id, 'masks');
  mouseDrag(element, [120, 90], [200, 150], { steps: 4 });

  const [annotation] = tools.annotation.state.getAllAnnotations();
  const expectOnPlace = () =>
    expect
      .poll(() => {
        const line = element.querySelector('.svg-layer line');
        const expected = annotation.data.handles.points.flatMap((point) =>
          viewport.worldToCanvas(point)
        );

        return Math.max(
          ...['x1', 'y1', 'x2', 'y2'].map((name, index) =>
            Math.abs(Number(line?.getAttribute(name)) - expected[index])
          )
        );
      })
      .toBeLessThan(1);

  await expectOnPlace();
  // The world point of a video is the pixel: 60 to 100 and 45 to 75.
  annotation.data.handles.points
    .flat()
    .forEach((value, index) =>
      expect(Math.abs(value - [60, 45, 0, 100, 75, 0][index])).toBeLessThan(1)
    );

  viewport.setZoom(1.5, [50, 60]);
  await expectOnPlace();
  viewport.setPan([20, -15]);
  await expectOnPlace();
  viewport.setViewState({ rotation: 30 });
  await expectOnPlace();
  element.style.width = '260px';
  engine.resize(true, true);
  await expectOnPlace();
});

describe('a region on a video', () => {
  /** Draws a rectangle with the mouse, and gives what it measures. */
  async function measuredRegion(viewport: VideoViewport) {
    const group = ToolGroupManager.createToolGroup('masks');

    group.addTool(RectangleROITool.toolName);
    group.setToolActive(RectangleROITool.toolName, {
      bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
    });
    group.addViewport(viewport.id, 'masks');
    // 40 by 20 pixels of the video, which shows at twice its size.
    mouseDrag(viewport.element, [100, 80], [180, 120], { steps: 4 });

    const read = () => {
      const [annotation] = tools.annotation.state.getAllAnnotations();
      const [stats] = Object.values(annotation.data.cachedStats) as {
        area?: number;
        areaUnit?: string;
        mean?: number[];
      }[];

      return stats;
    };

    await expect.poll(() => read()?.area).toBeGreaterThan(0);

    return read;
  }

  test('has its size in pixels, and the values of the file in any window', async () => {
    const viewport = await openVideo();

    // Before the first read: the pixels of a frame are read once.
    viewport.setDisplaySetAppearance(ID, {
      voiRange: { lower: 90, upper: 100 },
      invert: true,
    });

    const { area, areaUnit, mean } = (await measuredRegion(viewport))();

    expect(area).toBeCloseTo(800, 0);
    expect(areaUnit).toBe('px²');
    expect(mean).toHaveLength(3);
    mean.forEach((value) =>
      expect(Math.abs(value - greyOfFrame(20))).toBeLessThanOrEqual(2)
    );
  });

  test('has its size in millimetres when the video has a pixel spacing', async () => {
    const base = ID.replace(/\/frames\/1$/, '');
    const spacing = (type: string, imageId: string) =>
      type === 'imagePlaneModule' && String(imageId).startsWith(base)
        ? {
            rows: GREY_STEPS.height,
            columns: GREY_STEPS.width,
            rowPixelSpacing: 0.5,
            columnPixelSpacing: 0.5,
          }
        : undefined;

    metaData.addProvider(spacing, 30000);

    try {
      const read = await measuredRegion(await openVideo());

      expect(read().area).toBeCloseTo(200, 0);
      expect(read().areaUnit).toBe('mm²');
    } finally {
      metaData.removeProvider(spacing);
    }
  });
});
