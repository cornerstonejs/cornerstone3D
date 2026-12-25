import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import BaseVolumeViewport from '../src/RenderingEngine/BaseVolumeViewport';
import VolumeViewport from '../src/RenderingEngine/VolumeViewport';
import { createVolumeVOITransferFunction } from '../src/RenderingEngine/helpers/setDefaultVolumeVOI';
import createSigmoidRGBTransferFunction from '../src/utilities/createSigmoidRGBTransferFunction';
import cache from '../src/cache/cache';
import { registerImageLoader } from '../src/loaders/imageLoader';
import { Events } from '../src/enums';

const volumeId = 'volume-1';
const voiLUT = { firstValueMapped: 0, numBitsPerEntry: 8, lut: [0, 64, 255] };

function linearRamp(lower, upper) {
  const transferFunction = vtkColorTransferFunction.newInstance();
  transferFunction.addRGBPoint(lower, 0, 0, 0);
  transferFunction.addRGBPoint(upper, 1, 1, 1);
  return transferFunction;
}

/** The actor of a load: the curve of the sequence, or a linear ramp. */
function mockLoadedActor({ volumeId, curve, callback }) {
  const volumeActor = vtkVolume.newInstance();
  const transferFunction = curve
    ? createVolumeVOITransferFunction({
        voiRange: { lower: 0, upper: 2 },
        voiLUT,
      })
    : linearRamp(-1000, 1000);

  volumeActor.getProperty().setRGBTransferFunction(0, transferFunction);
  callback?.({ volumeActor, volumeId });

  return volumeActor;
}

jest.mock('../src/RenderingEngine/helpers/createVolumeActor', () => ({
  __esModule: true,
  default: jest.fn(async (props) => mockLoadedActor(props)),
}));

/** A cached volume with a window in its own metadata, or none. */
function cachedVolume(id, voiLut) {
  return {
    volumeId: id,
    imageIds: [],
    loadStatus: { loaded: true },
    metadata: { FrameOfReferenceUID: '1.2.3', voiLut },
  };
}

/**
 * A real viewport. Only the WebGL parts of the constructor are stubbed, and the
 * actor list is a plain array.
 */
function legacyViewport(
  shape,
  volumeIds = [volumeId],
  Base = BaseVolumeViewport
) {
  const P = BaseVolumeViewport.prototype;
  jest.spyOn(P, '_configureRenderingPipeline').mockImplementation(() => {});
  jest.spyOn(P, 'getRenderer').mockReturnValue({ setActiveCamera() {} });
  jest
    .spyOn(P, 'initializeVolumeNewImageEventDispatcher')
    .mockImplementation(() => {});
  jest
    .spyOn(P, 'initializeVolumeModifiedRenderDispatcher')
    .mockImplementation(() => {});

  const Viewport = class extends Base {};
  const viewport = new Viewport({
    id: 'viewport-1',
    renderingEngineId: 'engine-1',
    type: 'orthographic',
    element: document.createElement('div'),
    defaultOptions: {},
  });
  const actors = volumeIds.map((id) => ({
    uid: `actor-${id}`,
    referencedId: id,
    actor: vtkVolume.newInstance(),
  }));

  volumeIds.forEach((id) =>
    viewport.volumeVOIShapes.set(id, { shape, loaded: true })
  );

  return Object.assign(viewport, {
    getActors: () => actors,
    setActors: (entries) => actors.splice(0, actors.length, ...entries),
    addActors: (entries) => actors.push(...entries),
    render: () => undefined,
    getRenderingEngine: () => ({}),
    _isValidVolumeInputArray: async () => undefined,
  });
}

beforeEach(() => {
  jest.spyOn(cache, 'getVolume').mockImplementation((id) => cachedVolume(id));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('BaseVolumeViewport.getVOILUTState', () => {
  it('returns the state of VOI_MODIFIED for the default volume', () => {
    const viewport = legacyViewport({ voiLUT, voiLUTFunction: 'LINEAR_EXACT' });
    let detail;
    viewport.element.addEventListener(
      Events.VOI_MODIFIED,
      (evt) => (detail = evt.detail)
    );

    viewport.setVOI({ lower: 0, upper: 2 });

    expect(viewport.getVOILUTState()).toEqual({
      VOILUTFunction: 'LINEAR_EXACT',
      voiLUTSequenceApplied: true,
    });
    expect(viewport.getVOILUTState(volumeId)).toEqual({
      VOILUTFunction: detail.VOILUTFunction,
      voiLUTSequenceApplied: detail.voiLUTSequenceApplied,
    });
  });

  it('returns the state at mount, before any setVOI or VOI_MODIFIED', () => {
    const viewport = legacyViewport({ voiLUT });
    const [entry] = viewport.getActors();
    entry.actor = mockLoadedActor({ volumeId, curve: true });

    viewport._recordVolumeVOICurves(viewport.getActors());

    expect(viewport.getVOILUTState()).toEqual({
      VOILUTFunction: 'LINEAR',
      voiLUTSequenceApplied: true,
    });
  });

  it('reports each volume by the curve on its own actor', () => {
    const viewport = legacyViewport({ voiLUT }, ['A', 'B']);

    viewport.setVOI({ lower: 0, upper: 2 }, 'A');
    viewport.setVOI({ lower: 0, upper: 2 }, 'B');
    // What setProperties({ useVOILUTSequence: false }, 'B') does: a
    // viewport-wide flag, and a new transfer function for B only.
    viewport.useVOILUTSequence = false;
    viewport.setVOI({ lower: 0, upper: 2 }, 'B');

    expect(viewport.getVOILUTState('A').voiLUTSequenceApplied).toBe(true);
    expect(viewport.getVOILUTState('B').voiLUTSequenceApplied).toBe(false);
  });

  it('returns undefined for a volume that the viewport does not hold', () => {
    const viewport = legacyViewport({ voiLUT });

    expect(viewport.getVOILUTState('other')).toBeUndefined();
  });

  it('reports a sequence that a load callback replaced as not applied', async () => {
    const viewport = legacyViewport({ voiLUT }, ['A']);
    viewport.volumeVOIShapes.set('B', { shape: { voiLUT }, loaded: true });
    viewport.volumeVOIShapes.set('C', { shape: { voiLUT }, loaded: true });
    const applied = [];
    viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
      applied.push(evt.detail.voiLUTSequenceApplied)
    );
    const colormap = ({ volumeActor }) =>
      volumeActor
        .getProperty()
        .setRGBTransferFunction(0, vtkColorTransferFunction.newInstance());

    await viewport.addVolumes([
      { volumeId: 'B', curve: true, visibility: true },
      { volumeId: 'C', curve: true, visibility: true, callback: colormap },
    ]);

    expect(applied).toEqual([true, false]);
  });

  it('shows the function of the file after setVolumes replaces a volume', async () => {
    cache.getVolume.mockImplementation((id) =>
      cachedVolume(id, [
        { windowWidth: 2, windowCenter: 1, voiLUTFunction: 'LINEAR_EXACT' },
      ])
    );
    const viewport = legacyViewport({ voiLUT, voiLUTFunction: 'SIGMOID' });
    viewport.setVOILUTFunction('SAMPLED_SIGMOID');
    const seen = [];
    viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
      seen.push([
        evt.detail.VOILUTFunction,
        viewport.getVOILUTState(evt.detail.volumeId).VOILUTFunction,
      ])
    );

    await viewport.setVolumes([{ volumeId: 'B' }]);

    expect(seen).toEqual([['LINEAR_EXACT', 'LINEAR_EXACT']]);
  });
});

describe('BaseVolumeViewport.getProperties', () => {
  it('reads the window from the curve that the actor holds', () => {
    const viewport = legacyViewport({ voiLUT, voiLUTFunction: 'SIGMOID' });
    const [entry] = viewport.getActors();
    entry.actor = mockLoadedActor({ volumeId, curve: true });
    viewport._recordVolumeVOICurves([entry]);
    // A sequence curve is not a sigmoid, even when the file says SIGMOID.
    viewport.useVOILUTSequence = false;

    expect(viewport.getProperties().voiRange).toEqual({ lower: 0, upper: 2 });

    // A sigmoid curve is decoded, even when the application asks for LINEAR.
    const sigmoid = createSigmoidRGBTransferFunction({ lower: 0, upper: 100 });
    entry.actor.getProperty().setRGBTransferFunction(0, sigmoid);
    viewport.volumeVOICurveApplied.set(volumeId, 'sigmoid');
    viewport.viewportProperties.VOILUTFunction = 'LINEAR';

    const { lower, upper } = viewport.getProperties().voiRange;
    expect(lower).toBeCloseTo(0);
    expect(upper).toBeCloseTo(100);
  });
});

describe('VolumeViewport.resetProperties', () => {
  it('drops the choice of the application next to a segmentation', async () => {
    cache.getVolume.mockImplementation((id) =>
      cachedVolume(id, [{ windowWidth: 400, windowCenter: 40 }])
    );
    const viewport = legacyViewport({}, [volumeId], VolumeViewport);
    viewport.resetCamera = () => true;
    const actors = viewport.getActors();
    actors[0].actor = mockLoadedActor({ volumeId });
    actors.push({
      uid: 'seg',
      referencedId: 'labelmap',
      representationUID: 'seg-labelmap',
      actor: vtkVolume.newInstance(),
    });
    viewport.setVOILUTFunction('SAMPLED_SIGMOID', volumeId);
    const events = [];
    viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
      events.push(evt.detail)
    );

    viewport.resetProperties();

    expect(viewport.getVOILUTState()).toEqual({
      VOILUTFunction: 'LINEAR',
      voiLUTSequenceApplied: false,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      VOILUTFunction: 'LINEAR',
      voiLUTSequenceApplied: false,
      range: { lower: -160, upper: 239 },
    });

    // Without VOI metadata the range waits for the middle slice. A volume that
    // leaves the viewport during the wait gets no event.
    jest.spyOn(cache, 'getImage').mockReturnValue({
      voxelManager: { getMinMax: () => ({ min: 0, max: 10 }) },
    });
    cache.getVolume.mockImplementation((id) => ({
      ...cachedVolume(id),
      imageIds: ['fake:1'],
      referencedImageIds: ['fake:1'],
    }));
    viewport.resetProperties();
    actors[0] = { ...actors[0], actor: vtkVolume.newInstance() };
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toHaveLength(1);
  });

  it('finishes a reset without VOI metadata when the middle slice loads', async () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    jest.spyOn(cache, 'getImage').mockReturnValue({
      voxelManager: { getMinMax: () => ({ min: 0, max: 10 }) },
    });
    cache.getVolume.mockImplementation((id) => ({
      ...cachedVolume(id),
      imageIds: ['fake:1'],
      referencedImageIds: ['fake:1'],
    }));
    const viewport = legacyViewport({}, [volumeId], VolumeViewport);
    viewport.resetCamera = () => true;
    viewport.getActors()[0].actor = mockLoadedActor({ volumeId });
    const ranges = [];
    viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
      ranges.push(evt.detail.range)
    );

    viewport.resetProperties();
    // A property that does not change the VOI does not stop the reset.
    viewport.setProperties({ sharpening: 0 });
    await flush();

    expect(ranges).toEqual([{ lower: 0, upper: 10 }]);

    // A VOI change during the wait wins over the late default range.
    viewport.resetProperties();
    viewport.setProperties({ voiRange: { lower: 5, upper: 6 } });
    await flush();

    expect(ranges).toEqual([
      { lower: 0, upper: 10 },
      { lower: 5, upper: 6 },
    ]);
    expect(viewport.getProperties().voiRange).toEqual({ lower: 5, upper: 6 });
  });

  it('puts the sequence back after useVOILUTSequence: false', () => {
    // The sequence of the file, as the image loader caches it.
    jest.spyOn(cache, 'getImage').mockReturnValue({ voiLUT });
    cache.getVolume.mockImplementation((id) => ({
      ...cachedVolume(id),
      imageIds: ['fake:1'],
    }));
    const viewport = legacyViewport({ voiLUT }, [volumeId], VolumeViewport);
    viewport.resetCamera = () => true;
    const [entry] = viewport.getActors();
    entry.actor = mockLoadedActor({ volumeId, curve: true });
    viewport._recordVolumeVOICurves([entry]);
    viewport.setProperties({ useVOILUTSequence: false });
    expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);
    const events = [];
    viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
      events.push(evt.detail.voiLUTSequenceApplied)
    );

    viewport.resetProperties();

    expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(true);
    expect(events).toEqual([true]);
  });

  it('does not put the nodes of an earlier series on the reset curve', async () => {
    // The sequence of the second series, as the image loader caches it.
    jest.spyOn(cache, 'getImage').mockReturnValue({ voiLUT });
    cache.getVolume.mockImplementation((id) => ({
      ...cachedVolume(id),
      imageIds: id === 'MR' ? ['fake:1'] : [],
    }));
    const viewport = legacyViewport({}, []);

    await viewport.setVolumes([{ volumeId: 'CT' }], false, true);
    await viewport.setVolumes([{ volumeId: 'MR', curve: true }], false, true);
    const [entry] = viewport.getActors();
    viewport._resetVolumeVOI(entry, 'MR', cache.getVolume('MR'));

    const transferFunction = entry.actor
      .getProperty()
      .getRGBTransferFunction(0);
    expect(viewport.getVOILUTState('MR').voiLUTSequenceApplied).toBe(true);
    expect(transferFunction.getRange()).toEqual([0, 2]);
  });

  it.each([
    ['a ramp, inverted by default', false, true],
    ['a ramp, not inverted by default', false, false],
    ['a curve, inverted by default', true, true],
    ['a curve, not inverted by default', true, false],
  ])(
    'puts the default inversion back on %s',
    async (_name, curve, inverted) => {
      jest.spyOn(cache, 'getImage').mockReturnValue({ voiLUT });
      cache.getVolume.mockImplementation((id) => ({
        ...cachedVolume(id, !curve && [{ windowWidth: 400, windowCenter: 40 }]),
        imageIds: curve ? ['fake:1'] : [],
      }));
      const viewport = legacyViewport({}, []);
      await viewport.setVolumes([{ volumeId, curve }], false, true);
      const [entry] = viewport.getActors();
      const redOfLowestValue = () => {
        const node = [];
        entry.actor
          .getProperty()
          .getRGBTransferFunction(0)
          .getNodeValue(0, node);
        return node[1];
      };

      // The first properties become the defaults.
      viewport.setProperties({ invert: inverted });
      const invertStateChanged = [];
      viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
        invertStateChanged.push(!!evt.detail.invertStateChanged)
      );

      // A reset with nothing changed, and a reset after the user inverts.
      for (const current of [inverted, !inverted]) {
        viewport.setProperties({ invert: current });
        invertStateChanged.length = 0;
        viewport._resetVolumeVOI(entry, volumeId, cache.getVolume(volumeId));

        // voiSyncCallback copies the inversion only when the event says so.
        expect(invertStateChanged).toEqual([current !== inverted]);
        expect(redOfLowestValue()).toBe(inverted ? 1 : 0);
        expect(viewport.getProperties().invert).toBe(inverted);
      }
    }
  );

  it.each([true, false])(
    'keeps the default inversion (%s) on a curve that loads late',
    async (inverted) => {
      // The sequence of the file is known only when the middle slice loads.
      let image;
      jest.spyOn(cache, 'getImage').mockImplementation(() => image);
      registerImageLoader('late', () => {
        const voxelManager = { getMinMax: () => ({ min: 0, max: 2 }) };
        image = { voiLUT, voxelManager };
        return { promise: Promise.resolve(image) };
      });
      cache.getVolume.mockImplementation((id) => ({
        ...cachedVolume(id),
        imageIds: ['late:1'],
        loadStatus: { loaded: !!image },
      }));
      const viewport = legacyViewport({}, []);
      await viewport.setVolumes([{ volumeId }], false, true);
      const [entry] = viewport.getActors();
      viewport.setProperties({ invert: inverted });
      viewport.setProperties({ invert: !inverted });
      const invertStateChanged = [];
      viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) =>
        invertStateChanged.push(!!evt.detail.invertStateChanged)
      );

      viewport._resetVolumeVOI(entry, volumeId, cache.getVolume(volumeId));
      // The change of the inversion does not wait for the slice.
      expect(invertStateChanged).toEqual([true]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const node = [];
      entry.actor.getProperty().getRGBTransferFunction(0).getNodeValue(0, node);
      expect(viewport.volumeVOICurveApplied.get(volumeId)).toBe('sequence');
      expect(node[1]).toBe(inverted ? 1 : 0);
      expect(invertStateChanged).toEqual([true, false]);
    }
  );
});
