import { eventTarget, getEnabledElement } from '@cornerstonejs/core';
import ETDRSGridTool from '../src/tools/annotation/ETDRSGridTool';
import LabelTool from '../src/tools/annotation/LabelTool';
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
 * With `preventHandleOutsideImage: true`, ETDRSGridTool and LabelTool should
 * remove an annotation whose handle ends outside the image, like LengthTool
 * and AngleTool do.
 */
describe('ETDRSGridTool and LabelTool preventHandleOutsideImage', () => {
  const targetId = 'imageId:test';
  const frameOfReferenceUID = 'FOR-etdrs-label-outside';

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
      configuration: { preventHandleOutsideImage },
    });
    tool.getTargetId = () => targetId;
    tool.getTargetImageData = () => createImage();
    return tool;
  }

  function createAnnotation(toolName, point, uid) {
    return {
      annotationUID: uid,
      data: {
        label: 'label',
        handles: { points: [[...point], [...point]], activeHandleIndex: null },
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
      offset: [0, 0, 0],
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

  const inside = [110, -10, z];
  // Past the right edge of the image (x > 119.5).
  const outside = [125, -10, z];

  beforeEach(() => {
    removeAllAnnotations();
    getEnabledElement.mockReturnValue({
      viewport,
      viewportId: viewport.id,
      renderingEngine: { id: 're', getViewport: () => viewport },
    });
  });

  afterAll(() => {
    removeAllAnnotations();
  });

  describe.each([
    ['ETDRSGridTool', ETDRSGridTool],
    ['LabelTool', LabelTool],
  ])('%s', (name, ToolClass) => {
    it('removes an annotation that is moved outside the image', () => {
      const tool = createTool(ToolClass);
      const annotation = createAnnotation(
        ToolClass.toolName,
        outside,
        `${name}-moved-outside`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
    });

    it('removes an annotation with a handle before the image origin', () => {
      const tool = createTool(ToolClass);
      // Negative index: y = -51 is above the origin at y = -50.
      const annotation = createAnnotation(
        ToolClass.toolName,
        [110, -51, z],
        `${name}-negative-index`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
    });

    it('keeps an annotation inside the image after one outside the image', () => {
      const tool = createTool(ToolClass);
      const first = createAnnotation(
        ToolClass.toolName,
        outside,
        `${name}-first-outside`
      );
      const second = createAnnotation(
        ToolClass.toolName,
        inside,
        `${name}-then-inside`
      );
      addAnnotation(first, frameOfReferenceUID);
      addAnnotation(second, frameOfReferenceUID);

      endEdit(tool, first, false);
      endEdit(tool, second, false);

      expect(getAnnotation(first.annotationUID)).toBeUndefined();
      expect(getAnnotation(second.annotationUID)).toBe(second);
    });

    it('checks the handles against the target chosen for the annotation data', () => {
      const tool = createTool(ToolClass);
      const getTargetId = jest.fn(() => targetId);
      tool.getTargetId = getTargetId;
      const annotation = createAnnotation(
        ToolClass.toolName,
        inside,
        `${name}-target-data`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getTargetId).toHaveBeenCalledWith(viewport, annotation.data);
    });

    // Guards: these pass before and after the fix.

    it('keeps an annotation inside the image', () => {
      const tool = createTool(ToolClass);
      const annotation = createAnnotation(
        ToolClass.toolName,
        inside,
        `${name}-inside`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });

    it('keeps an annotation on the last pixel', () => {
      const tool = createTool(ToolClass);
      // The last pixel centre is (119.5, 28).
      const annotation = createAnnotation(
        ToolClass.toolName,
        [119.5, 28, z],
        `${name}-edge`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });

    it('keeps an annotation when the target has no image data', () => {
      const tool = createTool(ToolClass);
      tool.getTargetImageData = () => undefined;
      const annotation = createAnnotation(
        ToolClass.toolName,
        outside,
        `${name}-no-image`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });

    it('keeps an annotation outside the image when preventHandleOutsideImage is off', () => {
      const tool = createTool(ToolClass, false);
      const annotation = createAnnotation(
        ToolClass.toolName,
        outside,
        `${name}-option-off`
      );
      addAnnotation(annotation, frameOfReferenceUID);

      endEdit(tool, annotation, false);

      expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
    });
  });

  it('keeps a label created outside the image and dragged inside', () => {
    const tool = createTool(LabelTool);
    const annotation = createAnnotation(
      LabelTool.toolName,
      outside,
      'label-dragged-inside'
    );
    addAnnotation(annotation, frameOfReferenceUID);
    const element = document.createElement('div');
    tool.editData = {
      annotation,
      viewportIdsToRender: [],
      offset: [0, 0, 0],
    };

    tool._dragCallback({
      detail: { element, currentPoints: { world: [...inside] } },
    });
    tool._endCallback({ detail: { element } });

    expect(annotation.data.handles.points[0]).toEqual(inside);
    expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
  });

  it('removes a label created inside the image and dragged outside', () => {
    const tool = createTool(LabelTool);
    const annotation = createAnnotation(
      LabelTool.toolName,
      inside,
      'label-dragged-outside'
    );
    addAnnotation(annotation, frameOfReferenceUID);
    const element = document.createElement('div');
    tool.editData = {
      annotation,
      viewportIdsToRender: [],
      offset: [0, 0, 0],
    };

    tool._dragCallback({
      detail: { element, currentPoints: { world: [...outside] } },
    });
    tool._endCallback({ detail: { element } });

    expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
  });

  it('removes a new ETDRS grid drawn outside the image', () => {
    const tool = createTool(ETDRSGridTool);
    const annotation = createAnnotation(
      ETDRSGridTool.toolName,
      outside,
      'etdrs-new-outside'
    );
    addAnnotation(annotation, frameOfReferenceUID);

    endEdit(tool, annotation, true);

    expect(getAnnotation(annotation.annotationUID)).toBeUndefined();
  });

  it('reports a new ETDRS grid as completed only when it is kept', () => {
    const tool = createTool(ETDRSGridTool);
    const [removed, kept] = [outside, inside].map((point, i) =>
      createAnnotation(ETDRSGridTool.toolName, point, `etdrs-completed-${i}`)
    );
    addAnnotation(removed, frameOfReferenceUID);
    addAnnotation(kept, frameOfReferenceUID);

    expect(getCompletedUIDs(() => endEdit(tool, removed, true))).toEqual([]);
    expect(getCompletedUIDs(() => endEdit(tool, kept, true))).toEqual([
      kept.annotationUID,
    ]);
  });

  it('keeps a new ETDRS grid drawn inside the image', () => {
    const tool = createTool(ETDRSGridTool);
    const annotation = createAnnotation(
      ETDRSGridTool.toolName,
      inside,
      'etdrs-new-inside'
    );
    addAnnotation(annotation, frameOfReferenceUID);

    endEdit(tool, annotation, true);

    expect(getAnnotation(annotation.annotationUID)).toBe(annotation);
  });
});
