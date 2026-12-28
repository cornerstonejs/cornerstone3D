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
  '../src/tools/displayTools/Labelmap/labelmapRenderPlan/volumeLabelmapPlan',
  () => ({ syncVolumeLabelmapSlab: jest.fn() })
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
} from '../src/stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { triggerSegmentationRender } from '../src/stateManagement/segmentation/SegmentationRenderingEngine';
import { syncStackLabelmapActors } from '../src/tools/displayTools/Labelmap/syncStackLabelmapActors';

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

/**
 * Audit row 9 (Vikunja #94): a planar viewport that draws its images cuts a
 * labelmap of another series at the plane of the image on display. Each draw
 * brings the cuts to that plane, so they need no event. A labelmap made on its
 * images follows the image, also next to a cut one.
 */
describe('segmentation imageChangeEventListener on a planar viewport with labelmaps that are cut at the plane of the view', () => {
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
    cutsLabelmapOfOtherImages.mockImplementation(
      (_, segmentation) => segmentation?.segmentationId === 'other'
    );
    imageChangeEventListener.enable(element);
  });

  afterEach(() => {
    imageChangeEventListener.disable(element);
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    cutsLabelmapOfOtherImages.mockReset();
    cutsLabelmapOfOtherImages.mockReturnValue(false);
  });

  it('syncs the labelmap made on the images at their NEW_IMAGE, not while the image loads', () => {
    viewport.viewportStatus = Enums.ViewportStatus.LOADING;
    fire(Enums.Events.CAMERA_MODIFIED);
    expect(syncStackLabelmapActors).not.toHaveBeenCalled();

    fire(Enums.Events.NEW_IMAGE);
    expect(syncStackLabelmapActors.mock.calls).toEqual([[viewport, 'own']]);
    expect(triggerSegmentationRender).not.toHaveBeenCalled();
  });

  it('does nothing on a viewport that cuts every labelmap', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    fire(Enums.Events.CAMERA_MODIFIED);
    fire(Enums.Events.NEW_IMAGE);

    expect(syncStackLabelmapActors).not.toHaveBeenCalled();
    expect(triggerSegmentationRender).not.toHaveBeenCalled();
  });
});
