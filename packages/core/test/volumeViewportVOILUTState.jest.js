import { describe, it, expect, jest, afterEach } from '@jest/globals';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import BaseVolumeViewport from '../src/RenderingEngine/BaseVolumeViewport';
import { createVolumeVOITransferFunction } from '../src/RenderingEngine/helpers/setDefaultVolumeVOI';
import cache from '../src/cache/cache';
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

/** The prototype without the constructor, which needs WebGL. */
function legacyViewport(shape, volumeIds = [volumeId]) {
  const element = document.createElement('div');
  const actors = volumeIds.map((id) => ({
    uid: `actor-${id}`,
    referencedId: id,
    actor: vtkVolume.newInstance(),
  }));

  return Object.assign(Object.create(BaseVolumeViewport.prototype), {
    id: 'viewport-1',
    element,
    viewportProperties: {},
    volumeIds: new Set(volumeIds),
    volumeVOIShapes: new Map(
      volumeIds.map((id) => [id, { shape, loaded: true }])
    ),
    volumeVOICurveApplied: new Map(),
    initialVolumeTransferFunctionNodes: new Map(),
    getDefaultProperties: () => ({}),
    getActors: () => actors,
    setActors: (entries) => actors.splice(0, actors.length, ...entries),
    addActors: (entries) => actors.push(...entries),
    clearDisplaySets: () => undefined,
    _isValidVolumeInputArray: async () => undefined,
    getProperties: () => ({ invert: false, voiRange: { lower: 0, upper: 2 } }),
    getColormap: () => undefined,
  });
}

/** Each load VOI_MODIFIED, with the getter read inside the listener. */
function listenToLoad(viewport) {
  const seen = [];

  viewport.element.addEventListener(Events.VOI_MODIFIED, (evt) => {
    const { VOILUTFunction, voiLUTSequenceApplied } = evt.detail;

    seen.push({
      detail: { VOILUTFunction, voiLUTSequenceApplied },
      getter: viewport.getVOILUTState(evt.detail.volumeId),
    });
  });

  return seen;
}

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

  it('gives the getter values in the load VOI_MODIFIED of addVolumes', async () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue({ volumeId: 'B' });
    const viewport = legacyViewport({ voiLUT }, ['A']);
    viewport.volumeVOIShapes.set('B', { shape: { voiLUT }, loaded: true });
    viewport.volumeVOIShapes.set('C', { shape: { voiLUT }, loaded: true });
    const seen = listenToLoad(viewport);

    // A callback that replaces the transfer function also removes the curve.
    const colormap = ({ volumeActor }) =>
      volumeActor
        .getProperty()
        .setRGBTransferFunction(0, vtkColorTransferFunction.newInstance());

    await viewport.addVolumes([
      { volumeId: 'B', curve: true, visibility: true },
      { volumeId: 'C', curve: true, visibility: true, callback: colormap },
    ]);

    expect(seen.map(({ detail }) => detail.voiLUTSequenceApplied)).toEqual([
      true,
      false,
    ]);
    seen.forEach(({ detail, getter }) => expect(getter).toEqual(detail));
  });

  it('shows the function of the file after setVolumes replaces a volume', async () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      volumeId: 'B',
      imageIds: [],
      loadStatus: { loaded: true },
      metadata: {
        FrameOfReferenceUID: '1.2.3',
        voiLut: [
          { windowWidth: 2, windowCenter: 1, voiLUTFunction: 'LINEAR_EXACT' },
        ],
      },
    });
    const viewport = legacyViewport({ voiLUT, voiLUTFunction: 'SIGMOID' });
    viewport.setVOILUTFunction('SAMPLED_SIGMOID');
    const seen = listenToLoad(viewport);

    await viewport.setVolumes([{ volumeId: 'B' }]);

    expect(seen).toEqual([
      {
        detail: {
          VOILUTFunction: 'LINEAR_EXACT',
          voiLUTSequenceApplied: false,
        },
        getter: {
          VOILUTFunction: 'LINEAR_EXACT',
          voiLUTSequenceApplied: false,
        },
      },
    ]);
  });

  it('records the sequence that a reset puts back on the actor', async () => {
    const viewport = legacyViewport({ voiLUT });
    const [entry] = viewport.getActors();
    jest.spyOn(cache, 'getVolume').mockReturnValue({ volumeId });
    // The VOI LUT Sequence of the file, as the image loader caches it.
    jest.spyOn(cache, 'getImage').mockReturnValue({ voiLUT });

    viewport.setVOI({ lower: 0, upper: 2 });
    viewport.setProperties({ useVOILUTSequence: false });
    expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);

    await viewport._resetVolumeVOI(entry, volumeId, {
      volumeId,
      imageIds: ['fake:1'],
      metadata: {},
    });

    expect(viewport.getVOILUTState()).toEqual({
      VOILUTFunction: 'LINEAR',
      voiLUTSequenceApplied: true,
    });
  });

  it('does not put the nodes of an earlier series on the reset curve', async () => {
    // The sequence of the second series, as the image loader caches it.
    jest.spyOn(cache, 'getImage').mockReturnValue({ voiLUT });
    jest.spyOn(cache, 'getVolume').mockImplementation((id) => ({
      volumeId: id,
      imageIds: id === 'MR' ? ['fake:1'] : [],
      loadStatus: { loaded: true },
      metadata: { FrameOfReferenceUID: '1.2.3' },
    }));
    const viewport = legacyViewport({}, []);

    await viewport.setVolumes([{ volumeId: 'CT' }], false, true);
    await viewport.setVolumes([{ volumeId: 'MR', curve: true }], false, true);
    const [entry] = viewport.getActors();
    await viewport._resetVolumeVOI(entry, 'MR', cache.getVolume('MR'));

    const transferFunction = entry.actor
      .getProperty()
      .getRGBTransferFunction(0);
    expect(viewport.getVOILUTState('MR').voiLUTSequenceApplied).toBe(true);
    expect(transferFunction.getRange()).toEqual([0, 2]);
  });
});
