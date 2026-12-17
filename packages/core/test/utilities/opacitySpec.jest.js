import {
  updateOpacity,
  updateThreshold,
  updateOpacityMapping,
  getOpacityState,
} from '../../src/utilities/colormap';

/**
 * Minimal fake volume actor: captures the scalar-opacity vtkPiecewiseFunction that the colormap
 * utilities write, and exposes a voxel manager range (used by the no-mapping/threshold path).
 */
function createActor(range = [0, 1]) {
  let scalarOpacity = null;
  return {
    getProperty: () => ({
      setScalarOpacity: (_component, ofun) => {
        scalarOpacity = ofun;
      },
      getScalarOpacity: () => scalarOpacity,
    }),
    getMapper: () => ({
      getInputData: () => ({
        get: (key) =>
          key === 'voxelManager'
            ? { voxelManager: { getRange: () => range } }
            : undefined,
      }),
    }),
  };
}

// Read the applied opacity function back as [x0, y0, x1, y1, ...].
function points(actor) {
  return Array.from(
    actor.getProperty().getScalarOpacity(0)?.getDataPointer() ?? []
  );
}

// Opacity at value 0 = the y of the point at x === 0 (or the first point's y).
function opacityAtZero(actor) {
  const pts = points(actor);
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] === 0) {
      return pts[i + 1];
    }
  }
  return pts[1];
}

const HP_MAPPING = [
  { value: 0, opacity: 0 },
  { value: 0.1, opacity: 0.8 },
  { value: 1, opacity: 0.9 },
];

describe('opacity spec (overall x mapping, threshold cutoff)', () => {
  it('applies the per-value mapping at overall=1 by default', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING);

    expect(points(actor)).toEqual([0, 0, 0.1, 0.8, 1, 0.9]);
    const state = getOpacityState(actor);
    expect(state.opacity).toBe(1);
    expect(state.opacityMapping).toEqual(HP_MAPPING);
  });

  it('scales the mapping by the overall level on a slider change, preserving value-0 transparency', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING);

    updateOpacity(actor, 0.5);

    expect(points(actor)).toEqual([0, 0, 0.1, 0.4, 1, 0.45]);
    expect(opacityAtZero(actor)).toBe(0); // background stays transparent
    // the mapping itself is preserved (not flattened) and the scalar is reported as a number
    const state = getOpacityState(actor);
    expect(state.opacity).toBe(0.5);
    expect(state.opacityMapping).toEqual(HP_MAPPING);
  });

  it('sets overall and mapping together (e.g. an applied/synced colormap)', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING, 0.5);

    expect(points(actor)).toEqual([0, 0, 0.1, 0.4, 1, 0.45]);
  });

  it('keeps the mapping when the threshold changes (does not flatten to a scalar)', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING, 0.5);

    updateThreshold(actor, 0.1);

    // mapping shape (scaled by overall) is preserved for values >= threshold; value 0 stays 0
    expect(opacityAtZero(actor)).toBe(0);
    const pts = points(actor);
    expect(pts).toContain(0.4); // 0.8 * 0.5 at value 0.1
    expect(pts).toContain(0.45); // 0.9 * 0.5 at value 1
    const state = getOpacityState(actor);
    expect(state.opacityMapping).toEqual(HP_MAPPING);
    expect(state.threshold).toBe(0.1);
  });

  it('keeps the mapping opacity from a threshold between two mapping points', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING);

    updateThreshold(actor, 0.5);

    const ofun = actor.getProperty().getScalarOpacity(0);
    // mapping(0.5) = 0.8 + 0.1 * (0.4 / 0.9)
    expect(ofun.getValue(0.5)).toBeCloseTo(0.8 + 0.1 * (0.4 / 0.9), 6);
    expect(ofun.getValue(0.75)).toBeCloseTo(0.8 + 0.1 * (0.65 / 0.9), 6);
    expect(ofun.getValue(1)).toBeCloseTo(0.9, 6);
    expect(ofun.getValue(0.45)).toBe(0);
  });

  it('keeps values above a threshold past the last mapping point visible', () => {
    // A PET fusion mapping in SUV, with a threshold above its last point
    const actor = createActor([0, 20]);
    updateOpacityMapping(actor, HP_MAPPING, 0.5);

    updateThreshold(actor, 2.5);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(2.5)).toBeCloseTo(0.45, 6);
    expect(ofun.getValue(10)).toBeCloseTo(0.45, 6);
    expect(ofun.getValue(2)).toBe(0);
    expect(ofun.getValue(0.5)).toBe(0);
  });

  it('keeps the first mapping opacity for a threshold below the first mapping point', () => {
    const mapping = [
      { value: -100, opacity: 0.5 },
      { value: 300, opacity: 1 },
    ];
    const actor = createActor([-1024, 3071]);
    updateOpacityMapping(actor, mapping);

    updateThreshold(actor, -200);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(-200)).toBeCloseTo(0.5, 6);
    expect(ofun.getValue(-150)).toBeCloseTo(0.5, 6);
    expect(ofun.getValue(100)).toBeCloseTo(0.75, 6);
    expect(ofun.getValue(-201)).toBe(0);
  });

  it('keeps the mapping unchanged for values at and above a threshold on a mapping point', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING, 0.5);

    updateThreshold(actor, 0.1);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(0.1)).toBeCloseTo(0.4, 6);
    expect(ofun.getValue(0.55)).toBeCloseTo(0.425, 6);
    expect(ofun.getValue(1)).toBeCloseTo(0.45, 6);
    expect(ofun.getValue(0.05)).toBe(0);
  });

  it('cuts a single-point mapping at the threshold', () => {
    const actor = createActor([0, 20]);
    updateOpacityMapping(actor, [{ value: 1, opacity: 0.6 }]);

    updateThreshold(actor, 1);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(1)).toBeCloseTo(0.6, 6);
    expect(ofun.getValue(5)).toBeCloseTo(0.6, 6);
    expect(ofun.getValue(0.5)).toBe(0);
  });

  it('uses the last of mapping points with the same value at the threshold', () => {
    const actor = createActor([0, 3]);
    updateOpacityMapping(actor, [
      { value: 0, opacity: 0 },
      { value: 1, opacity: 0 },
      { value: 1, opacity: 1 },
      { value: 2, opacity: 1 },
    ]);

    updateThreshold(actor, 1);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(1)).toBeCloseTo(1, 6);
    expect(ofun.getValue(1.5)).toBeCloseTo(1, 6);
    expect(ofun.getValue(0.5)).toBe(0);
  });

  it('uses the last of mapping points with the same value after a threshold between points', () => {
    const actor = createActor([0, 3]);
    updateOpacityMapping(actor, [
      { value: 0, opacity: 0 },
      { value: 1, opacity: 0 },
      { value: 1, opacity: 1 },
      { value: 2, opacity: 1 },
    ]);

    updateThreshold(actor, 0.5);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(0.5)).toBeCloseTo(0.5, 6);
    expect(ofun.getValue(0.75)).toBeCloseTo(0.75, 6);
    expect(ofun.getValue(1)).toBeCloseTo(1, 6);
    expect(ofun.getValue(0.4)).toBe(0);
  });

  it('uses the last of mapping points with the first value below the first point', () => {
    const actor = createActor([-1, 3]);
    updateOpacityMapping(actor, [
      { value: 1, opacity: 0.2 },
      { value: 1, opacity: 0.7 },
      { value: 2, opacity: 0.7 },
    ]);

    updateThreshold(actor, 0);

    const ofun = actor.getProperty().getScalarOpacity(0);
    expect(ofun.getValue(0)).toBeCloseTo(0.7, 6);
    expect(ofun.getValue(0.5)).toBeCloseTo(0.7, 6);
    expect(ofun.getValue(1.5)).toBeCloseTo(0.7, 6);
  });

  it('restores the plain mapping when the threshold is removed', () => {
    const actor = createActor([0, 20]);
    updateOpacityMapping(actor, HP_MAPPING);

    updateThreshold(actor, 0.5);
    updateThreshold(actor, null);

    expect(points(actor)).toEqual([0, 0, 0.1, 0.8, 1, 0.9]);
  });

  it('value-0 stays transparent across repeated slider changes', () => {
    const actor = createActor();
    updateOpacityMapping(actor, HP_MAPPING);

    [0.9, 0.3, 0.0, 1.0].forEach((level) => {
      updateOpacity(actor, level);
      expect(opacityAtZero(actor)).toBe(0);
    });
  });

  it('with no mapping, applies a uniform overall opacity', () => {
    const actor = createActor([0, 100]);
    updateOpacity(actor, 0.7);

    expect(points(actor)).toEqual([0, 0.7, 100, 0.7]);
    const state = getOpacityState(actor);
    expect(state.opacity).toBe(0.7);
    expect(state.opacityMapping).toBeUndefined();
  });

  it('falls back to actor-derived values for an actor with no stored spec', () => {
    const actor = createActor();
    const state = getOpacityState(actor);
    expect(state.opacity).toBe(1.0); // getMaxOpacity default
    expect(state.opacityMapping).toBeUndefined();
    expect(state.threshold).toBeNull();
  });
});
