jest.mock('../src/cache/cache', () => ({
  __esModule: true,
  default: {
    getVolume: jest.fn(),
  },
}));

jest.mock('../src/utilities/genericViewportDisplaySetMetadataProvider', () => ({
  __esModule: true,
  default: {
    add: jest.fn(),
    remove: jest.fn(),
  },
}));

jest.mock('../src/utilities/colormap', () => ({
  findMatchingColormap: jest.fn(() => ({})),
  getMaxOpacity: jest.fn(() => 1),
  getThresholdValue: jest.fn(() => null),
}));

jest.mock('../src/utilities/transferFunctionUtils', () => ({
  getTransferFunctionNodes: jest.fn(() => []),
}));

import cache from '../src/cache/cache';
import metadataProvider from '../src/utilities/genericViewportDisplaySetMetadataProvider';
import Events from '../src/enums/Events';
import PlanarLegacyCompatibilityController from '../src/RenderingEngine/GenericViewport/Planar/PlanarLegacyCompatibilityController';

function createHost(overrides = {}) {
  const element = document.createElement('div');
  const host = {
    getElement: () => element,
    getViewportId: () => 'vp-1',
    getRequestedOrientation: () => undefined,
    prepareVolumeCompatibilityCamera: jest.fn(),
    setDisplaySets: jest.fn(async () => undefined),
    setImageIdIndex: jest.fn(async (idx) => `image-${idx}`),
    getCurrentImageId: jest.fn(() => 'image-0'),
    render: jest.fn(),
    removeBindingsExcept: jest.fn(),
    setCameraOrientation: jest.fn(),
    setDataPresentationState: jest.fn(),
    setDisplaySetPresentation: jest.fn(),
    getDisplaySetPresentation: jest.fn(() => undefined),
    getCameraOrientation: jest.fn(() => undefined),
    getCurrentPlanarRendering: jest.fn(() => undefined),
    getActiveDataId: jest.fn(() => undefined),
    getFirstBoundDataId: jest.fn(() => '__planar_v2__:vp-1:stack'),
    findDataIdByVolumeId: jest.fn(() => undefined),
    getBindingActor: jest.fn(() => undefined),
    getDefaultVOIRange: jest.fn(() => undefined),
    getVOILUTState: jest.fn(() => ({
      VOILUTFunction: 'LINEAR',
      voiLUTSequenceApplied: false,
    })),
    getDefaultVOILUTFunction: jest.fn(() => undefined),
    getImageCount: jest.fn(() => 0),
    getMaxImageIdIndex: jest.fn(() => -1),
    ...overrides,
  };
  return { host, element };
}

describe('PlanarLegacyCompatibilityController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('setStack', () => {
    it('throws on an empty stack', async () => {
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);
      await expect(controller.setStack([])).rejects.toThrow(
        /Cannot set an empty stack/
      );
    });

    it('clamps currentImageIdIndex into range and resolves to the host current image id', async () => {
      const { host } = createHost({
        getCurrentImageId: jest.fn(() => 'image-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      const result = await controller.setStack(
        ['image-0', 'image-1', 'image-2'],
        99
      );

      expect(host.removeBindingsExcept).toHaveBeenCalledWith(new Set());
      // dataId is registered with the metadata provider
      expect(metadataProvider.add).toHaveBeenCalledWith(
        '__planar_v2__:vp-1:stack',
        expect.objectContaining({
          imageIds: ['image-0', 'image-1', 'image-2'],
          initialImageIdIndex: 2, // clamped to last
        })
      );
      expect(host.setDisplaySets).toHaveBeenCalled();
      expect(host.setImageIdIndex).toHaveBeenCalledWith(2);
      expect(result).toBe('image-1');
    });

    it('returns the requested image id without setImageIdIndex when a newer setStack supersedes it', async () => {
      const { host } = createHost();
      let resolveFirstSetDisplaySets;
      host.setDisplaySets.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstSetDisplaySets = resolve;
          })
      );

      const controller = new PlanarLegacyCompatibilityController(host);
      const firstCall = controller.setStack(['a', 'b'], 1);

      // Kick off a second request before the first resolves.
      const secondCall = controller.setStack(['c'], 0);
      resolveFirstSetDisplaySets();

      const [firstResult] = await Promise.all([firstCall, secondCall]);
      expect(firstResult).toBe('b');
    });

    it('rolls back the registration when setDisplaySets throws', async () => {
      const { host } = createHost();
      host.setDisplaySets.mockRejectedValueOnce(new Error('boom'));
      const controller = new PlanarLegacyCompatibilityController(host);

      await expect(controller.setStack(['x'])).rejects.toThrow('boom');
      expect(metadataProvider.remove).toHaveBeenCalledWith(
        '__planar_v2__:vp-1:stack'
      );
    });
  });

  describe('setVolumes', () => {
    it('throws when a volume is not in the cache', async () => {
      cache.getVolume.mockReturnValue(undefined);
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);

      await expect(
        controller.setVolumes([{ volumeId: 'vol-1' }])
      ).rejects.toThrow(/imageVolume with id: vol-1/);
    });

    it('mounts the first volume as the source binding when replacing', async () => {
      cache.getVolume.mockReturnValue({ imageIds: ['v-0', 'v-1', 'v-2'] });
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);

      await controller.setVolumes([{ volumeId: 'vol-1' }]);

      expect(host.prepareVolumeCompatibilityCamera).toHaveBeenCalled();
      expect(host.setDisplaySets).toHaveBeenCalledTimes(1);
      const callArgs = host.setDisplaySets.mock.calls[0];
      expect(callArgs[0].options.role).toBe('source');
    });

    it('mounts additional volumes as overlay bindings on addVolumes', async () => {
      cache.getVolume.mockReturnValue({ imageIds: ['v-0', 'v-1'] });
      const { host } = createHost({
        getActiveDataId: jest.fn(() => '__existing__'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      await controller.addVolumes([{ volumeId: 'vol-extra' }]);
      const callArgs = host.setDisplaySets.mock.calls[0];
      expect(callArgs[0].options.role).toBe('overlay');
    });

    it('renders when immediate=true', async () => {
      cache.getVolume.mockReturnValue({ imageIds: ['v-0'] });
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);

      await controller.setVolumes([{ volumeId: 'vol-1' }], true);
      expect(host.render).toHaveBeenCalled();
    });

    it('keeps the registration of a volume that the viewport already holds', async () => {
      // The viewport removes every binding that it holds before the viewport
      // mounts the new bindings, so setDisplaySets calls removeData for the
      // volume that this call mounts again. The registration has to survive
      // that removal, because the mount reads the registration back.
      cache.getVolume.mockReturnValue({ imageIds: ['v-0', 'v-1'] });
      const dataId = '__planar_v2__:vp-1:volume:vol-1';
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);

      await controller.setVolumes([{ volumeId: 'vol-1' }]);

      host.setDisplaySets.mockImplementationOnce(async () => {
        controller.removeData(dataId);
      });
      metadataProvider.remove.mockClear();

      await controller.setVolumes([{ volumeId: 'vol-1' }]);

      expect(metadataProvider.remove).not.toHaveBeenCalledWith(dataId);
      expect(metadataProvider.add).toHaveBeenLastCalledWith(
        dataId,
        expect.objectContaining({ volumeId: 'vol-1' })
      );
    });

    it('removes the data of a volume when the mount of that volume fails', async () => {
      cache.getVolume.mockReturnValue({ imageIds: ['v-0'] });
      const dataId = '__planar_v2__:vp-1:volume:vol-1';
      const { host } = createHost();
      host.setDisplaySets.mockImplementationOnce(async () => {
        throw new Error('mount failed');
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      await expect(
        controller.setVolumes([{ volumeId: 'vol-1' }])
      ).rejects.toThrow(/mount failed/);

      expect(metadataProvider.remove).toHaveBeenCalledWith(dataId);
    });
  });

  describe('property management', () => {
    it('stores and merges properties onto the host data presentation state', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setProperties({ voiRange: { lower: 0, upper: 100 } });
      expect(host.setDataPresentationState).toHaveBeenCalledWith(
        'data-1',
        expect.any(Object)
      );
    });

    it('applies camera orientation when set via properties', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const orientation = { viewPlaneNormal: [0, 0, 1], viewUp: [0, 1, 0] };

      controller.setProperties({ orientation });
      expect(host.setCameraOrientation).toHaveBeenCalledWith(
        expect.objectContaining({
          viewPlaneNormal: [0, 0, 1],
          viewUp: [0, 1, 0],
        })
      );
    });

    it('does not pin a resolved image VOI LUT function into the presentation', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setProperties({
        VOILUTFunction: 'SIGMOID',
        voiLUTFunctionSetByUser: false,
      });

      expect(host.setDataPresentationState).toHaveBeenCalledWith('data-1', {});

      controller.setProperties({
        VOILUTFunction: 'SIGMOID',
      });
      expect(host.setDataPresentationState).toHaveBeenLastCalledWith('data-1', {
        voiLUTFunction: 'SIGMOID',
      });
    });

    // Same rule as StackViewport, which the migration notes tell apps to read.
    it('reports voiLUTFunctionSetByUser only for a function different from the file', () => {
      const state = { VOILUTFunction: 'LINEAR', voiLUTSequenceApplied: false };
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
        getVOILUTState: jest.fn(() => state),
        getDefaultVOILUTFunction: jest.fn(() => 'LINEAR'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setProperties({ VOILUTFunction: 'LINEAR' });
      expect(controller.getProperties().voiLUTFunctionSetByUser).toBe(false);

      state.VOILUTFunction = 'SIGMOID';
      controller.setProperties({ VOILUTFunction: 'SIGMOID' });
      expect(controller.getProperties().voiLUTFunctionSetByUser).toBe(true);
    });

    it('does nothing when no target data id can be resolved', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => undefined),
        getFirstBoundDataId: jest.fn(() => undefined),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setProperties({ voiRange: { lower: 0, upper: 1 } });
      expect(host.setDataPresentationState).not.toHaveBeenCalled();
    });

    it('emits COLORMAP_MODIFIED when colormap is set and not suppressed', () => {
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const listener = jest.fn();
      element.addEventListener(Events.COLORMAP_MODIFIED, listener);

      controller.setProperties({ colormap: { name: 'hot' } });
      expect(listener).toHaveBeenCalled();
    });

    it('does not emit COLORMAP_MODIFIED when suppressEvents is true', () => {
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const listener = jest.fn();
      element.addEventListener(Events.COLORMAP_MODIFIED, listener);

      // suppressEvents is the third positional arg; the second is volumeId.
      controller.setProperties({ colormap: { name: 'hot' } }, undefined, true);
      expect(listener).not.toHaveBeenCalled();
    });

    it('emits VOI_MODIFIED when voiRange is set and not suppressed', () => {
      // The event gives the VOI LUT state in effect, as the native event does.
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
        getVOILUTState: jest.fn(() => ({
          VOILUTFunction: 'LINEAR_EXACT',
          voiLUTSequenceApplied: true,
        })),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const listener = jest.fn();
      element.addEventListener(Events.VOI_MODIFIED, listener);

      controller.setProperties({
        voiRange: { lower: 10, upper: 20 },
        VOILUTFunction: 'LINEAR_EXACT',
      });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].detail).toMatchObject({
        viewportId: 'vp-1',
        range: { lower: 10, upper: 20 },
        VOILUTFunction: 'LINEAR_EXACT',
        voiLUTSequenceApplied: true,
        invertStateChanged: false,
      });
    });

    it('emits VOI_MODIFIED with the default range when only invert is set', () => {
      const range = { lower: 0, upper: 100 };
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
        getDefaultVOIRange: jest.fn(() => range),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const listener = jest.fn();
      element.addEventListener(Events.VOI_MODIFIED, listener);

      controller.setProperties({ invert: true });
      expect(listener.mock.calls[0][0].detail).toMatchObject({
        range,
        invert: true,
        invertStateChanged: true,
      });

      // The VOI synchronizer copies invert only when the state changed.
      controller.setProperties({ invert: true });
      expect(listener.mock.calls[1][0].detail.invertStateChanged).toBe(false);
    });

    it('does not emit VOI_MODIFIED when the VOI is untouched', () => {
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const listener = jest.fn();
      element.addEventListener(Events.VOI_MODIFIED, listener);

      controller.setProperties({ colormap: { name: 'hot' } });
      expect(listener).not.toHaveBeenCalled();
    });

    it('honours suppressEvents in either the stack or the volume position', () => {
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const listener = jest.fn();
      element.addEventListener(Events.VOI_MODIFIED, listener);

      const voiRange = { lower: 10, upper: 20 };
      controller.setProperties({ voiRange }, true);
      controller.setProperties({ voiRange }, undefined, true);
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('default properties', () => {
    it('stores global defaults when no imageId is provided', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setDefaultProperties({ voiRange: { lower: 0, upper: 100 } });
      // No side effect on host until resetToDefaultProperties is invoked.
      controller.resetToDefaultProperties();
      expect(host.setDataPresentationState).toHaveBeenCalledWith(
        'data-1',
        expect.objectContaining({ voiRange: { lower: 0, upper: 100 } })
      );
    });

    it('applies per-imageId default immediately when the current image matches', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
        getCurrentImageId: jest.fn(() => 'image-special'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setDefaultProperties(
        { voiRange: { lower: 10, upper: 20 } },
        'image-special'
      );
      expect(host.setDataPresentationState).toHaveBeenCalled();
    });

    it('clearDefaultProperties without an imageId resets to a blank state', () => {
      const { host } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setDefaultProperties({ voiRange: { lower: 0, upper: 100 } });
      host.setDataPresentationState.mockClear();
      controller.clearDefaultProperties();
      expect(host.setDataPresentationState).toHaveBeenCalledWith('data-1', {});
    });
  });

  describe('STACK_NEW_IMAGE listener', () => {
    it('applies per-image default properties when the event fires', () => {
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
        getCurrentImageId: jest.fn(() => 'other-image'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.setDefaultProperties(
        { voiRange: { lower: 5, upper: 15 } },
        'event-image'
      );
      host.setDataPresentationState.mockClear();

      element.dispatchEvent(
        new CustomEvent(Events.STACK_NEW_IMAGE, {
          detail: { imageId: 'event-image' },
        })
      );

      expect(host.setDataPresentationState).toHaveBeenCalled();
    });

    it('is removed from the element on destroy', () => {
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'data-1'),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      controller.setDefaultProperties(
        { voiRange: { lower: 1, upper: 2 } },
        'image-x'
      );

      controller.destroy();
      host.setDataPresentationState.mockClear();

      element.dispatchEvent(
        new CustomEvent(Events.STACK_NEW_IMAGE, {
          detail: { imageId: 'image-x' },
        })
      );

      expect(host.setDataPresentationState).not.toHaveBeenCalled();
    });
  });

  describe('blend mode', () => {
    it('returns undefined when no volume binding exists', () => {
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);
      expect(controller.getBlendMode()).toBeUndefined();
    });

    it('sets blend mode on each tracked volume binding', async () => {
      cache.getVolume.mockReturnValue({ imageIds: ['v-0'] });
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);

      await controller.setVolumes([
        { volumeId: 'vol-1' },
        { volumeId: 'vol-2' },
      ]);
      host.setDisplaySetPresentation.mockClear();

      controller.setBlendMode(2, [], true);
      expect(host.setDisplaySetPresentation).toHaveBeenCalledTimes(2);
      expect(host.render).toHaveBeenCalled();
    });
  });

  describe('housekeeping', () => {
    it('getNumberOfSlices reports the larger of host.getImageCount and getMaxImageIdIndex+1', () => {
      const { host } = createHost({
        getImageCount: jest.fn(() => 3),
        getMaxImageIdIndex: jest.fn(() => 9),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      expect(controller.getNumberOfSlices()).toBe(10);
    });

    it('removeData unregisters from the metadata provider only for managed ids', () => {
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);

      controller.removeData('not-managed');
      expect(metadataProvider.remove).not.toHaveBeenCalled();
    });

    it('destroy clears all internal maps and detaches listeners', async () => {
      cache.getVolume.mockReturnValue({ imageIds: ['v-0'] });
      const { host } = createHost();
      const controller = new PlanarLegacyCompatibilityController(host);
      await controller.setVolumes([{ volumeId: 'vol-1' }]);

      controller.destroy();
      expect(metadataProvider.remove).toHaveBeenCalled();
    });
  });

  describe('setProperties', () => {
    it('sends VOI_MODIFIED when a colormap replaces the VOI LUT Sequence', () => {
      let sequenceApplied = true;
      const { host, element } = createHost({
        getActiveDataId: jest.fn(() => 'ds'),
        getDefaultVOIRange: jest.fn(() => ({ lower: 0, upper: 2 })),
        setDataPresentationState: jest.fn(
          (_id, presentation) =>
            (sequenceApplied = !presentation.colormap?.name)
        ),
        getVOILUTState: jest.fn(() => ({
          VOILUTFunction: 'LINEAR',
          voiLUTSequenceApplied: sequenceApplied,
        })),
      });
      const controller = new PlanarLegacyCompatibilityController(host);
      const details = [];
      element.addEventListener(Events.VOI_MODIFIED, (evt) =>
        details.push(evt.detail)
      );

      controller.setProperties({ colormap: { name: 'hsv' } });
      // The sequence is already off: no second VOI event.
      controller.setProperties({ colormap: { name: 'jet' } });

      expect(details).toEqual([
        expect.objectContaining({
          range: { lower: 0, upper: 2 },
          voiLUTSequenceApplied: false,
        }),
      ]);
    });
  });
});
