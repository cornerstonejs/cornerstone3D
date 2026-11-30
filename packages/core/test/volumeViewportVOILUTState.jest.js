import { describe, it, expect } from '@jest/globals';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import BaseVolumeViewport from '../src/RenderingEngine/BaseVolumeViewport';
import { Events } from '../src/enums';

const volumeId = 'volume-1';
const voiLUT = { firstValueMapped: 0, numBitsPerEntry: 8, lut: [0, 64, 255] };

/** The prototype without the constructor, which needs WebGL. */
function legacyViewport(shape) {
  const element = document.createElement('div');
  const actor = vtkVolume.newInstance();

  return Object.assign(Object.create(BaseVolumeViewport.prototype), {
    id: 'viewport-1',
    element,
    viewportProperties: {},
    volumeVOIShapes: new Map([[volumeId, { shape, loaded: true }]]),
    volumeVOICurveApplied: new Map(),
    getActors: () => [{ uid: 'actor-1', referencedId: volumeId, actor }],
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
});
