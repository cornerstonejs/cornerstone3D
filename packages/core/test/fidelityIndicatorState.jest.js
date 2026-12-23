import { describe, it, expect } from '@jest/globals';
import {
  shownStateOf,
  lineKind,
  isInteractiveLod,
  isReduced,
  formatFactors,
  reductionFactorsOf,
} from '../src/RenderingEngine/helpers/fidelityIndicator/fidelityIndicatorState';
import { fidelityLinesFromBindings } from '../src/RenderingEngine/helpers/fidelityIndicator/collectFidelityLines';
import {
  displaySpacingForGrid,
  pixelSpacingOfCanvasToWorld,
} from '../src/RenderingEngine/helpers/fidelityIndicator/displaySpacingOfViewport';
import VoxelReductions from '../src/enums/VoxelReductions';
import ImageQualityStatus from '../src/enums/ImageQualityStatus';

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
  return {
    grid: g,
    status: ImageQualityStatus.FULL_RESOLUTION,
    lowest: ImageQualityStatus.FULL_RESOLUTION,
    highest: ImageQualityStatus.FULL_RESOLUTION,
    missing: 0,
    voxels: 64 * 64 * 64,
    exact: true,
    source: 'volume',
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

describe('fidelityIndicatorState', () => {
  describe('shownStateOf', () => {
    it('stays hidden with no lines or no quality record', () => {
      expect(shownStateOf([])).toBe('hidden');
      expect(shownStateOf([line({ record: undefined })])).toBe('hidden');
    });

    it('does not hide a standing reduction under a load or an interaction', () => {
      expect(
        shownStateOf([
          line({
            record: record({
              missing: 10,
              lowest: ImageQualityStatus.ADJACENT_REPLICATE,
            }),
            qualityPending: true,
          }),
          line({
            sampleDistanceLod: 2,
            sampleDistanceIdle: 1,
            fullResolution: false,
            reductionFactors: [2, 2, 2],
          }),
        ])
      ).toBe('lossy');
    });

    it('prioritises loading over lod and done', () => {
      expect(
        shownStateOf([
          line({ sampleDistanceLod: 2, sampleDistanceIdle: 1 }),
          line({
            record: record({
              missing: 10,
              lowest: ImageQualityStatus.ADJACENT_REPLICATE,
            }),
            qualityPending: true,
          }),
          line(),
        ])
      ).toBe('loading');
    });

    it('prioritises lossy over done', () => {
      expect(
        shownStateOf([
          line({
            fullResolution: false,
            reductionFactors: [2, 2, 2],
          }),
          line(),
        ])
      ).toBe('lossy');
    });

    it('ignores a volume with no record yet', () => {
      expect(shownStateOf([line(), line({ record: undefined })])).toBe('done');
    });

    it('reports done when every recorded line is full resolution', () => {
      expect(shownStateOf([line(), line()])).toBe('done');
    });
  });

  describe('lineKind', () => {
    it('is done while an ordinary load runs: voxels missing, all deliveries full resolution', () => {
      expect(
        lineKind(line({ record: record({ missing: 1 }), qualityPending: true }))
      ).toBe('done');
    });

    it('is loading while replicated, sub-resolution or lossy data stands in for missing voxels', () => {
      for (const lowest of [
        ImageQualityStatus.FAR_REPLICATE,
        ImageQualityStatus.ADJACENT_REPLICATE,
        ImageQualityStatus.SUBRESOLUTION,
        ImageQualityStatus.LOSSY,
      ]) {
        expect(
          lineKind(
            line({
              record: record({ missing: 1, lowest }),
              qualityPending: true,
            })
          )
        ).toBe('loading');
      }
    });

    it('is lossy when a lossy load ended with a missing frame', () => {
      expect(
        lineKind(
          line({
            record: record({
              missing: 1,
              lowest: ImageQualityStatus.ADJACENT_REPLICATE,
            }),
          })
        )
      ).toBe('lossy');
    });

    it('is lossy when an ordinary load ended with a missing frame', () => {
      expect(lineKind(line({ record: record({ missing: 1 }) }))).toBe('lossy');
    });

    it('is lossy when the complete data was delivered lossy', () => {
      expect(
        lineKind(line({ record: record({ lowest: ImageQualityStatus.LOSSY }) }))
      ).toBe('lossy');
    });

    it('is lod only for the part of the sample distance that ends with the interaction', () => {
      expect(
        lineKind(line({ sampleDistanceLod: 2, sampleDistanceIdle: 1 }))
      ).toBe('lod');
      // An idle multiplier stays after the interaction: standing, not lod.
      expect(
        lineKind(line({ sampleDistanceLod: 2, sampleDistanceIdle: 2 }))
      ).toBe('lossy');
      expect(lineKind(line({ sampleDistanceLod: 2 }))).toBe('lossy');
    });

    it('is lossy for aliasing reduction', () => {
      expect(
        lineKind(
          line({
            record: record({ reduction: VoxelReductions.Decimation }),
          })
        )
      ).toBe('lossy');
    });

    it('is lossy when the drawn grid is coarser than the full volume', () => {
      expect(
        lineKind(
          line({
            fullResolution: false,
            reductionFactors: [2, 2, 10],
          })
        )
      ).toBe('lossy');
    });

    it('is done when a reduction is not visible at the display spacing', () => {
      // FIDELITY-STATE-6: box average under low magnification is not
      // a warning (e.g. sagittal/coronal of a 1×1×2 texture when p ≥ 2S).
      expect(
        lineKind(
          line({
            fullResolution: false,
            reductionFactors: [1, 1, 2],
            record: record({
              grid: grid([512, 512, 1232], [1, 1, 2]),
              reduction: VoxelReductions.BoxAverage,
            }),
            verdict: {
              lossless: true,
              causes: [],
              magnitude: 0.5,
              record: record({
                grid: grid([512, 512, 1232], [1, 1, 2]),
                reduction: VoxelReductions.BoxAverage,
              }),
            },
          })
        )
      ).toBe('done');
    });

    it('is lossy when a spatial reduction is visible at the display spacing', () => {
      // Same 1×1×2 texture with a resolution cause → lossy (acquisition plane,
      // or sag/cor after zoom-in).
      expect(
        lineKind(
          line({
            fullResolution: false,
            reductionFactors: [1, 1, 2],
            record: record({
              grid: grid([512, 512, 1232], [1, 1, 2]),
              reduction: VoxelReductions.BoxAverage,
            }),
            verdict: {
              lossless: false,
              causes: ['resolution'],
              magnitude: 2,
              record: record({
                grid: grid([512, 512, 1232], [1, 1, 2]),
                reduction: VoxelReductions.BoxAverage,
              }),
            },
          })
        )
      ).toBe('lossy');
    });

    it('is done for full-res data even when the verdict flags resolution', () => {
      // Small study: factors 1×1×1, voxels larger than display pixels must not
      // invent a reduced warning.
      expect(
        lineKind(
          line({
            fullResolution: true,
            reductionFactors: [1, 1, 1],
            record: record({
              grid: grid([64, 64, 64], [1, 1, 1]),
              reduction: VoxelReductions.None,
            }),
            verdict: {
              lossless: false,
              causes: ['resolution'],
              magnitude: 4,
              record: record({
                grid: grid([64, 64, 64], [1, 1, 1]),
                reduction: VoxelReductions.None,
              }),
            },
          })
        )
      ).toBe('done');
    });

    it('is lossy for decimation even when the verdict magnitude is low', () => {
      expect(
        lineKind(
          line({
            fullResolution: false,
            reductionFactors: [2, 2, 2],
            record: record({
              grid: grid([32, 32, 32], [2, 2, 2]),
              reduction: VoxelReductions.Decimation,
            }),
            verdict: {
              lossless: false,
              causes: ['aliasing'],
              magnitude: 0.1,
              record: record({
                grid: grid([32, 32, 32], [2, 2, 2]),
                reduction: VoxelReductions.Decimation,
              }),
            },
          })
        )
      ).toBe('lossy');
    });

    it('is done at full resolution with idle sample distance', () => {
      expect(lineKind(line())).toBe('done');
    });

    it('reports stack image quality without a volume record', () => {
      expect(
        lineKind(
          line({
            record: undefined,
            imageQualityStatus: ImageQualityStatus.LOSSY,
            fullResolution: false,
          })
        )
      ).toBe('lossy');
      expect(
        lineKind(
          line({
            record: undefined,
            imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
          })
        )
      ).toBe('done');
    });
  });

  describe('magnification (FIDELITY-STATE-6)', () => {
    const full = grid([64, 64, 64], [1, 1, 1]);
    // A display where one device pixel is 2 mm.
    const display2mm = (viewPlaneNormal = [0, 0, 1], volume3D = false) => ({
      pixelSpacing: 2,
      viewPlaneNormal,
      volume3D,
    });
    const stateOf = (display, reduction, spacing, fullGrid = full) =>
      shownStateOf(
        fidelityLinesFromBindings(display, [
          {
            record: record({ grid: grid([32, 32, 64], spacing), reduction }),
            fullGrid,
          },
        ])
      );

    it('shows no indicator for a box average displayed at its own spacing', () => {
      expect(stateOf(display2mm(), VoxelReductions.BoxAverage, [2, 2, 1])).toBe(
        'done'
      );
    });

    it('shows lossy for a decimation displayed at a coarser spacing', () => {
      expect(stateOf(display2mm(), VoxelReductions.Decimation, [2, 2, 1])).toBe(
        'lossy'
      );
    });

    it('shows lossy for a box average on the axis normal to a slice view', () => {
      // Acquisition / through-plane 1×1×2: reduced axis k is the view normal,
      // so the check compares with source slice spacing S → always lossy.
      expect(stateOf(display2mm(), VoxelReductions.BoxAverage, [1, 1, 2])).toBe(
        'lossy'
      );
      // Volume3D uses the display pixel size on every axis (p = 2 mm ≥ 2S).
      expect(
        stateOf(
          display2mm([0, 0, 1], true),
          VoxelReductions.BoxAverage,
          [1, 1, 2]
        )
      ).toBe('done');
    });

    it('shows lossy for an in-plane box average in a double-oblique view', () => {
      // 0.5 × 0.5 × 5 mm CT, box average 2×2×1, one pixel is 0.5 mm. The
      // view plane normal makes c = 0.5 with the i and j axes.
      const ct = grid([512, 512, 40], [0.5, 0.5, 5]);
      const display = {
        pixelSpacing: 0.5,
        viewPlaneNormal: [0.5, 0.5, Math.SQRT1_2],
      };

      expect(stateOf(display, VoxelReductions.BoxAverage, [1, 1, 5], ct)).toBe(
        'lossy'
      );
    });
  });

  describe('display spacing edge cases', () => {
    const full = grid([64, 64, 64], [1, 1, 1]);
    const boxAverage = record({
      grid: grid([32, 32, 64], [2, 2, 1]),
      reduction: VoxelReductions.BoxAverage,
    });
    // One CSS pixel is 2 mm.
    const canvasToWorld = ([x, y]) => [2 * x, 2 * y, 0];
    const stateAtRatio = (ratio) => {
      const previous = window.devicePixelRatio;
      window.devicePixelRatio = ratio;
      try {
        const pixelSpacing = pixelSpacingOfCanvasToWorld(canvasToWorld);
        return shownStateOf(
          fidelityLinesFromBindings(
            { pixelSpacing, viewPlaneNormal: [0, 0, 1] },
            [{ record: boxAverage, fullGrid: full }]
          )
        );
      } finally {
        window.devicePixelRatio = previous;
      }
    };

    it('judges a box average at device pixels, not CSS pixels', () => {
      expect(stateAtRatio(1)).toBe('done');
      // At devicePixelRatio 2 one device pixel is 1 mm, finer than the data.
      expect(stateAtRatio(2)).toBe('lossy');
    });

    it('gives a bad grid direction the pixel size, not an infinite spacing', () => {
      // A valid source grid, so only the guard on the record grid can help.
      const bad = { ...full, direction: new Array(9).fill(NaN) };
      expect(
        displaySpacingForGrid(
          { pixelSpacing: 2, viewPlaneNormal: [0, 0, 1] },
          bad,
          full
        )
      ).toEqual([2, 2, 2]);
    });
  });

  describe('lines without a record', () => {
    it('shows lossy for a reduced texture that has no record', () => {
      expect(
        shownStateOf([
          line({
            record: undefined,
            fullResolution: false,
            reductionFactors: [2, 2, 1],
          }),
        ])
      ).toBe('lossy');
    });
  });

  describe('reductionFactorsOf / isReduced / isInteractiveLod', () => {
    it('computes per-axis spacing ratios', () => {
      expect(
        reductionFactorsOf(
          grid([32, 32, 6], [2, 2, 10]),
          grid([64, 64, 64], [1, 1, 1])
        )
      ).toEqual([2, 2, 10]);
    });

    it('detects reduced factors and interactive lod', () => {
      expect(isReduced([1, 1, 1])).toBe(false);
      expect(isReduced([1, 1, 1.1])).toBe(true);
      expect(isInteractiveLod(1)).toBe(false);
      expect(isInteractiveLod(1.02)).toBe(true);
    });

    it('prints a fractional reduction factor with 2 decimals', () => {
      expect(formatFactors([2, 2, 10])).toBe('2×2×10');
      expect(formatFactors([1, 1, 2464 / 2048])).toBe('1×1×1.20');
    });

    it('prints a reduction factor just above 1 as <1.01, and keeps it reduced', () => {
      const factors = [1, 1, 2049 / 2048];

      expect(formatFactors(factors)).toBe('1×1×<1.01');
      expect(isReduced(factors)).toBe(true);
    });

    it('does not treat equal spacing with different origin or dims as reduced', () => {
      const drawn = {
        ...grid([66, 66, 66], [1, 1, 1]),
        origin: [1, 0, 0],
      };
      const full = grid([64, 64, 64], [1, 1, 1]);
      const factors = reductionFactorsOf(drawn, full);

      expect(factors).toEqual([1, 1, 1]);
      expect(isReduced(factors)).toBe(false);
      // fullResolution in readLines is !isReduced(factors)
      expect(!isReduced(factors)).toBe(true);
    });
  });
});

it('puts data that does not show before every other state, also with a perfect record', () => {
  const line = {
    label: 'Image',
    reductionFactors: [1, 1, 1],
    fullResolution: true,
    sampleDistanceLod: 1,
  };

  expect(
    shownStateOf([
      { ...line, imageQualityStatus: ImageQualityStatus.LOSSY },
      { ...line, unavailable: true },
    ])
  ).toBe('unavailable');
  expect(shownStateOf([line])).toBe('hidden');
});
