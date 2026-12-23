import { eventTarget } from '@cornerstonejs/core';
import { annotation, Enums, segmentation } from '../src';
import { deleteOperation } from '../src/utilities/contourSegmentation/logicalOperators';
import {
  corners,
  dense,
  eventsOf,
  Freehand,
  history,
  openContourScene,
  replays,
  settled,
} from './contourScene';

const { ANNOTATION_MODIFIED } = Enums.Events;
const scenes = [];
async function open(options) {
  const scene = await openContourScene(options);
  scenes.push(scene);
  return scene;
}
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.close();
  history.size = 50;
});
const box = corners(3, 12);
const edge = dense([
  [10, 5],
  [15, 5],
  [15, 10],
  [10, 10],
]);
const inside = dense(corners(6, 9));
const across = dense([
  [6, 1],
  [9, 1],
  [9, 15],
  [6, 15],
]);

const small = [[8, 8], 3];
const large = [[8, 8], 5];
/** Contours on the first and the last slice, with three between them. */
async function openInterpolated(options) {
  const scene = await open(options);
  await scene.go(0);
  scene.ring(...small);
  await settled();
  await scene.go(4);
  scene.ring(...large);
  await settled();
  expect(scene.summary()).toBe('0 1* 2* 3* 4');
  return scene;
}
describe('events', () => {
  it('are sent when the whole step is back, never before', async () => {
    const scene = await openInterpolated();
    await scene.go(4);
    scene.draw(across, { cut: true });
    await settled();
    for (const move of ['undo', 'undo', 'redo', 'redo']) {
      const seen = await eventsOf(
        () => history[move](),
        () => scene.state()
      );
      const now = scene.state();
      expect(seen.length).toBeGreaterThan(2);
      for (const { name, state } of seen)
        expect([name, state]).toEqual([name, now]);
      const changes = seen.filter(({ name }) => name === 'ANNOTATION_MODIFIED');
      for (const { detail } of changes)
        expect(detail.changeType).toBe('History');
      expect(
        seen.filter(({ name }) => name === 'SEGMENTATION_DATA_MODIFIED')
      ).toHaveLength(1);
    }
  });

  it('are not sent for a group that cannot finish', async () => {
    const scene = await open();
    await scene.go(0);
    history.startGroupRecording();
    history.push({
      restoreMemo() {
        throw new Error('broken');
      },
    });
    scene.ring(...small);
    history.endGroupRecording();
    const before = scene.state();
    const seen = await eventsOf(() =>
      expect(() => history.undo()).toThrow('broken')
    );
    expect(seen).toEqual([]);
    expect(scene.state()).toEqual(before);
  });

  it('let a listener make a new edit, which is a step of its own', async () => {
    const scene = await openInterpolated();
    let edited;
    const edit = () => {
      eventTarget.removeEventListener(ANNOTATION_MODIFIED, edit);
      edited = segmentation.utilities.decimateContours(scene.key, 1, {
        epsilon: 0.4,
      });
    };
    await scene.go(0);
    scene.ring([11, 8], 3);
    await settled();
    eventTarget.addEventListener(ANNOTATION_MODIFIED, edit);
    expect(history.undo()).toBe(true);
    await settled();
    expect(edited).toBe(true);
    const after = scene.state();
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(after);
  });
});

describe('a group', () => {
  const group = async (scene, actions) => {
    history.startGroupRecording();
    for (const action of actions) {
      await action();
      await settled();
    }
    history.endGroupRecording();
  };
  const remove = (scene, z) => () =>
    annotation.state.removeAnnotation(scene.on(z)[0].annotationUID, {
      recordHistory: true,
    });

  it('can create a contour and delete it again', async () => {
    const scene = await open();
    await scene.go(1);
    await replays(scene, [
      () =>
        group(scene, [
          () => scene.ring(...small),
          remove(scene, 1),
          () => scene.ring(...large),
        ]),
    ]);
  });

  it('can change a contour, delete it and draw another one', async () => {
    const scene = await open();
    scene.store(Freehand.toolName, dense(corners(4, 11)), { z: 1 });
    await scene.go(1);
    await replays(scene, [
      () =>
        group(scene, [
          () => scene.ring([12, 8], 3),
          () => deleteOperation(scene.target()),
          () => scene.ring(...small),
        ]),
    ]);
  });
});

describe('contour commands', () => {
  it('are one step each, without being asked', async () => {
    const scene = await open({ interpolation: false });
    scene.store(Freehand.toolName, dense(box));
    scene.store(Freehand.toolName, dense(edge.slice(0, 4)), {
      uid: 'second',
      segmentIndex: 2,
    });
    const { utilities: edits } = segmentation;
    await replays(scene, [
      () => scene.draw(inside, { cut: true }),
      () => edits.removeContourHoles(scene.key, 1),
      () => edits.smoothContours(scene.key, 1),
      () => edits.decimateContours(scene.key, 1, { epsilon: 0.3 }),
      () => edits.removeContourIslands(scene.key, 1, { threshold: 3 }),
      () => deleteOperation(scene.target(2)),
    ]);
  });

  it('leave a name alone that the application gave meanwhile', async () => {
    const scene = await open({ interpolation: false });
    const { add } = await import(
      '../src/utilities/contourSegmentation/logicalOperators'
    );
    scene.store(Freehand.toolName, dense(box));
    scene.store(Freehand.toolName, edge, { uid: 'second', segmentIndex: 2 });
    const label = () =>
      segmentation.state.getSegmentation(scene.key).segments[1].label;
    add(scene.target(1), scene.target(2), { ...scene.target(1), label: 'Sum' });
    expect(label()).toBe('Sum');
    segmentation.updateSegmentations([
      {
        segmentationId: scene.key,
        payload: { segments: { 1: { label: 'Liver' } } },
      },
    ]);
    expect(history.undo()).toBe(true);
    expect(label()).toBe('Liver');
    expect(scene.on(0)).toHaveLength(1);
  });

  it('do not bring anything back after all annotations were unloaded', async () => {
    const scene = await open({ interpolation: false });
    scene.store(Freehand.toolName, dense(box));
    expect(deleteOperation(scene.target())).toBe(true);
    annotation.state.removeAllAnnotations();
    expect(history.undo()).toBe(false);
    expect(scene.contours()).toEqual([]);
  });
});
