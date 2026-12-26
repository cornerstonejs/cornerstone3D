jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return {
    ...actual,
    getEnabledElement: jest.fn(),
    getEnabledElementByIds: jest.fn(),
    cache: {
      ...actual.cache,
      getVolume: jest.fn(),
    },
    volumeLoader: {
      ...actual.volumeLoader,
      createAndCacheDerivedLabelmapVolume: jest.fn(),
    },
    utilities: {
      ...actual.utilities,
      getClosestImageId: jest.fn(() => 'closest-image'),
      getCurrentSliceData: jest.fn(() => {
        throw new Error('volume slice branch');
      }),
    },
  };
});

jest.mock('../src/stateManagement/annotation/annotationState', () => ({
  ...jest.requireActual('../src/stateManagement/annotation/annotationState'),
  addAnnotation: jest.fn(),
}));

jest.mock('../src/utilities/viewportFilters', () => ({
  ...jest.requireActual('../src/utilities/viewportFilters'),
  getViewportsWithToolToRender: jest.fn(() => []),
}));

jest.mock('../src/utilities/triggerAnnotationRender', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('../src/utilities/planar', () => ({
  ...jest.requireActual('../src/utilities/planar'),
  getPointInLineOfSightWithCriteria: jest.fn(() => [1, 2, 3]),
}));

jest.mock('../src/store/ToolGroupManager', () => ({
  ...jest.requireActual('../src/store/ToolGroupManager'),
  getToolGroupForViewport: jest.fn(() => undefined),
}));

import { mat4 } from 'gl-matrix';
import {
  cache,
  getEnabledElement,
  getEnabledElementByIds,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { addAnnotation } from '../src/stateManagement/annotation/annotationState';
import normalizeViewportPlane from '../src/utilities/normalizeViewportPlane';
import { annotationHydration } from '../src/utilities/annotationHydration';
import { moveAnnotationToViewPlane } from '../src/utilities/moveAnnotationToViewPlane';
import createLabelmapVolumeForViewport from '../src/utilities/segmentation/createLabelmapVolumeForViewport';
import WholeBodySegmentTool from '../src/tools/annotation/WholeBodySegmentTool';
import AnnotationDisplayTool from '../src/tools/base/AnnotationDisplayTool';
import LivewireContourTool from '../src/tools/annotation/LivewireContourTool';
import MIPJumpToClickTool from '../src/tools/MIPJumpToClickTool';
import RectangleROIThresholdTool from '../src/tools/segmentation/RectangleROIThresholdTool';
import UltrasoundDirectionalTool from '../src/tools/annotation/UltrasoundDirectionalTool';
import VolumeCroppingControlTool from '../src/tools/VolumeCroppingControlTool';
import { vtkOrientationControllerWidget } from '../src/utilities/vtkjs/OrientationControllerWidget';

const VOLUME_TARGET_ID =
  'volumeId:cornerstoneStreamingImageVolume:ct?sliceIndex=3&viewPlaneNormal=1.000,0.000,0.000';

/** The members of the next API that every stand-in viewport here has. */
function nextApi() {
  return {
    setDisplaySets: jest.fn(),
    setDisplaySetAppearance: jest.fn(),
    setViewState: jest.fn(),
  };
}

/**
 * A stand-in of a next viewport of a type, which shows content of a mode
 * (`stack` or `volume` for a planar viewport).
 */
function makeViewport(type, mode, extra = {}) {
  return {
    ...nextApi(),
    type,
    element: document.createElement('div'),
    getCurrentMode: () => mode,
    ...extra,
  };
}

/** A stand-in of a planar viewport in stack or volume mode. */
function makePlanar(mode, extra = {}) {
  return makeViewport('planar', mode, extra);
}

/** The image ids of the axial images of the stand-ins, one per millimetre. */
const AXIAL_IMAGE_IDS = ['image-0', 'image-1', 'image-2'];

/** The image plane of an axial image of the stand-ins at its index in z. */
function axialPlane(imageId) {
  const index = AXIAL_IMAGE_IDS.indexOf(imageId);

  return index < 0
    ? undefined
    : {
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, index],
      };
}

/**
 * A stand-in of a planar viewport that shows the axial images, drawn as they
 * are (`stack`) or cut from their volume (`volume`), in the plane of the
 * images or across them.
 */
function makeAxialPlanar(mode, { acrossImages = false, ...extra } = {}) {
  return makePlanar(mode, {
    getDisplaySets: () => [{ displaySetId: 'axial' }],
    getImageIds: () => AXIAL_IMAGE_IDS,
    getCurrentImageIdIndex: () => 0,
    isInAcquisitionPlane: () => !acrossImages,
    ...extra,
  });
}

const sagittalCamera = {
  focalPoint: [0, 0, 0],
  position: [-10, 0, 0],
  viewPlaneNormal: [1, 0, 0],
  viewUp: [0, 0, 1],
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('normalizeViewportPlane', () => {
  const bounds = [
    [0, 1],
    [0, 2],
    [0, 3],
  ];

  it('maps the plane of the images to the acquisition, whether the viewport draws them or cuts them from their volume', () => {
    for (const mode of ['stack', 'volume']) {
      const viewport = makePlanar(mode, {
        getViewReference: () => ({ viewPlaneNormal: [0, 0, -1] }),
        getImageData: () => ({ direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] }),
      });

      expect(normalizeViewportPlane(viewport, bounds).type).toBe('acquistion');
    }
  });

  it('maps by the axes of the volume, so a series acquired sagittally is in its own plane', () => {
    const viewport = makePlanar('volume', {
      getViewReference: () => ({ viewPlaneNormal: [1, 0, 0] }),
      getImageData: () => ({ direction: [0, 1, 0, 0, 0, -1, 1, 0, 0] }),
    });

    expect(normalizeViewportPlane(viewport, bounds).type).toBe('acquistion');
  });

  it('maps a sagittal planar viewport in volume mode like the legacy viewport', () => {
    const viewport = makePlanar('volume', {
      getResolvedView: () => ({ toICamera: () => sagittalCamera }),
      getViewReference: () => ({ viewPlaneNormal: [1, 0, 0] }),
    });

    expect(normalizeViewportPlane(viewport, bounds).type).toBe('jk');
  });
});

describe('annotationHydration', () => {
  it('uses the image closest to the point, the same where the viewport draws its images and where it cuts them from their volume', () => {
    const getMetaData = jest
      .spyOn(metaData, 'get')
      .mockImplementation((_type, imageId) => axialPlane(imageId));

    for (const mode of ['stack', 'volume']) {
      const viewport = makeAxialPlanar(mode, {
        getViewReference: () => ({
          viewPlaneNormal: [0, 0, 1],
          FrameOfReferenceUID: 'for',
        }),
      });

      const annotation = annotationHydration(viewport, 'Length', [[0, 0, 2]]);

      expect(annotation.metadata.referencedImageId).toBe('image-2');
    }
    getMetaData.mockRestore();
  });

  it('references no image in a plane across the images', () => {
    const viewport = makeAxialPlanar('volume', {
      acrossImages: true,
      getViewReference: () => ({ viewPlaneNormal: [1, 0, 0] }),
    });

    const annotation = annotationHydration(viewport, 'Length', [[0, 0, 2]]);

    expect(annotation.metadata.referencedImageId).toBeUndefined();
  });

  it('still throws for a viewport that is no planar viewport with data', () => {
    const viewport = makeViewport('video', 'video', {
      getViewReference: () => ({ viewPlaneNormal: [0, 0, 1] }),
    });

    expect(() => annotationHydration(viewport, 'Length', [[0, 0, 0]])).toThrow(
      'viewport must be a planar viewport that shows a display set'
    );
  });
});

describe('moveAnnotationToViewPlane', () => {
  it('takes the image of the slice on display, however the viewport draws it', () => {
    const viewport = makePlanar('stack', {
      getViewReference: () => ({ referencedImageId: 'image-2' }),
      getResolvedView: () => ({
        toICamera: () => ({
          focalPoint: [0, 0, 2],
          viewPlaneNormal: [0, 0, 1],
        }),
      }),
      getCurrentImageId: () => 'image-2',
    });
    const annotation = {
      metadata: { referencedImageId: 'image-0' },
      data: { handles: { points: [[0, 0, 0]] } },
    };

    moveAnnotationToViewPlane(annotation, viewport);

    expect(annotation.metadata.referencedImageId).toBe('image-2');
    expect(Array.from(annotation.data.handles.points[0])).toEqual([0, 0, 2]);
  });

  it('takes the image of the slice on display of a volume too, and no image in a plane across the images', () => {
    for (const [referencedImageId, expected] of [
      ['image-2', 'image-2'],
      [undefined, undefined],
    ]) {
      const viewport = makePlanar('volume', {
        getViewReference: () => ({ referencedImageId }),
        getResolvedView: () => ({
          toICamera: () => ({
            focalPoint: [0, 0, 2],
            viewPlaneNormal: [0, 0, 1],
          }),
        }),
      });
      const annotation = {
        metadata: { referencedImageId: 'image-0' },
        data: { handles: { points: [[0, 0, 0]] } },
      };

      moveAnnotationToViewPlane(annotation, viewport);

      expect(annotation.metadata.referencedImageId).toBe(expected);
    }
  });
});

describe('createLabelmapVolumeForViewport', () => {
  it('creates a labelmap volume for a planar viewport in volume mode', async () => {
    const viewport = makePlanar('volume', {
      getDefaultActor: () => ({ uid: 'actor' }),
      getVolumeId: () => 'ct',
    });
    getEnabledElementByIds.mockReturnValue({ viewport });

    const segmentationId = await createLabelmapVolumeForViewport({
      viewportId: 'vp',
      renderingEngineId: 're',
      segmentationId: 'seg',
    });

    expect(segmentationId).toBe('seg');
    expect(
      volumeLoader.createAndCacheDerivedLabelmapVolume
    ).toHaveBeenCalledWith('ct', { volumeId: 'seg' });
  });

  it('refuses a viewport without a source grid or explicit geometry', async () => {
    getEnabledElementByIds.mockReturnValue({ viewport: makePlanar('stack') });

    await expect(
      createLabelmapVolumeForViewport({
        viewportId: 'vp',
        renderingEngineId: 're',
      })
    ).rejects.toThrow(
      'A labelmap needs source images on a regular grid or explicit geometry'
    );
  });
});

describe('WholeBodySegmentTool volume of the viewport', () => {
  it('reads the volume of a planar viewport in volume mode', () => {
    const tool = new WholeBodySegmentTool();
    const volume = { volumeId: 'ct' };
    cache.getVolume.mockReturnValue(volume);
    const viewport = makePlanar('volume', {
      getVolumeId: () => 'ct',
    });

    expect(tool._getViewportVolume(viewport)).toBe(volume);
    expect(cache.getVolume).toHaveBeenCalledWith('ct');
  });

  it('still throws for a stack viewport', () => {
    const tool = new WholeBodySegmentTool();

    expect(() => tool._getViewportVolume(makePlanar('stack'))).toThrow(
      'Viewport does not show a volume'
    );
  });
});

describe('AnnotationDisplayTool.getReferencedImageId', () => {
  class TestDisplayTool extends AnnotationDisplayTool {
    static toolName = 'TestDisplayTool';
    renderAnnotation() {
      return false;
    }
  }

  it('gives the image closest to the point on a planar viewport, the same where it draws its images and where it cuts them from their volume, not the volume id text', () => {
    const tool = new TestDisplayTool();
    tool.getTargetId = () => VOLUME_TARGET_ID;
    const getMetaData = jest
      .spyOn(metaData, 'get')
      .mockImplementation((_type, imageId) => axialPlane(imageId));

    for (const mode of ['stack', 'volume']) {
      expect(
        tool.getReferencedImageId(makeAxialPlanar(mode), [0, 0, 1], [0, 0, 1])
      ).toBe('image-1');
    }
    getMetaData.mockRestore();
  });

  it('gives no image in a plane across the images, and the image of the target id on a video', () => {
    const tool = new TestDisplayTool();
    tool.getTargetId = () => 'videoId:wadors:video-4';

    expect(
      tool.getReferencedImageId(
        makeAxialPlanar('volume', { acrossImages: true }),
        [0, 0, 1],
        [1, 0, 0]
      )
    ).toBeUndefined();
    expect(
      tool.getReferencedImageId(
        makeViewport('video', 'video'),
        [0, 0, 0],
        [0, 0, 1]
      )
    ).toBe('wadors:video-4');
  });
});

describe('LivewireContourTool edit data', () => {
  it('stops with a warning on a viewport in volume mode that cannot give the pixels of its slice', () => {
    const tool = new LivewireContourTool();
    const getImageData = jest.fn();
    const viewport = makePlanar('volume', { getImageData });
    getEnabledElement.mockReturnValue({ viewport });

    expect(tool.setupBaseEditData([0, 0, 0], viewport.element, {})).toBe(false);
    expect(tool.isDrawing).toBeFalsy();
    expect(getImageData).not.toHaveBeenCalled();
    expect(utilities.getCurrentSliceData).not.toHaveBeenCalled();
  });

  it('stops with a warning on a slice with another number of pixels than its size', () => {
    const tool = new LivewireContourTool();
    const viewport = makePlanar('volume', {
      getImageData: () => ({
        imageData: { worldToIndex: (point) => [...point] },
      }),
      getResolvedView: () => undefined,
    });
    getEnabledElement.mockReturnValue({ viewport });
    utilities.getCurrentSliceData.mockReturnValueOnce({
      width: 256,
      height: 256,
      scalarData: new Uint8Array(256 * 20),
      sliceToIndexMatrix: mat4.create(),
      indexToSliceMatrix: mat4.create(),
    });

    expect(tool.setupBaseEditData([128, 10, 0], viewport.element, {})).toBe(
      false
    );
    expect(tool.isDrawing).toBeFalsy();
    expect(tool.editData).toBeFalsy();
  });

  it('stops for a pane that closed', () => {
    const tool = new LivewireContourTool();
    getEnabledElement.mockReturnValue(undefined);

    expect(
      tool.setupBaseEditData([0, 0, 0], document.createElement('div'), {})
    ).toBe(false);
  });

  it('does not add an annotation when the edit data cannot be set up', () => {
    const tool = new LivewireContourTool();
    const viewport = makePlanar('volume', {
      getImageData: jest.fn(),
    });
    getEnabledElement.mockReturnValue({ viewport });
    tool.createAnnotation = jest.fn(() => ({ data: {} }));
    tool.addAnnotation = jest.fn();

    const annotation = tool.addNewAnnotation({
      detail: {
        element: viewport.element,
        currentPoints: { world: [0, 0, 0] },
        event: {},
      },
    });

    expect(annotation).toBeNull();
    expect(tool.addAnnotation).not.toHaveBeenCalled();
  });
});

describe('MIPJumpToClickTool', () => {
  function clickOn(sourceViewport, targetViewport) {
    const tool = new MIPJumpToClickTool();
    tool.configuration.targetViewportIds = [targetViewport.id];
    getEnabledElement.mockReturnValue({
      viewport: sourceViewport,
      renderingEngine: { id: 're', getViewports: () => [targetViewport] },
    });

    tool.mouseClickCallback({
      detail: {
        element: sourceViewport.element,
        currentPoints: { world: [0, 0, 0] },
      },
    });
  }

  it('stops without an error on a target viewport that cannot move to the point', () => {
    const target = makePlanar('volume', { id: 'target' });

    expect(() =>
      clickOn(makePlanar('volume', { getVolumeId: () => 'ct' }), target)
    ).not.toThrow();
  });
});

describe('RectangleROIThresholdTool new annotation', () => {
  function draw(tool) {
    tool.getTargetId = () => 'imageId:wadors:image-7';
    const viewport = makeAxialPlanar('stack', {
      getViewReference: () => ({
        displaySetId: 'series',
        dimensionGroupNumber: 10,
      }),
      getResolvedView: () => ({
        toICamera: () => ({ viewPlaneNormal: [0, 0, 1], viewUp: [0, -1, 0] }),
      }),
      getFrameOfReferenceUID: () => 'for',
    });
    getEnabledElement.mockReturnValue({ viewport, renderingEngine: {} });

    return tool.addNewAnnotation({
      detail: {
        element: viewport.element,
        currentPoints: { world: [0, 0, 0] },
      },
      preventDefault: jest.fn(),
    });
  }

  it('uses the image at the point on a planar viewport in stack mode', () => {
    addAnnotation.mockReturnValueOnce('roi-uid');
    const getMetaData = jest
      .spyOn(metaData, 'get')
      .mockImplementation((_type, imageId) => axialPlane(imageId));
    const annotation = draw(new RectangleROIThresholdTool());
    getMetaData.mockRestore();
    expect(annotation.metadata).toMatchObject({
      displaySetId: 'series',
      dimensionGroupNumber: 10,
    });
    expect(annotation.metadata).not.toHaveProperty('enabledElement');
    expect(annotation.metadata.referencedImageId).toBe('image-0');
    expect(annotation.metadata.volumeId).toBeUndefined();
  });

  it('stops drawing if the destination rejected the annotation', () => {
    const tool = new RectangleROIThresholdTool();
    addAnnotation.mockReturnValueOnce(undefined);
    expect(draw(tool)).toBeNull();
    expect(tool.isDrawing).toBe(false);
    expect(tool.editData).toBeFalsy();
  });
});

describe('UltrasoundDirectionalTool new annotation', () => {
  function addOn(viewport) {
    const tool = new UltrasoundDirectionalTool();
    tool.createAnnotation = jest.fn(() => ({ data: {} }));
    getEnabledElement.mockReturnValue({ viewport });

    return () =>
      tool.addNewAnnotation({
        detail: {
          element: viewport.element,
          currentPoints: { world: [0, 0, 0] },
        },
        preventDefault: jest.fn(),
      });
  }

  it('accepts a planar viewport in the plane of its images, however it draws them, and an ECG viewport', () => {
    expect(addOn(makeAxialPlanar('stack'))).not.toThrow();
    expect(addOn(makeAxialPlanar('volume'))).not.toThrow();
    expect(
      addOn(
        makeViewport('ecg', 'ecg', {
          getWaveformData: jest.fn(),
          getImageData: jest.fn(),
        })
      )
    ).not.toThrow();
  });

  it('accepts an ECG viewport without data, and rejects a planar viewport in a plane across its images', () => {
    expect(
      addOn(
        makeViewport('ecg', 'empty', {
          getWaveformData: jest.fn(),
          getImageData: jest.fn(),
        })
      )
    ).not.toThrow();
    expect(addOn(makeAxialPlanar('volume', { acrossImages: true }))).toThrow(
      'UltrasoundDirectionalTool can only be used on a planar viewport in the plane of its images or on an ECGViewport'
    );
  });
});

describe('VolumeCroppingControlTool drag', () => {
  it('ignores a drag on a 3D viewport that renders a volume', () => {
    const viewport = makeViewport('volume3d', 'volume3d', {
      getVolumeIds: () => ['ct'],
    });
    const tool = new VolumeCroppingControlTool();
    tool._getAnnotations = jest.fn(() => []);
    getEnabledElement.mockReturnValue({ viewport });

    tool._dragCallback({
      detail: {
        element: viewport.element,
        deltaPoints: { world: [5, 0, 0] },
      },
    });

    expect(tool._getAnnotations).not.toHaveBeenCalled();
  });
});

describe('vtkOrientationControllerWidget margin', () => {
  function markerX(viewport) {
    const widget = Object.create(vtkOrientationControllerWidget.prototype);
    viewport.canvas = { clientWidth: 1000, clientHeight: 1000 };
    viewport.canvasToWorld = ([x, y]) => [x, y, 0];

    return widget.calculateMarkerPosition(viewport, 'top-left', 100)?.[0];
  }

  it('uses the 3D margin on a next 3D viewport, from its type', () => {
    const plain3D = markerX(makeViewport('volume3d', 'volume3d'));
    const next3D = markerX(makeViewport('volume3d', 'empty'));
    const planar = markerX(makePlanar('volume'));

    expect(next3D).toBe(plain3D);
    expect(next3D).not.toBe(planar);
  });
});
