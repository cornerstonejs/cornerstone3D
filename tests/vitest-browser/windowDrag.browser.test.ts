import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as Core,
  metaData,
  RenderingEngine,
  type PlanarViewport,
  type Types,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { utilities, WindowLevelTool } from '@cornerstonejs/tools';
import {
  mouseDrag,
  registerOrientedSeries,
  renderAndWait,
  setupTools,
  type OrientedSeriesOptions,
  type ToolsContext,
} from './harness';
import { addPart10File, initPart10 } from './harness/part10Series';

// A drag that sets the window, on the pane and on its colorbar: it starts from
// the window on display, and one pixel of it is worth as much as the values on
// the pane ask for.

const { ACQUISITION, AXIAL } = Core.OrientationAxis;
const { ViewportColorbar } = utilities.voi.colorbar;
const SIZE = 256;

type Pane = Types.IViewport & {
  getEffectiveDisplaySetAppearance(id?: string): unknown;
};

let ctx: ToolsContext;
let undo: (() => void)[] = [];

afterEach(() => {
  undo.splice(0).forEach((run) => run());
  ctx?.cleanup();
  ctx = undefined;
});

async function open() {
  ctx = await setupTools({
    tools: [WindowLevelTool],
    activeTool: WindowLevelTool.toolName,
    viewport: { skipDisplaySets: true, width: SIZE, height: SIZE },
  });

  return ctx.viewport as PlanarViewport;
}

function addSeries(options: Partial<OrientedSeriesOptions> = {}) {
  const series = registerOrientedSeries({
    name: 'series',
    dimensions: [32, 32, 6],
    value: (i, j) => 60 * (i + j) - 1000,
    window: () => ({ center: 40, width: 400 }),
    ...options,
  });

  undo.push(series.unregister);

  return series;
}

const windowOf = (viewport: Pane, id?: string) =>
  (
    viewport.getEffectiveDisplaySetAppearance(id) as {
      voiRange: Types.VOIRange;
    }
  ).voiRange;

function addColorbar(element: HTMLDivElement, volumeId?: string) {
  const container = document.createElement('div');

  container.style.cssText =
    'position:absolute;left:300px;top:0;width:20px;height:200px';
  document.body.appendChild(container);

  const colorbar = new ViewportColorbar({
    id: 'colorbar',
    element,
    container,
    volumeId,
    colormaps: [{ Name: 'Grayscale', RGBPoints: [0, 0, 0, 0, 1, 1, 1, 1] }],
    activeColormapName: 'Grayscale',
  });

  undo.push(() => {
    colorbar.destroy();
    container.remove();
  });

  /** Drags on the colorbar by some pixels. */
  const drag = (x: number, y: number) => {
    const { left, top } = container.getBoundingClientRect();
    const send = (type: string, target: EventTarget, dx: number, dy: number) =>
      target.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          clientX: left + 10 + dx,
          clientY: top + 100 + dy,
        })
      );

    send('mousedown', container.firstElementChild, 0, 0);
    send('mousemove', document, x, y);
    send('mouseup', document, x, y);
  };

  return { colorbar, drag };
}

const { GPU, CPU } = Core.RenderBackends;

describe('A colorbar', () => {
  test.each(
    [GPU, CPU].flatMap((renderBackend) =>
      [ACQUISITION, AXIAL].map((orientation) => ({
        renderBackend,
        orientation,
      }))
    )
  )(
    'starts with the window on display and drags from it ($renderBackend, $orientation)',
    async ({ renderBackend, orientation }) => {
      const viewport = await open();

      addSeries();
      await viewport.setDisplaySets({
        displaySetId: 'series',
        options: { renderBackend, orientation },
      });
      if (orientation === AXIAL) await viewport.ensureVolume();
      await renderAndWait(ctx.element, viewport);

      // The window of the file first.
      const stated = windowOf(viewport);
      const first = addColorbar(ctx.element).colorbar;

      expect(stated.upper - stated.lower).toBeCloseTo(399, 0);
      expect(first.voiRange).toEqual(stated);
      first.destroy();

      viewport.setDisplaySetAppearance('series', {
        voiRange: { lower: 0, upper: 80 },
      });

      const { colorbar, drag } = addColorbar(ctx.element);

      expect(colorbar.voiRange).toEqual({ lower: 0, upper: 80 });
      drag(0, 2);
      expect(colorbar.voiRange).toEqual({ lower: 8, upper: 88 });
      expect(windowOf(viewport)).toEqual({ lower: 8, upper: 88 });
    }
  );

  test('shows and sets the window of a volume in 3D', async () => {
    await open();
    addSeries();

    const engine = new RenderingEngine('volume3d');
    const element = document.createElement('div');

    element.style.width = element.style.height = `${SIZE}px`;
    document.body.appendChild(element);
    undo.push(() => {
      engine.destroy();
      element.remove();
    });
    engine.enableElement({
      viewportId: 'volume3d',
      type: Core.ViewportType.VOLUME_3D,
      element,
    });

    const viewport = engine.getViewport<VolumeViewport3D>('volume3d');

    await viewport.setDisplaySets({ displaySetId: 'series' });
    viewport.setDisplaySetAppearance('series', {
      voiRange: { lower: 0, upper: 80 },
    });

    const { colorbar, drag } = addColorbar(element);

    expect(colorbar.voiRange).toEqual({ lower: 0, upper: 80 });
    drag(0, 2);
    expect(windowOf(viewport)).toEqual({ lower: 8, upper: 88 });
  });

  test('leaves each image its own window', async () => {
    const viewport = await open();

    addSeries({ window: (image) => ({ center: 100 * image, width: 200 }) });
    await viewport.setDisplaySets({
      displaySetId: 'series',
      options: { orientation: ACQUISITION },
    });

    const shown: number[] = [];
    const { colorbar } = addColorbar(ctx.element);

    for (const image of [1, 2, 3]) {
      await viewport.setImageIdIndex(image);
      await renderAndWait(ctx.element, viewport);
      shown.push(windowOf(viewport).lower);
      expect(colorbar.voiRange).toEqual(windowOf(viewport));
    }

    expect(shown[1] - shown[0]).toBe(100);
    expect(shown[2] - shown[1]).toBe(100);
    expect(viewport.getDisplaySetAppearance('series')).toEqual({});
  });

  test('stays at the default of the image after a reset', async () => {
    const viewport = await open();

    addSeries();
    await viewport.setDisplaySets({
      displaySetId: 'series',
      options: { orientation: ACQUISITION },
    });

    const stated = windowOf(viewport);
    const { colorbar, drag } = addColorbar(ctx.element);

    drag(0, 10);
    expect(windowOf(viewport)).not.toEqual(stated);
    viewport.resetDisplaySetAppearance('series');

    expect(colorbar.voiRange).toEqual(stated);
    expect(viewport.getDisplaySetAppearance('series')).toEqual({});
  });

  test('opens on an image of one value', async () => {
    const viewport = await open();

    addSeries({ value: () => 300 });
    await viewport.setDisplaySets({
      displaySetId: 'series',
      options: { orientation: ACQUISITION },
    });

    expect(addColorbar(ctx.element).colorbar.voiRange).toEqual(
      windowOf(viewport)
    );
  });

  test('of a pane that closed ignores its volume and the mouse', async () => {
    const viewport = await open();

    addSeries();
    await viewport.setDisplaySets({
      displaySetId: 'series',
      options: { orientation: AXIAL },
    });
    await viewport.ensureVolume();

    const volumeId = viewport.getVolumeId();
    const { colorbar, drag } = addColorbar(ctx.element, volumeId);
    const errors: unknown[] = [];
    const listen = (event: ErrorEvent) => {
      errors.push(event.message);
      event.preventDefault();
    };

    window.addEventListener('error', listen);
    undo.push(() => window.removeEventListener('error', listen));
    ctx.renderingEngine.disableElement(ctx.viewportId);
    // Called as the event target does, which only logs what a listener throws.
    expect(() =>
      colorbar['_imageVolumeModifiedCallback']({
        detail: { volumeId },
      } as Types.EventTypes.ImageVolumeModifiedEvent)
    ).not.toThrow();
    drag(5, 5);

    expect(errors).toEqual([]);
    expect(colorbar.imageRange).toBeDefined();
  });
});

describe('A window drag on a PET image', () => {
  // The loader gives 2 * 100 Bq/mL, and SUV with a factor that it can use.
  test.each([
    { name: 'in SUV', suvbw: 0.05, isSuv: true },
    { name: 'in Bq/mL', suvbw: undefined, isSuv: false },
    { name: 'in Bq/mL, with a weight of 0', suvbw: 0, isSuv: false },
    { name: 'in Bq/mL, with a dose of 0', suvbw: Infinity, isSuv: false },
  ])('$name', async ({ suvbw, isSuv }) => {
    const viewport = await open();

    undo.push(initPart10());

    const imageId = addPart10File(
      {
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.128',
        Modality: 'PT',
        RescaleSlope: 2,
      },
      [100]
    );
    let factor = suvbw;
    const provider = (type: string, id: string) =>
      id === imageId
        ? {
            scalingModule: factor === undefined ? undefined : { suvbw: factor },
            petSeriesModule: { units: 'BQML' },
          }[type]
        : undefined;

    metaData.addProvider(provider, 30000);
    undo.push(() => metaData.removeProvider(provider));
    displaySetRegistry.add('pet', { imageIds: [imageId] });
    await viewport.setDisplaySets({
      displaySetId: 'pet',
      options: { orientation: ACQUISITION },
    });
    viewport.setDisplaySetAppearance('pet', {
      voiRange: { lower: 0, upper: 5 },
    });
    await renderAndWait(ctx.element, viewport);
    // A factor that comes after the load does not change the pixels.
    factor = 0.05;

    mouseDrag(ctx.element, [100, 100], [130, 60], { steps: 4 });

    const { lower, upper } = windowOf(viewport);
    const { drag } = addColorbar(ctx.element);

    if (isSuv) {
      // 5 SUV over the height of the pane, and only the upper end moves.
      expect(lower).toBe(0);
      expect(upper).toBeCloseTo(5 + (40 * 5) / SIZE, 5);
      drag(0, 10);
      expect(windowOf(viewport).upper).toBeCloseTo(upper + 50 / SIZE, 5);
    } else {
      expect(lower).not.toBe(0);
      drag(0, 10);
      expect(windowOf(viewport).upper).toBeCloseTo(upper + 40, 5);
    }
  });

  test('uses SUV steps for the colorbar of a PET volume under any id', async () => {
    const viewport = await open();
    const [ct, pt] = ['ct', 'pt'].map((name) =>
      registerOrientedSeries({
        name,
        dimensions: [32, 32, 6],
        modality: name.toUpperCase(),
        value: (i) => i,
      })
    );

    undo.push(ct.unregister, pt.unregister);
    displaySetRegistry.add('fused', {
      imageIds: pt.imageIds,
      volumeId: 'cornerstoneStreamingImageVolume:another-name',
    });
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { orientation: AXIAL } },
      {
        displaySetId: 'fused',
        options: { orientation: AXIAL, role: 'overlay' },
      }
    );
    await viewport.ensureVolume();
    // As the loader marks a volume that it turned into SUV.
    cache.getVolume('cornerstoneStreamingImageVolume:another-name').scaling = {
      PT: { suvbw: 0.05 },
    };
    viewport.setDisplaySetAppearance('fused', {
      voiRange: { lower: 0, upper: 5 },
    });

    const { drag } = addColorbar(ctx.element, 'fused');

    drag(0, 10);
    expect(windowOf(viewport, 'fused').upper).toBeCloseTo(5 + 50 / SIZE, 5);
  });
});
