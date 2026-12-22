jest.mock('@cornerstonejs/core', () => {
  return {
    Enums: {
      Events: {
        CAMERA_MODIFIED: 'CORNERSTONE_CAMERA_MODIFIED',
        IMAGE_RENDERED: 'CORNERSTONE_IMAGE_RENDERED',
        NEW_IMAGE: 'CORNERSTONE_NEW_IMAGE',
      },
      ViewportType: {
        PLANAR: 'planar',
      },
      ViewportStatus: {
        LOADING: 'loading',
      },
    },
    getEnabledElement: jest.fn(),
    getEnabledElementByIds: jest.fn(),
    utilities: jest.requireActual(
      '../../core/src/utilities/viewportCapabilities'
    ),
  };
});

jest.mock(
  '../src/stateManagement/segmentation/SegmentationRenderingEngine',
  () => ({
    triggerSegmentationRender: jest.fn(),
  })
);

jest.mock(
  '../src/stateManagement/segmentation/helpers/getViewportLabelmapRenderMode',
  () => jest.fn(() => 'image')
);

jest.mock(
  '../src/stateManagement/segmentation/helpers/labelmapImageMapperSupport',
  () => ({
    canRenderVolumeViewportLabelmapAsImage: jest.fn(() => false),
    cutsLabelmapOfOtherImages: jest.fn(() => false),
    getVolumeViewportLabelmapImageMapperState: jest.fn(),
  })
);

jest.mock(
  '../src/stateManagement/segmentation/getSegmentationRepresentation',
  () => ({
    getSegmentationRepresentations: jest.fn(),
  })
);

jest.mock('../src/stateManagement/segmentation/getSegmentation', () => ({
  getSegmentation: jest.fn((segmentationId) => ({ segmentationId })),
}));

jest.mock('../src/tools/displayTools/Labelmap/syncStackLabelmapActors', () => ({
  syncStackLabelmapActors: jest.fn(),
}));

jest.mock(
  '../src/tools/displayTools/Labelmap/volumeLabelmapImageMapper',
  () => ({
    placeVolumeLabelmapImageMapperActors: jest.fn(),
    updateVolumeLabelmapImageMapperActors: jest.fn(),
  })
);

import {
  Enums,
  getEnabledElement,
  getEnabledElementByIds,
} from '@cornerstonejs/core';
import { SegmentationRepresentations } from '../src/enums';
import imageChangeEventListener from '../src/eventListeners/segmentation/imageChangeEventListener';
import { getSegmentationRepresentations } from '../src/stateManagement/segmentation/getSegmentationRepresentation';
import {
  canRenderVolumeViewportLabelmapAsImage,
  cutsLabelmapOfOtherImages,
  getVolumeViewportLabelmapImageMapperState,
} from '../src/stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { triggerSegmentationRender } from '../src/stateManagement/segmentation/SegmentationRenderingEngine';
import { syncStackLabelmapActors } from '../src/tools/displayTools/Labelmap/syncStackLabelmapActors';
import {
  placeVolumeLabelmapImageMapperActors,
  updateVolumeLabelmapImageMapperActors,
} from '../src/tools/displayTools/Labelmap/volumeLabelmapImageMapper';

const viewportId = 'viewport';
const renderingEngineId = 'rendering-engine';
const maxSynchronousRenders = 5;

/**
 * Fires IMAGE_RENDERED on the element the way a viewport render does.
 */
function fireImageRendered(element) {
  element.dispatchEvent(
    new CustomEvent(Enums.Events.IMAGE_RENDERED, {
      detail: { viewportId, renderingEngineId },
    })
  );
}

describe('segmentation imageChangeEventListener', () => {
  let element;

  beforeEach(() => {
    jest.clearAllMocks();
    syncStackLabelmapActors.mockReset();
    element = document.createElement('div');

    const enabledElement = {
      viewport: {
        id: viewportId,
        type: 'planar',
        element,
        getCurrentImageId: () => 'image:0',
      },
    };

    getEnabledElement.mockReturnValue(enabledElement);
    getEnabledElementByIds.mockReturnValue(enabledElement);
    getSegmentationRepresentations.mockReturnValue([
      {
        segmentationId: 'segmentation',
        type: SegmentationRepresentations.Labelmap,
      },
    ]);
  });

  afterEach(() => {
    imageChangeEventListener.disable(element);
  });

  it('syncs the labelmap once when the sync renders synchronously', () => {
    syncStackLabelmapActors.mockImplementation(() => {
      if (syncStackLabelmapActors.mock.calls.length <= maxSynchronousRenders) {
        fireImageRendered(element);
      }
    });

    imageChangeEventListener.enable(element);
    fireImageRendered(element);

    expect(syncStackLabelmapActors).toHaveBeenCalledTimes(1);
  });

  it('stops listening to IMAGE_RENDERED after the initial image', () => {
    imageChangeEventListener.enable(element);
    fireImageRendered(element);
    fireImageRendered(element);

    expect(syncStackLabelmapActors).toHaveBeenCalledTimes(1);
  });
});

describe('segmentation imageChangeEventListener on a planar viewport with slice-rendered labelmaps', () => {
  let element;
  let viewport;

  /**
   * Fires CAMERA_MODIFIED on the element the way a camera change does.
   */
  function fireCameraModified() {
    element.dispatchEvent(
      new CustomEvent(Enums.Events.CAMERA_MODIFIED, {
        detail: { viewportId, renderingEngineId },
      })
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    element = document.createElement('div');
    viewport = {
      id: viewportId,
      type: Enums.ViewportType.PLANAR,
      element,
      getCurrentImageId: () => 'image:0',
    };

    getEnabledElement.mockReturnValue({ viewport });
    getEnabledElementByIds.mockReturnValue({ viewport });
    getSegmentationRepresentations.mockReturnValue([
      {
        segmentationId: 'segmentation',
        type: SegmentationRepresentations.Labelmap,
      },
    ]);
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    getVolumeViewportLabelmapImageMapperState.mockReturnValue({
      key: 'supported:0,0,1:10',
    });
    imageChangeEventListener.enable(element);
  });

  afterEach(() => {
    imageChangeEventListener.disable(element);
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
  });

  it('puts the labelmap slices back on the view plane on each camera change', () => {
    fireCameraModified();
    fireCameraModified();

    expect(placeVolumeLabelmapImageMapperActors).toHaveBeenCalledTimes(2);
    expect(placeVolumeLabelmapImageMapperActors).toHaveBeenCalledWith({
      viewport,
      segmentationId: 'segmentation',
      segmentation: expect.any(Object),
    });
  });

  it('asks for a new slice image only when the slice state changes', () => {
    fireCameraModified();
    fireCameraModified();

    expect(triggerSegmentationRender).toHaveBeenCalledTimes(1);

    getVolumeViewportLabelmapImageMapperState.mockReturnValue({
      key: 'supported:0,0,1:11',
    });
    fireCameraModified();

    expect(triggerSegmentationRender).toHaveBeenCalledTimes(2);
    expect(placeVolumeLabelmapImageMapperActors).toHaveBeenCalledTimes(3);
  });

  it('leaves the actors alone when no labelmap is drawn as a slice image', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    fireCameraModified();

    expect(placeVolumeLabelmapImageMapperActors).not.toHaveBeenCalled();
  });
});

/**
 * Audit row 9 (Vikunja #94): a planar viewport that draws its images cuts a
 * labelmap of another series at the plane of the image on display. Its
 * camera reaches the plane of a new image when the image is shown, after the
 * CAMERA_MODIFIED of the request, so the labelmap is cut again at the
 * NEW_IMAGE of that image. A labelmap made on its images keeps the pairing,
 * also next to a cut one.
 */
describe('segmentation imageChangeEventListener on a planar viewport that draws its images, with a labelmap of another series', () => {
  let element;
  let viewport;

  function fire(type) {
    element.dispatchEvent(
      new CustomEvent(type, { detail: { viewportId, renderingEngineId } })
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    element = document.createElement('div');
    viewport = {
      id: viewportId,
      type: Enums.ViewportType.PLANAR,
      element,
      getCurrentImageId: () => 'image:0',
    };

    getEnabledElement.mockReturnValue({ viewport });
    getEnabledElementByIds.mockReturnValue({ viewport });
    getSegmentationRepresentations.mockReturnValue([
      { segmentationId: 'other', type: SegmentationRepresentations.Labelmap },
      { segmentationId: 'own', type: SegmentationRepresentations.Labelmap },
    ]);

    const cuts = (_, segmentation) => segmentation?.segmentationId === 'other';

    canRenderVolumeViewportLabelmapAsImage.mockImplementation(cuts);
    cutsLabelmapOfOtherImages.mockImplementation(cuts);
    getVolumeViewportLabelmapImageMapperState.mockReturnValue({
      key: 'supported:images:0,0,1:10',
    });
    imageChangeEventListener.enable(element);
  });

  afterEach(() => {
    imageChangeEventListener.disable(element);
    canRenderVolumeViewportLabelmapAsImage.mockReset();
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    cutsLabelmapOfOtherImages.mockReset();
    cutsLabelmapOfOtherImages.mockReturnValue(false);
  });

  it('cuts the labelmap again at the NEW_IMAGE of an image on another plane, and syncs the labelmap made on its images there, not while the image loads', () => {
    fire(Enums.Events.NEW_IMAGE);

    expect(triggerSegmentationRender).toHaveBeenCalledTimes(1);
    expect(syncStackLabelmapActors.mock.calls).toEqual([[viewport, 'own']]);

    updateVolumeLabelmapImageMapperActors.mockClear();
    viewport.viewportStatus = Enums.ViewportStatus.LOADING;
    fire(Enums.Events.CAMERA_MODIFIED);

    expect(triggerSegmentationRender).toHaveBeenCalledTimes(1);
    expect(syncStackLabelmapActors).toHaveBeenCalledTimes(1);
    expect(updateVolumeLabelmapImageMapperActors).not.toHaveBeenCalled();

    getVolumeViewportLabelmapImageMapperState.mockReturnValue({
      key: 'supported:images:0,0,1:13',
    });
    fire(Enums.Events.NEW_IMAGE);

    expect(triggerSegmentationRender).toHaveBeenCalledTimes(2);
    expect(getVolumeViewportLabelmapImageMapperState).toHaveBeenLastCalledWith(
      viewport,
      { segmentationId: 'other' }
    );
    expect(placeVolumeLabelmapImageMapperActors).toHaveBeenCalledWith({
      viewport,
      segmentationId: 'other',
      segmentation: { segmentationId: 'other' },
    });
    // Cut at once, for a draw that comes before the segmentation render.
    expect(updateVolumeLabelmapImageMapperActors.mock.calls).toEqual([
      [
        {
          viewport,
          segmentationId: 'other',
          segmentation: { segmentationId: 'other' },
          outlineAtImageEdges: true,
        },
      ],
    ]);
  });

  it('only syncs the labelmaps made on the images at a NEW_IMAGE when none is cut at the plane', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    cutsLabelmapOfOtherImages.mockReturnValue(false);
    fire(Enums.Events.NEW_IMAGE);

    expect(triggerSegmentationRender).not.toHaveBeenCalled();
    expect(syncStackLabelmapActors.mock.calls).toEqual([
      [viewport, 'other'],
      [viewport, 'own'],
    ]);
  });
});
