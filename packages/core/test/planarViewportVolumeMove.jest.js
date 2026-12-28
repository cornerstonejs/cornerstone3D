import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '../src/index';
import { coreLog } from '../src/utilities/logger';
import {
  createHeldSeries,
  createPlanarViewport,
  recordEvents,
  rounded,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { Enums, eventTarget } = cornerstone3D;
const { Events, ViewportStatus } = Enums;
const { ACQUISITION, CORONAL, SAGITTAL } = Enums.OrientationAxis;

/**
 * A planar viewport that shows acquired images and is asked for what only a
 * volume shows: it moves to the volume of its images in place, and keeps what
 * the clinician sees and set, also when the move fails or other calls come in
 * between, with the real render paths on the CPU. The requirements are
 * PLANAR-U-8 to 10 and 14 of the planar viewport requirements.
 */

let ct;
let viewport;
let gates;

const drawsVolume = (shown = viewport) => shown.getCurrentMode() === 'volume';
const canvasOf = (world) => rounded(viewport.worldToCanvas(world));

/** Holds the next load of a display set as a volume until `open` is called. */
function holdVolume(displaySetId) {
  gates.set(
    displaySetId,
    new Promise((resolve, reject) => {
      gates.open = resolve;
      gates.fail = () => reject(new Error('no volume'));
    })
  );
}

/**
 * Opens the gate of `holdVolume` and lets everything that follows run, in
 * virtual time. A volume that loads updates its picture at each tick of a clock
 * of 100 ms (`PLANAR_LOADING_UPDATE_MS`), so in real time a slow machine adds
 * draws that do not belong to the move.
 */
async function openInVirtualTime() {
  jest.useFakeTimers();

  try {
    gates.open();

    for (let turn = 0; turn < 6; turn++) {
      await jest.advanceTimersByTimeAsync(1);
    }
  } finally {
    jest.useRealTimers();
  }
}

beforeEach(async () => {
  setUpHeldSeries();
  ct = createHeldSeries('ct', {
    window: (slice) => ({
      windowCenter: [100 + slice],
      windowWidth: [200],
    }),
  });
  createHeldSeries('pt', { slices: 5 });
  viewport = createPlanarViewport();
  gates = new Map();

  const { load } = viewport.dataProvider;

  viewport.dataProvider.load = async function (displaySetId, options) {
    if (options.renderMode.toLowerCase().includes('slice')) {
      const gate = gates.get(displaySetId);

      gates.delete(displaySetId);
      await gate;
    }

    return load.call(this, displaySetId, options);
  };
  await viewport.setDisplaySets(
    { displaySetId: 'ct', options: { initialImageIdIndex: 6 } },
    { displaySetId: 'pt', options: { appearance: { opacity: 0.4 } } }
  );
  await settle();
});

afterEach(() => {
  jest.restoreAllMocks();
  tearDownHeldSeries();
});

describe('A turn of acquired images to another plane', () => {
  it('returns at once, keeps the picture until the volume is there, and then draws once', async () => {
    holdVolume('ct');

    const events = recordEvents(viewport);

    viewport.setOrientation(SAGITTAL);
    await settle();

    expect(viewport.getViewState().orientation).toBe(SAGITTAL);
    expect(drawsVolume()).toBe(false);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[6]);
    expect(events.order).not.toContain('drawn');

    const pipeline = [];
    const onPipeline = ({ detail }) => pipeline.push(detail.viewportId);

    eventTarget.addEventListener(Events.RENDERING_PIPELINE_CHANGED, onPipeline);
    events.clear();
    await openInVirtualTime();
    eventTarget.removeEventListener(
      Events.RENDERING_PIPELINE_CHANGED,
      onPipeline
    );

    expect(drawsVolume()).toBe(true);
    expect(events.order.filter((name) => name === 'drawn')).toHaveLength(1);
    expect(events.order.filter((name) => name === 'plan ct')).toHaveLength(1);
    expect(events.order.at(-1)).toBe('camera view');
    expect(events.order.indexOf('plan ct')).toBeLessThan(
      events.order.indexOf('drawn')
    );
    expect(pipeline).toEqual(['planar']);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('goes through the image that was on display, and back to it', async () => {
    viewport.setOrientation(SAGITTAL);
    await settle();

    // The image lies at z = 18 mm.
    expect(viewport.getViewState().slice.sliceWorldPoint[2]).toBeCloseTo(18);
    viewport.setOrientation(ACQUISITION);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[6]);
    // The way back does not load the images as a stack again.
    expect(drawsVolume()).toBe(true);
  });

  it('ends on the last of several planes, with one pass and one draw', async () => {
    holdVolume('ct');
    viewport.setOrientation(SAGITTAL);
    viewport.setOrientation(CORONAL);

    const events = recordEvents(viewport, ['drawn']);

    await openInVirtualTime();

    expect(viewport.getViewState().orientation).toBe(CORONAL);
    expect(
      rounded(viewport.getResolvedView().toICamera().viewPlaneNormal)
    ).toEqual([0, -1, 0]);
    expect(events.order).toEqual(['drawn']);
  });

  it('takes the place of a reference of another plane', async () => {
    const mpr = createPlanarViewport('mpr');

    await mpr.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL },
    });
    await mpr.setImageIdIndex(9);

    const reference = mpr.getViewReference();

    expect(
      viewport.isReferenceViewable(reference, {
        withNavigation: true,
        withOrientation: true,
      })
    ).toBe(true);
    viewport.setViewReference(reference);
    await settle();

    expect(viewport.getSliceIndex()).toBe(9);
    expect(rounded(viewport.getResolvedView().toICamera().focalPoint)).toEqual(
      rounded(mpr.getResolvedView().toICamera().focalPoint)
    );
  });
});

describe('The move of acquired images to their volume', () => {
  it('keeps the place, the zoom, the pan, the rotation, the flips, the layers and the look of each', async () => {
    viewport.setViewState({ rotation: 30, flipHorizontal: true });
    viewport.setZoom(2);
    viewport.setPan([5, 7]);
    viewport.setDisplaySetAppearance('ct', {
      voiRange: { lower: 10, upper: 90 },
      invert: true,
    });

    const point = viewport.canvasToWorld([40, 20]);
    const framing = viewport.getViewFraming();
    const displaySets = viewport
      .getDisplaySets()
      .map(({ displaySetId, options }) => [displaySetId, options.role]);
    const events = recordEvents(viewport, ['look', 'displaySets']);

    viewport.setDisplaySetAppearance('ct', { slabThickness: 6 });
    await settle();

    expect(drawsVolume()).toBe(true);
    expect(canvasOf(point)).toEqual([40, 20]);
    expect(viewport.getViewFraming()).toEqual(framing);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[6]);
    expect(viewport.getDisplaySetAppearance('ct')).toEqual({
      voiRange: { lower: 10, upper: 90 },
      invert: true,
      slabThickness: 6,
    });
    expect(viewport.getDisplaySetAppearance('pt')).toEqual({ opacity: 0.4 });
    expect(
      viewport
        .getDisplaySets()
        .map(({ displaySetId, options }) => [displaySetId, options.role])
    ).toEqual(displaySets);
    expect(viewport.getRenderPlan()[0].slab).toBe(6);
    expect(events.order).toEqual(['look edit']);
  });

  it('changes the window that the data has by itself once, and says so', async () => {
    expect(viewport.getDefaultVOIRange()).toEqual({ lower: 6, upper: 205 });

    const events = recordEvents(viewport, ['look']);

    expect(await viewport.ensureVolume()).toBe(true);
    // The window of the middle image, 4, on each slice.
    expect(viewport.getDefaultVOIRange()).toEqual({ lower: 4, upper: 203 });
    expect(viewport.getDisplaySetAppearance('ct')).toEqual({});
    expect(events.order).toEqual(['look default']);
    expect(events.details[0].changedKeys).toEqual(['voiRange']);
    await viewport.setImageIdIndex(0);
    expect(viewport.getDefaultVOIRange()).toEqual({ lower: 4, upper: 203 });
    expect(events.order).toHaveLength(1);
  });

  it('is asked for once, and stays when the slab goes', async () => {
    viewport.setDisplaySetAppearance('ct', { slabThickness: 6 });
    await settle();
    viewport.setDisplaySetAppearance('ct', { slabThickness: 0 });
    await settle();

    const events = recordEvents(viewport);

    expect(drawsVolume()).toBe(true);
    expect(viewport.getRenderPlan()[0].slab).toBe(0);
    expect(await viewport.ensureVolume()).toBe(true);
    expect(events.order).toEqual([]);
  });

  it('gives way to data that is opened meanwhile', async () => {
    holdVolume('ct');
    viewport.setOrientation(SAGITTAL);
    createHeldSeries('mr', { slices: 4 });
    await viewport.setDisplaySets({ displaySetId: 'mr' });
    gates.open();
    await settle();

    expect(
      viewport.getDisplaySets().map(({ displaySetId }) => displaySetId)
    ).toEqual(['mr']);
    expect(drawsVolume()).toBe(false);
    expect(viewport.getViewState().orientation).toBe(ACQUISITION);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('stops when the viewport goes', async () => {
    holdVolume('ct');
    viewport.setOrientation(SAGITTAL);

    const events = recordEvents(viewport);

    viewport.destroy();
    gates.open();
    await settle();
    expect(events.order).toEqual([]);
    expect(viewport.getActors()).toEqual([]);
  });
});

describe('A move to the volume that fails', () => {
  let errors;
  const onError = ({ detail }) => errors.push(detail);

  beforeEach(() => {
    errors = [];
    jest
      .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'error')
      .mockImplementation(() => {});
    eventTarget.addEventListener(Events.RENDER_PATH_ERROR, onError);
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.RENDER_PATH_ERROR, onError);
  });

  /** Expects the acquired image as it was, and a viewport that still works. */
  async function expectTheImagesBefore(state) {
    expect(drawsVolume()).toBe(false);
    expect(viewport.getViewState()).toEqual(state);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[6]);
    expect(errors.map(({ displaySetId }) => displaySetId)).toEqual(['ct']);
    await viewport.scroll(-1);
    await settle();
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[5]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  }

  it('keeps the acquired image, its plane and its view when the volume does not load, and says so once', async () => {
    viewport.setZoom(2);

    const state = viewport.getViewState();

    holdVolume('ct');
    viewport.setOrientation(SAGITTAL);
    gates.fail();
    await settle();
    await expectTheImagesBefore(state);
  });

  it('keeps them when the volume cannot be mounted, and moves at the next request', async () => {
    viewport.setZoom(2);

    const state = viewport.getViewState();
    const resolver = viewport.renderPathResolver;
    const { resolve } = resolver;

    resolver.resolve = () => ({
      createRenderPath: () => ({
        addData: () => Promise.reject(new Error('the render path failed')),
      }),
    });
    viewport.setOrientation(SAGITTAL);
    await settle();
    resolver.resolve = resolve;
    await expectTheImagesBefore(state);
    expect(viewport.getDisplaySets()[0].options.volumeId).toBeUndefined();

    viewport.setOrientation(SAGITTAL);
    await settle();
    expect(drawsVolume()).toBe(true);
    expect(viewport.getDisplaySets()[0].options.volumeId).toBeDefined();
  });
});

describe('A mount that comes while images move to their volume', () => {
  /** Holds each mount on the volume path; a call of the gate lets it bind. */
  function holdVolumeMounts() {
    const resolver = viewport.renderPathResolver;
    const waiting = [];

    viewport.renderPathResolver = {
      resolve: (...args) => {
        const path = resolver.resolve(...args);

        return {
          selectContext: (context) => path.selectContext?.(context) ?? context,
          createRenderPath: () => {
            const renderPath = path.createRenderPath();

            return {
              addData: async (...data) => {
                const attachment = await renderPath.addData(...data);

                if (args[1].renderMode === 'canvasCpuSlice') {
                  await new Promise((resolve) => waiting.push(resolve));
                }

                return attachment;
              },
            };
          },
        };
      },
    };

    return async (count) => {
      for (let turn = 0; turn < 50 && waiting.length < count; turn++) {
        await settle(1);
      }

      expect(waiting).toHaveLength(count);

      return waiting[count - 1];
    };
  }

  it('keeps its own options and path when the move ends after it began', async () => {
    const getMount = holdVolumeMounts();

    viewport.setOrientation(SAGITTAL);

    const endMove = await getMount(1);
    const mount = viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: CORONAL, initialImageIdIndex: 5 },
    });
    const endMount = await getMount(2);

    endMove();
    await settle();
    endMount();
    await mount;

    expect(drawsVolume()).toBe(true);
    expect(viewport.getDisplaySets()[0].options).toMatchObject({
      orientation: CORONAL,
      initialImageIdIndex: 5,
      // Only a display set on the volume path names its volume.
      volumeId: expect.any(String),
    });
  });
});

describe('Images that form no regular volume', () => {
  it('stay on display as acquired for each plane and slab, which the viewport can say before, with one warning', async () => {
    const warn = jest
      .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'warn')
      .mockImplementation(() => {});
    const uneven = createHeldSeries('uneven', {
      position: (slice) => slice * slice,
    });

    await viewport.setDisplaySets({ displaySetId: 'uneven' });

    const state = viewport.getViewState();

    expect(viewport.canRenderOrientation(SAGITTAL)).toBe(false);
    expect(viewport.canRenderOrientation(ACQUISITION)).toBe(true);
    viewport.setOrientation(SAGITTAL);
    viewport.setOrientation(CORONAL);
    viewport.setDisplaySetAppearance({ slabThickness: 10 });
    expect(await viewport.ensureVolume()).toBe(false);
    await settle();

    expect(viewport.getViewState()).toEqual(state);
    expect(viewport.getCurrentImageId()).toBe(uneven.imageIds[0]);
    expect(viewport.getRenderPlan()[0]).toMatchObject({
      reslice: 'none',
      slab: 0,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    await viewport.scroll(3);
    await settle();
    expect(viewport.getCurrentImageId()).toBe(uneven.imageIds[3]);

    // The same images open again although a slab was asked for.
    await viewport.setDisplaySets({ displaySetId: 'uneven' });
    expect(viewport.getCurrentImageId()).toBe(uneven.imageIds[0]);
  });
});

describe('The draws of a planar viewport', () => {
  it('wait while a tool holds them, and become one', () => {
    const events = recordEvents(viewport, ['drawn']);
    const release = viewport.holdDraws();
    const releaseSecond = viewport.holdDraws();

    viewport.setZoom(2);
    viewport.setPan([4, 4]);
    release();
    release();
    expect(events.order).toEqual([]);
    expect(viewport.deferRenderWhileHeld()).toBe(true);
    releaseSecond();
    expect(events.order).toEqual(['drawn']);
    expect(viewport.deferRenderWhileHeld()).toBe(false);

    // Nothing was asked for, so the end of a hold draws nothing.
    viewport.holdDraws()();
    expect(events.order).toEqual(['drawn']);
  });

  it('come after the tasks of the tools, also when a task throws', () => {
    const error = jest
      .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'error')
      .mockImplementation(() => {});
    const order = [];
    const remove = viewport.registerBeforeDrawTask(() => {
      order.push('task');
      throw new Error('a tool failed');
    });

    viewport.registerBeforeDrawTask(() => order.push('other task'));
    viewport.element.addEventListener(Events.IMAGE_RENDERED, () =>
      order.push('drawn')
    );
    viewport.render();
    expect(order).toEqual(['task', 'other task', 'drawn']);
    expect(error).toHaveBeenCalledTimes(1);
    remove();
    order.length = 0;
    viewport.render();
    expect(order).toEqual(['other task', 'drawn']);
  });
});
