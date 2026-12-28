import { utilities } from '@cornerstonejs/core';
import { annotation, segmentation } from '../src';
import {
  area,
  corners,
  dense,
  Freehand,
  history,
  openContourScene,
  replays,
  Spline,
} from './contourScene';

// A curve is an object of a class. A copy of it, and one from JSON, keeps its
// fields and loses its class (#12).
let scene;
const open = async () => (scene = await openContourScene());
afterEach(() => scene.close());

const { state } = annotation;
const json = (value) => JSON.parse(JSON.stringify(value));
const line = (record) =>
  record.data.contour.polyline.map((point) =>
    Array.from(point, (v) => Math.round(v * 1000) / 1000 + 0)
  );
const isDrawn = (record) =>
  typeof record.data.spline.instance?.setControlPoints === 'function';
/** The outline of a record is stale until a frame draws it from its controls. */
const forgetOutline = (record) => {
  record.data.contour.polyline = record.data.handles.points.map((p) => [...p]);
  return record;
};

describe.each(['CATMULLROM', 'CARDINAL', 'LINEAR', 'BSPLINE'])(
  'a %s spline of a segment',
  (type) => {
    async function store() {
      const scene = await open();
      const record = scene.store(Spline.toolName, corners(3, 12));
      record.data.spline = { type };
      await scene.redraw();
      expect(isDrawn(record)).toBe(true);
      return { scene, record, drawn: line(record) };
    }

    it.each([
      ['a clone', utilities.deepClone],
      ['JSON', json],
    ])('is drawn as before after %s of its record', async (_, copy) => {
      const { scene, record, drawn } = await store();
      const imported = forgetOutline(copy(record));
      state.removeAnnotation(record.annotationUID);
      expect(isDrawn(imported)).toBe(false);
      if (copy === json) state.importLegacyAnnotations([imported]);
      else state.addAnnotation(imported, { viewport: scene.viewport });
      const stored = state.getAnnotation(record.annotationUID);
      await scene.redraw();
      expect(isDrawn(stored)).toBe(true);
      expect(line(stored)).toEqual(drawn);
      expect(stored.data.handles.points).toEqual(record.data.handles.points);
    });

    it('is drawn as before in another segment', async () => {
      const { scene, record, drawn } = await store();
      await replays(scene, [
        () =>
          segmentation.copySegment({
            from: scene.target(1),
            to: scene.target(2),
          }),
      ]);
      const [copy] = scene.on(0, 2);
      expect(copy.data.spline.instance).not.toBe(record.data.spline.instance);
      expect(line(copy)).toEqual(drawn);
      expect(line(record)).toEqual(drawn);
    });
  }
);

it('a restored spline takes a cut, and Undo gives its controls back', async () => {
  const scene = await open();
  const { annotationUID } = scene.store(Spline.toolName, corners(3, 12));
  await scene.redraw();
  const record = json(state.getAnnotation(annotationUID));
  state.removeAnnotation(annotationUID);
  state.addAnnotation(record, { viewport: scene.viewport });
  await scene.redraw();
  history.clear();
  const whole = area(record.data.contour.polyline);
  const points = json(record.data.handles.points);

  await replays(scene, [
    () =>
      scene.draw(
        dense([
          [10, 5],
          [15, 5],
          [15, 10],
          [10, 10],
        ]),
        { cut: true }
      ),
  ]);
  expect(record.metadata.toolName).toBe(Freehand.toolName);
  expect(area(record.data.contour.polyline)).toBeLessThan(whole - 1);
  expect(history.undo()).toBe(true);
  await scene.redraw();
  expect(record.data.handles.points).toEqual(points);
  expect(area(record.data.contour.polyline)).toBeCloseTo(whole, 3);
});

it('a record without a drawn curve is not hit and stops no press', async () => {
  const scene = await open();
  const { annotationUID } = scene.store(Spline.toolName, corners(3, 12));
  await scene.redraw();
  const record = json(state.getAnnotation(annotationUID));
  const tool = scene.group.getToolInstance(Spline.toolName);
  const { element } = scene.viewport;
  const on = scene.viewport.worldToCanvas([3, 6, 0]);
  expect(tool.isPointNearTool(element, record, on, 200)).toBe(false);
  delete record.data.spline.instance;
  expect(tool.isPointNearTool(element, record, on, 200)).toBe(false);
});
