import { utilities } from '@cornerstonejs/core';
import DragProbeTool from '../src/tools/annotation/DragProbeTool';

const { VoxelManager } = utilities;

const targetId = 'volumeId:dragProbeTextLines';

function createAnnotation(point) {
  return {
    annotationUID: 'drag-probe-text-lines',
    metadata: {},
    data: {
      cachedStats: { [targetId]: {} },
      handles: { points: [point] },
    },
    invalidated: true,
  };
}

function calculateTextLines(image, point) {
  const tool = new DragProbeTool();
  tool.getTargetImageData = () => image;
  const annotation = createAnnotation(point);
  const viewport = { element: document.createElement('div') };

  tool._calculateCachedStats(annotation, {}, { viewport });

  return {
    stats: annotation.data.cachedStats[targetId],
    textLines: tool.configuration.getTextLines(annotation.data, targetId),
  };
}

function createImage({ scalarData, numberOfComponents, metadata = {} }) {
  const dimensions = [2, 2, 1];
  return {
    dimensions,
    metadata,
    imageData: { worldToIndex: ([x, y, z]) => [x, y, z] },
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData,
      numberOfComponents,
    }),
  };
}

describe('DragProbeTool default text lines', () => {
  it('shows the RGB value of a color image without throwing', () => {
    // 2 x 2 RGB image; the pixel at (1, 0) is (10, 20, 30).
    const image = createImage({
      scalarData: new Uint8Array([0, 0, 0, 10, 20, 30, 0, 0, 0, 0, 0, 0]),
      numberOfComponents: 3,
    });

    const { stats, textLines } = calculateTextLines(image, [1, 0, 0]);

    expect(stats.value).toEqual([10, 20, 30]);
    expect(textLines).toEqual(['(1, 0, 0)', '10.0, 20.0, 30.0 ']);
  });

  it('shows each value with its unit for ultrasound region values', () => {
    const tool = new DragProbeTool();
    // The cached stats ProbeTool stores for a point in a Doppler region.
    const data = {
      cachedStats: {
        [targetId]: {
          index: [4, 7, 0],
          value: [0.5, -12.25],
          modalityUnit: ['seconds', 'cm/sec'],
          Modality: 'US',
        },
      },
    };

    expect(tool.configuration.getTextLines(data, targetId)).toEqual([
      '(4, 7, 0)',
      '0.500 seconds',
      '-12.3 cm/sec',
    ]);
  });

  // Guards: these pass before and after the fix.
  it('keeps two decimals for a grayscale value', () => {
    const image = createImage({
      scalarData: new Float32Array([0, 1234.5678, 0, -0.5]),
      numberOfComponents: 1,
      metadata: { Modality: 'CT' },
    });

    expect(calculateTextLines(image, [1, 0, 0]).textLines).toEqual([
      '(1, 0, 0)',
      '1234.57 HU',
    ]);
    expect(calculateTextLines(image, [1, 1, 0]).textLines).toEqual([
      '(1, 1, 0)',
      '-0.50 HU',
    ]);
  });

  it('shows a grayscale value of 0', () => {
    const image = createImage({
      scalarData: new Int16Array([0, 0, 0, 0]),
      numberOfComponents: 1,
      metadata: { Modality: 'CT' },
    });

    expect(calculateTextLines(image, [0, 0, 0]).textLines).toEqual([
      '(0, 0, 0)',
      '0.00 HU',
    ]);
  });

  it('returns no text lines when the point is outside the image', () => {
    const image = createImage({
      scalarData: new Int16Array([0, 0, 0, 0]),
      numberOfComponents: 1,
    });

    expect(calculateTextLines(image, [5, 5, 0]).textLines).toBeUndefined();
  });
});
