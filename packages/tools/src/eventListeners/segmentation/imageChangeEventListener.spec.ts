jest.mock('@cornerstonejs/core', () => {
  return {
    Enums: {
      Events: {
        RENDER_PLAN_CHANGED: 'CORNERSTONE_RENDER_PLAN_CHANGED',
        CAMERA_MODIFIED: 'CORNERSTONE_CAMERA_MODIFIED',
        IMAGE_RENDERED: 'CORNERSTONE_IMAGE_RENDERED',
      },
      ViewportType: {
        PLANAR: 'planar',
      },
    },
    getEnabledElement: jest.fn(),
    getEnabledElementByIds: jest.fn(),
    utilities: jest.requireActual(
      '../../../../core/src/utilities/viewportCapabilities'
    ),
  };
});

jest.mock(
  '../../stateManagement/segmentation/SegmentationRenderingEngine',
  () => ({
    segmentationRenderingEngine: { renderNow: jest.fn() },
    triggerSegmentationRender: jest.fn(),
  })
);

jest.mock(
  '../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode',
  () => jest.fn(() => 'volume')
);

jest.mock(
  '../../stateManagement/segmentation/helpers/labelmapImageMapperSupport',
  () => ({
    canRenderVolumeViewportLabelmapAsImage: jest.fn(() => true),
  })
);

jest.mock(
  '../../stateManagement/segmentation/getSegmentationRepresentation',
  () => ({
    getSegmentationRepresentations: jest.fn(),
  })
);

jest.mock('../../stateManagement/segmentation/getSegmentation', () => ({
  getSegmentation: jest.fn(() => ({})),
}));

jest.mock('../../tools/displayTools/Labelmap/syncStackLabelmapActors', () => ({
  syncStackLabelmapActors: jest.fn(),
}));

jest.mock(
  '../../tools/displayTools/Labelmap/labelmapRenderPlan/volumeLabelmapPlan',
  () => ({
    changesLabelmapMount: jest.fn(() => false),
    syncVolumeLabelmapSlab: jest.fn(),
  })
);

import {
  Enums,
  getEnabledElement,
  getEnabledElementByIds,
} from '@cornerstonejs/core';
import { SegmentationRepresentations } from '../../enums';
import imageChangeEventListener from './imageChangeEventListener';
import { getSegmentationRepresentations } from '../../stateManagement/segmentation/getSegmentationRepresentation';
import {
  segmentationRenderingEngine,
  triggerSegmentationRender,
} from '../../stateManagement/segmentation/SegmentationRenderingEngine';
import {
  changesLabelmapMount,
  syncVolumeLabelmapSlab,
} from '../../tools/displayTools/Labelmap/labelmapRenderPlan/volumeLabelmapPlan';
import getViewportLabelmapRenderMode from '../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';

const viewportId = 'viewport';
const renderingEngineId = 'rendering-engine';

const mockedRepresentations = getSegmentationRepresentations as jest.Mock;
const mockedTriggerRender = triggerSegmentationRender as jest.Mock;
const mockedRenderMode = getViewportLabelmapRenderMode as unknown as jest.Mock;

function changeDepth(
  element: HTMLDivElement,
  from: number,
  to: number,
  role = 'source'
) {
  element.dispatchEvent(
    new CustomEvent(Enums.Events.RENDER_PLAN_CHANGED, {
      detail: {
        viewportId,
        renderingEngineId,
        previous: { role, slab: from },
        current: { role, slab: to },
      },
    })
  );
}

describe('segmentation imageChangeEventListener on a slab change of a planar viewport', () => {
  let element: HTMLDivElement;

  beforeEach(() => {
    jest.clearAllMocks();
    element = document.createElement('div');

    const viewport = {
      id: viewportId,
      type: Enums.ViewportType.PLANAR,
      element,
    };

    (getEnabledElement as jest.Mock).mockReturnValue({ viewport });
    (getEnabledElementByIds as jest.Mock).mockReturnValue({ viewport });
    mockedRepresentations.mockReturnValue([
      {
        segmentationId: 'segmentation',
        type: SegmentationRepresentations.Labelmap,
      },
    ]);
    imageChangeEventListener.enable(element);
  });

  afterEach(() => {
    imageChangeEventListener.disable(element);
  });

  it('chooses the labelmap plan again when a slab starts and when it ends', () => {
    changeDepth(element, 0, 4);
    changeDepth(element, 4, 20);
    changeDepth(element, 20, 0);
    expect(mockedTriggerRender).toHaveBeenCalledTimes(3);
    expect(mockedTriggerRender).toHaveBeenCalledWith(
      getEnabledElement(element).viewport
    );
    // At once, for the frame that comes before the segmentation render.
    expect(syncVolumeLabelmapSlab).toHaveBeenCalledTimes(3);
  });

  it('holds the draws until a labelmap that has to be mounted another way is there', async () => {
    const release = jest.fn();
    const { viewport } = getEnabledElement(element) as unknown as {
      viewport: { holdDraws: () => () => void };
    };
    let mounted: () => void;

    viewport.holdDraws = jest.fn(() => release);
    (changesLabelmapMount as jest.Mock).mockReturnValueOnce(true);
    (segmentationRenderingEngine.renderNow as jest.Mock).mockReturnValueOnce(
      new Promise<void>((resolve) => (mounted = resolve))
    );
    changeDepth(element, 0, 4);

    expect(viewport.holdDraws).toHaveBeenCalledTimes(1);
    expect(segmentationRenderingEngine.renderNow).toHaveBeenCalledWith(
      viewport
    );
    expect(mockedTriggerRender).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(release).not.toHaveBeenCalled();
    mounted();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('ignores its own updates, in-plane movement, missing masks and disabled elements', () => {
    changeDepth(element, 0, 4, 'overlay');
    changeDepth(element, 4, 4);
    mockedRepresentations.mockReturnValueOnce([]);
    changeDepth(element, 0, 20);
    imageChangeEventListener.disable(element);
    changeDepth(element, 20, 0);
    expect(mockedTriggerRender).not.toHaveBeenCalled();
    expect(syncVolumeLabelmapSlab).not.toHaveBeenCalled();
  });
});

describe('segmentation imageChangeEventListener on a planar viewport that shows a stack', () => {
  let element: HTMLDivElement;
  let addEventListener: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    element = document.createElement('div');
    addEventListener = jest.spyOn(element, 'addEventListener');
    mockedRenderMode.mockReturnValue('image');
  });

  afterEach(() => {
    imageChangeEventListener.disable(element);
    mockedRenderMode.mockReturnValue('volume');
  });

  it('follows the camera and not the stack image event', () => {
    const viewport = {
      id: viewportId,
      type: Enums.ViewportType.PLANAR,
      element,
      getCurrentImageId: () => 'imageId:1',
    };

    (getEnabledElement as jest.Mock).mockReturnValue({ viewport });
    imageChangeEventListener.enable(element);

    const events = addEventListener.mock.calls.map(([type]) => type);

    expect(events).toContain(Enums.Events.CAMERA_MODIFIED);
    expect(events).not.toContain('CORNERSTONE_PRE_STACK_NEW_IMAGE');
  });
});
