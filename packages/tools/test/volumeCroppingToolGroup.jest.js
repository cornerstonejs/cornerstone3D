jest.mock('@cornerstonejs/core', () => ({
  Enums: {
    Events: {},
    ViewportType: { VOLUME_3D: 'volume3d' },
    BlendModes: { LABELMAP_EDGE_PROJECTION_BLEND: 5 },
  },
  CONSTANTS: {},
  eventTarget: { addEventListener: jest.fn(), removeEventListener: jest.fn() },
  triggerEvent: jest.fn(),
  getRenderingEngine: jest.fn(() => undefined),
  getEnabledElementByIds: jest.fn(() => undefined),
  getEnabledElement: jest.fn(() => undefined),
  convertColorArrayToRgbString: jest.fn(() => 'rgb(0,0,0)'),
  utilities: new Proxy(
    {
      logger: {
        toolsLog: {
          getLogger: jest.fn(() => ({ warn: jest.fn(), error: jest.fn() })),
        },
      },
      deepMerge: jest.fn((a, b) => ({ ...a, ...b })),
      deepClone: jest.fn((v) => v),
      uuidv4: jest.fn(() => 'uid'),
      PointsManager: class {
        static create3() {
          return { push: jest.fn(), forEach: jest.fn() };
        }
        static create2() {
          return { push: jest.fn(), forEach: jest.fn() };
        }
      },
      HistoryMemo: { DefaultHistoryMemo: class {} },
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return jest.fn();
      },
    }
  ),
}));

jest.mock('../src/store/ToolGroupManager', () => ({
  getToolGroup: jest.fn(() => undefined),
}));

jest.mock('../src/stateManagement/annotation/annotationState', () => ({
  addAnnotation: jest.fn(),
  getAnnotations: jest.fn(() => []),
  removeAnnotation: jest.fn(),
  setAnnotationManager: jest.fn(),
  getAnnotationManager: jest.fn(() => undefined),
}));

jest.mock('../src/utilities/setViewportCamera', () => ({
  resetViewportCamera: jest.fn(),
}));

jest.mock('../src/utilities/triggerAnnotationRenderForViewportIds', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import { triggerEvent } from '@cornerstonejs/core';
import VolumeCroppingTool from '../src/tools/VolumeCroppingTool';
import VolumeCroppingControlTool from '../src/tools/VolumeCroppingControlTool';
import { NUM_CLIPPING_PLANES } from '../src/utilities/volumeCropping';

const planes = () =>
  Array.from({ length: NUM_CLIPPING_PLANES }, () => ({
    origin: [0, 0, 0],
    normal: [1, 0, 0],
  }));

function makeCropTool(toolGroupId, seriesInstanceUID) {
  const tool = new VolumeCroppingTool({
    toolGroupId,
    configuration: { seriesInstanceUID },
  });
  tool.originalClippingPlanes = planes();
  tool.seriesInstanceUID = seriesInstanceUID;
  return tool;
}

function makeControlTool(toolGroupId, seriesInstanceUID, configuration = {}) {
  const tool = new VolumeCroppingControlTool({
    toolGroupId,
    configuration: { seriesInstanceUID, ...configuration },
  });
  tool.seriesInstanceUID = seriesInstanceUID;
  return tool;
}

describe('VolumeCropping tool group isolation (issue #3183)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('VolumeCroppingControlTool._onSphereMoved', () => {
    it('ignores clipping planes from a cropping tool in another tool group', () => {
      const control = makeControlTool('group-a', 'unknown');
      const sync = jest.spyOn(control, '_syncWithVolumeCroppingTool');

      control._onSphereMoved({
        detail: {
          toolGroupId: 'group-b',
          originalClippingPlanes: planes(),
          seriesInstanceUID: 'unknown',
        },
      });

      expect(sync).not.toHaveBeenCalled();
    });

    it('applies clipping planes from the same tool group', () => {
      const control = makeControlTool('group-a', 'unknown');
      const sync = jest
        .spyOn(control, '_syncWithVolumeCroppingTool')
        .mockImplementation(() => undefined);
      const incoming = planes();

      control._onSphereMoved({
        detail: {
          toolGroupId: 'group-a',
          originalClippingPlanes: incoming,
          seriesInstanceUID: 'unknown',
          disjointSegmentation: true,
        },
      });

      expect(sync).toHaveBeenCalledWith(incoming, true);
    });

    it('follows an explicit sourceToolGroupId across tool groups', () => {
      const control = makeControlTool('group-a', 'unknown', {
        sourceToolGroupId: 'group-b',
      });
      const sync = jest
        .spyOn(control, '_syncWithVolumeCroppingTool')
        .mockImplementation(() => undefined);

      control._onSphereMoved({
        detail: {
          toolGroupId: 'group-b',
          originalClippingPlanes: planes(),
        },
      });
      expect(sync).toHaveBeenCalledTimes(1);

      control._onSphereMoved({
        detail: {
          toolGroupId: 'group-a',
          originalClippingPlanes: planes(),
        },
      });
      expect(sync).toHaveBeenCalledTimes(1);
    });

    it('falls back to seriesInstanceUID when the event has no toolGroupId', () => {
      const control = makeControlTool('group-a', 'series-1');
      const sync = jest
        .spyOn(control, '_syncWithVolumeCroppingTool')
        .mockImplementation(() => undefined);

      control._onSphereMoved({
        detail: {
          originalClippingPlanes: planes(),
          seriesInstanceUID: 'series-2',
        },
      });
      expect(sync).not.toHaveBeenCalled();

      control._onSphereMoved({
        detail: {
          originalClippingPlanes: planes(),
          seriesInstanceUID: 'series-1',
        },
      });
      expect(sync).toHaveBeenCalledTimes(1);
    });
  });

  describe('VolumeCroppingTool._onControlToolChange', () => {
    it('ignores a control tool from another tool group', () => {
      const crop = makeCropTool('group-a', 'unknown');
      crop._getViewport = jest.fn(() => ({ render: jest.fn() }));
      crop._updateFaceSpheresFromClippingPlanes = jest.fn();
      const applySpy = jest
        .spyOn(crop, '_applyClippingPlanesToMapper')
        .mockImplementation(() => undefined);
      crop._getVolumeMapper = jest.fn(() => undefined);
      const notify = jest
        .spyOn(crop, '_notifyClippingPlanesChanged')
        .mockImplementation(() => undefined);

      // Same series UID on both sides: without the toolGroupId check this
      // event would be accepted, which is exactly the reported bug.
      crop._onControlToolChange({
        detail: {
          toolGroupId: 'group-b',
          seriesInstanceUID: 'unknown',
          clippingPlanes: planes(),
        },
      });

      expect(crop.originalClippingPlanes).toEqual(planes());
      expect(crop._updateFaceSpheresFromClippingPlanes).not.toHaveBeenCalled();
      expect(applySpy).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it('accepts a control tool from the same tool group', () => {
      const crop = makeCropTool('group-a', 'unknown');
      crop._getViewport = jest.fn(() => ({ render: jest.fn() }));
      crop._updateFaceSpheresFromClippingPlanes = jest.fn();
      crop._updateCornerSpheresFromFaces = jest.fn();
      crop._updateFaceSpheresFromCorners = jest.fn();
      crop._updateCornerSpheres = jest.fn();
      crop._getVolumeMapper = jest.fn(() => undefined);
      jest
        .spyOn(crop, '_applyClippingPlanesToMapper')
        .mockImplementation(() => undefined);
      jest
        .spyOn(crop, '_notifyClippingPlanesChanged')
        .mockImplementation(() => undefined);
      const incoming = planes();

      crop._onControlToolChange({
        detail: { toolGroupId: 'group-a', clippingPlanes: incoming },
      });

      expect(crop.originalClippingPlanes).toEqual(incoming);
      expect(crop._updateFaceSpheresFromClippingPlanes).toHaveBeenCalledTimes(
        1
      );
    });

    it('falls back to seriesInstanceUID when the event has no toolGroupId', () => {
      const crop = makeCropTool('group-a', 'series-1');
      crop._getViewport = jest.fn(() => ({ render: jest.fn() }));
      crop._updateFaceSpheresFromClippingPlanes = jest.fn();
      const notify = jest
        .spyOn(crop, '_notifyClippingPlanesChanged')
        .mockImplementation(() => undefined);

      crop._onControlToolChange({
        detail: { seriesInstanceUID: 'series-2', clippingPlanes: planes() },
      });
      expect(crop._updateFaceSpheresFromClippingPlanes).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });
  });

  it('includes toolGroupId in clipping-plane change events', () => {
    const crop = makeCropTool('group-a', 'unknown');
    crop._getViewport = jest.fn(() => undefined);
    crop._updateSegmentationClipping = jest.fn();
    crop._isDisjointSegmentationActive = jest.fn(() => false);

    crop._notifyClippingPlanesChanged();

    expect(triggerEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ toolGroupId: 'group-a' })
    );
  });
});
