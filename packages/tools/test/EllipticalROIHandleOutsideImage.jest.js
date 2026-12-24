import { getEnabledElement } from '@cornerstonejs/core';
import EllipticalROITool from '../src/tools/annotation/EllipticalROITool';
import {
  addAnnotation,
  getAnnotation,
  removeAllAnnotations,
} from '../src/stateManagement/annotation/annotationState';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

/**
 * With `preventHandleOutsideImage`, the Elliptical ROI tool removes an
 * annotation whose handles end outside the image. The flag it reads is set
 * while the statistics are computed, so it has to follow the ellipse that was
 * computed last, and not stay set from an earlier ellipse.
 */
describe('Elliptical ROI preventHandleOutsideImage', () => {
  const targetId = 'imageId:test';
  const frameOfReferenceUID = 'FOR-ellipse-outside';

  /**
   * 40x40x1 voxels at a non-zero origin with 0.5 x 2 mm pixels, unrotated, so
   * voxel (i, j, 0) sits at (100 + 0.5 i, -50 + 2 j, 10).
   */
  const origin = [100, -50, 10];
  const spacing = [0.5, 2, 1];
  function createImage() {
    return {
      dimensions: [40, 40, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin,
      spacing,
      hasPixelSpacing: true,
      imageData: {
        worldToIndex: ([x, y, z]) => [
          (x - origin[0]) / spacing[0],
          (y - origin[1]) / spacing[1],
          z - origin[2],
        ],
      },
      metadata: { Modality: 'CT' },
      voxelManager: { getAtIJKPoint: () => 1 },
    };
  }

  /**
   * Handles are [bottom, top, left, right], with a half width of `rx` and a
   * half height of `ry` (in mm) around `center`.
   */
  function createAnnotation(center, rx = 4, ry = 8) {
    const [x, y, z] = center;
    return {
      annotationUID: `ellipse-${x}-${y}`,
      data: {
        cachedStats: { [targetId]: {} },
        handles: {
          points: [
            [x, y - ry, z],
            [x, y + ry, z],
            [x - rx, y, z],
            [x + rx, y, z],
          ],
          activeHandleIndex: null,
        },
      },
      invalidated: true,
      metadata: {
        toolName: EllipticalROITool.toolName,
        FrameOfReferenceUID: frameOfReferenceUID,
        viewPlaneNormal: [0, 0, 1],
        viewUp: [0, -1, 0],
      },
    };
  }

  function createViewport(element) {
    return {
      element,
      worldToCanvas: ([x, y]) => [x, y],
      canvasToWorld: ([x, y]) => [x, y, origin[2]],
      getViewReference: () => ({
        viewPlaneNormal: [0, 0, 1],
        viewUp: [0, -1, 0],
        cameraFocalPoint: [110, -10, origin[2]],
      }),
      getCamera: () => ({
        viewPlaneNormal: [0, 0, 1],
        viewUp: [0, -1, 0],
        focalPoint: [110, -10, origin[2]],
        position: [110, -10, origin[2] - 1],
      }),
    };
  }

  function createTool() {
    const tool = new EllipticalROITool({
      configuration: { preventHandleOutsideImage: true },
    });
    tool.getTargetId = () => targetId;
    tool.getTargetImageData = () => createImage();
    tool.configuration.statsCalculator = {
      getStatistics: () => ({ array: [] }),
      statsCallback: () => undefined,
    };
    return tool;
  }

  /** Computes the statistics, then ends an edit of the annotation. */
  function computeAndEndEdit(tool, annotation) {
    const element = document.createElement('div');
    const viewport = createViewport(element);
    getEnabledElement.mockReturnValue({ viewport });
    tool._calculateCachedStats(annotation, viewport, {});
    // A drag opens an edit.
    tool.memo = { restoreMemo() {} };
    tool.editData = {
      annotation,
      viewportsToRender: [],
      newAnnotation: false,
      hasMoved: true,
    };
    tool._endCallback({ detail: { element } });
  }

  // The image covers x in [100, 119.5] and y in [-50, 28].
  const insideCenter = [110, -10, origin[2]];
  const outsideCenter = [118, -10, origin[2]];

  beforeEach(() => {
    removeAllAnnotations();
  });

  afterAll(() => {
    removeAllAnnotations();
  });

  it('keeps an ellipse inside the image after an ellipse outside the image', () => {
    const tool = createTool();
    const outside = createAnnotation(outsideCenter);
    const inside = createAnnotation(insideCenter);
    addAnnotation(outside);
    addAnnotation(inside);

    computeAndEndEdit(tool, outside);
    expect(getAnnotation(outside.annotationUID)).toBeUndefined();

    computeAndEndEdit(tool, inside);
    expect(getAnnotation(inside.annotationUID)).toBe(inside);
    expect(tool.isHandleOutsideImage).toBe(false);
  });

  it('clears the outside flag once an ellipse is moved back inside the image', () => {
    const tool = createTool();
    const annotation = createAnnotation(outsideCenter);

    tool._calculateCachedStats(
      annotation,
      createViewport(document.createElement('div')),
      {}
    );
    expect(tool.isHandleOutsideImage).toBe(true);

    // Drag it back inside the image.
    annotation.data.handles.points =
      createAnnotation(insideCenter).data.handles.points;
    annotation.invalidated = true;
    tool._calculateCachedStats(
      annotation,
      createViewport(document.createElement('div')),
      {}
    );
    expect(tool.isHandleOutsideImage).toBe(false);
  });

  // Guards: these pass before and after the fix.

  it('keeps an ellipse inside the image on a new tool', () => {
    const tool = createTool();
    const inside = createAnnotation(insideCenter);
    addAnnotation(inside);

    computeAndEndEdit(tool, inside);
    expect(tool.isHandleOutsideImage).toBe(false);
    expect(getAnnotation(inside.annotationUID)).toBe(inside);
  });

  it('removes an ellipse outside the image after an ellipse inside the image', () => {
    const tool = createTool();
    const inside = createAnnotation(insideCenter);
    const outside = createAnnotation(outsideCenter);
    addAnnotation(inside);
    addAnnotation(outside);

    computeAndEndEdit(tool, inside);
    computeAndEndEdit(tool, outside);
    expect(tool.isHandleOutsideImage).toBe(true);
    expect(getAnnotation(outside.annotationUID)).toBeUndefined();
    expect(getAnnotation(inside.annotationUID)).toBe(inside);
  });

  it('removes an ellipse that crosses the image origin edge', () => {
    // Negative index: the left handle is at x = 98, before the origin.
    const tool = createTool();
    const annotation = createAnnotation([101, -10, origin[2]]);
    addAnnotation(annotation);

    computeAndEndEdit(tool, annotation);
    expect(tool.isHandleOutsideImage).toBe(true);
    expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
  });

  it('keeps an ellipse outside the image when preventHandleOutsideImage is off', () => {
    const tool = createTool();
    tool.configuration.preventHandleOutsideImage = false;
    const outside = createAnnotation(outsideCenter);
    addAnnotation(outside);

    computeAndEndEdit(tool, outside);
    expect(getAnnotation(outside.annotationUID)).toBe(outside);
  });
});
