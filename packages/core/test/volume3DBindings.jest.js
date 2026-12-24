import { describe, expect, it } from '@jest/globals';
import {
  getActorEntries,
  getBindingFrameOfReferenceUID,
  getMountOptions,
  getShownVolumeIds,
  getVolumePayload,
  readShownVolumes,
  sourceFirst,
} from '../src/RenderingEngine/Viewports/Volume3D/volume3DBindings';

/** What a 3D viewport answers about its display sets, from the bindings alone. */

const segmentation = { kind: 'segmentation', representationUID: 'seg' };

function volumeBinding(volumeId, { role = 'overlay', reference } = {}) {
  const imageVolume = { volumeId };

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
    ['pt', volumeBinding('pt')],
    ['mask', volumeBinding('labelmap', { reference: segmentation })],
    ['liver', surfaceBinding()],
    ['ct', volumeBinding('ct', { role: 'source' })],
    ['pt again', volumeBinding('pt')],
  ]);
  const volumes = readShownVolumes(bindings, (id) => bindings.get(id));

  it('are those of the bindings in mount order, or with the source first', () => {
    const idsOf = (list) => list.map(({ displaySetId }) => displaySetId);

    expect(idsOf(volumes)).toEqual(['pt', 'mask', 'ct', 'pt again']);
    expect(idsOf(sourceFirst(volumes))).toEqual([
      'ct',
      'pt',
      'mask',
      'pt again',
    ]);
    expect(volumes[0].binding).toBe(bindings.get('pt'));
  });

  it('are those that the viewport answers with, when a class of the application overrides getBinding', () => {
    const swapped = readShownVolumes(bindings, (id) =>
      id === 'liver' ? bindings.get('ct') : undefined
    );

    expect(swapped).toEqual([
      { displaySetId: 'liver', binding: bindings.get('liver'), volumeId: 'ct' },
    ]);
  });

  it('are named once each, the source first, and a labelmap only when it is asked for', () => {
    expect(getShownVolumeIds(volumes)).toEqual(['ct', 'pt']);
    expect(getShownVolumeIds(volumes, true)).toEqual(['ct', 'pt', 'labelmap']);
    expect(getShownVolumeIds([])).toEqual([]);
  });
});

describe('One display set of a 3D viewport', () => {
  it('is mounted again with its role, its volume and its segmentation', () => {
    expect(
      getMountOptions(volumeBinding('ct', { role: 'source' }), 'ct')
    ).toEqual({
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
