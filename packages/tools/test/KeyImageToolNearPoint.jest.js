import { getEnabledElement } from '@cornerstonejs/core';
import KeyImageTool from '../src/tools/annotation/KeyImageTool';

jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    ...actual,
    getEnabledElement: jest.fn(),
  };
});

// Patient coordinates with a non-zero origin and non-unit spacing:
// canvas = (world - origin) / spacing.
const origin = [-120.5, 87.25, -33];
const spacing = [0.7, 1.3];

const viewport = {
  worldToCanvas: ([x, y]) => [
    (x - origin[0]) / spacing[0],
    (y - origin[1]) / spacing[1],
  ],
};

function worldAtCanvas([cx, cy]) {
  return [origin[0] + cx * spacing[0], origin[1] + cy * spacing[1], origin[2]];
}

function createKeyImage({ isPoint, canvasPoint }) {
  return {
    annotationUID: 'key-image-1',
    metadata: { toolName: KeyImageTool.toolName },
    data: {
      isPoint,
      handles: { points: [worldAtCanvas(canvasPoint)] },
    },
  };
}

describe('KeyImageTool.isPointNearTool', () => {
  const element = document.createElement('div');
  const proximity = 6;
  let tool;

  beforeEach(() => {
    getEnabledElement.mockReturnValue({ viewport });
    tool = new KeyImageTool();
  });

  it('is near a point key image at its marker', () => {
    const annotation = createKeyImage({
      isPoint: true,
      canvasPoint: [200, 150],
    });

    expect(
      tool.isPointNearTool(element, annotation, [200, 150], proximity)
    ).toBe(true);
    expect(
      tool.isPointNearTool(element, annotation, [203, 147], proximity)
    ).toBe(true);
  });

  it('is not near a point key image away from its marker', () => {
    const annotation = createKeyImage({
      isPoint: true,
      canvasPoint: [200, 150],
    });

    // The default canvasPosition corner, where the arrow of a non-point key
    // image is drawn; a point key image draws nothing there.
    expect(tool.isPointNearTool(element, annotation, [5, 5], proximity)).toBe(
      false
    );
    expect(tool.isPointNearTool(element, annotation, [15, 15], proximity)).toBe(
      false
    );
    expect(
      tool.isPointNearTool(element, annotation, [210, 150], proximity)
    ).toBe(false);
  });

  it('uses the proximity it is given', () => {
    const annotation = createKeyImage({
      isPoint: true,
      canvasPoint: [200.5, 150.25],
    });

    expect(tool.isPointNearTool(element, annotation, [209.5, 150.25], 10)).toBe(
      true
    );
    expect(tool.isPointNearTool(element, annotation, [209.5, 150.25], 6)).toBe(
      false
    );
    expect(tool.isPointNearTool(element, annotation, [200.5, 150.25], 0)).toBe(
      false
    );
  });

  it('is never near a key image that is not a point', () => {
    const annotation = createKeyImage({
      isPoint: false,
      canvasPoint: [200, 150],
    });

    expect(
      tool.isPointNearTool(element, annotation, [200, 150], proximity)
    ).toBe(false);
    expect(tool.isPointNearTool(element, annotation, [5, 5], proximity)).toBe(
      false
    );
    expect(tool.isPointNearTool(element, annotation, [15, 15], proximity)).toBe(
      false
    );
  });
});
