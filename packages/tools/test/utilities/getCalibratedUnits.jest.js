import { Enums } from '@cornerstonejs/core';
import {
  getCalibratedLengthUnitsAndScale,
  getCalibratedWorldArea,
} from '../../src/utilities/getCalibratedUnits';
import BaseTool from '../../src/tools/base/BaseTool';
import ContourBaseTool from '../../src/tools/base/ContourBaseTool';
import HeightTool from '../../src/tools/annotation/HeightTool';

const { CalibrationTypes } = Enums;

import { describe, it, expect } from '@jest/globals';

const count = 5;

const sequenceOfUltrasoundRegions = [
  {
    regionLocationMinX0: 15,
    regionLocationMaxX1: 20,
    regionLocationMinY0: 15,
    regionLocationMaxY1: 20,
    regionDataType: 1,
    physicalDeltaX: 4,
    physicalDeltaY: 5,
    physicalUnitsXDirection: 4,
    physicalUnitsYDirection: 5,
  },
  {
    regionLocationMinX0: 15,
    regionLocationMaxX1: 50,
    regionLocationMinY0: 15,
    regionLocationMaxY1: 50,
    regionDataType: 1,
    physicalDeltaX: 2,
    physicalDeltaY: 4,
    physicalUnitsXDirection: 3,
    physicalUnitsYDirection: 3,
  },
];

describe('getCalibratedUnits', function () {
  describe('getCalibratedLengthUnitsAndScale', () => {
    it('Should return basic values for uncalibrated non US', () => {
      const image = {};
      const handles = [];
      const calibrate = getCalibratedLengthUnitsAndScale(image, handles);
      expect(calibrate).not.toBeUndefined();
      const { unit, scale } = calibrate;
      expect(unit).toBe('px');
      expect(scale).toBe(1);
    });

    it('Should return US Region for all within single region', () => {
      const image = {
        calibration: { type: CalibrationTypes, sequenceOfUltrasoundRegions },
      };
      const handles = [[25, 25, 25]];
      const calibrate = getCalibratedLengthUnitsAndScale(image, handles);
      const { unit, scale, scaleY } = calibrate;
      expect(unit).toBe('cm US Region');
      expect(scale).toBe(0.5);
      expect(scaleY).toBe(0.25);
    });
    it('Should return px for mixed region', () => {
      const image = {
        calibration: { type: CalibrationTypes, sequenceOfUltrasoundRegions },
      };
      const handles = [[16, 16, 16]];
      const calibrate = getCalibratedLengthUnitsAndScale(image, handles);
      const { unit, scale, scaleY } = calibrate;
      expect(unit).toBe('px');
    });
    it('Should return mm for external', () => {
      const image = {
        calibration: { type: CalibrationTypes, sequenceOfUltrasoundRegions },
        hasPixelSpacing: true,
        spacing: [2, 2, 2],
      };
      const handles = [[16, 16, 16]];
      const calibrate = getCalibratedLengthUnitsAndScale(image, handles);
      const { unit, scale, scaleY } = calibrate;
      expect(unit).toBe('mm');
      expect(scale).toBe(0.5);
    });

    it('applies a user calibration scale to both axes', () => {
      const { scale, scaleY } = getCalibratedLengthUnitsAndScale(
        {
          calibration: { type: CalibrationTypes.USER, scale: 2 },
          hasPixelSpacing: true,
          spacing: [0.5, 0.5, 1],
        },
        []
      );
      expect(scale).toBe(4);
      expect(scaleY).toBe(4);
    });
  });

  describe('getCalibratedWorldArea', () => {
    it('gives the world area for an image without calibration', () => {
      const image = { hasPixelSpacing: true, spacing: [0.7, 0.7, 1] };
      const calibrate = getCalibratedLengthUnitsAndScale(image, []);
      expect(getCalibratedWorldArea(image, calibrate, 10 * 10)).toBeCloseTo(
        100,
        6
      );
    });
  });

  describe('HeightTool height', () => {
    // An axial image: the index is the world point over `spacing`.
    const heightOf = (
      image,
      points = [
        [0, 0, 0],
        [3, 10, 0],
      ],
      viewPlaneNormal = [0, 0, -1]
    ) => {
      const annotation = {
        metadata: { viewPlaneNormal },
        data: {
          handles: { points },
          cachedStats: { target: {} },
        },
      };
      HeightTool.prototype._calculateCachedStats.call(
        {
          getTargetImageData: () => ({
            ...image,
            dimensions: [100, 100, 1],
            imageData: {
              worldToIndex: (p) => p.map((v, i) => v / image.spacing[i]),
            },
          }),
          _calculateHeight: HeightTool.prototype._calculateHeight,
          _getHeightAxis: HeightTool.prototype._getHeightAxis,
          _isInsideVolume: () => true,
        },
        annotation,
        null,
        { viewport: {} }
      );
      return annotation.data.cachedStats.target;
    };

    it('gives the world height for an image without calibration', () => {
      const { height, unit } = heightOf({
        hasPixelSpacing: true,
        spacing: [0.7, 0.7, 1],
      });
      expect(unit).toBe('mm');
      expect(height).toBeCloseTo(10, 6);
    });

    it('applies a user calibration', () => {
      const { height, unit } = heightOf({
        calibration: { type: CalibrationTypes.USER, scale: 2 },
        hasPixelSpacing: true,
        spacing: [0.7, 0.7, 1],
      });
      expect(unit).toBe('mm User');
      expect(height).toBeCloseTo(5, 6);
    });

    it('gives the world height on a coronal view', () => {
      const { height } = heightOf(
        { hasPixelSpacing: true, spacing: [0.7, 0.7, 2.5] },
        [
          [0, 0, 0],
          [3, 0, 10],
        ],
        [0, -1, 0]
      );
      expect(height).toBeCloseTo(10, 6);
    });
  });

  describe('ContourBaseTool.getCalibratedContourArea', () => {
    // A world square from `min` to `max`, on a viewport that turns the world
    // by `angle`. The image index is the world point over `spacing`.
    const areaOf = (image, min, max, angle = 0) => {
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      return ContourBaseTool.prototype.getCalibratedContourArea.call(
        ContourBaseTool.prototype,
        {
          worldToCanvas: ([x, y]) => [c * x - s * y, s * x + c * y],
          canvasToWorld: ([x, y]) => [c * x + s * y, c * y - s * x, 0],
        },
        {
          ...image,
          imageData: {
            worldToIndex: (p) => p.map((v, i) => v / image.spacing[i]),
          },
        },
        [
          [min, min, 0],
          [max, min, 0],
          [max, max, 0],
          [min, max, 0],
        ]
      );
    };
    const usImage = (spacing) => ({
      calibration: { sequenceOfUltrasoundRegions },
      spacing,
    });

    it('gives the area in the unit of the ultrasound region', () => {
      const { area, calibrate } = areaOf(usImage([1, 1, 1]), 20, 30);
      expect(calibrate.areaUnit).toBe('cm\xb2 US Region');
      // 100 pixels of 2 cm x 4 cm
      expect(area).toBeCloseTo(800, 6);
    });

    it('finds the ultrasound region on a rotated viewport', () => {
      // At 45°, the screen box of index (18..28) reaches index 13, outside
      // the region that starts at 15; the contour itself stays inside.
      const { area, calibrate } = areaOf(
        usImage([1, 1, 1]),
        18,
        28,
        Math.PI / 4
      );
      expect(calibrate.areaUnit).toBe('cm\xb2 US Region');
      expect(area).toBeCloseTo(800, 6);
    });

    it('applies the i and j spacings separately', () => {
      // 10 x 10 world is 10 x 5 pixels, at index (40..50, 20..25)
      const { area, calibrate } = areaOf(usImage([1, 2, 1]), 40, 50);
      expect(calibrate.areaUnit).toBe('cm\xb2 US Region');
      // 50 pixels of 2 cm x 4 cm
      expect(area).toBeCloseTo(400, 6);
    });

    it('gives pixels for a region whose axes have different units', () => {
      // Inside the seconds x hertz region
      const { area, calibrate } = areaOf(usImage([1, 1, 1]), 16, 19);
      expect(calibrate.areaUnit).toBe('px\xb2');
      expect(area).toBeCloseTo(9, 6);
    });

    it('gives the world area for an image without calibration', () => {
      const { area, calibrate } = areaOf(
        { hasPixelSpacing: true, spacing: [2, 2, 1] },
        20,
        30
      );
      expect(calibrate.areaUnit).toBe('mm\xb2');
      expect(area).toBeCloseTo(100, 6);
    });

    it('applies a user calibration scale to both axes', () => {
      const image = {
        calibration: { type: CalibrationTypes.USER, scale: 2 },
        hasPixelSpacing: true,
        spacing: [0.5, 0.5, 1],
      };
      // 10 x 10 world is 20 x 20 pixels; each side is 20 * 0.5 / 2 = 5 mm
      const { area, calibrate } = areaOf(image, 20, 30);
      expect(calibrate.areaUnit).toBe('mm\xb2 User');
      expect(area).toBeCloseTo(25, 6);
    });
  });

  describe('ECG region lengths', () => {
    const ecgImage = {
      calibration: {
        sequenceOfUltrasoundRegions: [
          {
            regionLocationMinX0: 0,
            regionLocationMaxX1: 1000,
            regionLocationMinY0: 0,
            regionLocationMaxY1: 4000,
            physicalDeltaX: 1,
            physicalDeltaY: 0.001,
            physicalUnitsXDirection: -2,
            physicalUnitsYDirection: -1,
          },
        ],
      },
    };
    const lengthOf = (handles) => {
      const calibrate = getCalibratedLengthUnitsAndScale(ecgImage, handles);
      return {
        unit: calibrate.unit,
        length: BaseTool.calculateLengthInIndex(calibrate, handles),
      };
    };

    it('gives an uncalibrated px length, as a US region with mixed units does', () => {
      const { unit, length } = lengthOf([
        [100, 2000, 3],
        [400, 2400, 3],
      ]);

      expect(unit).toBe('px');
      expect(length).toBeCloseTo(500, 6);
    });
  });
});
