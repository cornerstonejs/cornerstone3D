import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import * as cornerstone3D from '../src/index';
import { cleanUp, createLocalVolume } from './utils/cpuPlanarViewport';
import { createLocalDynamicVolume } from './utils/localDynamicVolume';
import {
  createSurface,
  createVolumeViewport3D,
  setSize,
} from './utils/volumeViewport3DOnStandInEngine';

const { cache, Enums, eventTarget } = cornerstone3D;
const { Events } = Enums;

/**
 * The view, the look and the time point of a 3D viewport, with the real render
 * paths, a volume and a surface. The requirements are VOL3D-U-5 to 8, 11 to 14,
 * 18, 19 and 21 of the 3D viewport requirements.
 */

let made;
let viewport;

const rounded = (values) =>
  Array.from(values, (value) => Math.round(value * 1000) / 1000 + 0);

/** Records the events of a type: the detail of each. */
function record(type, target = viewport.element) {
  const details = [];

  target.addEventListener(type, (evt) => details.push(evt.detail));

  return details;
}

/** The camera, without the clipping range, which each write fits again. */
function cameraNow() {
  const { focalPoint, position, viewPlaneNormal, viewUp, parallelScale } =
    viewport.getViewState();

  return {
    focalPoint: rounded(focalPoint),
    position: rounded(position),
    viewPlaneNormal: rounded(viewPlaneNormal),
    viewUp: rounded(viewUp),
    parallelScale: rounded([parallelScale])[0],
  };
}

/** How many listeners the event target of the library has, of any type. */
const countOfListeners = () =>
  Object.values(eventTarget.listeners).flat().length;

const distanceOf = ({ focalPoint, position }) =>
  Math.hypot(...focalPoint.map((value, axis) => value - position[axis]));

beforeEach(async () => {
  made = createVolumeViewport3D('3d', {
    defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
  });
  ({ viewport } = made);
  // 60 mm along the x axis, 40 along the y axis and 60 along the z axis.
  createLocalVolume('ct', { dimensions: [60, 40, 30], spacing: [1, 1, 2] });
  await viewport.setDisplaySets({ displaySetId: 'ct' });
});

afterEach(() => {
  made.destroy();
  cleanUp();
});

describe('The view of a 3D viewport', () => {
  it('stays as it is when its own state is set again', () => {
    viewport.setViewState({ viewPlaneNormal: [0.6, -0.8, 0] });
    viewport.setZoom(2);
    viewport.setPan([12, -8]);

    const camera = cameraNow();

    viewport.setViewState(viewport.getViewState());
    expect(cameraNow()).toEqual(camera);
    viewport.setViewFraming(viewport.getViewFraming());
    expect(cameraNow()).toEqual(camera);
  });

  it('turns about the point in its centre at the same size, with one event for each turn', () => {
    const events = record(Events.CAMERA_MODIFIED);

    viewport.setPan([10, 6]);

    const before = cameraNow();

    events.length = 0;
    viewport.setViewState({ viewPlaneNormal: [1, 0, 0] });

    const after = cameraNow();

    expect(after.viewPlaneNormal).toEqual([1, 0, 0]);
    expect(after.viewUp).toEqual([0, 0, 1]);
    expect(after.focalPoint).toEqual(before.focalPoint);
    expect(after.parallelScale).toBe(before.parallelScale);
    expect(distanceOf(after)).toBeCloseTo(distanceOf(before), 2);
    expect(events).toHaveLength(1);
    expect(rounded(events[0].previousCamera.viewPlaneNormal)).toEqual([
      0, -1, 0,
    ]);
    expect(rounded(events[0].camera.viewPlaneNormal)).toEqual([1, 0, 0]);
  });

  it('keeps the point under the pointer at a zoom, and moves by the pixels of a pan at each zoom', () => {
    const anchor = [70, 20];
    const point = viewport.canvasToWorld(anchor);

    viewport.setZoom(4, anchor);
    expect(viewport.getZoom()).toBeCloseTo(4);
    expect(rounded(viewport.worldToCanvas(point))).toEqual(anchor);

    const [panX, panY] = viewport.getPan();

    viewport.setPan([panX + 7, panY - 3]);
    expect(rounded(viewport.worldToCanvas(point))).toEqual([77, 17]);
    expect(viewport.getZoom()).toBeCloseTo(4);
  });

  it('holds all of the volume between the near and the far plane from each side', () => {
    const [xMin, xMax, yMin, yMax, zMin, zMax] = cache
      .getVolume('ct')
      .imageData.getBounds();

    viewport.setZoom(8);

    for (const normal of [
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, 1],
      [0.6, -0.8, 0],
    ]) {
      viewport.setViewState({ viewPlaneNormal: normal });

      const { position, clippingRange, viewPlaneNormal } =
        viewport.getViewState();

      for (const x of [xMin, xMax]) {
        for (const y of [yMin, yMax]) {
          for (const z of [zMin, zMax]) {
            const depth = [x, y, z].reduce(
              (sum, value, axis) =>
                sum + (position[axis] - value) * viewPlaneNormal[axis],
              0
            );

            expect(depth).toBeGreaterThanOrEqual(clippingRange[0] - 1e-3);
            expect(depth).toBeLessThanOrEqual(clippingRange[1] + 1e-3);
          }
        }
      }
    }
  });

  it('goes back to the fit at a reset, from the side that shows now, with the look and the display sets as they were', () => {
    viewport.setDisplaySetAppearance({ opacity: 0.4 });
    viewport.setViewState({ viewPlaneNormal: [1, 0, 0] });
    viewport.setZoom(3);
    viewport.setPan([20, 20]);

    const order = [];

    for (const type of [Events.CAMERA_MODIFIED, Events.CAMERA_RESET]) {
      viewport.element.addEventListener(type, () => order.push(type));
    }

    viewport.resetViewState();

    expect(viewport.getZoom()).toBeCloseTo(1);
    expect(rounded(viewport.getPan())).toEqual([0, 0]);
    // 40 by 60 mm from this side.
    expect(cameraNow().parallelScale).toBe(30);
    expect(cameraNow().viewPlaneNormal).toEqual([1, 0, 0]);
    expect(viewport.getDisplaySetAppearance()).toEqual({ opacity: 0.4 });
    expect(order).toEqual([Events.CAMERA_MODIFIED, Events.CAMERA_RESET]);
  });

  it('keeps the zoom or the pan at a reset that leaves it out', () => {
    viewport.setZoom(3);
    viewport.setPan([20, 10]);

    const { focalPoint } = cameraNow();

    viewport.resetViewState({ resetPan: false });
    expect(cameraNow().focalPoint).toEqual(focalPoint);
    expect(cameraNow().parallelScale).toBe(30);

    viewport.setZoom(3);
    viewport.resetViewState({ resetZoom: false });
    expect(cameraNow().parallelScale).toBe(10);
    expect(rounded(viewport.getPan())).toEqual([0, 0]);
  });

  it('fits a visible surface that reaches outside the volume, and leaves out a hidden one', async () => {
    await createSurface('needle', [
      [30, 20, 0],
      [31, 20, 0],
      [30, 20, 160],
    ]);
    await viewport.addDisplaySet('needle');
    viewport.resetViewState();
    // From z = -1, the edge of the volume, to z = 160.
    expect(cameraNow().parallelScale).toBeCloseTo(80.5, 0);

    viewport.setDisplaySetAppearance('needle', { visible: false });
    viewport.resetViewState();
    expect(cameraNow().parallelScale).toBe(30);
  });

  it('keeps its camera when the pane gets another size, and measures the zoom against the new fit', () => {
    viewport.setZoom(2);

    const camera = cameraNow();

    made.resizeTo(50, 200);
    expect(cameraNow()).toEqual(camera);
    // 60 by 60 mm on a pane four times as high as wide: 240 mm of height.
    expect(viewport.getZoom()).toBeCloseTo(120 / 15);

    viewport.resetViewState();
    expect(viewport.getZoom()).toBeCloseTo(1);
    expect(cameraNow().parallelScale).toBe(120);
  });

  it('keeps its view while the pane is hidden, and shows a framing that came meanwhile', () => {
    viewport.setZoom(2);
    viewport.setPan([10, 0]);

    const framing = viewport.getViewFraming();
    const camera = cameraNow();

    setSize(viewport.element, 0, 0);
    setSize(viewport.canvas, 0, 0);
    viewport.sWidth = 0;
    viewport.sHeight = 0;
    viewport.resize();
    expect(viewport.getViewFraming()).toEqual(framing);

    made.resizeTo(100, 100);
    expect(cameraNow()).toEqual(camera);

    setSize(viewport.element, 0, 0);
    setSize(viewport.canvas, 0, 0);
    viewport.setViewFraming({ zoom: 3 });
    made.resizeTo(50, 200);
    // The framing counts against the fit of the size that shows.
    expect(viewport.getZoom()).toBeCloseTo(3);
    expect(cameraNow().parallelScale).toBe(40);
  });
});

describe('A view reference of a 3D viewport', () => {
  it('names what shows and from where, and brings the view back to that side and depth with the zoom of now', () => {
    viewport.setViewState({ viewPlaneNormal: [1, 0, 0] });

    const reference = viewport.getViewReference();

    expect(reference).toMatchObject({
      FrameOfReferenceUID: 'cpuPlanarFrame',
      displaySetId: 'ct',
      volumeId: 'ct',
    });
    expect(rounded(reference.viewPlaneNormal)).toEqual([1, 0, 0]);
    expect(rounded(reference.planeRestriction.point)).toEqual(
      rounded(reference.cameraFocalPoint)
    );

    viewport.setViewState({ viewPlaneNormal: [0, -1, 0] });
    viewport.setZoom(2);
    viewport.setViewReference({
      ...reference,
      cameraFocalPoint: [12, 5, 5],
    });

    const { focalPoint, viewPlaneNormal } = cameraNow();

    expect(viewPlaneNormal).toEqual([1, 0, 0]);
    // The point moves along the view only, so the picture does not jump.
    expect(focalPoint[0]).toBe(12);
    expect(focalPoint.slice(1)).toEqual(
      rounded(reference.cameraFocalPoint).slice(1)
    );
    expect(cameraNow().parallelScale).toBe(15);
  });

  it('takes the side of the plane that it names when it has no direction', () => {
    viewport.setViewReference({
      planeRestriction: {
        FrameOfReferenceUID: 'cpuPlanarFrame',
        point: [30, 20, 10],
        inPlaneVector1: [0, 1, 0],
        inPlaneVector2: [1, 0, 0],
      },
    });

    const { focalPoint, viewPlaneNormal, viewUp } = cameraNow();

    expect(viewPlaneNormal).toEqual([0, 0, 1]);
    expect(viewUp).toEqual([0, 1, 0]);
    expect(focalPoint[2]).toBe(10);
  });

  it('changes nothing when it is of another patient space, or names no place', () => {
    const camera = cameraNow();
    const events = record(Events.CAMERA_MODIFIED);

    viewport.setViewReference({
      FrameOfReferenceUID: 'another',
      viewPlaneNormal: [1, 0, 0],
    });
    viewport.setViewReference({ displaySetId: 'ct' });
    viewport.setViewReference(undefined);

    expect(cameraNow()).toEqual(camera);
    expect(events).toEqual([]);
  });

  it('is viewable by the volume that shows, and not by one that does not', () => {
    const reference = viewport.getViewReference();

    expect(viewport.isReferenceViewable(reference)).toBe(true);
    expect(
      viewport.isReferenceViewable({
        ...reference,
        displaySetId: undefined,
        volumeId: 'other',
        FrameOfReferenceUID: 'another',
      })
    ).toBe(false);
  });
});

describe('The look of a 3D viewport', () => {
  const propertyOf = (index) => viewport.getActors()[index].actor.getProperty();
  const opacityAt = (index, value) =>
    propertyOf(index).getScalarOpacity(0).getValue(value);
  const colourAt = (index, value) => {
    const colour = [];

    propertyOf(index).getRGBTransferFunction(0).getColor(value, colour);

    return rounded(colour);
  };

  beforeEach(async () => {
    createLocalVolume('pt', { dimensions: [20, 20, 20], spacing: [3, 3, 3] });
    await viewport.addDisplaySet('pt');
  });

  it('is of one display set: the other one and the camera stay', () => {
    const cameraEvents = record(Events.CAMERA_MODIFIED);
    const appearanceEvents = record(Events.DISPLAY_SET_APPEARANCE_CHANGED);
    const camera = cameraNow();

    viewport.setDisplaySetAppearance('pt', { opacity: 0.25 });
    expect([opacityAt(0, 100), opacityAt(1, 100)]).toEqual([1, 0.25]);
    viewport.setDisplaySetAppearance('pt', { visible: false });

    expect(
      viewport.getActors().map(({ actor }) => actor.getVisibility())
    ).toEqual([true, false]);
    expect(viewport.getDisplaySetAppearance('ct')).toEqual({});
    expect(cameraNow()).toEqual(camera);
    expect(cameraEvents).toEqual([]);
    expect(
      appearanceEvents.map(({ displaySetId, changedKeys, cause }) => [
        displaySetId,
        changedKeys,
        cause,
      ])
    ).toEqual([
      ['pt', ['opacity'], 'edit'],
      ['pt', ['visible'], 'edit'],
    ]);
  });

  it('keeps the colours of a preset through a window, an inversion and an opacity', () => {
    viewport.setDisplaySetAppearance('ct', { preset: 'CT-Bone' });

    const colours = propertyOf(0).getRGBTransferFunction(0).getSize();
    const ramp = [0, 200, 400, 1000].map((value) => opacityAt(0, value));

    expect(propertyOf(0).getShade()).toBe(true);
    expect(new Set(ramp).size).toBeGreaterThan(1);
    viewport.setDisplaySetAppearance('ct', {
      voiRange: { lower: 100, upper: 900 },
    });
    viewport.setDisplaySetAppearance('ct', { opacity: 0.5 });

    expect(propertyOf(0).getRGBTransferFunction(0).getSize()).toBe(colours);
    expect(rounded(propertyOf(0).getRGBTransferFunction(0).getRange())).toEqual(
      [100, 900]
    );
    [0, 200, 400, 1000].forEach((value, index) =>
      expect(opacityAt(0, value)).toBeCloseTo(ramp[index] / 2)
    );

    const first = colourAt(0, 100);
    const last = colourAt(0, 900);

    viewport.setDisplaySetAppearance('ct', { invert: true });
    expect(colourAt(0, 100)).toEqual(rounded(first.map((value) => 1 - value)));
    expect(colourAt(0, 900)).toEqual(rounded(last.map((value) => 1 - value)));
  });

  it('goes back to the look of the data at a reset, and does not move the view', () => {
    const colours = [0, 100, 255].map((value) => colourAt(0, value));

    viewport.setZoom(2);

    const camera = cameraNow();

    viewport.setDisplaySetAppearance('ct', {
      preset: 'CT-Bone',
      opacity: 0.2,
      voiRange: { lower: 10, upper: 20 },
      blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    expect(viewport.getActors()[0].actor.getMapper().getBlendMode()).toBe(
      Enums.BlendModes.MAXIMUM_INTENSITY_BLEND
    );
    viewport.resetDisplaySetAppearance('ct');

    expect(viewport.getDisplaySetAppearance('ct')).toEqual({});
    expect([0, 100, 255].map((value) => colourAt(0, value))).toEqual(colours);
    expect(opacityAt(0, 100)).toBe(1);
    expect(propertyOf(0).getShade()).toBe(false);
    expect(viewport.getActors()[0].actor.getMapper().getBlendMode()).toBe(
      Enums.BlendModes.COMPOSITE
    );
    expect(cameraNow()).toEqual(camera);
  });

  it('gives the sharpening and the smoothing of the source to the draw, and none without them', () => {
    expect(viewport.getRenderPasses()).toBeNull();
    viewport.setDisplaySetAppearance('pt', { sharpening: 1 });
    expect(viewport.getRenderPasses()).toBeNull();
    viewport.setDisplaySetAppearance('ct', { sharpening: 1, smoothing: 1 });
    expect(viewport.getRenderPasses()).toHaveLength(2);
  });
});

describe('The time point of a 3D viewport', () => {
  let volume;
  let groups;

  beforeEach(async () => {
    volume = createLocalDynamicVolume('4d', { groups: 4 });
    await viewport.setDisplaySets({ displaySetId: '4d' });
    groups = record(Events.VIEWPORT_DIMENSION_GROUP_CHANGED);
  });

  const shownGroup = () => viewport.getViewReference().dimensionGroupNumber;

  it('is that of the series, until the viewport has one of its own', () => {
    volume.dimensionGroupNumber = 2;
    expect(shownGroup()).toBe(2);
    viewport.setViewState({ dimensionGroupNumber: 4 });
    expect(shownGroup()).toBe(4);
    expect(volume.dimensionGroupNumber).toBe(2);
    volume.dimensionGroupNumber = 3;
    expect(shownGroup()).toBe(4);

    expect(
      groups.map(({ dimensionGroupNumber, followsVolume }) => [
        dimensionGroupNumber,
        followsVolume,
      ])
    ).toEqual([
      [2, true],
      [4, false],
    ]);
    expect(viewport.getImageIds()).toEqual(volume.getDimensionGroupImageIds(4));
  });

  it('does not move the view, stays through a resize, and follows the series again after a reset', () => {
    viewport.setZoom(2);

    const camera = cameraNow();

    viewport.setViewState({ dimensionGroupNumber: 3 });
    expect(cameraNow()).toEqual(camera);
    viewport.resetViewStateForResize();
    expect(shownGroup()).toBe(3);
    viewport.resetViewState();
    expect(shownGroup()).toBe(1);
    expect(viewport.getViewState().dimensionGroupNumber).toBeUndefined();
    expect(groups.map((detail) => detail.dimensionGroupNumber)).toEqual([3, 1]);
  });

  it('is refused with the camera when the series does not have it', () => {
    const camera = cameraNow();

    expect(() =>
      viewport.setViewState({ dimensionGroupNumber: 5, parallelScale: 1 })
    ).toThrow(RangeError);
    expect(cameraNow()).toEqual(camera);

    viewport.setViewReference({
      volumeId: volume.volumeId,
      dimensionGroupNumber: 5,
    });
    expect(shownGroup()).toBe(1);
    viewport.setViewReference({
      volumeId: volume.volumeId,
      dimensionGroupNumber: 2,
    });
    expect(shownGroup()).toBe(2);
  });

  it('is not told any more once the viewport is gone, which listens to nothing then', () => {
    const everywhere = record(
      Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
      eventTarget
    );
    const before = countOfListeners();
    const other = createVolumeViewport3D('other');

    expect(countOfListeners()).toBeGreaterThan(before);
    other.destroy();
    expect(countOfListeners()).toBe(before);

    viewport.destroy();
    volume.dimensionGroupNumber = 2;
    expect(groups).toEqual([]);
    expect(everywhere).toEqual([]);
  });
});

describe('A widget of a 3D viewport', () => {
  it('is kept for the draw, and is off and out of its renderer once the widgets are removed', () => {
    const removed = [];
    let enabled = true;
    const widget = {
      getEnabled: () => enabled,
      setEnabled: (value) => {
        enabled = value;
      },
      getActor: () => 'marker',
      getRenderer: () => ({ removeActor: (actor) => removed.push(actor) }),
    };

    viewport.addWidget('marker', widget);
    expect(viewport.getWidgets()).toEqual([widget]);
    viewport.removeWidgets();
    expect(enabled).toBe(false);
    expect(removed).toEqual(['marker']);
  });
});
