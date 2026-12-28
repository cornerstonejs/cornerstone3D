import { utilities } from '@cornerstonejs/core';
import { annotation, segmentation } from '../src';
import { convertContourSegmentationAnnotation } from '../src/utilities/contourSegmentation';
import {
  area,
  corners,
  dense,
  Freehand,
  history,
  Livewire,
  openContourScene,
  replays,
  Spline,
} from './contourScene';

let scene;
const open = async () => (scene = await openContourScene());
afterEach(() => scene.close());

const box = corners(3, 12);
const inside = dense(corners(6, 9));
const edge = dense([
  [10, 5],
  [15, 5],
  [15, 10],
  [10, 10],
]);
const across = dense([
  [6, 1],
  [9, 1],
  [9, 15],
  [6, 15],
]);

describe('a stored spline (#64)', () => {
  const outline = (scene) => area(scene.on(0)[0].data.contour.polyline);

  it.each([
    ['cut', (scene) => scene.draw(edge, { cut: true })],
    ['added to', (scene) => scene.draw(edge)],
    [
      'smoothed',
      (scene) => segmentation.utilities.smoothContours(scene.key, 1),
    ],
    [
      'reduced',
      (scene) =>
        segmentation.utilities.decimateContours(scene.key, 1, { epsilon: 0.5 }),
    ],
  ])(
    'stays %s after a redraw, and Undo gives its controls back',
    async (_, edit) => {
      const scene = await open();
      const record = scene.store(Spline.toolName, box);
      await scene.redraw();
      const drawn = outline(scene);
      const before = scene.state();
      const { metadata } = record;
      const { instance } = record.data.spline;

      edit(scene);
      const edited = outline(scene);
      const polyline = utilities.deepClone(record.data.contour.polyline);
      expect(polyline).not.toEqual(before.contours[record.annotationUID].line);
      expect(record.metadata.toolName).toBe(Freehand.toolName);
      expect(record.data.spline).toBeUndefined();
      for (let frame = 0; frame < 2; frame++) {
        await scene.redraw();
        expect(record.data.contour.polyline).toEqual(polyline);
      }

      expect(history.undo()).toBe(true);
      await scene.redraw();
      expect(scene.state()).toEqual(before);
      expect(record.metadata).toBe(metadata);
      expect(record.data.spline.instance).toBe(instance);
      expect(outline(scene)).toBeCloseTo(drawn, 3);
      // The tool index follows, so the right tool draws and hits it.
      expect(
        annotation.state.getAnnotations({ toolName: Spline.toolName })
      ).toEqual([record]);

      expect(history.redo()).toBe(true);
      await scene.redraw();
      expect(outline(scene)).toBeCloseTo(edited, 6);
      expect(
        annotation.state.getAnnotations({ toolName: Freehand.toolName })
      ).toEqual([record]);
      expect(history.canRedo).toBe(false);
    }
  );

  it('keeps everything but its tool and controls when it is cut', async () => {
    const scene = await open();
    const record = scene.store(Spline.toolName, box, {
      interpolationUID: 'link',
    });
    await scene.redraw();
    const { toolName, ...metadata } = utilities.deepClone(record.metadata);
    scene.draw(edge, { cut: true });
    expect(record.metadata).toEqual({
      ...metadata,
      toolName: Freehand.toolName,
      originalToolName: toolName,
    });
    expect(record.data.label).toBe('imported');
    expect(record.interpolationUID).toBe('link');
    expect(record.data.handles.points).toHaveLength(2);
  });

  it('keeps its outline and controls when only a hole changes', async () => {
    const scene = await open();
    const record = scene.store(Spline.toolName, box);
    await scene.redraw();
    const drawn = outline(scene);
    const controls = utilities.deepClone(record.data.handles.points);
    await replays(scene, [
      () => scene.draw(inside, { cut: true }),
      () =>
        scene.draw(
          dense([
            [7, 7],
            [8, 7],
            [8, 8],
            [7, 8],
          ])
        ),
      () => segmentation.utilities.removeContourHoles(scene.key, 1),
    ]);
    history.undo();
    await scene.redraw();
    expect(record.metadata.toolName).toBe(Spline.toolName);
    expect(record.data.spline.type).toBe('CATMULLROM');
    expect(record.data.handles.points).toEqual(controls);
    expect(record.data.contour.holes).toHaveLength(1);
    expect(outline(scene)).toBeCloseTo(drawn, 3);
  });

  it('comes back as one spline after a cut in two', async () => {
    const scene = await open();
    const record = scene.store(Spline.toolName, box);
    await scene.redraw();
    await replays(scene, [() => scene.draw(across, { cut: true })]);
    expect(scene.on(0)).toHaveLength(2);
    for (const piece of scene.on(0)) {
      expect(piece.metadata.toolName).toBe(Freehand.toolName);
      expect(piece.metadata.referencedImageId).toBe(scene.imageIds[0]);
    }
    history.undo();
    expect(scene.on(0)).toEqual([record]);
    expect(record.data.handles.points).toHaveLength(4);
  });

  it('can redo a cut after the zoom changed how the spline is drawn', async () => {
    const scene = await open();
    const record = scene.store(Spline.toolName, box);
    await scene.redraw();
    scene.draw(edge, { cut: true });
    const cut = scene.state();
    history.undo();
    scene.viewport.setZoom?.(2.3);
    await scene.redraw();
    expect(history.redo()).toBe(true);
    await scene.redraw();
    expect(scene.state()).toEqual(cut);
    expect(scene.on(0)).toEqual([record]);
  });

  it('is still cut after it was saved and loaded again', async () => {
    const scene = await open();
    const record = scene.store(Spline.toolName, box);
    await scene.redraw();
    scene.draw(edge, { cut: true });
    const cut = outline(scene);
    const saved = JSON.parse(JSON.stringify(record));
    annotation.state.removeAnnotation(record.annotationUID);
    annotation.state.addAnnotation(saved, { viewport: scene.viewport });
    await scene.redraw();
    await scene.redraw();
    expect(outline(scene)).toBeCloseTo(cut, 6);
  });

  it('is a freehand contour for a livewire too, whose controls no longer fit', async () => {
    const scene = await open();
    const record = scene.store(Livewire.toolName, box);
    await scene.redraw();
    await replays(scene, [
      () => scene.draw(inside, { cut: true }),
      () => scene.draw(edge, { cut: true }),
    ]);
    expect(record.metadata.toolName).toBe(Freehand.toolName);
    history.undo();
    expect(record.metadata.toolName).toBe(Livewire.toolName);
    expect(record.data.handles.points).toHaveLength(4);
  });

  it('makes no step for a drag that ends where it began', async () => {
    const scene = await open();
    scene.store(Spline.toolName, box);
    await scene.redraw();
    const before = scene.state();
    const drag = scene.press([12, 12]);
    for (const at of [
      [13, 13],
      [14, 13],
      [12, 12],
    ])
      drag.move(at);
    drag.release();
    expect(scene.state()).toEqual(before);
    expect(history.canUndo).toBe(false);
  });

  it('gets its controls back after an explicit conversion', async () => {
    const scene = await open();
    const record = scene.store(Spline.toolName, box);
    await scene.redraw();
    await replays(scene, [
      () => expect(convertContourSegmentationAnnotation(record)).toBe(record),
      () => scene.draw(edge, { cut: true }),
    ]);
    // A leftover spline would have taken part in the comparison.
    expect(record.data.spline).toBeUndefined();
  });
});
