import { describe, expect, it } from '@jest/globals';
import {
  getReferencedDimensionGroup,
  getViewReferenceCamera,
  getVolume3DReferenceContexts,
  getVolume3DViewReference,
} from '../src/RenderingEngine/Viewports/Volume3D/volume3DViewReference';

/** The view references of a 3D view, from its camera and its bindings alone. */

const rounded = (values) =>
  Array.from(values, (value) => Math.round(value * 1000) / 1000 + 0);

/** From the front, 100 mm away. */
const camera = {
  focalPoint: [10, 20, 30],
  position: [10, -80, 30],
  viewPlaneNormal: [0, -1, 0],
  viewUp: [0, 0, 1],
  parallelScale: 50,
};

function dynamicBinding(volumeId, groups, role = 'overlay') {
  const imageVolume = {
    volumeId,
    numDimensionGroups: groups,
    dimensionGroupNumber: 1,
    imageIds: [`${volumeId}:1`],
    isDynamicVolume: () => groups > 1,
    getDimensionGroupImageIds: (group) => [`${volumeId}:${group}`],
  };

  return {
    role,
    data: {
      id: `set of ${volumeId}`,
      type: 'image',
      renderMode: 'vtkVolume3d',
      volumeId,
      imageVolume,
    },
    rendering: { renderMode: 'vtkVolume3d', imageVolume },
    getFrameOfReferenceUID: () => undefined,
  };
}

describe('The camera that a view reference asks for', () => {
  const cameraOf = (viewRef) => {
    const asked = getViewReferenceCamera(camera, viewRef);

    return (
      asked && {
        focalPoint: rounded(asked.focalPoint),
        position: rounded(asked.position),
        viewUp: rounded(asked.viewUp),
      }
    );
  };

  it('turns about the focal point to a direction, at the distance of now', () => {
    expect(cameraOf({ viewPlaneNormal: [2, 0, 0] })).toEqual({
      focalPoint: [10, 20, 30],
      position: [110, 20, 30],
      viewUp: [0, 0, 1],
    });
  });

  it('moves to the depth of a point and not to its side', () => {
    expect(cameraOf({ cameraFocalPoint: [99, 5, 99] })).toEqual({
      focalPoint: [10, 5, 30],
      position: [10, -95, 30],
      viewUp: [0, 0, 1],
    });
  });

  it('takes the direction, the view up and the point of a plane, and its own direction first', () => {
    const planeRestriction = {
      point: [0, 0, 7],
      inPlaneVector1: [0, 1, 0],
      inPlaneVector2: [1, 0, 0],
    };

    expect(cameraOf({ planeRestriction })).toEqual({
      focalPoint: [10, 20, 7],
      position: [10, 20, 107],
      viewUp: [0, 1, 0],
    });
    expect(
      cameraOf({ planeRestriction, viewPlaneNormal: [1, 0, 0] })
    ).toMatchObject({ position: [100, 20, 30] });
  });

  it('is none for a reference that names no place', () => {
    expect(cameraOf({})).toBeUndefined();
    expect(cameraOf({ displaySetId: 'ct' })).toBeUndefined();
  });
});

describe('The time point of a view reference', () => {
  // Over a CT without time points: a PET with three, and a perfusion with nine.
  const volumes = {
    pt: dynamicBinding('pt', 3).data.imageVolume,
    perfusion: dynamicBinding('perfusion', 9).data.imageVolume,
  };
  const groupOf = (viewRef) =>
    getReferencedDimensionGroup(
      viewRef,
      (volumeId = 'pt') => volumes[volumeId]
    );

  it('is one that the volume with the time points has, and the volume that is named', () => {
    expect(groupOf({ dimensionGroupNumber: 3 })).toBe(3);
    expect(groupOf({ dimensionGroupNumber: 3, volumeId: 'pt' })).toBe(3);
    expect(groupOf({ dimensionGroupNumber: 3, volumeId: 'perfusion' })).toBe(3);
  });

  it('is ignored when only the second volume has it, when the named volume has none, and without a volume', () => {
    expect(groupOf({ dimensionGroupNumber: 9 })).toBeUndefined();
    expect(
      groupOf({ dimensionGroupNumber: 9, volumeId: 'perfusion' })
    ).toBeUndefined();
    expect(
      groupOf({ dimensionGroupNumber: 2, volumeId: 'ct' })
    ).toBeUndefined();
    expect(groupOf({})).toBeUndefined();
    expect(
      getReferencedDimensionGroup({ dimensionGroupNumber: 1 }, () => undefined)
    ).toBeUndefined();
  });
});

describe('What a 3D view says of itself', () => {
  it('is its camera and its plane, and the volume with the time point on display', () => {
    const pinned = { ...camera, dimensionGroupNumber: 2 };

    expect(
      getVolume3DViewReference(dynamicBinding('pt', 3), pinned, 'frame')
    ).toEqual({
      FrameOfReferenceUID: 'frame',
      displaySetId: 'set of pt',
      volumeId: 'pt',
      dimensionGroupNumber: 2,
      numDimensionGroups: 3,
      cameraFocalPoint: camera.focalPoint,
      viewPlaneNormal: camera.viewPlaneNormal,
      viewUp: camera.viewUp,
      planeRestriction: {
        FrameOfReferenceUID: 'frame',
        point: camera.focalPoint,
        inPlaneVector1: camera.viewUp,
        inPlaneVector2: expect.anything(),
      },
    });
    expect(
      getVolume3DViewReference(undefined, camera, 'frame').volumeId
    ).toBeUndefined();
  });

  it('lists the images of the time point on display, in the frame of the viewport where the data has none', () => {
    const [context] = getVolume3DReferenceContexts(
      new Map([['pt', dynamicBinding('pt', 3)]]),
      { ...camera, dimensionGroupNumber: 2 },
      () => 'frame of the viewport'
    );

    expect(context).toMatchObject({
      displaySetId: 'pt',
      displaySetIds: ['set of pt'],
      frameOfReferenceUID: 'frame of the viewport',
      imageIds: ['pt:2'],
      volumeId: 'pt',
      volumeIds: ['pt'],
      dimensionGroupNumber: 2,
      numDimensionGroups: 3,
    });
    expect(context.getDimensionGroupImageIds(3)).toEqual(['pt:3']);
  });
});
