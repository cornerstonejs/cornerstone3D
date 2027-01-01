import { eventTarget, getEnabledElement } from '@cornerstonejs/core';
import ArrowAnnotateTool from '../src/tools/annotation/ArrowAnnotateTool';
import CobbAngleTool from '../src/tools/annotation/CobbAngleTool';
import { Events } from '../src/enums';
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
 * With `preventHandleOutsideImage: true`, ArrowAnnotateTool and CobbAngleTool
 * should remove an annotation whose handles end outside the image, like
 * LengthTool and AngleTool do.
 */
describe('ArrowAnnotateTool and CobbAngleTool preventHandleOutsideImage', () => {
  const targetId = 'imageId:test';
  const frameOfReferenceUID = 'FOR-arrow-cobb-outside';

  /**
   * 40x40x1 voxels at a non-zero origin with 0.5 x 2 mm pixels, unrotated, so
   * voxel (i, j, 0) sits at (100 + 0.5 i, -50 + 2 j, 10). The image covers
   * x in [100, 119.5] and y in [-50, 28].
   */
  const origin = [100, -50, 10];
  const spacing = [0.5, 2, 1];
  const z = origin[2];
  function createImage() {
    return {
      dimensions: [40, 40, 1],
      imageData: {
        worldToIndex: ([x, y, pz]) => [
          (x - origin[0]) / spacing[0],
          (y - origin[1]) / spacing[1],
          pz - origin[2],
        ],
      },
    };
  }

  const viewport = { id: 'vp', getCurrentImageId: () => 'test' };

  function createTool(ToolClass, preventHandleOutsideImage = true) {
    const tool = new ToolClass({
      configuration: {
        preventHandleOutsideImage,
        getTextCallback: (done) => done('label'),
      },
    });
    tool.getTargetId = () => targetId;
    tool.getTargetImageData = () => createImage();
    return tool;
  }

  function createAnnotation(toolName, points, uid) {
    return {
      annotationUID: uid,
      data: {
        cachedStats: {},
        handles: { points, activeHandleIndex: null, textBox: {} },
        label: '',
      },
      metadata: {
        toolName,
        FrameOfReferenceUID: frameOfReferenceUID,
        viewPlaneNormal: [0, 0, 1],
        viewUp: [0, -1, 0],
      },
    };
  }

  function endEdit(tool, annotation, newAnnotation) {
    const element = document.createElement('div');
    tool.editData = {
      annotation,
      viewportIdsToRender: [],
      newAnnotation,
      hasMoved: true,
    };
    tool._endCallback({ detail: { element } });
  }

  // Runs the callback and returns the UIDs of the completed annotations.
  function getCompletedUIDs(callback) {
    const completed = [];
    const onCompleted = (evt) =>
      completed.push(evt.detail.annotation.annotationUID);
    eventTarget.addEventListener(Events.ANNOTATION_COMPLETED, onCompleted);
    callback();
    eventTarget.removeEventListener(Events.ANNOTATION_COMPLETED, onCompleted);
    return completed;
  }

  const insideArrow = [
    [105, -40, z],
    [115, 20, z],
  ];
  // The second handle is past the right edge of the image (x > 119.5).
  const outsideArrow = [
    [105, -40, z],
    [125, 20, z],
  ];
  const insideCobb = [
    [102, -40, z],
    [112, -30, z],
    [104, 0, z],
    [118, 10, z],
  ];
  // The last handle is above the top edge of the image (y < -50).
  const outsideCobb = [
    [102, -40, z],
    [112, -30, z],
    [104, 0, z],
    [118, -60, z],
  ];

  beforeEach(() => {
    removeAllAnnotations();
    getEnabledElement.mockReturnValue({
      viewport,
      renderingEngine: { getViewport: () => viewport },
    });
  });

  afterAll(() => {
    removeAllAnnotations();
  });

  describe.each([
    ['ArrowAnnotateTool', ArrowAnnotateTool, insideArrow, outsideArrow],
    ['CobbAngleTool', CobbAngleTool, insideCobb, outsideCobb],
  ])('%s', (name, ToolClass, insidePoints, outsidePoints) => {
    it('removes a new annotation that ends outside the image', () => {
      const tool = createTool(ToolClass);
      const annotation = createAnnotation(
        ToolClass.toolName,
        outsidePoints,
        `${name}-new-outside`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, true);

      expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
    });

    it('reports a new annotation as completed only when it is kept', () => {
      const tool = createTool(ToolClass);
      const [outside, inside] = [outsidePoints, insidePoints].map((points, i) =>
        createAnnotation(ToolClass.toolName, points, `${name}-completed-${i}`)
      );
      addAnnotation(outside, frameOfReferenceUID);
      addAnnotation(inside, frameOfReferenceUID);

      expect(getCompletedUIDs(() => endEdit(tool, outside, true))).toEqual([]);
      expect(getCompletedUIDs(() => endEdit(tool, inside, true))).toEqual([
        inside.annotationUID,
      ]);
    });

    it('removes an annotation whose handle is moved outside the image', () => {
      const tool = createTool(ToolClass);
      const annotation = createAnnotation(
        ToolClass.toolName,
        outsidePoints,
        `${name}-moved-outside`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
    });

    it('keeps an annotation inside the image after one outside the image', () => {
      const tool = createTool(ToolClass);
      const outside = createAnnotation(
        ToolClass.toolName,
        outsidePoints,
        `${name}-first-outside`
      );
      const inside = createAnnotation(
        ToolClass.toolName,
        insidePoints,
        `${name}-then-inside`
      );
      addAnnotation(outside, frameOfReferenceUID);
      addAnnotation(inside, frameOfReferenceUID);

      endEdit(tool, outside, false);
      endEdit(tool, inside, false);

      expect(getAnnotation(outside.annotationUID)).toBeUndefined();
      expect(getAnnotation(inside.annotationUID)).toBe(inside);
    });

    it('removes an annotation with a handle before the image origin', () => {
      const tool = createTool(ToolClass);
      // Negative index: x = 99 is left of the origin at x = 100.
      const points = insidePoints.map((p) => [...p]);
      points[0] = [99, -40, z];
      const annotation = createAnnotation(
        ToolClass.toolName,
        points,
        `${name}-negative-index`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
    });

    it('checks the handles against the target chosen for the annotation data', () => {
      const tool = createTool(ToolClass);
      const getTargetId = jest.fn(() => targetId);
      tool.getTargetId = getTargetId;
      const annotation = createAnnotation(
        ToolClass.toolName,
        insidePoints,
        `${name}-target-data`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getTargetId).toHaveBeenCalledWith(viewport, annotation.data);
    });

    it('keeps an annotation inside the preferred target of a fusion viewport', () => {
      const ctTargetId = 'volumeId:ct';
      const ptTargetId = 'volumeId:pt';
      // The PT volume, the view reference of the viewport, covers only the
      // first 4x4 voxels of the CT volume.
      const images = {
        [ctTargetId]: createImage(),
        [ptTargetId]: { ...createImage(), dimensions: [4, 4, 1] },
      };
      const fusionViewport = {
        ...viewport,
        getViewReferenceId: () => ptTargetId,
      };
      getEnabledElement.mockReturnValue({
        viewport: fusionViewport,
        renderingEngine: { getViewport: () => fusionViewport },
      });
      const tool = new ToolClass({
        configuration: {
          preventHandleOutsideImage: true,
          getTextCallback: (done) => done('label'),
          isPreferredTargetId: (_viewport, { targetId: id }) =>
            id === ctTargetId,
        },
      });
      tool.getTargetImageData = (id) => images[id];
      const annotation = createAnnotation(
        ToolClass.toolName,
        insidePoints,
        `${name}-fusion`
      );
      annotation.data.cachedStats = { [ctTargetId]: {} };
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);

      // Without stats for the CT volume, the view reference is the target.
      annotation.data.cachedStats = {};
      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
    });

    // Guards: these pass before and after the fix.

    it('keeps an annotation when the target has no image data', () => {
      const tool = createTool(ToolClass);
      tool.getTargetImageData = () => undefined;
      const annotation = createAnnotation(
        ToolClass.toolName,
        outsidePoints,
        `${name}-no-image`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });

    it('keeps a new annotation inside the image', () => {
      const tool = createTool(ToolClass);
      const annotation = createAnnotation(
        ToolClass.toolName,
        insidePoints,
        `${name}-new-inside`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, true);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });

    it('keeps an annotation with a handle on the last pixel', () => {
      const tool = createTool(ToolClass);
      // The last pixel centre is (119.5, 28).
      const points = insidePoints.map((p) => [...p]);
      points[points.length - 1] = [119.5, 28, z];
      const annotation = createAnnotation(
        ToolClass.toolName,
        points,
        `${name}-edge`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });

    it('keeps an annotation outside the image when preventHandleOutsideImage is off', () => {
      const tool = createTool(ToolClass, false);
      const annotation = createAnnotation(
        ToolClass.toolName,
        outsidePoints,
        `${name}-option-off`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, true);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });
  });

  it('does not ask for a label for a new arrow removed outside the image', () => {
    const tool = createTool(ArrowAnnotateTool);
    const getTextCallback = jest.fn();
    tool.configuration.getTextCallback = getTextCallback;
    const annotation = createAnnotation(
      ArrowAnnotateTool.toolName,
      outsideArrow,
      'arrow-no-label-prompt'
    );
    addAnnotation(annotation, frameOfReferenceUID);

    endEdit(tool, annotation, true);

    expect(getTextCallback).not.toHaveBeenCalled();
    expect(tool.editData).toBeNull();
    expect(tool.isDrawing).toBe(false);
  });
});
