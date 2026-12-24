import { describe, expect, it } from '@jest/globals';
import {
  findDynamicVolume,
  findVolumeBinding,
  getActorEntries,
  getBindingFrameOfReferenceUID,
  getMountOptions,
  getShownVolumeIds,
  getVolumePayload,
} from '../src/RenderingEngine/Viewports/Volume3D/volume3DBindings';

/** What a 3D viewport answers about its display sets, from the bindings alone. */

const segmentation = { kind: 'segmentation', representationUID: 'seg' };

function volumeBinding(
  volumeId,
  { role = 'overlay', dynamic = false, reference } = {}
) {
  const imageVolume = { volumeId, isDynamicVolume: () => dynamic };

  return {
    role,
    data: {
      id: `set of ${volumeId}`,
      type: 'image',
      renderMode: 'vtkVolume3d',
      volumeId,
      imageVolume,
      reference,
    },
    rendering: {
      renderMode: 'vtkVolume3d',
      actor: `actor of ${volumeId}`,
      actorEntryUID: `uid of ${volumeId}`,
      imageVolume,
    },
    getFrameOfReferenceUID: () => `frame of ${volumeId}`,
  };
}

function surfaceBinding({ role = 'overlay', reference } = {}) {
  return {
    role,
    data: { type: 'geometry', renderMode: 'vtkGeometry3d', reference },
    rendering: {
      renderMode: 'vtkGeometry3d',
      actors: [{ uid: 'first' }, { uid: 'second' }],
    },
    getFrameOfReferenceUID: () => 'frame of the surface',
  };
}

describe('The volumes of a 3D viewport', () => {
  const bindings = new Map([
    ['pt', volumeBinding('pt', { dynamic: true })],
    ['mask', volumeBinding('labelmap', { reference: segmentation })],
    ['liver', surfaceBinding()],
    ['ct', volumeBinding('ct', { role: 'source' })],
    ['pt again', volumeBinding('pt', { dynamic: true })],
    ['perfusion', volumeBinding('perfusion', { dynamic: true })],
  ]);

  it('are named once each, the source first, and a labelmap only when it is asked for', () => {
    expect(getShownVolumeIds(bindings)).toEqual(['ct', 'pt', 'perfusion']);
    expect(getShownVolumeIds(bindings, true)).toEqual([
      'ct',
      'pt',
      'labelmap',
      'perfusion',
    ]);
    expect(getShownVolumeIds(new Map())).toEqual([]);
  });

  it('are found by their id, the first in mount order', () => {
    expect(findVolumeBinding(bindings, 'pt')).toBe(bindings.get('pt'));
    expect(findVolumeBinding(bindings, 'labelmap')).toBe(bindings.get('mask'));
    expect(findVolumeBinding(bindings, 'liver')).toBeUndefined();
  });

  it('give the time points from the source, else from the first overlay that has them', () => {
    expect(findDynamicVolume(bindings).volumeId).toBe('pt');
    expect(findDynamicVolume(bindings, 'perfusion').volumeId).toBe('perfusion');
    expect(findDynamicVolume(bindings, 'ct')).toBeUndefined();
    expect(
      findDynamicVolume(
        new Map([
          ...bindings,
          ['4d', volumeBinding('4d', { role: 'source', dynamic: true })],
        ])
      ).volumeId
    ).toBe('4d');
    expect(
      findDynamicVolume(
        new Map([
          [
            'mask',
            volumeBinding('labelmap', {
              dynamic: true,
              reference: segmentation,
            }),
          ],
        ])
      )
    ).toBeUndefined();
  });
});

describe('One display set of a 3D viewport', () => {
  it('is mounted again with its role, its volume and its segmentation', () => {
    expect(getMountOptions(volumeBinding('ct', { role: 'source' }))).toEqual({
      role: 'source',
      volumeId: 'ct',
    });
    expect(getMountOptions(surfaceBinding())).toEqual({ role: 'overlay' });
    expect(
      getMountOptions(surfaceBinding({ reference: segmentation }))
    ).toEqual({ role: 'overlay', segmentationOverlay: segmentation });
    // The segmentation that became the source is mounted as any source.
    expect(
      getMountOptions(
        surfaceBinding({ role: 'source', reference: segmentation })
      )
    ).toEqual({ role: 'source' });
  });

  it('gives the entry of its volume or those of its geometry', () => {
    expect(getActorEntries(volumeBinding('ct'))).toEqual([
      { actor: 'actor of ct', referencedId: 'ct', uid: 'uid of ct' },
    ]);
    expect(
      getActorEntries(volumeBinding('mask', { reference: segmentation }))
    ).toEqual([expect.objectContaining({ representationUID: 'seg' })]);
    expect(getActorEntries(surfaceBinding()).map(({ uid }) => uid)).toEqual([
      'first',
      'second',
    ]);
  });

  it('gives nothing for data of another kind, and says when it is drawn in an unknown way', () => {
    const other = { ...surfaceBinding(), data: { type: 'other' } };
    const drawnOtherwise = {
      ...volumeBinding('ct'),
      rendering: { renderMode: 'other' },
    };

    expect(getActorEntries(other)).toEqual([]);
    expect(getVolumePayload(other)).toBeUndefined();
    expect(getBindingFrameOfReferenceUID(other)).toBeUndefined();
    expect(getBindingFrameOfReferenceUID(undefined)).toBeUndefined();
    expect(getBindingFrameOfReferenceUID(surfaceBinding())).toBe(
      'frame of the surface'
    );
    expect(() => getActorEntries(drawnOtherwise)).toThrow(
      'not a supported 3D rendering'
    );
  });
});
