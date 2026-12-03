import { describe, it, expect, jest, afterEach } from '@jest/globals';
import {
  beginVolume3DInteraction,
  endVolume3DInteraction,
  getVolume3DInteractivePresentSize,
  getVolume3DTargetFps,
  getVolume3DTargetFpsSnapshot,
  isVolume3DFrameTimed,
  recordVolume3DPresent,
  setVolume3DTargetFps,
  setVolume3DTargetFpsEnabled,
  unregisterVolume3DTargetFps,
} from '../src/RenderingEngine/helpers/volume3DTargetFps';
import {
  createFpsBudget,
  resolveTargetedLod,
} from '../src/RenderingEngine/helpers/fpsBudgetController';
import {
  getConfiguration,
  setConfiguration,
  setLossyDownsampling,
} from '../src/init';

const mockViewports = new Map();

jest.mock('../src/getEnabledElement', () => ({
  getEnabledElementByViewportId: (id) =>
    mockViewports.has(id) ? { viewport: mockViewports.get(id) } : undefined,
  getEnabledElementByIds: (id) =>
    mockViewports.has(id) ? { viewport: mockViewports.get(id) } : undefined,
}));

const BASELINE = 1;

function makeViewport(id) {
  const mapper = {
    distance: BASELINE,
    getSampleDistance() {
      return this.distance;
    },
    setSampleDistance(distance) {
      this.distance = distance;
    },
    viewSpecific: {},
    getViewSpecificProperties() {
      return this.viewSpecific;
    },
    // A 100 mm cube: the ray length is 173.2 mm.
    getInputData: () => ({ getBounds: () => [0, 100, 0, 100, 0, 100] }),
  };
  const viewport = {
    id,
    type: 'volume3d',
    sWidth: 1000,
    sHeight: 1000,
    getActors: () => [{ actor: { getMapper: () => mapper } }],
  };
  mockViewports.set(id, viewport);
  return { viewport, mapper };
}

afterEach(() => {
  mockViewports.clear();
  jest.restoreAllMocks();
});

describe('Volume3D interactive quality', () => {
  it('takes the target from the configuration, and a viewport override wins', () => {
    makeViewport('config');
    expect(getVolume3DTargetFps('config')).toBe(20);

    const original = getConfiguration();
    setConfiguration({
      ...original,
      rendering: {
        ...original.rendering,
        volumeRendering: {
          ...original.rendering.volumeRendering,
          interactiveTargetFps: 30,
        },
      },
    });
    try {
      expect(getVolume3DTargetFps('config')).toBe(30);
      setVolume3DTargetFps('config', 15);
      expect(getVolume3DTargetFps('config')).toBe(15);
      setVolume3DTargetFps('config', undefined);
      expect(getVolume3DTargetFps('config')).toBe(30);
    } finally {
      setConfiguration(original);
    }
  });

  it('restores the baseline sample distance after a drag under both policies', () => {
    const target = makeViewport('target');
    expect(beginVolume3DInteraction(target.viewport)).toBe(true);
    expect(target.mapper.distance).toBeGreaterThan(BASELINE);
    endVolume3DInteraction(target.viewport);
    expect(target.mapper.distance).toBe(BASELINE);

    const fixed = makeViewport('fixed');
    setVolume3DTargetFpsEnabled('fixed', false);
    beginVolume3DInteraction(fixed.viewport, { sampleDistanceFactor: 3 });
    expect(fixed.mapper.distance).toBe(3 * BASELINE);
    endVolume3DInteraction(fixed.viewport);
    expect(fixed.mapper.distance).toBe(BASELINE);
  });

  it('keeps the shader sample count fixed during a drag, so no shader compiles', () => {
    const pins = (mapper) =>
      (mapper.viewSpecific.OpenGL?.ShaderReplacements ?? []).filter(
        (r) => r.originalValue === '//VTK::MaximumNumberOfSamples'
      );
    const { viewport, mapper } = makeViewport('pin');
    const other = {
      shaderType: 'Fragment',
      originalValue: '//other',
      replacementValue: 'x',
    };
    mapper.viewSpecific.OpenGL = { ShaderReplacements: [other] };

    beginVolume3DInteraction(viewport);
    expect(pins(mapper).map((p) => p.replacementValue)).toEqual(['174']);
    for (let i = 0; i < 3; i++) {
      getVolume3DInteractivePresentSize(viewport, 1000, 1000);
      recordVolume3DPresent(viewport, 500); // slow frames: the sample distance changes
    }
    expect(mapper.distance).toBeGreaterThan(BASELINE);
    expect(pins(mapper).map((p) => p.replacementValue)).toEqual(['174']);

    endVolume3DInteraction(viewport);
    expect(pins(mapper)).toEqual([]);
    expect(mapper.viewSpecific.OpenGL.ShaderReplacements).toEqual([other]);

    // A fixed factor below 1 needs more samples, so the bound grows with it.
    setVolume3DTargetFpsEnabled('pin', false);
    beginVolume3DInteraction(viewport, { sampleDistanceFactor: 0.5 });
    expect(pins(mapper).map((p) => p.replacementValue)).toEqual(['347']);
    endVolume3DInteraction(viewport);
  });

  it('restores the baseline when the viewport is removed during a drag', () => {
    const { viewport, mapper } = makeViewport('removed');
    beginVolume3DInteraction(viewport);
    unregisterVolume3DTargetFps(viewport);
    expect(mapper.distance).toBe(BASELINE);
  });

  it('keeps full quality when lossyDownsampling.interactive is false', () => {
    setLossyDownsampling({ interactive: false });
    try {
      const { viewport, mapper } = makeViewport('lossless');
      beginVolume3DInteraction(viewport, { sampleDistanceFactor: 3 });
      expect(mapper.distance).toBe(BASELINE);
      expect(
        getVolume3DInteractivePresentSize(viewport, 1000, 1000)
      ).toBeNull();
    } finally {
      setLossyDownsampling({ interactive: true });
    }
  });

  it('takes the loop cost of each timed frame, and nothing from an untimed one', () => {
    const { viewport } = makeViewport('loop');
    beginVolume3DInteraction(viewport);
    for (let i = 0; i < 4; i++) {
      getVolume3DInteractivePresentSize(viewport, 1000, 1000);
      expect(isVolume3DFrameTimed(viewport)).toBe(true);
      recordVolume3DPresent(viewport, 41);
      expect(isVolume3DFrameTimed(viewport)).toBe(false);
    }
    const snapshot = getVolume3DTargetFpsSnapshot('loop');
    expect(snapshot.emaMs).toBeCloseTo(41);

    // A loop that did not draw a Target FPS frame of this viewport.
    recordVolume3DPresent(viewport, 500);
    expect(getVolume3DTargetFpsSnapshot('loop').dragFrames).toBe(
      snapshot.dragFrames
    );
  });

  it('does not apply the same measurement again at mouseup', () => {
    let now = 1000;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { viewport } = makeViewport('mouseup');
    beginVolume3DInteraction(viewport);
    const start = getVolume3DTargetFpsSnapshot('mouseup').budgetPx;

    let budget = start;
    for (let i = 0; i < 100 && budget === start; i++) {
      getVolume3DInteractivePresentSize(viewport, 1000, 1000);
      now += 10;
      recordVolume3DPresent(viewport, 10);
      now += 10;
      budget = getVolume3DTargetFpsSnapshot('mouseup').budgetPx;
    }
    expect(budget).toBeGreaterThan(start);

    now += 600; // the user holds still, then releases
    endVolume3DInteraction(viewport);
    expect(getVolume3DTargetFpsSnapshot('mouseup').budgetPx).toBe(budget);
  });

  it('learns from a short drag at mouseup', () => {
    let now = 1000;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { viewport } = makeViewport('short');
    beginVolume3DInteraction(viewport);
    const start = getVolume3DTargetFpsSnapshot('short').budgetPx;
    for (let i = 0; i < 3; i++) {
      getVolume3DInteractivePresentSize(viewport, 1000, 1000);
      now += 10;
      recordVolume3DPresent(viewport, 10);
    }
    endVolume3DInteraction(viewport);
    expect(getVolume3DTargetFpsSnapshot('short').budgetPx).toBeGreaterThan(
      start
    );
  });
});

describe('resolveTargetedLod', () => {
  const profile = { minimumScale: 0.35, maximumScale: 1, steps: 136 };
  const nativePixels = 1_000_000;

  it('cuts the ray steps before the scale, and stays above the floors', () => {
    const budgets = [1e6, 8e5, 6e5, 5.5e5, 4e5, 2e5, 1e4];
    const lods = budgets.map((b) =>
      resolveTargetedLod(profile, nativePixels, b)
    );
    for (let i = 1; i < lods.length; i++) {
      expect(lods[i].steps).toBeLessThanOrEqual(lods[i - 1].steps);
      expect(lods[i].scale).toBeLessThanOrEqual(lods[i - 1].scale);
    }
    lods
      .filter((lod) => lod.budgetPx / nativePixels >= 0.55)
      .forEach((lod) => expect(lod.scale).toBe(1));
    const last = lods[lods.length - 1];
    expect(last.scale).toBeGreaterThanOrEqual(0.35);
    expect(last.steps).toBeGreaterThanOrEqual(64);
  });
});

describe('createFpsBudget', () => {
  const make = () =>
    createFpsBudget({ targetMs: 100, minPx: 1e4, maxPx: 1e6, startPx: 5e5 });

  it('shrinks for slow frames, grows for fast frames, and holds near the target', () => {
    const slow = make();
    expect(slow.update(300).shrunk).toBe(true);
    expect(slow.budgetPx).toBeLessThan(5e5);

    const fast = make();
    // Ample headroom returns to full quality in one update, not many.
    fast.update(30);
    expect(fast.budgetPx).toBe(1e6);

    const near = make();
    expect(near.update(105).settled).toBe(true);
    expect(near.budgetPx).toBe(5e5);
  });
});
