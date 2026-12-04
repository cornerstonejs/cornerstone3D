import { describe, it, expect } from '@jest/globals';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import BaseVolumeViewport from '../src/RenderingEngine/BaseVolumeViewport';
import { Events } from '../src/enums';

const volumeId = 'volume-1';
const voiLUT = { firstValueMapped: 0, numBitsPerEntry: 8, lut: [0, 64, 255] };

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
    volumeVOIShapes: new Map(
      volumeIds.map((id) => [id, { shape, loaded: true }])
    ),
    volumeVOICurveApplied: new Map(),
    getActors: () => actors,
    getProperties: () => ({ invert: false, voiRange: { lower: 0, upper: 2 } }),
    getColormap: () => undefined,
  });
}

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
});
