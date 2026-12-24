import { Enums as CoreEnums, eventTarget } from '@cornerstonejs/core';
import { Enums, utilities } from '../src';
import { openContourScene, settled, Spline } from './contourScene';

const { Events } = Enums;

/** Show the images of a scene in a second pane of the same tool group. */
async function openSecondPane({ viewport, group, maskKey }, size, options) {
  const element = document.createElement('div');
  for (const side of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ])
    Object.defineProperty(element, side, { value: size });
  element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width: size,
    height: size,
    right: size,
    bottom: size,
  });
  document.body.appendChild(element);
  const engine = viewport.getRenderingEngine();
  const viewportId = maskKey + '-second';
  engine.enableElement({
    viewportId,
    type: CoreEnums.ViewportType.PLANAR,
    element,
  });
  const second = engine.getViewport(viewportId);
  await second.setDisplaySets({
    displaySetId: maskKey,
    options: { initialImageIdIndex: 0, ...options },
  });
  group.addViewport(viewportId, engine.id);
  return second;
}

const frames = async (count) => {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await settled();
  }
};

let scene;
afterEach(() => scene?.close());

/** What the library does by itself during 30 frames. */
async function idle(panes) {
  const count = { rendered: 0, annotation: 0, segmentation: 0 };
  const stops = [];
  const on = (target, name, key) => {
    const listener = () => count[key]++;
    target.addEventListener(name, listener);
    stops.push(() => target.removeEventListener(name, listener));
  };
  for (const { element } of panes)
    on(element, CoreEnums.Events.IMAGE_RENDERED, 'rendered');
  on(eventTarget, Events.ANNOTATION_MODIFIED, 'annotation');
  on(eventTarget, Events.SEGMENTATION_DATA_MODIFIED, 'segmentation');
  await frames(30);
  for (const stop of stops) stop();
  return count;
}

/** One spline that is not closed yet, drawn by both panes. */
async function openSpline({ type = 'CATMULLROM', place, options } = {}) {
  scene = await openContourScene({ slices: 3 });
  const second = await openSecondPane(scene, 113, options);
  await place?.(second);
  const record = scene.store(
    Spline.toolName,
    [
      [3.1, 3.3],
      [11.7, 4.1],
      [10.3, 11.9],
    ],
    { uid: 'open' }
  );
  record.data.contour.closed = false;
  record.data.spline = { type };
  const redraw = async () => {
    utilities.triggerAnnotationRender([scene.viewport, second]);
    await frames(10);
  };
  await redraw();
  expect(record.data.contour.polyline.length).toBeGreaterThan(2);
  return { record, panes: [scene.viewport, second], redraw };
}
const quiet = { rendered: 0, annotation: 0, segmentation: 0 };

describe('an open spline contour in two panes of another scale', () => {
  it.each(['LINEAR', 'CATMULLROM', 'BSPLINE'])(
    'is quiet at rest with a %s curve',
    async (type) => {
      const { panes } = await openSpline({ type });
      expect(await idle(panes)).toEqual(quiet);
    }
  );

  it('is quiet when one pane cuts the slice at another depth', async () => {
    const { panes, record } = await openSpline({
      options: { orientation: 'axial' },
      place: async (pane) => {
        pane.setViewState({
          slice: { kind: 'volumePoint', sliceWorldPoint: [8, 8, 0.25] },
        });
        await frames(10);
        expect(pane.canvasToWorld([0, 0])[2]).toBeCloseTo(0.25);
      },
    });
    expect(await idle(panes)).toEqual(quiet);
    for (const [, , z] of record.data.contour.polyline)
      expect(z).toBeCloseTo(0);
  });

  it.each([
    ['a small move of a point', ({ handles }) => (handles.points[1][0] += 0.01)],
    ['closing', ({ contour }) => (contour.closed = true)],
    ['reopening', ({ contour }) => (contour.closed = false)],
  ])('still reports %s once', async (name, change) => {
    const { record, panes, redraw } = await openSpline();
    if (name === 'reopening') {
      record.data.contour.closed = true;
      await redraw();
    }
    const outline = JSON.stringify(record.data.contour.polyline);
    change(record.data);
    const seen = [];
    const listener = ({ detail }) => seen.push(detail.segmentationId);
    eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, listener);
    await redraw();
    eventTarget.removeEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      listener
    );
    expect(seen).toEqual([scene.key]);
    expect(JSON.stringify(record.data.contour.polyline)).not.toBe(outline);
    expect(await idle(panes)).toEqual(quiet);
  });
});
