import { viewportProjection } from '../src/RenderingEngine/Viewports';
import { ViewportType } from '../src/enums';

const FIT = {
  focalPoint: [0, 0, 0],
  parallelScale: 100,
  distance: 100,
  viewAngle: 30,
};

/** A parallel camera that looks down the z axis at half the fit size. */
function axialCamera(overrides = {}) {
  return {
    focalPoint: [0, 0, 0],
    parallelProjection: true,
    parallelScale: 50,
    position: [0, 0, 100],
    rotation: 0,
    viewAngle: 30,
    viewPlaneNormal: [0, 0, 1],
    viewUp: [0, 1, 0],
    ...overrides,
  };
}

/** A parallel camera that looks along the x axis, at the fit size. */
function sagittalCamera(overrides = {}) {
  return axialCamera({
    parallelScale: 100,
    position: [100, 0, 0],
    viewPlaneNormal: [1, 0, 0],
    viewUp: [0, 0, 1],
    ...overrides,
  });
}

/**
 * A 3D viewport as the projection service reads it: its view state is its
 * camera, with the dimension group of a dynamic volume when one is set.
 */
function createViewport(camera) {
  const element = document.createElement('div');
  const viewport = {
    camera,
    element,
    type: ViewportType.VOLUME_3D,
    getFrameOfReferenceUID: () => 'frame',
    getViewState: () => ({ ...viewport.camera }),
    getResolvedView: () => ({
      canvasSize: { width: 400, height: 300 },
      fit: FIT,
      getFitFor: () => FIT,
      canvasToWorld: ([x, y]) => [x, y, 0],
      worldToCanvas: ([x, y]) => [x, y],
      getFrameOfReferenceUID: () => 'frame',
      toICamera: () => ({ ...viewport.camera }),
    }),
  };

  return viewport;
}

describe('The framing of a 3D viewport', () => {
  it('gives only the keys that a selector names', () => {
    const viewport = createViewport(axialCamera());

    expect(
      viewportProjection.getFraming(viewport, { selector: { zoom: true } })
    ).toEqual({ zoom: 2 });
    expect(
      Object.keys(
        viewportProjection.getFraming(viewport, {
          selector: { zoom: true, pan: true, rotation: true },
        })
      ).sort()
    ).toEqual(['pan', 'rotation', 'zoom']);
    expect(
      Object.keys(
        viewportProjection.getFraming(viewport, {
          selector: { camera: true },
        })
      )
    ).toEqual(['camera']);
  });

  it('gives nothing for a selector of keys that a 3D viewport does not have', () => {
    const viewport = createViewport(axialCamera());

    expect(
      viewportProjection.getFraming(viewport, {
        selector: {
          flipHorizontal: true,
          flipVertical: true,
          displayArea: true,
        },
      })
    ).toEqual({});
  });

  it('gives every key without a selector, and a camera without the dimension group', () => {
    const viewport = createViewport(axialCamera({ dimensionGroupNumber: 10 }));
    const framing = viewportProjection.getFraming(viewport);

    expect(Object.keys(framing).sort()).toEqual([
      'camera',
      'pan',
      'position',
      'rotation',
      'scale',
      'worldPan',
      'zoom',
    ]);
    expect(framing.zoom).toBeCloseTo(2, 6);
    expect(framing.camera.viewPlaneNormal).toEqual([0, 0, 1]);
    expect('dimensionGroupNumber' in framing.camera).toBe(false);
    expect(
      viewportProjection.getFraming(viewport, { selector: { camera: true } })
        .camera
    ).not.toHaveProperty('dimensionGroupNumber');
  });

  it('copies the direction and the zoom of a whole framing and keeps the phase of the destination', () => {
    const left = createViewport(axialCamera({ dimensionGroupNumber: 10 }));
    const right = createViewport(sagittalCamera({ dimensionGroupNumber: 20 }));
    const next = viewportProjection.withFraming(
      right,
      viewportProjection.getFraming(left)
    );

    expect(next.dimensionGroupNumber).toBe(20);
    expect(next.viewPlaneNormal).toEqual([0, 0, 1]);
    expect(next.viewUp).toEqual([0, 1, 0]);
    expect(next.parallelScale).toBeCloseTo(50, 6);
  });

  it('does not apply the dimension group of a camera in a patch', () => {
    const right = createViewport(sagittalCamera({ dimensionGroupNumber: 20 }));
    const next = viewportProjection.withFraming(right, {
      camera: axialCamera({ dimensionGroupNumber: 10 }),
    });

    expect(next.dimensionGroupNumber).toBe(20);
    expect(next.viewPlaneNormal).toEqual([0, 0, 1]);
  });

  it('leaves a destination without a dimension group without one', () => {
    const left = createViewport(axialCamera({ dimensionGroupNumber: 10 }));
    const right = createViewport(sagittalCamera());
    const next = viewportProjection.withFraming(
      right,
      viewportProjection.getFraming(left)
    );

    expect('dimensionGroupNumber' in next).toBe(false);
  });

  it('copies a selected zoom and keeps the direction and the phase of the destination', () => {
    const left = createViewport(axialCamera({ dimensionGroupNumber: 10 }));
    const right = createViewport(sagittalCamera({ dimensionGroupNumber: 20 }));
    const zoom = viewportProjection.getFraming(left, {
      selector: { zoom: true },
    });
    const next = viewportProjection.withFraming(right, zoom);

    expect(zoom).toEqual({ zoom: 2 });
    expect(next.dimensionGroupNumber).toBe(20);
    expect(next.viewPlaneNormal).toEqual([1, 0, 0]);
    expect(next.viewUp).toEqual([0, 0, 1]);
    expect(next.parallelScale).toBeCloseTo(50, 6);
  });
});
