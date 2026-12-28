import { afterEach, describe, expect, it, jest } from '@jest/globals';
import PlanarDrawHolds from '../src/RenderingEngine/Viewports/Planar/PlanarDrawHolds';
import PlanarGpuSlabHolds, {
  CPU_SLAB_RETURN_DELAY_MS,
} from '../src/RenderingEngine/Viewports/Planar/PlanarGpuSlabHolds';
import PlanarMountRecords from '../src/RenderingEngine/Viewports/Planar/PlanarMountRecords';
import PlanarRequestedImage from '../src/RenderingEngine/Viewports/Planar/PlanarRequestedImage';
import PlanarWithheldSlabs from '../src/RenderingEngine/Viewports/Planar/PlanarWithheldSlabs';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import { getChangedDefaultAppearanceKeys } from '../src/RenderingEngine/Viewports/Planar/planarVolumeDefaultAppearance';
import { ViewportStatus } from '../src/enums';

/**
 * The parts of a planar viewport that need no viewport to work: each one keeps
 * its own state, and the viewport connects them.
 */

describe('The draw holds of a planar viewport', () => {
  function createHolds({ onCpu = true } = {}) {
    const state = { committing: false };
    const render = jest.fn();
    const setNeedsRender = jest.fn();
    const holds = new PlanarDrawHolds({
      drawsOnOwnCanvas: () => onCpu,
      isCommittingMounts: () => state.committing,
      setNeedsRender,
      render,
    });

    return { holds, render, setNeedsRender, state };
  }

  it('draw once when the last hold ends, and only when a draw was asked for', () => {
    const { holds, render, setNeedsRender } = createHolds();

    holds.hold()();
    expect(render).not.toHaveBeenCalled();

    const [first, second] = [holds.hold(), holds.hold()];

    expect(holds.defersDraw()).toBe(true);
    expect(holds.defersDraw()).toBe(true);
    expect(setNeedsRender).toHaveBeenCalledTimes(2);
    first();
    first();
    expect(holds.holdsEveryDraw).toBe(true);
    second();
    expect(render).toHaveBeenCalledTimes(1);
    expect(holds.defersDraw()).toBe(false);
  });

  it('let the draw of a frame wait without a new request', () => {
    const { holds, render, setNeedsRender } = createHolds();
    const release = holds.hold();

    expect(holds.defersFrame()).toBe(true);
    expect(setNeedsRender).not.toHaveBeenCalled();
    release();
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('let the newest mount alone hold the draws on the CPU', () => {
    const { holds, render } = createHolds();
    const [older, newer] = [{}, {}];

    holds.startMount(older);
    expect(holds.defersCpuDraw()).toBe(true);
    holds.startMount(newer);
    holds.endMount(older);
    expect(render).not.toHaveBeenCalled();
    holds.endMount(newer);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('wait for a commit that a newer mount did not stop', () => {
    const { holds, render, state } = createHolds();
    const [older, newer] = [{}, {}];

    holds.startMount(older);
    state.committing = true;
    holds.startMount(newer);
    expect(holds.defersCpuDraw()).toBe(true);
    holds.endMount(newer);
    expect(render).not.toHaveBeenCalled();
    state.committing = false;
    holds.endMount(older);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('do not hold a mount that draws with the engine', () => {
    const { holds } = createHolds({ onCpu: false });

    holds.startMount({});
    expect(holds.defersCpuDraw()).toBe(false);
  });
});

describe('The mount records of a planar viewport', () => {
  const record = (id) => ({ descriptor: { imageIds: [id] }, options: {} });

  it('put the record before back, and only over the record that they staged', () => {
    const records = new PlanarMountRecords(new Map());
    const [first, second, third] = ['a', 'b', 'c'].map(record);
    const undoFirst = records.stage('ct', first);
    const undoSecond = records.stage('ct', second);

    expect(undoFirst()).toBe(false);
    expect(records.get('ct')).toBe(second);
    expect(undoSecond()).toBe(true);
    expect(records.get('ct')).toBe(first);
    records.stage('ct', third);
    expect(undoSecond()).toBe(false);
    expect(records.get('ct')).toBe(third);
  });

  it('leave none behind when there was none', () => {
    const records = new PlanarMountRecords(new Map());

    records.stage('ct', record('a'))();
    expect(records.get('ct')).toBeUndefined();
  });
});

describe('The slabs of a planar viewport', () => {
  afterEach(() => jest.useRealTimers());

  it('keep their 3D texture until the slab has rested', () => {
    jest.useFakeTimers();

    const onRest = jest.fn();
    const holds = new PlanarGpuSlabHolds(onRest);

    holds.start('ct');
    jest.advanceTimersByTime(CPU_SLAB_RETURN_DELAY_MS - 1);
    holds.start('ct');
    jest.advanceTimersByTime(CPU_SLAB_RETURN_DELAY_MS - 1);
    expect(holds.has('ct')).toBe(true);
    jest.advanceTimersByTime(1);
    expect(onRest.mock.calls).toEqual([['ct']]);
    expect(holds.size).toBe(0);
  });

  it('leave no timer behind when they end', () => {
    jest.useFakeTimers();

    const onRest = jest.fn();
    const holds = new PlanarGpuSlabHolds(onRest);

    holds.start('ct');
    holds.start('pt');
    holds.end('ct');
    expect(holds.size).toBe(1);
    holds.endAll();
    expect(jest.getTimerCount()).toBe(0);
    expect(onRest).not.toHaveBeenCalled();
  });

  it('go on drawing the first slab that was withheld', () => {
    const slabs = new PlanarWithheldSlabs();
    const binding = {};

    expect(slabs.withhold(binding, { slabThickness: 2, invert: true })).toEqual(
      { slabThickness: 2, blendMode: undefined }
    );
    expect(slabs.withhold(binding, { slabThickness: 9 }).slabThickness).toBe(2);
    expect(slabs.release(binding)).toBe(true);
    expect(slabs.has(binding)).toBe(false);
    expect(slabs.release(binding)).toBe(false);
  });
});

describe('The image that was asked for last', () => {
  function createRequest(rendering) {
    const render = jest.fn();
    const requested = new PlanarRequestedImage({
      getCurrentBinding: () => ({ data: { id: 'ct' }, rendering }),
      getCurrentRendering: () => rendering,
      render,
    });

    return { requested, render };
  }

  it('is loading until it shows, and failed when its load ends without it', async () => {
    const rendering = {
      renderMode: PlanarRenderModeId.CANVAS_FRAME,
      imageLoad: Promise.resolve(),
      currentImageIdIndex: 1,
      lastRequestedImageIdIndex: 4,
    };
    const { requested, render } = createRequest(rendering);

    expect(requested.getAwaitedImageIdIndex()).toBe(4);
    expect(requested.followLoad()).toBe(ViewportStatus.LOADING);
    expect(requested.followLoad()).toBe(ViewportStatus.LOADING);
    await rendering.imageLoad;
    expect(render).toHaveBeenCalledTimes(1);
    expect(requested.followLoad()).toBe(ViewportStatus.LOAD_FAILED);

    requested.retry(4);
    expect(requested.isBehind()).toBe(false);
  });

  it('counts for a source that is drawn from its images only', () => {
    const { requested } = createRequest({
      renderMode: PlanarRenderModeId.CANVAS_CPU_SLICE,
      imageLoad: Promise.resolve(),
      currentImageIdIndex: 1,
      lastRequestedImageIdIndex: 4,
    });

    expect(requested.isBehind()).toBe(false);
    expect(requested.followLoad()).toBeUndefined();
  });
});

describe('The defaults that a new image changes', () => {
  const before = { voiRange: { lower: 0, upper: 100 }, invert: undefined };

  it('are the ones that show and that differ', () => {
    const after = { voiRange: { lower: 0, upper: 80 }, invert: true };

    expect(getChangedDefaultAppearanceKeys(before, after, {})).toEqual([
      'voiRange',
      'invert',
    ]);
    expect(
      getChangedDefaultAppearanceKeys(before, after, { invert: false })
    ).toEqual(['voiRange']);
    expect(
      getChangedDefaultAppearanceKeys(
        before,
        { voiRange: { lower: 0, upper: 100 }, invert: false },
        {}
      )
    ).toEqual([]);
  });

  it('leave out the window of an image that has none', () => {
    for (const voiRange of [undefined, { lower: 1, upper: 0 }]) {
      expect(
        getChangedDefaultAppearanceKeys(before, { voiRange, invert: false }, {})
      ).toEqual([]);
    }
  });
});
