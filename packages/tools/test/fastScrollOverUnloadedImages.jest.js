import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '@cornerstonejs/core';
import {
  createHeldSeries,
  createPlanarViewport,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from '../../core/test/utils/heldSeries';
import { SynchronizerManager } from '../src/store';
import createImageSliceSynchronizer from '../src/synchronizers/synchronizers/createImageSliceSynchronizer';
import StackScrollTool from '../src/tools/StackScrollTool';
import stackContextPrefetch from '../src/utilities/stackPrefetch/stackContextPrefetch';
import { playClip, stopClip } from '../src/utilities/cine/playClip';

const { Events } = cornerstone3D.Enums;

/**
 * What the ways to move through a stack load and show while its images are not
 * loaded: the drag and the wheel of the scroll tool, cine, and linked panes. A
 * fast scroll loads few of the images that pass by, and ends on the last one.
 */

const SLICES = 40;
/** The time that a link needs for one image, longer than a fast step. */
const LOAD_MS = 100;
const FAST_STEP_MS = 16;

const pass = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

let ct;
let loadTime;
let viewport;
let shown;

/** The indexes of the images that a viewport shows from now on. */
function recordShown(pane) {
  const indexes = [];

  pane.element.addEventListener(Events.NEW_IMAGE, ({ detail }) =>
    indexes.push(detail.sliceIndex)
  );

  return indexes;
}

/** Lets each load take its time from now on, by a clock that stands still. */
function startClock(ms = LOAD_MS) {
  ct.loads.length = 0;
  loadTime = ms;
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
}

beforeEach(async () => {
  setUpHeldSeries();
  loadTime = 0;
  ct = createHeldSeries('ct', { slices: SLICES, loadTime: () => loadTime });
  viewport = createPlanarViewport();
  await viewport.setDisplaySets({ displaySetId: 'ct' });
  await settle();
  shown = recordShown(viewport);
});

afterEach(() => {
  jest.useRealTimers();
  stackContextPrefetch.disable(viewport.element);
  SynchronizerManager.destroy();
  tearDownHeldSeries();
});

describe('The scroll tool', () => {
  const tool = new StackScrollTool();
  /** The pixels of a drag that move by one image. */
  const PIXELS_PER_IMAGE = 2;

  const drag = (images) =>
    tool.mouseDragCallback({
      detail: {
        deltaPoints: { canvas: [0, images * PIXELS_PER_IMAGE] },
        viewportId: viewport.id,
        renderingEngineId: viewport.renderingEngineId,
      },
    });
  const turnWheel = (direction) =>
    tool.mouseWheelCallback({
      detail: { wheel: { direction }, element: viewport.element },
    });

  beforeEach(() => {
    tool.deltaY = 0;
    startClock();
  });

  it('asks in a fast drag for the first images, the last one and few between, and shows the last one', async () => {
    const steps = 15;

    for (let step = 0; step < steps; step++) {
      drag(2);
      await pass(FAST_STEP_MS);
    }
    await pass(1000);

    expect(ct.loads[0]).toBe(2);
    expect(ct.loads.at(-1)).toBe(2 * steps);
    // Two at a time while the link brings them, and the last ones.
    expect(ct.loads.length).toBeLessThanOrEqual(
      2 * Math.ceil((steps * FAST_STEP_MS) / LOAD_MS) + 2
    );
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[2 * steps]);
  });

  it('shows every image of a slow turn of the wheel', async () => {
    for (let step = 0; step < 5; step++) {
      turnWheel(1);
      await pass(2 * LOAD_MS);
    }

    expect(shown).toEqual([1, 2, 3, 4, 5]);
    expect(ct.loads).toEqual([1, 2, 3, 4, 5]);
  });

  it('ends a fast turn of the wheel, forward and back, where it stops', async () => {
    for (const direction of [1, 1, 1, 1, 1, 1, -1, -1]) {
      turnWheel(direction);
      await pass(FAST_STEP_MS);
    }
    await pass(1000);

    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[4]);
    expect(ct.loads.length).toBeLessThan(5);
  });
});

describe('Cine over images that are not loaded', () => {
  afterEach(() => stopClip(viewport.element));

  it('shows each image in its turn, once it is there', async () => {
    startClock();
    playClip(viewport.element, { framesPerSecond: 30 });
    await pass(1000);

    expect(shown.length).toBeGreaterThan(5);
    expect(shown).toEqual(shown.map((_, step) => step + 1));
    expect(ct.loads.slice(0, shown.length)).toEqual(shown);
  });

  it('goes on after an image that does not come', async () => {
    ct.hold(2);
    startClock();
    playClip(viewport.element, { framesPerSecond: 30 });
    await pass(2500);

    expect(shown.slice(0, 4)).toEqual([1, 3, 4, 5]);
  });
});

describe('A pane that is linked by its slice', () => {
  let linked;

  beforeEach(async () => {
    linked = createPlanarViewport('linked');
    await linked.setDisplaySets({ displaySetId: 'ct' });
    await settle();

    const synchronizer = createImageSliceSynchronizer('linked-panes');
    const idsOf = ({ renderingEngineId, id }) => ({
      renderingEngineId,
      viewportId: id,
    });

    synchronizer.addSource(idsOf(viewport));
    synchronizer.addTarget(idsOf(linked));
    startClock();
  });

  it('ends on the slice where a fast scroll of the other one stops', async () => {
    const steps = 20;

    for (let step = 0; step < steps; step++) {
      void viewport.scroll(1);
      await pass(FAST_STEP_MS);
    }
    await pass(1000);

    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[steps]);
    expect(linked.getCurrentImageId()).toBe(ct.imageIds[steps]);
  });

  it('follows each slow step', async () => {
    const followed = recordShown(linked);

    for (let step = 0; step < 4; step++) {
      void viewport.scroll(1);
      await pass(2 * LOAD_MS);
    }

    expect(followed).toEqual([1, 2, 3, 4]);
  });
});

describe('A prefetch of the images around the one on display', () => {
  it('goes on around the image where a fast scroll stops', async () => {
    startClock();
    stackContextPrefetch.enable(viewport.element);
    await pass(1000);
    expect(viewport.getCurrentImageIdIndex()).toBe(0);

    // The prefetch has brought the whole series. The images of a new one are
    // not there.
    jest.useRealTimers();
    loadTime = 0;
    ct = createHeldSeries('mr', { slices: SLICES, loadTime: () => loadTime });
    stackContextPrefetch.disable(viewport.element);
    await viewport.setDisplaySets({ displaySetId: 'mr' });
    await settle();
    startClock();
    stackContextPrefetch.enable(viewport.element);

    for (let step = 0; step < 15; step++) {
      void viewport.scroll(2);
      await pass(FAST_STEP_MS);
    }
    await pass(1000);

    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[30]);
    expect(ct.loads).toEqual(expect.arrayContaining([28, 29, 30, 31, 32]));
    expect(new Set(ct.loads).size).toBe(ct.loads.length);
  });
});
