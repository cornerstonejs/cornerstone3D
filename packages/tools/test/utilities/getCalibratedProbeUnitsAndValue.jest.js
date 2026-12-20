import { getCalibratedProbeUnitsAndValue } from '../../src/utilities/getCalibratedUnits';

import { describe, it, expect } from '@jest/globals';

/**
 * An M-mode region (x: seconds, y: cm) at columns 100..499 and rows 50..349.
 * The reference pixel is the region's top-left pixel. Its physical value is
 * 0.5 s on x and 2 cm (the depth of the region's top row) on y.
 */
const mModeRegion = (extra = {}) => ({
  regionLocationMinX0: 100,
  regionLocationMaxX1: 499,
  regionLocationMinY0: 50,
  regionLocationMaxY1: 349,
  regionDataType: 1,
  physicalUnitsXDirection: 4,
  physicalUnitsYDirection: 3,
  physicalDeltaX: 0.01,
  physicalDeltaY: 0.05,
  referencePixelX0: 0,
  referencePixelY0: 0,
  ...extra,
});

const probe = (region, index) =>
  getCalibratedProbeUnitsAndValue(
    { calibration: { sequenceOfUltrasoundRegions: [region] } },
    [index]
  );

describe('getCalibratedProbeUnitsAndValue', () => {
  describe('Reference Pixel Physical Value X/Y', () => {
    it('adds the physical value of the reference pixel', () => {
      const region = mModeRegion({
        referencePhysicalPixelValueX: 0.5,
        referencePhysicalPixelValueY: 2,
      });

      // 10 columns and 20 rows from the reference pixel
      const { values, units } = probe(region, [110, 70, 0]);

      expect(units).toEqual(['seconds', 'cm']);
      expect(values[0]).toBeCloseTo(0.5 + 10 * 0.01, 10);
      expect(values[1]).toBeCloseTo(2 + 20 * 0.05, 10);
    });

    it('measures from a reference pixel outside the region', () => {
      const region = mModeRegion({
        referencePixelX0: 30,
        referencePixelY0: -40,
        referencePhysicalPixelValueX: 1.25,
        referencePhysicalPixelValueY: 3,
      });

      // The reference pixel is relative to the region's top-left corner,
      // and may lie outside the region (Y0 = -40).
      // x is at the reference pixel; y is 50 rows below it (60 - 50 + 40).
      const { values } = probe(region, [130, 60, 0]);

      expect(values[0]).toBeCloseTo(1.25, 10);
      expect(values[1]).toBeCloseTo(3 + 50 * 0.05, 10);
    });

    it('handles a negative reference physical value', () => {
      // A spectral Doppler region (x: s, y: cm/s) whose top row is +80 cm/s,
      // with velocity decreasing downwards.
      const region = {
        regionLocationMinX0: 0,
        regionLocationMaxX1: 599,
        regionLocationMinY0: 400,
        regionLocationMaxY1: 699,
        regionDataType: 3,
        physicalUnitsXDirection: 4,
        physicalUnitsYDirection: 7,
        physicalDeltaX: 0.005,
        physicalDeltaY: -0.5,
        referencePixelX0: 0,
        referencePixelY0: 299,
        referencePhysicalPixelValueX: 0,
        referencePhysicalPixelValueY: -69.5,
      };

      const top = probe(region, [0, 400, 0]).values[1];
      const bottom = probe(region, [0, 699, 0]).values[1];

      expect(top).toBeCloseTo(80, 10);
      expect(bottom).toBeCloseTo(-69.5, 10);
    });

    it('reads the dcmjs keyword (Part 10) name of the attribute', () => {
      // A Part 10 instance naturalized by @cornerstonejs/metadata gives the
      // dcmjs keyword, ReferencePixelPhysicalValueX/Y.
      const region = mModeRegion({
        referencePixelPhysicalValueX: 0.5,
        referencePixelPhysicalValueY: 2,
      });

      const { values } = probe(region, [110, 70, 0]);

      expect(values[0]).toBeCloseTo(0.6, 10);
      expect(values[1]).toBeCloseTo(3, 10);
    });
  });

  describe('guards', () => {
    it('uses 0 when the reference physical value is missing', () => {
      const { values } = probe(mModeRegion(), [110, 70, 0]);

      expect(values[0]).toBeCloseTo(0.1, 10);
      expect(values[1]).toBeCloseTo(1, 10);
    });

    it('uses 0 when the reference pixel is null (legacy wadouri)', () => {
      const region = mModeRegion({
        referencePixelX0: null,
        referencePixelY0: null,
      });

      const { values } = probe(region, [110, 70, 0]);

      expect(values[0]).toBeCloseTo(0.1, 10);
      expect(values[1]).toBeCloseTo(1, 10);
    });

    it('keeps a reference physical value of 0', () => {
      const region = mModeRegion({
        referencePixelX0: 50,
        referencePixelY0: 100,
        referencePhysicalPixelValueX: 0,
        referencePhysicalPixelValueY: 0,
      });

      const { values } = probe(region, [100, 50, 0]);

      expect(values[0]).toBeCloseTo(-0.5, 10);
      expect(values[1]).toBeCloseTo(-5, 10);
    });

    it('uses a non-integer probe index', () => {
      const region = mModeRegion({
        referencePhysicalPixelValueX: 0.5,
        referencePhysicalPixelValueY: 2,
      });

      const { values } = probe(region, [110.5, 70.25, 0]);

      expect(values[0]).toBeCloseTo(0.5 + 10.5 * 0.01, 10);
      expect(values[1]).toBeCloseTo(2 + 20.25 * 0.05, 10);
    });

    it('gives raw values outside the region', () => {
      const region = mModeRegion({ referencePhysicalPixelValueY: 2 });

      const { units, values } = probe(region, [10, 10, 0]);

      expect(units).toEqual(['raw']);
      expect(values).toEqual([null]);
    });

    it('gives raw values for a tissue region', () => {
      const region = mModeRegion({
        physicalUnitsXDirection: 3,
        physicalUnitsYDirection: 3,
        referencePhysicalPixelValueY: 2,
      });

      expect(probe(region, [110, 70, 0]).units).toEqual(['raw']);
    });
  });
});
