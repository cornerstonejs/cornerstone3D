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

  const close = (values) => values.map((value) => expect.closeTo(value, 6));

  it.each([
    ['its camera', (camera) => ({ camera })],
    ['its own keys', (camera) => camera],
  ])('turns about the focal point for a direction in %s', (_name, framing) => {
    const viewport = createViewport(axialCamera({ focalPoint: [1, 2, 3] }));

    viewport.camera.position = [1, 2, 103];

    const next = viewportProjection.withFraming(
      viewport,
      framing({ viewPlaneNormal: [-2, 0, 0], viewUp: [0, 0, 1] })
    );

    expect(next.focalPoint).toEqual(close([1, 2, 3]));
    expect(next.position).toEqual(close([-99, 2, 3]));
    expect(next.viewUp).toEqual([0, 0, 1]);
    expect(next.parallelScale).toBe(50);
  });

  it('turns about the focal point of the patch, at the distance of now', () => {
    const next = viewportProjection.withFraming(createViewport(axialCamera()), {
      camera: {
        viewPlaneNormal: [1, 0, 0],
        viewUp: [0, 0, 1],
        focalPoint: [10, 0, 0],
      },
    });

    expect(next.position).toEqual(close([110, 0, 0]));
  });

  it.each([
    ['tilts the view up into the new plane', [0, 0.6, 0.8], [0, 0.8, -0.6]],
    ['finds one when it looks along the view up', [0, 1, 0], [0, 0, 1]],
    ['finds one when it looks against it', [0, -1, 0], [0, 0, 1]],
  ])('%s', (_name, viewPlaneNormal, viewUp) => {
    const next = viewportProjection.withFraming(createViewport(axialCamera()), {
      camera: { viewPlaneNormal },
    });

    expect(next.viewUp).toEqual(close(viewUp));
  });

  it('keeps the camera for a direction of three zeros or of no numbers', () => {
    const viewport = createViewport(axialCamera());

    for (const viewPlaneNormal of [
      [0, 0, 0],
      [NaN, 0, 1],
    ]) {
      expect(
        viewportProjection.withFraming(viewport, {
          camera: { viewPlaneNormal },
        })
      ).toEqual(expect.objectContaining(axialCamera()));
    }
  });

  it('takes a direction with a position as it is given', () => {
    const next = viewportProjection.withFraming(createViewport(axialCamera()), {
      camera: { viewPlaneNormal: [0, 0, 1], position: [0, 0, 30] },
    });

    expect(next.position).toEqual([0, 0, 30]);
    expect(next.focalPoint).toEqual([0, 0, 0]);
  });

  it('zooms against the fit of the new direction', () => {
    const viewport = createViewport(axialCamera());
    const resolvedView = viewport.getResolvedView();
    const directions = [];

    viewport.getResolvedView = () => ({
      ...resolvedView,
      getFitFor: ({ viewPlaneNormal }) => {
        directions.push(viewPlaneNormal);

        return { ...FIT, parallelScale: 40 };
      },
    });

    const next = viewportProjection.withFraming(viewport, {
      viewPlaneNormal: [1, 0, 0],
      viewUp: [0, 0, 1],
      zoom: 2,
    });

    expect(directions).toEqual([[1, 0, 0]]);
    expect(next.parallelScale).toBeCloseTo(20, 6);
    // Without a direction the fit of now counts.
    expect(
      viewportProjection.withFraming(viewport, { zoom: 2 }).parallelScale
    ).toBeCloseTo(50, 6);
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
