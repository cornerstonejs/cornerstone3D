import { liveAnnotation } from '../src/stateManagement/locking';
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return {
    ...actual,
    cache: {
      ...actual.cache,
      getVolume: jest.fn(),
    },
  };
});

import { cache, Enums, utilities } from '@cornerstonejs/core';
import { moveAnnotationToViewPlane } from '../src/utilities/moveAnnotationToViewPlane';
import AnnotationMultiSlice from '../src/utilities/AnnotationMultiSlice';
import WholeBodySegmentTool from '../src/tools/annotation/WholeBodySegmentTool';

/**
 * A direct next planar viewport: the next API, a resolved view for the
 * camera, and no legacy `getCamera` or `getAllVolumeIds`.
 */
function makeNextPlanar(mode, extra = {}) {
  const camera = {
    focalPoint: [0, 0, 2],
    position: [0, 0, 12],
    viewPlaneNormal: [0, 0, 1],
    viewUp: [0, -1, 0],
  };

  return {
    type: 'planar',
    element: document.createElement('div'),
    setDisplaySets: jest.fn(),
    setDisplaySetAppearance: jest.fn(),
    setViewState: jest.fn(),
    getCurrentMode: () => mode,
    getResolvedView: () => ({ toICamera: () => camera }),
    getViewReference: () => ({
      cameraFocalPoint: camera.focalPoint,
      viewPlaneNormal: camera.viewPlaneNormal,
      viewUp: camera.viewUp,
    }),
    ...extra,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('editing the plane of a stored measurement', () => {
  const {
    display,
    annotation: { state },
  } = require('../src');
  const target = { annotationUID: 'segment-length' };
  const getViewReference = ({ sliceIndex = 3 } = {}) => ({
    sliceIndex,
    FrameOfReferenceUID: 'frame',
    dimensionGroupNumber: 10,
    viewPlaneNormal: [0, 0, 1],
    cameraFocalPoint: [0, 0, sliceIndex],
    planeRestriction: {
      point: [0, 0, sliceIndex],
      FrameOfReferenceUID: 'frame',
    },
  });
  const pane = makeNextPlanar('volume', {
    id: 'slice',
    renderingEngineId: 'source',
    getViewReference,
    getFrameOfReferenceUID: () => 'frame',
    getNumberOfSlices: () => 12,
    getCurrentImageIdIndex: () => 3,
  });
  let record;
  beforeEach(() => {
    record = {
      ...target,
      metadata: { toolName: 'Length', ...getViewReference({ sliceIndex: 1 }) },
      data: {
        handles: {
          points: [
            [0, 0, 1],
            [1, 2, 1],
          ],
        },
      },
    };
    state.addAnnotation(record);
  });
  afterEach(() => state.removeAllAnnotations());

  it('refuses context changes on a locked measurement and a stale copy', () => {
    liveAnnotation(target.annotationUID)?.lock();
    expect(AnnotationMultiSlice.setRange(pane, record, 2, 7)).toBe(false);
    expect(moveAnnotationToViewPlane(record, pane)).toBeUndefined();
    expect(record.data.handles.points[0]).toEqual([0, 0, 1]);
    liveAnnotation(target.annotationUID)?.unlock();
    expect(AnnotationMultiSlice.setSingle(pane, { ...record })).toBe(false);
    expect(record.metadata.sliceIndex).toBe(1);
  });

  it('moves the restriction with a range and a single slice', () => {
    expect(AnnotationMultiSlice.setRange(pane, record, 2, 7)).toBe(true);
    expect(record.metadata.multiSliceReference).toMatchObject({
      dimensionGroupNumber: 10,
      sliceIndex: 7,
    });
    expect(record.metadata.planeRestriction.point).toEqual([0, 0, 2]);
    expect(AnnotationMultiSlice.setSingle(pane, record)).toBe(true);
    expect(record.metadata.multiSliceReference).toBeUndefined();
    expect(record.metadata.planeRestriction.point).toEqual([0, 0, 3]);
    expect(record.metadata.cameraFocalPoint).toEqual([0, 0, 3]);
  });

  it('marks the image on display while a stack loads the next one', () => {
    // The view reference stays at image 3 until image 9 is there.
    const loading = { ...pane, getCurrentImageIdIndex: () => 9 };
    expect(AnnotationMultiSlice.setStartRange(loading, record)).toBe(true);
    expect(record.metadata.sliceIndex).toBe(3);
    expect(AnnotationMultiSlice.setStartRange(loading, record, 0)).toBe(true);
    expect(AnnotationMultiSlice.setEndRange(loading, record)).toBe(true);
    expect(AnnotationMultiSlice.getFrameRange(record)).toEqual([1, 4]);
    expect(AnnotationMultiSlice.setSingle(loading, record)).toBe(true);
    expect(AnnotationMultiSlice.getFrameRange(record)).toBe(4);
  });

  it('marks the frame on display of a video, which refers to its range while it plays', () => {
    const playing = {
      ...pane,
      type: Enums.ViewportType.VIDEO,
      getDisplaySets: () => [{}],
      getCurrentImageIdIndex: () => 9,
    };
    expect(AnnotationMultiSlice.setSingle(playing, record)).toBe(true);
    expect(record.metadata.sliceIndex).toBe(9);
  });

  it('moves the depth reference along with the handles', () => {
    expect(moveAnnotationToViewPlane(record, pane)).toBe(record);
    expect(record.metadata.planeRestriction.point).toEqual(
      record.data.handles.points[0]
    );
    expect(record.metadata.planeRestriction.point).not.toBe(
      record.data.handles.points[0]
    );
  });
});

describe('moveAnnotationToViewPlane on a direct next planar viewport', () => {
  it('moves the points onto the plane of the view, and references no image where the view names none', () => {
    const viewport = makeNextPlanar('volume');
    const annotation = {
      metadata: { referencedImageId: 'image-0' },
      data: { handles: { points: [[1, 2, 7]] } },
    };

    moveAnnotationToViewPlane(annotation, viewport);

    expect(Array.from(annotation.data.handles.points[0])).toEqual([1, 2, 2]);
    expect(annotation.metadata.referencedImageId).toBeUndefined();
  });

  it('updates the referenced image to the image on display, however the viewport draws it', () => {
    const viewport = makeNextPlanar('stack', {
      getViewReference: () => ({
        referencedImageId: 'image-2',
        cameraFocalPoint: [0, 0, 2],
        viewPlaneNormal: [0, 0, 1],
        viewUp: [0, -1, 0],
      }),
    });
    const annotation = {
      metadata: { referencedImageId: 'image-0' },
      data: { handles: { points: [[0, 0, 0]] } },
    };

    moveAnnotationToViewPlane(annotation, viewport);

    expect(annotation.metadata.referencedImageId).toBe('image-2');
    expect(Array.from(annotation.data.handles.points[0])).toEqual([0, 0, 2]);
  });
});

describe('WholeBodySegmentTool volume of a direct next planar viewport', () => {
  it('reads the volume that the viewport shows in volume mode', () => {
    const tool = new WholeBodySegmentTool();
    const volume = { volumeId: 'ct' };

    cache.getVolume.mockReturnValue(volume);

    expect(
      tool._getViewportVolume(
        makeNextPlanar('volume', { getVolumeId: () => 'ct' })
      )
    ).toBe(volume);
    expect(cache.getVolume).toHaveBeenCalledWith('ct');
  });

  it('still throws in stack mode', () => {
    const tool = new WholeBodySegmentTool();

    expect(() =>
      tool._getViewportVolume(
        makeNextPlanar('stack', { getVolumeId: () => undefined })
      )
    ).toThrow('Viewport does not show a volume');
  });
});

describe('AnnotationMultiSlice.setViewportFrameRange', () => {
  it('sets the frame range key of the view state on a direct next video viewport, which has no setFrameRange', () => {
    const viewport = {
      type: Enums.ViewportType.VIDEO,
      getCurrentMode: () => 'video',
      setViewState: jest.fn(),
    };

    AnnotationMultiSlice.setViewportFrameRange(viewport, {
      sliceIndex: 4,
      multiSliceReference: { sliceIndex: 9 },
    });

    expect(viewport.setViewState).toHaveBeenCalledWith({
      frameRange: [5, 10],
    });
  });

  it('knows a video viewport by its type, and sets no frame range on one with nothing mounted', () => {
    const video = {
      type: Enums.ViewportType.VIDEO,
      getDisplaySets: () => [{ displaySetId: 'video' }],
      setViewState: jest.fn(),
    };
    const emptyVideo = {
      type: Enums.ViewportType.VIDEO,
      getDisplaySets: () => [],
      setViewState: jest.fn(),
    };
    const range = { sliceIndex: 4, multiSliceReference: { sliceIndex: 9 } };

    AnnotationMultiSlice.setViewportFrameRange(video, range);
    AnnotationMultiSlice.setViewportFrameRange(emptyVideo, range);

    expect(video.setViewState).toHaveBeenCalledWith({ frameRange: [5, 10] });
    expect(emptyVideo.setViewState).not.toHaveBeenCalled();
  });

  it('sets no frame range on a direct next planar viewport, and none without a range', () => {
    const planar = {
      type: Enums.ViewportType.PLANAR,
      getCurrentMode: () => 'stack',
      setViewState: jest.fn(),
    };
    const video = {
      type: Enums.ViewportType.VIDEO,
      getCurrentMode: () => 'video',
      setViewState: jest.fn(),
    };

    AnnotationMultiSlice.setViewportFrameRange(planar, {
      sliceIndex: 4,
      multiSliceReference: { sliceIndex: 9 },
    });
    AnnotationMultiSlice.setViewportFrameRange(video, { sliceIndex: 4 });

    expect(planar.setViewState).not.toHaveBeenCalled();
    expect(video.setViewState).not.toHaveBeenCalled();
  });
});

describe('The image slice checks of core that the tools use', () => {
  /** The image slice members of a next video viewport: no `hasImageURI`. */
  function makeImageSliceViewport(extra = {}) {
    return {
      getCurrentImageId: () => 'image:1',
      getCurrentImageIdIndex: () => 0,
      getImageIds: () => ['image:1'],
      ...extra,
    };
  }

  it('take a viewport without hasImageURI', () => {
    const slices = makeImageSliceViewport();
    const calibrated = makeImageSliceViewport({ calibrateSpacing: jest.fn() });

    expect(utilities.viewportSupportsImageSlices(slices)).toBe(true);
    expect(utilities.viewportSupportsStackCalibration(calibrated)).toBe(true);
    expect(utilities.viewportSupportsStackCalibration(slices)).toBe(false);

    for (const viewport of [{}, null]) {
      expect(utilities.viewportSupportsImageSlices(viewport)).toBe(false);
      expect(utilities.viewportSupportsStackCalibration(viewport)).toBe(false);
    }
  });

  it('still ask for the three image slice members', () => {
    const { getImageIds: _getImageIds, ...noImageIds } =
      makeImageSliceViewport();

    expect(utilities.viewportSupportsImageSlices(noImageIds)).toBe(false);
  });
});
