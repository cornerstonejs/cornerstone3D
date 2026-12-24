import { beforeEach, describe, expect, it } from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkCubeSource from '@kitware/vtk.js/Filters/Sources/CubeSource';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import * as cornerstone3D from '../src/index';
import applyVolume3DCamera, {
  readVolume3DCamera,
} from '../src/RenderingEngine/Viewports/Volume3D/applyVolume3DCamera';
import { isSameVolume3DView } from '../src/RenderingEngine/Viewports/Volume3D/volume3DProjectionCamera';
import {
  fitVolume3DCameraToProps,
  getVolume3DFitContent,
  openVolume3DCamera,
  resetVolume3DCamera,
  turnToOrientationOption,
} from '../src/RenderingEngine/Viewports/Volume3D/volume3DFitCamera';

const { Enums, init } = cornerstone3D;

/**
 * The fit of the camera of a 3D viewport to its content, on a vtk.js renderer
 * without a viewport.
 */

let renderer;

/** The render context of a pane of 100 by 50 pixels. */
function contextOf(options = {}) {
  return {
    viewport: {
      element: document.createElement('div'),
      options,
      renderedSize: { width: 100, height: 50 },
    },
    vtk: { canvas: document.createElement('canvas'), renderer },
  };
}

/** Turns the camera to the orientation of options, as a viewport does. */
const turnTo = (options, viewport = {}) =>
  turnToOrientationOption(contextOf(options), {
    getRenderer: () => renderer,
    getVtkActiveCamera: () => renderer.getActiveCamera(),
    ...viewport,
  });

/** A box actor from the origin to these lengths, in mm. */
function boxOf(xLength, yLength, zLength) {
  const source = vtkCubeSource.newInstance({
    xLength,
    yLength,
    zLength,
    center: [xLength / 2, yLength / 2, zLength / 2],
  });
  const mapper = vtkMapper.newInstance();
  const actor = vtkActor.newInstance();

  mapper.setInputConnection(source.getOutputPort());
  actor.setMapper(mapper);

  return actor;
}

/** 20 by 40 by 60 mm, from -0.5 mm on each axis. */
function imageDataOf() {
  const imageData = vtkImageData.newInstance();

  imageData.setDimensions([20, 40, 60]);

  return imageData;
}

/** The camera, its vectors rounded to a thousandth and without a minus zero. */
function cameraNow() {
  const camera = renderer.getActiveCamera();
  const rounded = (values) =>
    Array.from(values, (value) => Math.round(value * 1000) / 1000 + 0);

  return {
    focalPoint: rounded(camera.getFocalPoint()),
    parallelProjection: camera.getParallelProjection(),
    parallelScale: camera.getParallelScale(),
    viewPlaneNormal: rounded(camera.getViewPlaneNormal()),
    viewUp: rounded(camera.getViewUp()),
  };
}

beforeEach(() => {
  init({});
  renderer = vtkRenderer.newInstance();
});

describe('The camera of a 3D viewport', () => {
  it('opens on the volume, from the side and with the projection of the options', () => {
    openVolume3DCamera(contextOf({ orientation: 'sagittal' }), {
      imageData: imageDataOf(),
    });

    const camera = cameraNow();

    expect(camera.viewUp).toEqual([0, 0, 1]);
    expect(Math.abs(camera.viewPlaneNormal[0])).toBe(1);
    // 40 by 60 mm on a pane that is twice as wide as high.
    expect(camera.parallelScale).toBeCloseTo(30);
    expect(camera.parallelProjection).toBe(true);

    openVolume3DCamera(contextOf({ parallelProjection: false }), {
      imageData: imageDataOf(),
    });
    expect(cameraNow().parallelProjection).toBe(false);
  });

  it('keeps the camera of vtk.js for a volume without image data', () => {
    const before = cameraNow();

    openVolume3DCamera(contextOf({ orientation: 'sagittal' }), {});
    expect(cameraNow()).toEqual(before);
  });

  it('fits the props from the direction of now, and turns only for an orientation that needs no volume', () => {
    const untouched = cameraNow();

    renderer.addActor(boxOf(300, 20, 10));
    turnTo();
    turnTo({ orientation: Enums.OrientationAxis.ACQUISITION });
    expect(cameraNow()).toEqual(untouched);

    fitVolume3DCameraToProps(contextOf());

    // vtk.js looks along z at first: 300 mm of width on 100 by 50 pixels.
    expect(cameraNow()).toMatchObject({
      focalPoint: [150, 10, 5],
      viewPlaneNormal: [0, 0, 1],
    });
    expect(cameraNow().parallelScale).toBeCloseTo(75);

    turnTo({ orientation: 'sagittal' });
    expect(Math.abs(cameraNow().viewPlaneNormal[0])).toBe(1);
    expect(cameraNow().focalPoint).toEqual([150, 10, 5]);
    expect(cameraNow().parallelScale).toBeCloseTo(5);
  });

  it('fits a flat surface that is seen from its edge by its width, and a line that is seen from its end', () => {
    // One contour, as a surface: 30 by 20 mm and no height, seen from the front.
    renderer.addActor(boxOf(30, 20, 0));
    turnTo({ orientation: 'coronal' });
    expect(cameraNow().focalPoint).toEqual([15, 10, 0]);
    // 30 mm on 100 pixels are 15 mm on the 50 pixels of the height.
    expect(cameraNow().parallelScale).toBeCloseTo(7.5);

    renderer.removeAllViewProps();
    renderer.addActor(boxOf(0, 40, 0));
    turnTo({ orientation: 'coronal' });
    expect(cameraNow().parallelScale).toBeCloseTo(20);
  });

  it('keeps at a reset the zoom, the pan or the side of the plane that it is told to keep', () => {
    const content = { bounds: [0, 20, 0, 40, 0, 60] };
    const camera = {
      focalPoint: [1, 2, 3],
      position: [1, 2, 103],
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, 1, 0],
      parallelScale: 7,
    };
    const resetWith = (options) => {
      resetVolume3DCamera(contextOf(), content, camera, options);

      return cameraNow();
    };

    expect(resetWith({})).toMatchObject({
      focalPoint: [10, 20, 30],
      parallelScale: 20,
    });
    expect(resetWith({ resetZoom: false })).toMatchObject({
      focalPoint: [10, 20, 30],
      parallelScale: 7,
    });
    expect(resetWith({ resetPan: false })).toMatchObject({
      focalPoint: [1, 2, 3],
      parallelScale: 20,
    });
    expect(resetWith({ resetToCenter: false }).focalPoint).toEqual([10, 20, 3]);
  });
});

describe('The camera that a 3D viewport reads', () => {
  it('is the one that it wrote, with the time point only when there is one', () => {
    const written = {
      focalPoint: [1, 2, 3],
      position: [1, 2, 53],
      viewUp: [0, 1, 0],
      parallelScale: 12,
      viewAngle: 40,
      parallelProjection: false,
    };

    applyVolume3DCamera(contextOf(), written);

    expect(readVolume3DCamera(renderer.getActiveCamera())).toMatchObject(
      written
    );
    expect(
      'dimensionGroupNumber' in readVolume3DCamera(renderer.getActiveCamera())
    ).toBe(false);
    expect(
      readVolume3DCamera(renderer.getActiveCamera(), 3).dimensionGroupNumber
    ).toBe(3);
  });

  it('shows the same view after another fit of the clipping range or another time point, and not after a move', () => {
    const camera = readVolume3DCamera(renderer.getActiveCamera());

    expect(
      isSameVolume3DView(camera, {
        ...camera,
        clippingRange: [1, 2],
        dimensionGroupNumber: 2,
      })
    ).toBe(true);

    for (const change of [
      { parallelProjection: false },
      { viewPlaneNormal: [1, 0, 0] },
      { viewUp: [1, 0, 0] },
      { focalPoint: [9, 9, 9] },
      { position: [9, 9, 9] },
      { parallelScale: 9 },
      { viewAngle: 9 },
    ]) {
      expect(
        isSameVolume3DView(
          { ...camera, parallelProjection: true },
          { ...camera, parallelProjection: true, ...change }
        )
      ).toBe(false);
    }
  });
});

describe('What the fit of a 3D viewport holds', () => {
  const imageData = imageDataOf();
  const volume = {
    rendering: {
      renderMode: 'vtkVolume3d',
      actor: vtkVolume.newInstance(),
      imageVolume: { imageData },
    },
  };
  const surface = (...actors) => ({
    rendering: {
      renderMode: 'vtkGeometry3d',
      actors: actors.map((actor) => ({ actor })),
    },
  });
  const contentOf = (current, ...others) =>
    getVolume3DFitContent(
      renderer,
      new Map([current, ...others].entries()),
      current.rendering.actors?.[0] ?? { actor: current.rendering.actor }
    );

  it('is the image cube of the volume, also with a surface inside or a hidden one', () => {
    const hidden = boxOf(500, 5, 5);

    hidden.setVisibility(false);
    expect(contentOf(volume, surface(boxOf(5, 5, 5), hidden))).toEqual({
      imageData,
      bounds: imageData.getBounds(),
    });
  });

  it('is the bounds of both when a visible surface reaches outside', () => {
    const { bounds, imageData: cube } = contentOf(
      volume,
      surface(boxOf(500, 5, 5))
    );

    expect(cube).toBeUndefined();
    expect(bounds[1]).toBe(500);
    expect(bounds.slice(2)).toEqual(imageData.getBounds().slice(2));
  });

  it('is the image of a volume that no display set has, when a class of the application gives its actor', () => {
    const actor = vtkVolume.newInstance();
    const mapper = vtkVolumeMapper.newInstance();

    mapper.setInputData(imageData);
    actor.setMapper(mapper);
    expect(getVolume3DFitContent(renderer, new Map(), { actor })).toEqual({
      imageData,
      bounds: imageData.getBounds(),
    });
  });

  it('is all visible props when a surface is the current display set', () => {
    renderer.addActor(boxOf(30, 20, 10));
    expect(contentOf(surface(boxOf(5, 5, 5)), volume)).toEqual({
      bounds: [0, 30, 0, 20, 0, 10],
    });
    expect(getVolume3DFitContent(renderer, new Map(), undefined)).toEqual({
      bounds: [0, 30, 0, 20, 0, 10],
    });
  });
});
