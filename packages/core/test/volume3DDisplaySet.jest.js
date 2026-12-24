import { afterEach, describe, expect, it } from '@jest/globals';
import * as cornerstone3D from '../src/index';
import {
  getVolume3DLoadOptions,
  isRemovedVolume,
  overlayDescriptor,
} from '../src/RenderingEngine/Viewports/Volume3D/volume3DDisplaySet';
import { cleanUp, createLocalVolume } from './utils/cpuPlanarViewport';

const { cache, displaySetRegistry } = cornerstone3D;

/**
 * What a registered display set is to a 3D viewport, a volume or a geometry,
 * and what its data provider is asked for.
 */

afterEach(cleanUp);

describe('The load of a display set for a 3D viewport', () => {
  it('is a volume for images, also for a cached volume that is registered without them, and else a geometry', () => {
    const { imageIds } = createLocalVolume('ct', { dimensions: [4, 4, 4] });

    displaySetRegistry.add('volume-only', { volumeId: 'ct' });
    displaySetRegistry.add('volume-not-cached', { volumeId: 'gone' });
    displaySetRegistry.add('surface', { geometryId: 'liver' });
    displaySetRegistry.add('no-images', { imageIds: [] });
    displaySetRegistry.add('odd-shape', { imageIds, volumeId: 7 });

    const modeOf = (id) => getVolume3DLoadOptions(id, {}).renderMode;

    expect(modeOf('ct')).toBe('vtkVolume3d');
    expect(modeOf('volume-only')).toBe('vtkVolume3d');
    expect(modeOf('volume-not-cached')).toBe('vtkGeometry3d');
    expect(modeOf('surface')).toBe('vtkGeometry3d');
    expect(modeOf('no-images')).toBe('vtkGeometry3d');
    expect(modeOf('odd-shape')).toBe('vtkGeometry3d');
    expect(modeOf('not-registered')).toBe('vtkGeometry3d');
  });

  it('has the options of the mount, and a descriptor in place of the registered one', () => {
    createLocalVolume('ct', { dimensions: [4, 4, 4] });

    const descriptor = { geometryId: 'liver' };

    expect(
      getVolume3DLoadOptions('ct', { role: 'overlay', volumeId: 'mr' })
    ).toEqual({ renderMode: 'vtkVolume3d', role: 'overlay', volumeId: 'mr' });
    expect(getVolume3DLoadOptions('ct', { descriptor })).toEqual({
      renderMode: 'vtkGeometry3d',
      descriptor,
    });
  });

  it('is no longer good once the cache removed its volume', () => {
    const imageVolume = createLocalVolume('ct', { dimensions: [4, 4, 4] });
    const load = { data: { imageVolume }, renderMode: 'vtkVolume3d' };

    expect(isRemovedVolume(load)).toBe(false);
    expect(
      isRemovedVolume({ data: { geometry: {} }, renderMode: 'vtkGeometry3d' })
    ).toBe(false);
    cache.removeVolumeLoadObject('ct');
    expect(isRemovedVolume(load)).toBe(true);
  });
});

describe('The descriptor of a segmentation over a 3D viewport', () => {
  const segmentationOverlay = {
    kind: 'segmentation',
    representationUID: 'seg',
  };

  it('is a labelmap of the named volume, else a surface with the id of the display set', () => {
    const { imageIds } = createLocalVolume('ct', { dimensions: [4, 4, 4] });

    expect(overlayDescriptor('any', { role: 'overlay' })).toBeUndefined();
    expect(
      overlayDescriptor('any', { role: 'overlay', segmentationOverlay })
    ).toEqual({ geometryId: 'any', reference: segmentationOverlay });
    expect(
      overlayDescriptor('any', {
        role: 'overlay',
        volumeId: 'ct',
        segmentationOverlay,
      })
    ).toEqual({ volumeId: 'ct', imageIds, reference: segmentationOverlay });
  });

  it('is refused for a source, and for a labelmap that has left the cache', () => {
    expect(() => overlayDescriptor('any', { segmentationOverlay })).toThrow(
      'cannot replace the source'
    );
    expect(() =>
      overlayDescriptor('any', {
        role: 'overlay',
        volumeId: 'gone',
        segmentationOverlay,
      })
    ).toThrow('no longer cached');
  });
});
