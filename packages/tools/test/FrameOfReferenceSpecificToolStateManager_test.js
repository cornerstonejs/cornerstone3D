import {
  cleanupTestEnvironment,
  setupTestEnvironment,
} from '../../../utils/test/testUtils';
import * as csTools from '../src/index';

const state = csTools.annotation.state;

const FrameOfReferenceUID = 'MY_FRAME_OF_REFERENCE_UID';

const TOOLNAME_0 = 'toolName_0';
const TOOLNAME_1 = 'toolName_1';

const annotationUID0 = 'annotation_000';
const annotationUID1 = 'annotation_001';

function addAndReturnToolName0Annotation() {
  const annotation = {
    annotationUID: annotationUID0,
    metadata: {
      viewPlaneNormal: [0, 0, 1],
      FrameOfReferenceUID,
      toolName: TOOLNAME_0,
    },
    data: {
      handles: {
        points: [
          [0, 0, 0],
          [0, 0, 1],
        ],
      },
    },
  };

  state.addAnnotation(annotation);

  return annotation;
}

function addAndReturnToolName1Annotation() {
  const annotation = {
    annotationUID: annotationUID1,
    metadata: {
      viewPlaneNormal: [0, 0, 1],
      FrameOfReferenceUID,
      toolName: TOOLNAME_1,
    },
    data: {
      handles: {
        points: [
          [1, 1, 0],
          [1, 2, 0],
        ],
      },
    },
  };

  state.addAnnotation(annotation);

  return annotation;
}

describe('annotation state by frame of reference', () => {
  afterEach(() => cleanupTestEnvironment());
  beforeEach(() => setupTestEnvironment());

  it('deletes the stored annotation by UID', () => {
    const a = addAndReturnToolName0Annotation();
    expect(state.removeAnnotation(a.annotationUID)).toBe(true);
    expect(state.getAnnotation(annotationUID0)).toBeUndefined();
  });

  it('finds the same object by UID, frame and tool', () => {
    const a = addAndReturnToolName0Annotation();
    expect(state.getAnnotation(annotationUID0)).toBe(a);
    expect(state.getAnnotations({ FrameOfReferenceUID })[0]).toBe(a);
    expect(
      state.getAnnotations({ FrameOfReferenceUID, toolName: TOOLNAME_0 })[0]
    ).toBe(a);
  });

  it('can save one tool, one frame or all measurements', () => {
    addAndReturnToolName0Annotation();
    addAndReturnToolName1Annotation();
    expect(
      state
        .save({ FrameOfReferenceUID, toolName: TOOLNAME_0 })
        .records.map((a) => a.annotationUID)
    ).toEqual([annotationUID0]);
    expect(state.save({ FrameOfReferenceUID }).records.length).toBe(2);
    expect(state.save().records.length).toBe(2);
  });

  it('can restore one tool, one frame or all measurements', () => {
    addAndReturnToolName0Annotation();
    addAndReturnToolName1Annotation();
    for (const query of [
      { FrameOfReferenceUID, toolName: TOOLNAME_0 },
      { FrameOfReferenceUID },
      {},
    ]) {
      const snapshot = state.save(query);
      expect(state.removeAnnotations(query)).toBe(true);
      expect(state.getNumberOfAnnotations(query)).toBe(0);
      expect(state.restore(snapshot)).toBe(true);
      expect(state.getNumberOfAnnotations({ FrameOfReferenceUID })).toBe(2);
    }
  });

  it('can remove by UID after each restore without changing a sibling', () => {
    addAndReturnToolName0Annotation();
    addAndReturnToolName1Annotation();
    const snapshot = state.save();
    for (const query of [
      {},
      { FrameOfReferenceUID },
      { FrameOfReferenceUID, toolName: TOOLNAME_0 },
    ]) {
      state.removeAnnotation(
        state
          .getAnnotations(query)
          .find((a) => a.annotationUID === annotationUID0).annotationUID
      );
      expect(state.getAnnotation(annotationUID0)).toBeUndefined();
      expect(state.getAnnotation(annotationUID1)).toBeDefined();
      expect(state.restore(snapshot)).toBe(true);
    }
  });

  it('keeps existing annotations when removing an unknown tool', () => {
    addAndReturnToolName0Annotation();
    expect(
      state.removeAnnotations({ toolName: 'missing', FrameOfReferenceUID })
    ).toBe(false);
    expect(state.getNumberOfAnnotations({ FrameOfReferenceUID })).toBe(1);
  });
});
