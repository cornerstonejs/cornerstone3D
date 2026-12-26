import { describe, it, expect } from '@jest/globals';
import HeightTool from '../src/tools/annotation/HeightTool';

// A CT-like volume: 0.5 mm pixels in plane and 2 mm between slices, with the
// world origin at index 0.
const spacing = [0.5, 0.5, 2];

// The view plane normals of the default axial, sagittal and coronal views
const AXIAL = [0, 0, -1];
const SAGITTAL = [1, 0, 0];
const CORONAL = [0, -1, 0];

function measureHeight(points, metadata, cameraNormal) {
  const tool = new HeightTool();
  tool.getTargetImageData = () => ({
    dimensions: [512, 512, 100],
    hasPixelSpacing: true,
    spacing,
    imageData: {
      worldToIndex: (point) =>
        point.map((value, axis) => value / spacing[axis]),
    },
    metadata: { Modality: 'CT' },
  });
  const annotation = {
    data: { handles: { points }, cachedStats: { target: {} } },
    invalidated: false,
    metadata,
  };
  tool._calculateCachedStats(annotation, null, {
    viewport: {
      element: document.createElement('div'),
      getViewReference: () => ({}),
      getResolvedView: () => ({
        toICamera: () => ({ viewPlaneNormal: cameraNormal }),
      }),
    },
  });
  const stats = annotation.data.cachedStats.target;

  return {
    ...stats,
    textLines: tool.configuration.getTextLines(annotation.data, 'target'),
  };
}

describe('HeightTool', () => {
  // A height drawn straight up or down keeps the other in-plane coordinate, so
  // the plane cannot be read from which coordinates stay the same.
  it.each([
    ['an axial', AXIAL, [10, 30, 4]],
    ['a sagittal', SAGITTAL, [10, 10, 24]],
    ['a coronal', CORONAL, [10, 10, 24]],
  ])(
    'measures a height drawn straight up or down on %s slice',
    (_name, viewPlaneNormal, end) => {
      const start = [10, 10, 4];

      expect(
        measureHeight([start, end], { viewPlaneNormal }).textLines
      ).toEqual(['20.0 mm']);
      expect(
        measureHeight([end, start], { viewPlaneNormal }).textLines
      ).toEqual(['20.0 mm']);
    }
  );

  it.each([
    ['an axial', AXIAL, [15, 30, 4]],
    ['a sagittal', SAGITTAL, [10, 25, 24]],
    ['a coronal', CORONAL, [20, 10, 24]],
  ])(
    'measures the vertical part of a slanted line on %s slice',
    (_name, viewPlaneNormal, end) => {
      const { height, unit } = measureHeight([[10, 10, 4], end], {
        viewPlaneNormal,
      });

      expect(unit).toBe('mm');
      expect(height).toBeCloseTo(20);
    }
  );

  it.each([
    ['an axial', AXIAL, [30, 10, 4]],
    ['a sagittal', SAGITTAL, [10, 30, 4]],
    ['a coronal', CORONAL, [30, 10, 4]],
  ])(
    'gives a flat line on %s slice no height',
    (_name, viewPlaneNormal, end) => {
      const { height } = measureHeight([[10, 10, 4], end], {
        viewPlaneNormal,
      });

      expect(height).toBe(0);
    }
  );

  it('gives no height on an oblique plane', () => {
    const { height, textLines } = measureHeight(
      [
        [10, 10, 4],
        [10, 30, 4],
      ],
      { viewPlaneNormal: [2 / Math.sqrt(5), 0, -1 / Math.sqrt(5)] }
    );

    expect(height).toBeUndefined();
    expect(textLines).toBeUndefined();
  });

  it('reads a normal with rounding noise as an axial slice', () => {
    const { height } = measureHeight(
      [
        [10, 10, 4],
        [10, 30, 4 + 1e-9],
      ],
      { viewPlaneNormal: [0, 1e-9, -1 + 1e-12] }
    );

    expect(height).toBeCloseTo(20);
  });

  it('takes the plane of the viewport for an annotation without one', () => {
    const { height } = measureHeight(
      [
        [10, 10, 4],
        [10, 30, 4],
      ],
      {},
      AXIAL
    );

    expect(height).toBeCloseTo(20);
  });

  it('gives no height when no plane is known', () => {
    const { height } = measureHeight(
      [
        [10, 10, 4],
        [10, 30, 4],
      ],
      {}
    );

    expect(height).toBeUndefined();
  });
});
