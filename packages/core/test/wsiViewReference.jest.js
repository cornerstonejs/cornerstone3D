import { describe, it, expect, afterEach } from '@jest/globals';
import { Events } from '../src/enums';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import {
  FRAME_OF_REFERENCE_UID,
  HEIGHT,
  IMAGE_ID,
  ORIGIN,
  WIDTH,
  mountNext,
  unmount,
} from './utils/wsiStandIn';

/**
 * A reference to a slide names a place on it, and `setViewReference` goes
 * there: so an application shows a measurement that the user picks in a list.
 */

const CENTRE = [WIDTH / 2, HEIGHT / 2];
/** Two ends of a length, far from the view that the slide opens with. */
const POINTS = [
  [5000, 3000, 0],
  [5040, 3030, 0],
];

let made;

afterEach(() => unmount(made));

async function mount() {
  made = await mountNext(WSIViewport, 0.4, { withinSlide: true });
  made.viewport.setViewFraming({ zoom: 20, rotation: 25 });

  return made.viewport;
}

const centreOf = (viewport) => [...viewport.canvasToWorld(CENTRE)];

function expectClose(actual, expected, precision = 1) {
  expected.forEach((value, axis) =>
    expect(actual[axis]).toBeCloseTo(value, precision)
  );
}

describe('The view reference of a whole slide viewport', () => {
  it('has the point at the centre, and goes back to it', async () => {
    const viewport = await mount();

    viewport.setPan([700, -300]);

    const centre = centreOf(viewport);
    const reference = JSON.parse(JSON.stringify(viewport.getViewReference()));

    expect(reference).toMatchObject({
      FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
      displaySetId: IMAGE_ID,
      referencedImageId: IMAGE_ID,
      sliceIndex: 0,
    });
    expectClose(reference.cameraFocalPoint, centre, 3);

    viewport.setPan([0, 0]);
    viewport.setViewReference(reference);

    expectClose(centreOf(viewport), centre);
  });

  it('brings a measurement to the centre at the same zoom and rotation, with one event', async () => {
    const viewport = await mount();
    const { zoom, rotation } = viewport.getViewFraming();
    const reference = viewport.getViewReference({ points: POINTS });
    let events = 0;

    made.element.addEventListener(Events.CAMERA_MODIFIED, () => events++);
    viewport.setViewReference(reference);

    expectClose(centreOf(viewport), POINTS[0]);
    expectClose(viewport.worldToCanvas(POINTS[0]), CENTRE, 0);
    expect(viewport.getViewFraming().zoom).toBeCloseTo(zoom, 6);
    expect(viewport.getViewFraming().rotation).toBeCloseTo(rotation, 6);
    expect(events).toBe(1);
  });

  it('goes to an annotation that a legacy viewport saved', async () => {
    const viewport = await mount();

    // Its focal point is the centre of the view at the time of the drawing.
    viewport.setViewReference({
      FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
      cameraFocalPoint: [1000, 1000, 0],
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, -1, 0],
      sliceIndex: 0,
      planeRestriction: {
        FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
        point: POINTS[0],
        inPlaneVector1: [0, -1, 0],
        inPlaneVector2: [-1, 0, 0],
      },
    });

    expectClose(centreOf(viewport), POINTS[0]);
  });

  it('stops at the edges of the slide', async () => {
    const viewport = await mount();

    viewport.setViewFraming({ rotation: -(0.4 * 180) / Math.PI });
    viewport.setViewReference({ cameraFocalPoint: ORIGIN });
    expectClose(viewport.worldToCanvas(ORIGIN), [0, 0], 0);
  });

  it('leaves the view for another slide, for no place and for no slide', async () => {
    const viewport = await mount();
    const before = centreOf(viewport);
    const elsewhere = { cameraFocalPoint: POINTS[0] };

    [
      undefined,
      {},
      { sliceIndex: 0 },
      { cameraFocalPoint: [NaN, 0, 0] },
      { ...elsewhere, FrameOfReferenceUID: '9.9.9' },
      {
        ...elsewhere,
        referencedImageId:
          'wadors:https://server/studies/1/series/2/instances/9',
      },
    ].forEach((reference) => viewport.setViewReference(reference));

    expect(centreOf(viewport)).toEqual(before);

    viewport.removeDisplaySet(IMAGE_ID);
    viewport.setViewReference(elsewhere);
    expect(viewport.getViewReference().cameraFocalPoint).toBeUndefined();
  });
});
