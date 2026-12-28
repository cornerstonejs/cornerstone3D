import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '../src/index';
import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import { coreLog } from '../src/utilities/logger';
import {
  createHeldSeries,
  createPlanarViewport,
  setUpHeldSeries,
  settle,
  SPACING,
  tearDownHeldSeries,
} from './utils/heldSeries';
import { createRandom } from './utils/randomSlabs';
import { create2DStandIn, createWebGL2StandIn } from './utils/webglStandIn';

const { cache, Enums, imageLoader, metaData, setRenderBackend, utilities } =
  cornerstone3D;
const { MetadataModules, ViewportStatus, ViewportType } = Enums;

/**
 * Which images of a stack a scroll loads and shows while the images are not
 * loaded, on both render paths that draw images. In a fast scroll the image
 * where the user stops must not wait for all that passed by, so an image waits
 * while two are on their way, and is not loaded when the user has gone on.
 * The requirements are PLANAR-U-2 and PLANAR-U-3 of the planar viewport.
 */

jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRenderingCapabilities: () => ({
    webgl: true,
    maxTextureSize: 4096,
    max3DTextureSize: 2048,
    renderer: 'WebGL 2.0 stand-in',
    softwareRasterizer: false,
    webglCanvasCopy: true,
    norm16: true,
    norm16Linear: true,
    float: true,
    floatLinear: true,
    halfFloat: true,
    halfFloatLinear: true,
  }),
}));

const SLICES = 40;
/** The time that a link needs for one image, longer than a fast step. */
const LOAD_MS = 100;
const FAST_STEP_MS = 16;

const engines = [];
const { getContext } = HTMLCanvasElement.prototype;

/** A pane of the real rendering engine, on a stand-in for WebGL. */
function createGpuViewport(viewportId) {
  const element = document.createElement('div');

  for (const key of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ]) {
    Object.defineProperty(element, key, { value: 64 });
  }
  document.body.appendChild(element);

  const engine = new ContextPoolRenderingEngine(`engine-${viewportId}`);

  engines.push(engine);
  engine.enableElement({ viewportId, element, type: ViewportType.PLANAR });

  return engine.getViewport(viewportId);
}

const pass = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

describe.each(['gpu', 'cpu'])('A scroll through a stack on the %s', (path) => {
  let ct;
  let loadTime;
  let viewport;
  let shown;

  const createViewport = (viewportId = 'pane') =>
    path === 'gpu'
      ? createGpuViewport(viewportId)
      : createPlanarViewport(viewportId);

  /** The indexes of the images that a viewport shows from now on. */
  function recordShown(pane) {
    const indexes = [];

    pane.element.addEventListener(Enums.Events.NEW_IMAGE, ({ detail }) =>
      indexes.push(detail.sliceIndex)
    );

    return indexes;
  }

  /** Shows image 0 of the series, by real timers. */
  async function open(pane, ...displaySetIds) {
    await pane.setDisplaySets(
      ...displaySetIds.map((displaySetId) => ({ displaySetId }))
    );
    await settle();
  }

  /** Asks for one image after the other, one each `every` ms. */
  async function goThrough(indexes, every = FAST_STEP_MS, pane = viewport) {
    const answers = [];

    for (const index of indexes) {
      answers.push(pane.setImageIdIndex(index));
      await pass(every);
    }

    return answers;
  }

  const upTo = (last) => Array.from({ length: last }, (_, step) => step + 1);

  beforeEach(async () => {
    if (path === 'gpu') {
      HTMLCanvasElement.prototype.getContext = function (type) {
        return type === '2d'
          ? (this.standIn2D ??= create2DStandIn(this))
          : (this.standInGL ??= createWebGL2StandIn(this));
      };
    }

    setUpHeldSeries();
    setRenderBackend(path);

    loadTime = () => 0;
    ct = createHeldSeries('ct', { slices: SLICES, loadTime: () => loadTime() });
    viewport = createViewport();
    await open(viewport, 'ct');
    shown = recordShown(viewport);
    ct.loads.length = 0;
    loadTime = () => LOAD_MS;
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  });

  afterEach(() => {
    jest.useRealTimers();
    engines.splice(0).forEach((engine) => engine.destroy());
    tearDownHeldSeries();
    HTMLCanvasElement.prototype.getContext = getContext;
  });

  /** The last request shows, and nothing is left to come. */
  async function expectToEndOn(index, pane = viewport) {
    await pass(1000);
    expect(pane.getCurrentImageId()).toBe(ct.imageIds[index]);
    expect(pane.getCurrentImageIdIndex()).toBe(index);
    expect(pane.viewportStatus).toBe(ViewportStatus.RENDERED);
  }

  it('shows every image of steps that are slower than the loads', async () => {
    await goThrough(upTo(6), 2 * LOAD_MS);

    expect(shown).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ct.loads).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('shows images that are loaded at once, however fast the steps are', async () => {
    const loading = imageLoader.loadAndCacheImages(ct.imageIds.slice(1, 9));

    await pass(LOAD_MS);
    await Promise.all(loading);
    await goThrough(upTo(8), 0);

    expect(shown).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('ends on the image where the user stops', async () => {
    await goThrough(upTo(30));
    await expectToEndOn(30);
    expect(shown.at(-1)).toBe(30);
  });

  it.each([
    ['one that is loaded', [1, 2, 3, 2, 1, 0], 0],
    ['one that loads', [4, 8, 12, 8, 4], 4],
    ['one that passed by', [4, 8, 12, 8], 8],
  ])('ends where it comes back to, %s', async (_name, indexes, last) => {
    await goThrough(indexes);
    await expectToEndOn(last);
  });

  it('ends on the image of a jump that comes during a drag', async () => {
    await goThrough([1, 2, 3, 30]);
    await expectToEndOn(30);
  });

  it('goes on at the other end of the stack with loop', async () => {
    await goThrough([SLICES - 3]);
    for (let step = 0; step < 6; step++) {
      void viewport.scroll(1, { loop: true });
      await pass(FAST_STEP_MS);
    }
    await expectToEndOn(3);
  });

  it('ends on the last image when one before it fails', async () => {
    [1, 2, 3, 4].forEach((slice) => ct.fail(slice));
    await goThrough([1, 2, 3, 4, 5]);
    await expectToEndOn(5);
  });

  it('ends on the last image when one before it never comes', async () => {
    ct.hold(1);
    await goThrough([1, 2, 3, 4, 5]);
    await expectToEndOn(5);
  });

  it('ends on the last image, and shows none that passed by, at any pace and with any load times', async () => {
    const random = createRandom(11);
    const passedBy = [];

    viewport.element.addEventListener(Enums.Events.NEW_IMAGE, ({ detail }) => {
      if (detail.sliceIndex !== viewport.getCurrentImageIdIndex()) {
        passedBy.push(detail.sliceIndex);
      }
    });

    for (let walk = 0; walk < 25; walk++) {
      const pace = 120 * random() ** 2;
      const slowest = 300 * random();
      let index = viewport.getCurrentImageIdIndex();

      loadTime = () => slowest * random();

      for (let step = 0; step < 20; step++) {
        index += Math.round(6 * random() - 2);
        index = Math.min(SLICES - 1, Math.max(0, index));
        void viewport.setImageIdIndex(index);
        await pass(2 * pace * random());
      }
      await expectToEndOn(index);
      cache.purgeCache();
    }

    expect(passedBy).toEqual([]);
  });

  it('is loading until the last image shows', async () => {
    await goThrough([1, 2, 3]);
    await pass(LOAD_MS / 2);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[0]);
    expect(viewport.getCurrentImageIdIndex()).toBe(3);
    await expectToEndOn(3);
  });

  it('answers each request with the id of its image', async () => {
    const answers = await goThrough(upTo(12));

    await pass(1000);
    expect(await Promise.all(answers)).toEqual(ct.imageIds.slice(1, 13));
  });

  it('loads the first images, the last one, and two at a time between', async () => {
    const steps = 30;

    await goThrough(upTo(steps));
    await expectToEndOn(steps);

    expect(ct.loads[0]).toBe(1);
    expect(ct.loads.at(-1)).toBe(steps);
    // The images that the link brings while the user scrolls, and the last ones.
    expect(ct.loads.length).toBeLessThanOrEqual(
      2 * Math.ceil((steps * FAST_STEP_MS) / LOAD_MS) + 2
    );
  });

  /** Asks for two images, 1 and 2, which take the places on the way. */
  async function takePlaces() {
    void viewport.setImageIdIndex(1);
    await pass(10);
    void viewport.setImageIdIndex(2);
    await pass(10);
    expect(ct.loads).toEqual([1, 2]);
  }

  it('loads the next image as soon as one of two before it is there', async () => {
    await takePlaces();
    await pass(LOAD_MS - 30);
    void viewport.setImageIdIndex(3);
    await pass(9);
    expect(ct.loads).toEqual([1, 2]);
    await pass(1);
    expect(ct.loads).toEqual([1, 2, 3]);
  });

  it('loads the next image as soon as one of two before it has failed', async () => {
    ct.hold(1, 2);
    await takePlaces();
    void viewport.setImageIdIndex(3);
    await pass();
    expect(ct.loads).toEqual([1, 2]);
    ct.fail(2);
    await pass();
    expect(ct.loads).toEqual([1, 2, 3]);
  });

  it('waits 40 ms at most for images that do not come', async () => {
    ct.hold(1, 2);
    await takePlaces();
    void viewport.setImageIdIndex(3);
    await pass(39);
    expect(ct.loads).toEqual([1, 2]);
    await pass(1);
    expect(ct.loads).toEqual([1, 2, 3]);
    await expectToEndOn(3);
  });

  it('shows the images after one that never comes, in a steady drag on a fast link', async () => {
    loadTime = () => 5;
    ct.hold(5);
    await goThrough(upTo(30));

    expect(shown).toEqual(upTo(30).filter((slice) => slice !== 5));
  });

  it('forgets images that never come once newer ones load', async () => {
    ct.hold(1, 2);
    await takePlaces();
    void viewport.setImageIdIndex(3);
    await pass(40);
    void viewport.setImageIdIndex(4);
    await pass();
    expect(ct.loads).toEqual([1, 2, 3]);
    await pass(40);
    expect(ct.loads).toEqual([1, 2, 3, 4]);
    await expectToEndOn(4);

    // Two images that are on their way for good hold back nothing any more.
    ct.loads.length = 0;
    shown.length = 0;
    loadTime = () => 5;
    ct.hold(10);
    await goThrough([7, 8, 9, 10, 11, 12]);
    expect(shown).toEqual([7, 8, 9, 11, 12]);
  });

  it('shows an image that is loaded at once while others are on their way, which the image after it waits for', async () => {
    void imageLoader.loadAndCacheImage(ct.imageIds[4]);
    await pass(LOAD_MS);
    ct.loads.length = 0;
    ct.hold(1, 2);
    await takePlaces();
    void viewport.setImageIdIndex(4);
    await pass();
    expect(shown).toEqual([4]);
    void viewport.setImageIdIndex(3);
    await pass();
    expect(ct.loads).toEqual([1, 2]);
    ct.release(1);
    await pass();
    expect(ct.loads).toEqual([1, 2, 3]);
  });

  it('shows an image that a prefetch brings while it waits as soon as it is there', async () => {
    void imageLoader.loadAndCacheImage(ct.imageIds[3]);
    await pass(LOAD_MS - 30);
    ct.loads.length = 0;
    ct.hold(1, 2);
    await takePlaces();
    void viewport.setImageIdIndex(3);
    await pass(9);
    expect(shown).toEqual([]);
    await pass(1);
    expect(shown).toEqual([3]);
    expect(ct.loads).toEqual([1, 2]);
  });

  it('shows the first stage of every image when that comes sooner than the next step', async () => {
    const loadImages = jest.fn(async ([imageId], listener) => {
      listener.successCallback(
        imageId,
        await imageLoader.loadAndCacheImage(imageId)
      );
      // The better stages.
      await new Promise((resolve) => setTimeout(resolve, 10 * LOAD_MS));
    });

    metaData.addProvider((type) =>
      type ===
      utilities.imageRetrieveMetadataProvider.IMAGE_RETRIEVE_CONFIGURATION
        ? { create: () => ({ loadImages }) }
        : undefined
    );
    await goThrough(upTo(5), 1.2 * LOAD_MS);

    expect(shown).toEqual([1, 2, 3, 4, 5]);
    expect(loadImages).toHaveBeenCalledTimes(5);
  });

  /** Lets the metadata provider of an application throw for one image. */
  function breakMetadataOf(index) {
    const error = new Error('the provider of the application broke');
    const logged = jest
      .spyOn(
        coreLog.getLogger('RenderingEngine', 'planarStackImageLoad'),
        'error'
      )
      .mockImplementation(() => {});

    metaData.addProvider((type, imageId) => {
      if (
        type === MetadataModules.TRANSFER_SYNTAX &&
        imageId === ct.imageIds[index]
      ) {
        throw error;
      }
    }, 40000);

    return { error, logged };
  }

  it('fails an image whose load throws after a wait, and tells the error', async () => {
    const { error, logged } = breakMetadataOf(3);

    await takePlaces();

    const answer = viewport.setImageIdIndex(3);

    await pass(LOAD_MS);
    expect(await answer).toBe(ct.imageIds[3]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOAD_FAILED);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[0]);
    expect(logged.mock.calls).toEqual([[expect.any(String), error]]);
    logged.mockRestore();

    // It holds back no image after that.
    void viewport.setImageIdIndex(4);
    expect(ct.loads).toEqual([1, 2, 4]);
    await expectToEndOn(4);
  });

  it('announces the image of a mount when the one that it goes to throws after a wait', async () => {
    const { logged } = breakMetadataOf(3);
    const other = createViewport('other');
    const announced = recordShown(other);

    ct.hold(1, 2);
    void other.setDisplaySets({
      displaySetId: 'ct',
      options: { initialViewReference: { sliceIndex: 1 } },
    });
    await pass();
    void other.setImageIdIndex(2);
    void other.setImageIdIndex(3);
    await pass(39);
    expect(announced).toEqual([]);
    await pass(1);
    expect(announced).toEqual([0]);
    expect(other.viewportStatus).toBe(ViewportStatus.LOAD_FAILED);
    logged.mockRestore();
  });

  it('does not wait for an image that was awaited, or whose event asks for the next one', async () => {
    ct.hold(1, 2, 3);
    for (const slice of [1, 2]) {
      const answer = viewport.setImageIdIndex(slice);

      ct.release(slice);
      expect(await answer).toBe(ct.imageIds[slice]);
    }
    expect(shown).toEqual([1, 2]);

    viewport.element.addEventListener(
      Enums.Events.NEW_IMAGE,
      () => void viewport.setImageIdIndex(4),
      { once: true }
    );
    void viewport.setImageIdIndex(3);
    ct.release(3);
    await pass();
    expect(ct.loads).toEqual([1, 2, 3, 4]);
  });

  it.each([
    ['removed', () => viewport.removeDisplaySet('ct')],
    ['mounted again', () => viewport.setDisplaySets({ displaySetId: 'ct' })],
    ['gone with its viewport', () => viewport.destroy()],
  ])(
    'loads nothing more for a display set that is %s while an image waits',
    async (_name, change) => {
      await takePlaces();
      void viewport.setImageIdIndex(3);
      void change();
      await pass(1000);
      expect(ct.loads).toEqual([1, 2]);
    }
  );

  it.each([
    ['sooner than', 30],
    ['later than', 250],
  ])(
    'changes a layer whose images come %s those of the source together with it',
    async (_name, layerMs) => {
      jest.useRealTimers();

      let layerLoadTime = 0;

      // A gap keeps the layer on its images, and off a volume of them.
      createHeldSeries('pt', {
        slices: SLICES - 1,
        position: (slice) => SPACING * (slice < 30 ? slice : slice + 1),
        loadTime: () => layerLoadTime,
      });
      await open(viewport, 'ct', 'pt');
      layerLoadTime = layerMs;
      jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });

      const pictures = [];
      const look = () => {
        const [source, layer] = ['ct', 'pt'].map(
          (id) => viewport.bindings.get(id).rendering
        );

        return [
          source.currentImageIdIndex,
          layer.excludeFromFidelity ? 'none' : layer.currentImageIdIndex,
        ];
      };

      viewport.element.addEventListener(Enums.Events.IMAGE_RENDERED, () =>
        pictures.push(look())
      );
      expect(look()).toEqual([0, 0]);

      for (const last of [20, 21, 3]) {
        const from = viewport.getCurrentImageIdIndex();
        const sign = Math.sign(last - from);

        await goThrough(
          Array.from(
            { length: Math.abs(last - from) },
            (_, step) => from + sign * (step + 1)
          )
        );
        await expectToEndOn(last);
        expect(look()).toEqual([last, last]);
      }
      expect(
        pictures.filter(
          ([source, layer]) => layer !== 'none' && layer !== source
        )
      ).toEqual([]);
    }
  );

  it('of one pane does not hold back another one', async () => {
    const other = createViewport('other');

    jest.useRealTimers();
    await open(other, 'ct');
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    ct.hold(1);
    void viewport.setImageIdIndex(1);
    await goThrough([20, 21, 22], 2 * LOAD_MS, other);
    await expectToEndOn(22, other);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
  });
});
