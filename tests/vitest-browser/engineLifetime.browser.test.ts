import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  eventTarget,
  getConfiguration,
  getEnabledElement,
  getRenderingCapabilities,
  getRenderingEngine,
  getRenderingEngines,
  imageLoadPoolManager,
  imageLoader,
  init as initCore,
  isWebGLBlocked,
  RenderingEngine,
  resetRenderingCapabilities,
  setRenderBackend,
  utilities,
  volumeLoader,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  Enums as ToolEnums,
  init as initTools,
  LengthTool,
  removeTool,
  SynchronizerManager,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import { mouseDrag } from './harness';
import {
  greyAt,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';
import { wait } from './harness/wait';

// What a rendering engine, its panes and the browser hold when an application
// closes a study, makes an engine again, changes the backend or leaves a pane.

const { BlendModes, Events, OrientationAxis, RenderBackends, ViewportType } =
  Enums;
const { AXIAL, SAGITTAL } = OrientationAxis;
const SLICES = 24;
const GREY = 180;
const rendering = () => getConfiguration().rendering;
const THROTTLE_MS = 5000;
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };

let stack: HeldImageStack;
let elements: HTMLDivElement[] = [];
let engineMode: string;

beforeEach(() => {
  initCore();
  engineMode = rendering().renderingEngineMode;
  imageLoadPoolManager.setMaxSimultaneousRequests(
    Enums.RequestType.Prefetch,
    100
  );
  volumeLoader.registerVolumeLoader(
    'engineLifetime',
    cornerstoneStreamingImageVolumeLoader
  );
  stack = registerHeldImageStack({
    name: 'ct',
    sliceCount: SLICES,
    value: () => GREY,
  });
  displaySetRegistry.add('ct', {
    imageIds: stack.imageIds,
    volumeId: 'engineLifetime:ct',
  });
});

afterEach(() => {
  getRenderingEngines().forEach((engine) => engine.destroy());
  vi.restoreAllMocks();
  setRenderBackend(RenderBackends.Auto);
  rendering().renderingEngineMode = engineMode as never;
  rendering().planar.cpuVolume.volumeModifiedThrottleMs = THROTTLE_MS;
  Object.assign(imageLoadPoolManager.maxNumRequests, maxNumRequests);
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
});

function addPane(
  engine: RenderingEngine,
  viewportId: string,
  { width = 200, height = 200, type = ViewportType.PLANAR } = {}
): PlanarViewport {
  const element = document.createElement('div');

  element.style.cssText = `width:${width}px;height:${height}px;position:relative`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

const voiRange = { lower: 0, upper: 255 };

describe('closing a study before its panes', () => {
  const slab = {
    slabThickness: 16,
    blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
  };

  test.each([
    ['CPU', 'axial', AXIAL, {}],
    ['CPU', 'sagittal', SAGITTAL, {}],
    ['CPU', 'slab', AXIAL, slab],
    ['GPU', 'axial', AXIAL, {}],
    ['GPU', 'sagittal', SAGITTAL, {}],
    ['GPU', 'slab', AXIAL, slab],
  ] as const)(
    'raises no error for a draw that still waited (%s, %s)',
    async (backend, _name, orientation, appearance) => {
      rendering().planar.cpuVolume.volumeModifiedThrottleMs = 150;

      const engine = new RenderingEngine('closing');
      const viewport = addPane(engine, 'pane');
      const errors: unknown[] = [];
      const onError = (evt: Event) =>
        errors.push((evt as CustomEvent).detail.error);
      // Where the library logs what a listener or a task of a frame throws. It
      // keeps console.error from its start, so a spy on that hears nothing.
      const logged = [
        ['eventTarget'],
        ['RenderingEngine', 'BaseRenderingEngine'],
      ].map((name) =>
        vi.spyOn(utilities.logger.coreLog.getLogger(...name), 'error')
      );

      const onThrown = (evt: ErrorEvent) => errors.push(evt.message);

      eventTarget.addEventListener(Events.RENDER_PATH_ERROR, onError);
      window.addEventListener('error', onThrown);
      stack.hold(...Array.from({ length: 10 }, (_, index) => 14 + index));
      await viewport.setDisplaySets({
        displaySetId: 'ct',
        options: {
          orientation,
          renderBackend: RenderBackends[backend],
          appearance: { voiRange, ...appearance },
        },
      });
      viewport.setViewState({
        slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, 6] },
      });
      viewport.render();
      await expect
        .poll(() => greyAt(viewport, 0.5, 0.5))
        .toBeGreaterThan(GREY - 5);

      await wait(300);

      const { viewportStatus } = viewport;
      const volume = cache.getVolume('engineLifetime:ct');

      // Deliveries, of which the clock of the load still holds the draw.
      stack.release(14, 15, 16);
      await wait(5);
      cache.purgeCache();
      expect(greyAt(viewport)).toBeGreaterThan(GREY - 5);
      stack.release(17, 18, 19);
      // A volume of an application can still tell of a frame after its end.
      (volume.loadStatus as { loading: boolean }).loading = true;
      [
        Events.IMAGE_VOLUME_MODIFIED,
        Events.IMAGE_VOLUME_LOADING_COMPLETED,
      ].forEach((type) =>
        eventTarget.dispatchEvent(
          new CustomEvent(type, { detail: { volumeId: volume.volumeId } })
        )
      );
      await wait(400);
      expect(errors).toEqual([]);
      expect(viewport.viewportStatus).toBe(viewportStatus);
      expect(greyAt(viewport)).toBeGreaterThan(GREY - 5);

      // An application can still call the pane until it closes it.
      viewport.render();
      viewport.setZoom(2);
      viewport.setDisplaySetAppearance('ct', { visible: true });
      viewport.element.style.width = '240px';
      engine.resize();
      expect(viewport.getImageData()).toBeUndefined();
      await wait(250);
      expect(errors).toEqual([]);
      expect(logged.flatMap(({ mock }) => mock.calls)).toEqual([]);

      // The next study draws in the same pane.
      stack.release(20, 21, 22, 23);
      await viewport.setDisplaySets({
        displaySetId: 'ct',
        options: { orientation, appearance: { voiRange } },
      });
      viewport.render();
      await expect.poll(() => greyAt(viewport)).toBeGreaterThan(GREY - 5);
      eventTarget.removeEventListener(Events.RENDER_PATH_ERROR, onError);
      window.removeEventListener('error', onThrown);
      expect(errors).toEqual([]);
    }
  );
});

describe('the backend of a tiled engine', () => {
  const sizeOf = (viewport: PlanarViewport) => {
    const { width, height } = viewport.getCanvas();

    return [width, height];
  };
  const inPixels = (...size: number[]) =>
    size.map((length) => Math.round(length * window.devicePixelRatio));

  test('draws every pane on the GPU after a resize on the CPU', async () => {
    rendering().renderingEngineMode = Enums.RenderingEngineModeEnum
      .Tiled as never;
    setRenderBackend(RenderBackends.CPU);

    const engine = new RenderingEngine('tiled');
    const axial = addPane(engine, 'axial', { width: 200, height: 120 });
    const sagittal = addPane(engine, 'sagittal', { width: 140, height: 180 });
    const stackPane = addPane(engine, 'stack', { width: 90, height: 60 });

    await axial.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: AXIAL, appearance: { voiRange } },
    });
    await sagittal.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL, appearance: { voiRange } },
    });
    await stackPane.setDisplaySets({
      displaySetId: 'ct',
      options: { appearance: { voiRange } },
    });

    const panes = [axial, sagittal, stackPane];
    const showsAll = (draw: string) =>
      expect
        .poll(() =>
          panes.map((pane) => [
            pane.getRenderPlan()[0]?.draw,
            Math.abs(greyAt(pane) - GREY) < 4,
          ])
        )
        .toEqual(panes.map(() => [draw, true]));

    await showsAll('canvas');
    engine.resize();
    axial.element.style.width = '170px';
    engine.resize();
    await showsAll('canvas');

    for (let round = 0; round < 2; round++) {
      setRenderBackend(RenderBackends.GPU);
      await showsAll('webgl');
      expect(panes.map(sizeOf)).toEqual([
        inPixels(round ? 150 : 170, 120),
        inPixels(140, 180),
        inPixels(90, 60),
      ]);

      // A pane that drew on the GPU hides its canvas in the same way.
      setRenderBackend(RenderBackends.CPU);
      await showsAll('canvas');
      axial.element.style.width = '150px';
      engine.resize();
      await showsAll('canvas');
    }
  });
});

describe('an engine whose id another engine takes', () => {
  beforeEach(() => {
    initTools();
    addTool(LengthTool);
  });

  afterEach(() => {
    ToolGroupManager.destroy();
    SynchronizerManager.destroy();
    annotation.state.removeAllAnnotations();
    removeTool(LengthTool);
  });

  test.each([
    ['other viewport ids', 'second'],
    ['the same viewport ids', 'first'],
  ])(
    'leaves the panes of the new engine alone when it goes (%s)',
    async (_name, viewportId) => {
      const old = new RenderingEngine('page');
      const oldPane = addPane(old, 'first');

      await oldPane.setDisplaySets({ displaySetId: 'ct' });

      const group = ToolGroupManager.createToolGroup('group');
      const sync = SynchronizerManager.createSynchronizer(
        'sync',
        Events.CAMERA_MODIFIED,
        () => {
          heard++;
        }
      );
      let heard = 0;

      group.addTool(LengthTool.toolName);
      group.addViewport('first', 'page');
      sync.add({ renderingEngineId: 'page', viewportId: 'first' });

      // A page that mounts its new view before it unmounts the old one.
      const fresh = new RenderingEngine('page');
      const pane = addPane(fresh, viewportId);
      const other = addPane(fresh, 'other');
      const closed: unknown[] = [];
      const onClosed = (evt: Event) =>
        closed.push((evt as CustomEvent).detail.viewport);

      await pane.setDisplaySets({ displaySetId: 'ct' });
      await other.setDisplaySets({ displaySetId: 'ct' });
      group.addViewport(viewportId, 'page');
      sync.add({ renderingEngineId: 'page', viewportId });
      sync.addTarget({ renderingEngineId: 'page', viewportId: 'other' });
      group.setToolActive(LengthTool.toolName, {
        bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
      });
      expect(old.hasBeenDestroyed).toBe(false);
      // The ids of the old element name the new engine from here on.
      expect(getEnabledElement(oldPane.element)).toBeUndefined();
      eventTarget.addEventListener(Events.ELEMENT_DISABLED, onClosed);
      old.destroy();
      eventTarget.removeEventListener(Events.ELEMENT_DISABLED, onClosed);
      // The ids name the new pane already, so the event names the old one.
      expect(closed).toEqual([oldPane]);

      expect(old.hasBeenDestroyed).toBe(true);
      expect(fresh.hasBeenDestroyed).toBe(false);
      expect(getRenderingEngine('page')?.getViewport(viewportId)).toBe(pane);
      expect(getEnabledElement(pane.element)?.viewport).toBe(pane);
      expect(getEnabledElement(oldPane.element)).toBeUndefined();
      expect(group.getViewportIds()).toEqual([viewportId]);
      expect(sync.getSourceViewports()).toEqual([
        { renderingEngineId: 'page', viewportId },
      ]);

      heard = 0;
      pane.setZoom(2);
      expect(heard).toBeGreaterThan(0);

      mouseDrag(pane.element, [60, 60], [140, 100]);
      await expect
        .poll(() => pane.element.querySelectorAll('svg line').length)
        .toBeGreaterThan(0);
      expect(annotation.state.getAllAnnotations()).toHaveLength(1);

      fresh.destroy();
      expect(getRenderingEngine('page')).toBeUndefined();
      expect(group.getViewportIds()).toEqual([]);
      expect(sync.getSourceViewports()).toEqual([]);
    }
  );

  test('draws nothing for a call that comes after its end', async () => {
    const thrown: unknown[] = [];
    const onThrown = (evt: ErrorEvent) => thrown.push(evt.message);
    const engine = new RenderingEngine('late');

    addPane(engine, 'pane');
    engine.destroy();
    window.addEventListener('error', onThrown);
    engine.renderViewports(['pane']);
    engine.renderViewport('pane');
    engine.destroy();
    await wait(60);
    window.removeEventListener('error', onThrown);
    expect(thrown).toEqual([]);
    expect(() => engine.getViewports()).toThrow(/destroy/);
  });
});

describe('the textures of a pane', () => {
  test.each([
    ['3D view', ViewportType.VOLUME_3D, {}],
    ['slice of a 3D texture', ViewportType.PLANAR, { textureMode: '3d' }],
    ['sampled slice', ViewportType.PLANAR, { textureMode: 'auto' }],
  ] as const)(
    'stay as many through mounts, windows and scrolls, and go with it (%s)',
    async (_name, type, options) => {
      const textures = new Set<WebGLTexture>();
      const { createTexture, deleteTexture } = WebGL2RenderingContext.prototype;

      vi.spyOn(
        WebGL2RenderingContext.prototype,
        'createTexture'
      ).mockImplementation(function (this: WebGL2RenderingContext) {
        const texture = createTexture.call(this);

        textures.add(texture);
        return texture;
      });
      vi.spyOn(
        WebGL2RenderingContext.prototype,
        'deleteTexture'
      ).mockImplementation(function (this: WebGL2RenderingContext, texture) {
        textures.delete(texture);
        deleteTexture.call(this, texture);
      });

      // A software rasterizer draws planar panes on the CPU by default.
      setRenderBackend(RenderBackends.GPU);

      const engine = new RenderingEngine('textures');
      const pane = addPane(engine, 'pane', { type } as never);
      const neighbour = addPane(engine, 'neighbour');
      const draw = async (viewport: PlanarViewport) => {
        viewport.render();
        await wait(40);
      };
      const mount = async () => {
        await pane.setDisplaySets({
          displaySetId: 'ct',
          options:
            type === ViewportType.PLANAR
              ? { orientation: AXIAL, ...options }
              : {},
        });
        await draw(pane);
      };

      await neighbour.setDisplaySets({
        displaySetId: 'ct',
        options: { orientation: AXIAL, appearance: { voiRange } },
      });
      await draw(neighbour);

      const before = textures.size;

      await mount();
      await wait(200);

      const mounted = textures.size;

      expect(mounted).toBeGreaterThan(before);

      for (let round = 0; round < 5; round++) {
        await mount();
      }
      expect(textures.size).toBe(mounted);

      for (let round = 0; round < 5; round++) {
        pane.setDisplaySetAppearance('ct', {
          voiRange: { lower: 0, upper: 200 + 10 * round },
        });
        if (type === ViewportType.PLANAR) {
          pane.scroll(1);
        }
        await draw(pane);
      }
      expect(textures.size).toBe(mounted);

      engine.disableElement('pane');
      await draw(neighbour);
      await draw(neighbour);
      expect(Math.abs(greyAt(neighbour) - GREY)).toBeLessThan(4);
      expect(textures.size).toBeLessThanOrEqual(mounted - 2);
      engine.destroy();
      cache.purgeCache();
      expect(textures.size).toBe(0);
    }
  );
});

describe('a wait for WebGL that another tab starts', () => {
  const BLOCK_KEY = 'cornerstone3D.webglBlockedUntil';

  afterEach(() => {
    localStorage.removeItem(BLOCK_KEY);
    resetRenderingCapabilities({ clearStorage: true });
  });

  // Safari has no idle callback, so its warm-up cannot be held back.
  test.skipIf(!('requestIdleCallback' in window))(
    'ends for a pane that read the formats of the GPU during it',
    async () => {
      resetRenderingCapabilities({ clearStorage: true });

      const expected = { ...getRenderingCapabilities() };

      resetRenderingCapabilities({ clearStorage: true });
      // Hold back the idle warm-up, which would read the formats before the wait.
      vi.spyOn(window, 'requestIdleCallback').mockReturnValue(0);
      // The profile of the page is there, its formats are not read yet.
      expect(getRenderingCapabilities().webgl).toBe(true);
      localStorage.setItem(
        BLOCK_KEY,
        JSON.stringify({
          until: Date.now() + 900,
          reason: 'cooldown',
          at: Date.now(),
        })
      );
      expect(isWebGLBlocked()).toBe(true);
      expect(getRenderingCapabilities().floatLinear).toBe(false);
      expect(getRenderingCapabilities().norm16).toBe(false);

      const engine = new RenderingEngine('waiting');
      const during = addPane(engine, 'during');
      const options = {
        orientation: SAGITTAL,
        renderBackend: RenderBackends.GPU,
        appearance: { voiRange },
      };

      await during.setDisplaySets({ displaySetId: 'ct', options });
      await expect.poll(() => isWebGLBlocked(), { timeout: 3000 }).toBe(false);

      const after = addPane(engine, 'after');

      await after.setDisplaySets({ displaySetId: 'ct', options });
      await expect
        .poll(() => [greyAt(during), greyAt(after)].map((grey) => grey > 170))
        .toEqual([true, true]);
      expect({ ...getRenderingCapabilities() }).toEqual(expected);
    }
  );
});
