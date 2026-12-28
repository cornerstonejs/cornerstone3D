import { describe, it, expect } from '@jest/globals';
import {
  buildViewportFidelityState,
  viewportFidelityStateKey,
} from '../src/RenderingEngine/helpers/fidelityIndicator/buildViewportFidelityState';
import { fidelityDetailsTextOf } from '../src/RenderingEngine/helpers/fidelityIndicator/fidelityDetailsText';
import { notifyFidelityStateChanged } from '../src/RenderingEngine/helpers/fidelityIndicator/notifyFidelityStateChanged';
import { fidelityLineFromStackImage } from '../src/RenderingEngine/helpers/fidelityIndicator/collectFidelityLines';
import Events from '../src/enums/Events';
import ImageQualityStatus from '../src/enums/ImageQualityStatus';
import VoxelReductions from '../src/enums/VoxelReductions';
import VoxelDataSources from '../src/enums/VoxelDataSources';

function grid(dimensions, spacing) {
  return {
    dimensions,
    spacing,
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  };
}

function record(overrides = {}) {
  const g = overrides.grid ?? grid([64, 64, 64], [1, 1, 1]);
  const voxels =
    overrides.voxels ?? g.dimensions[0] * g.dimensions[1] * g.dimensions[2];
  return {
    grid: g,
    status: ImageQualityStatus.FULL_RESOLUTION,
    lowest: ImageQualityStatus.FULL_RESOLUTION,
    highest: ImageQualityStatus.FULL_RESOLUTION,
    missing: 0,
    voxels,
    exact: true,
    source: VoxelDataSources.DirectLoad,
    reduction: VoxelReductions.None,
    deliveries: 1,
    ...overrides,
  };
}

function line(overrides = {}) {
  return {
    label: 'Image',
    record: record(),
    reductionFactors: [1, 1, 1],
    fullResolution: true,
    sampleDistanceLod: 1,
    ...overrides,
  };
}

describe('buildViewportFidelityState (FIDELITY-EVENT-5)', () => {
  it('represents every field of the state', () => {
    const state = buildViewportFidelityState(
      [
        line({
          reductionFactors: [1, 1, 2],
          fullResolution: false,
          reductionCause: 'deviceTextureLimit',
          record: record({
            grid: grid([512, 512, 1232], [1, 1, 2]),
            reduction: VoxelReductions.BoxAverage,
            source: VoxelDataSources.ClientDerived,
          }),
        }),
      ],
      [0.5, 0.5, 0.5]
    );

    expect(state).toEqual(
      expect.objectContaining({
        dataResolution: {
          spacing: [1, 1, 2],
          dimensions: [512, 512, 1232],
        },
        displayResolution: { spacing: [0.5, 0.5, 0.5] },
        reductionKind: VoxelReductions.BoxAverage,
        reductionSource: VoxelDataSources.ClientDerived,
        magnitude: [1, 1, 2],
        cause: 'deviceTextureLimit',
        transient: false,
        progressive: expect.objectContaining({
          status: ImageQualityStatus.FULL_RESOLUTION,
          missing: 0,
          voxels: 512 * 512 * 1232,
        }),
      })
    );
  });

  it('reports an ordinary load as not lossy, with no load cause', () => {
    // Every delivery is full resolution; only the facts show the load.
    const state = buildViewportFidelityState([
      line({
        record: record({
          missing: 100,
          voxels: 1000,
          status: ImageQualityStatus.ADJACENT_REPLICATE,
        }),
        qualityPending: true,
      }),
    ]);

    expect(state.lossy).toBe(false);
    expect(state.shownState).toBe('done');
    expect(state.cause).toBeUndefined();
    expect(state.transient).toBeUndefined();
    expect(state.progressive.lowest).toBe(ImageQualityStatus.FULL_RESOLUTION);
    expect(state.progressive.loadedFraction).toBeCloseTo(0.9);
  });

  it('reports a coarser sample that stays as a performance target', () => {
    const state = buildViewportFidelityState([
      line({ standingReduction: true }),
    ]);

    expect(state).toMatchObject({
      shownState: 'lossy',
      lossy: true,
      cause: 'performanceTarget',
      transient: false,
    });
    expect(fidelityDetailsTextOf(state)).toBe(
      'Detail is reduced to keep the display fast.\nWaiting will not improve the image.'
    );
  });

  it('reports a load that shows replicated or lossy data as a lossy incompleteLoad', () => {
    const state = buildViewportFidelityState([
      line({
        record: record({
          missing: 100,
          voxels: 1000,
          lowest: ImageQualityStatus.ADJACENT_REPLICATE,
        }),
        qualityPending: true,
      }),
    ]);

    expect(state.lossy).toBe(true);
    expect(state.shownState).toBe('loading');
    expect(state.cause).toBe('incompleteLoad');
    expect(state.transient).toBe(true);
    expect(state.progressive.lowest).toBe(
      ImageQualityStatus.ADJACENT_REPLICATE
    );
  });

  it('reports a load that ended with a missing frame as lossy missingFrames', () => {
    const state = buildViewportFidelityState([
      line({ record: record({ missing: 100, voxels: 1000 }) }),
    ]);

    expect(state.shownState).toBe('lossy');
    expect(state.cause).toBe('missingFrames');
    expect(state.transient).toBe(false);
    expect(fidelityDetailsTextOf(state).split('\n')).toEqual([
      'Missing frame(s)',
      '90% of data arrived.',
      'Waiting will not improve the image.',
    ]);
  });

  it('marks interactive LOD as performanceTarget and transient', () => {
    const state = buildViewportFidelityState([
      line({ sampleDistanceLod: 2, sampleDistanceIdle: 1 }),
    ]);

    expect(state.cause).toBe('performanceTarget');
    expect(state.transient).toBe(true);
  });

  it('maps stack LOSSY ImageQualityStatus without replacing the enum', () => {
    expect(ImageQualityStatus.LOSSY).toBe(7);
    expect(ImageQualityStatus.FULL_RESOLUTION).toBe(8);

    const state = buildViewportFidelityState([
      line({
        record: undefined,
        imageQualityStatus: ImageQualityStatus.LOSSY,
        fullResolution: false,
      }),
    ]);

    expect(state.cause).toBe('lossyDecode');
    expect(state.progressive.status).toBe(ImageQualityStatus.LOSSY);
    expect(state.magnitude).toEqual([1, 1, 1]);
  });

  it('shows a stack stage that a later stage replaces as loading, and the last stage as lossy', () => {
    const stage = (qualityPending) =>
      buildViewportFidelityState([
        line({
          record: undefined,
          imageQualityStatus: ImageQualityStatus.SUBRESOLUTION,
          qualityPending,
        }),
      ]);

    expect(stage(true)).toEqual(
      expect.objectContaining({
        shownState: 'loading',
        cause: 'incompleteLoad',
        transient: true,
      })
    );
    expect(stage(false)).toEqual(
      expect.objectContaining({ shownState: 'lossy', transient: false })
    );
  });

  it('changes viewportFidelityStateKey when progressive load advances', () => {
    const loading = buildViewportFidelityState([
      line({
        record: record({
          missing: 50,
          voxels: 100,
          lowest: ImageQualityStatus.LOSSY,
        }),
        qualityPending: true,
      }),
    ]);
    const done = buildViewportFidelityState([
      line({ record: record({ missing: 0, voxels: 100 }) }),
    ]);

    expect(viewportFidelityStateKey(loading)).not.toBe(
      viewportFidelityStateKey(done)
    );
    expect(loading.transient).toBe(true);
    expect(done.cause).toBeUndefined();
    expect(done.transient).toBeUndefined();
  });

  it('takes cause and progress from the worst volume when volumes differ', () => {
    // A PET that loads with replicated data over a complete CT.
    const ct = line();
    const pet = line({
      record: record({
        missing: 10,
        voxels: 100,
        lowest: ImageQualityStatus.ADJACENT_REPLICATE,
      }),
      qualityPending: true,
    });

    for (const lines of [
      [ct, pet],
      [pet, ct],
    ]) {
      const state = buildViewportFidelityState(lines);

      expect(state.lossy).toBe(true);
      expect(state.shownState).toBe('loading');
      expect(state.cause).toBe('incompleteLoad');
      expect(state.transient).toBe(true);
      expect(state.progressive.missing).toBe(10);
    }
  });

  it('takes the cause of a reduction from its strategy, and states no reduction on a lossless view', () => {
    const state = buildViewportFidelityState([
      line({
        reductionFactors: [2, 2, 2],
        fullResolution: false,
        reductionCause: 'memoryBudget',
        record: record({ reduction: VoxelReductions.Decimation }),
      }),
    ]);
    const lossless = buildViewportFidelityState([
      line({
        reductionFactors: [2, 2, 1],
        fullResolution: false,
        reductionCause: 'deviceTextureLimit',
        verdict: { lossless: true, causes: [], magnitude: 1 },
        record: record({ reduction: VoxelReductions.BoxAverage }),
      }),
    ]);

    expect(state.cause).toBe('memoryBudget');
    expect(lossless).toEqual(
      expect.objectContaining({
        shownState: 'done',
        cause: undefined,
        magnitude: undefined,
        transient: undefined,
      })
    );
  });
});

describe('notifyFidelityStateChanged (FIDELITY-EVENT-4)', () => {
  function source() {
    const element = document.createElement('div');
    const events = [];
    element.addEventListener(Events.VIEWPORT_FIDELITY_CHANGED, (evt) =>
      events.push(evt.detail)
    );
    return { id: 'vp-1', renderingEngineId: 're-1', element, events };
  }

  function boxAverageAt(displaySpacing) {
    const data = grid([32, 32, 64], [2, 2, 1]);
    return line({
      reductionFactors: [2, 2, 1],
      fullResolution: false,
      record: record({ grid: data, reduction: VoxelReductions.BoxAverage }),
      displaySpacing,
      verdict: {
        lossless: displaySpacing[0] >= 2,
        causes: displaySpacing[0] >= 2 ? [] : ['resolution'],
        magnitude: 2 / displaySpacing[0],
      },
    });
  }

  it('does not fire on a zoom that keeps the verdict', () => {
    const viewport = source();

    for (const spacing of [4, 3, 2.5, 2]) {
      notifyFidelityStateChanged(viewport, [
        boxAverageAt([spacing, spacing, 1]),
      ]);
    }

    expect(viewport.events).toHaveLength(1);
  });

  it('fires on a zoom that changes a box-average verdict', () => {
    const viewport = source();

    notifyFidelityStateChanged(viewport, [boxAverageAt([2, 2, 1])]);
    notifyFidelityStateChanged(viewport, [boxAverageAt([1, 1, 1])]);

    expect(viewport.events).toHaveLength(2);
    expect(viewport.events[1].state.displayResolution.spacing).toEqual([
      1, 1, 1,
    ]);
  });

  it('fires nothing for a viewport with suppressEvents', () => {
    const viewport = { ...source(), suppressEvents: true };

    notifyFidelityStateChanged(viewport, [line()]);

    expect(viewport.events).toHaveLength(0);
  });
});

describe('display issues (FIDELITY-STATE-13)', () => {
  // The user must see Low Fidelity, with the issue, for an image that the
  // display cannot show as its metadata specifies.
  it('shows lossy for an unknown VOI LUT function, and lists the issue', () => {
    const lines = fidelityLineFromStackImage({ voiLUTFunction: 'BOGUS' });
    const state = buildViewportFidelityState(lines);

    expect(state).toMatchObject({
      shownState: 'lossy',
      lossy: true,
      cause: 'displayIssue',
      transient: false,
    });
    expect(state.issues.map((issue) => issue.code)).toEqual([
      'unknownVOILUTFunction',
    ]);
    expect(fidelityDetailsTextOf(state, lines)).toContain(
      'The metadata gives an unknown VOI LUT function "BOGUS". The default display uses LINEAR.'
    );
  });

  it('shows no indicator for a known VOI LUT function', () => {
    for (const voiLUTFunction of ['SIGMOID', 'sigmoid ', undefined]) {
      const state = buildViewportFidelityState(
        fidelityLineFromStackImage({ voiLUTFunction })
      );
      expect(state.shownState).toBe('done');
      expect(state.issues).toBeUndefined();
    }
  });
});
