import { eventTarget, Enums as CoreEnums } from '@cornerstonejs/core';
import { timelineOf } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { annotation, context, Enums, segmentation, setReadOnly } from '../src';
import { announcingReplay } from '../src/stateManagement/editHistory';
import { setAnnotationLabel } from '../src/utilities';
import {
  corners,
  dense,
  eventsOf,
  Freehand,
  history,
  openContourScene,
  replays,
  settled,
  Spline,
} from './contourScene';

const { state } = annotation;
const { Events } = Enums;
const { HISTORY_UNDO, HISTORY_REDO } = CoreEnums.Events;
const recorded = { recordHistory: true };

let scene;
let loud;
/** What a listener hears in the middle of a replay would be half done. */
function noteEventsOfReplays() {
  const send = eventTarget.dispatchEvent.bind(eventTarget);
  loud = [];
  jest.spyOn(eventTarget, 'dispatchEvent').mockImplementation((event) => {
    if (timelineOf(history).replaying()) loud.push(event.type);
    return send(event);
  });
}
async function open(options) {
  scene = await openContourScene(options);
  noteEventsOfReplays();
  return scene;
}
afterEach(() => {
  const heard = loud;
  jest.restoreAllMocks();
  scene?.close();
  scene = undefined;
  expect(heard).toEqual([]);
});

/** Contours on the first and the last slice, with three between them. */
async function openInterpolated() {
  await open();
  await scene.go(0);
  scene.ring([8, 8], 3);
  await settled();
  await scene.go(4);
  scene.ring([8, 8], 5);
  await settled();
  expect(scene.summary()).toBe('0 1* 2* 3* 4');
  return scene;
}
const moved = ({ data }, by = 1) => {
  const { contour } = data;
  const move = (line) => line.map(([x, y, z]) => [x + by, y, z]);
  return {
    contour: {
      ...contour,
      polyline: move(contour.polyline),
      ...(contour.holes && {
        holes: contour.holes.map((hole) => ({
          ...hole,
          polyline: move(hole.polyline),
        })),
      }),
    },
  };
};
const patch = (record, data, options = recorded) =>
  state.updateAnnotationData(record.annotationUID, data, options);
/** Run the callback once, on the first event. */
function once(name, callback) {
  const listener = (event) => {
    eventTarget.removeEventListener(name, listener);
    callback(event);
  };
  eventTarget.addEventListener(name, listener);
}

const measure = (annotationUID, data = {}) => ({
  annotationUID,
  metadata: {
    toolName: 'Length',
    ...scene.viewport.getViewReference(),
  },
  data: {
    label: '',
    handles: {
      points: [
        [2, 2, 0],
        [9, 9, 0],
      ],
    },
    ...data,
  },
});
const stored = (uid) => state.getAnnotation(uid);
const row = (index) => segmentation.get(scene.key).segment(index);
const label = (index) =>
  segmentation.state.getSegmentation(scene.key).segments[index].label;
/** The application gives values that are no edit of the user. */
const load = (segments) =>
  segmentation.updateSegmentations([
    { segmentationId: scene.key, payload: { segments } },
  ]);

describe('updateAnnotationData on a contour with interpolation', () => {
  it.each([
    ['an end', 4, moved],
    ['a contour between them', 2, moved],
    [
      'the holes of an end',
      4,
      ({ data }) => ({
        contour: {
          ...data.contour,
          holes: [
            {
              holeId: 'cut',
              polyline: scene.circle([8, 8], 1).map(([x, y]) => [x, y, 4]),
            },
          ],
        },
      }),
    ],
    ['the label of a contour between them', 2, () => ({ label: 'named' })],
    [
      'a label and an outline',
      4,
      (record) => ({
        label: 'named',
        ...moved(record),
      }),
    ],
  ])('replays exactly: %s', async (_, z, change) => {
    await open();
    await replays(scene, [
      async () => {
        await scene.go(0);
        scene.ring([8, 8], 3);
      },
      async () => {
        await scene.go(4);
        scene.ring([8, 8], 5);
      },
      () => {
        const [record] = scene.on(z);
        expect(patch(record, change(record))).toBe(true);
      },
    ]);
  });

  it('moves the contours between them, and brings them back without a new run', async () => {
    await openInterpolated();
    const lines = () =>
      [1, 2, 3].map((z) => scene.on(z)[0].data.contour.polyline);
    const before = lines();
    const [end] = scene.on(4);
    patch(end, moved(end));
    await settled();
    const after = lines();
    for (const n of [0, 1, 2]) expect(after[n]).not.toEqual(before[n]);
    const seen = await eventsOf(async () => {
      expect(history.undo()).toBe(true);
      await settled();
      expect(lines()).toEqual(before);
      expect(history.redo()).toBe(true);
      await settled();
      expect(lines()).toEqual(after);
    });
    expect(seen.filter(({ name }) => name.includes('INTERPOLAT'))).toEqual([]);
  });

  it('makes a generated contour one of the user only with its shape', async () => {
    await openInterpolated();
    const [middle] = scene.on(2);
    patch(middle, { label: 'named' });
    await settled();
    expect(scene.summary()).toBe('0 1* 2* 3* 4');
    patch(middle, moved(middle));
    await settled();
    expect(scene.summary()).toBe('0 1* 2 3* 4');
    history.undo();
    expect(scene.summary()).toBe('0 1* 2* 3* 4');
    expect(middle.data.label).toBe('named');
  });

  it('comes after the contours that an earlier drawing still waits for', async () => {
    await open();
    await scene.go(0);
    scene.ring([8, 8], 3);
    await settled();
    await scene.go(4);
    scene.ring([8, 8], 5);
    const [end] = scene.on(4);
    patch(end, moved(end));
    await settled();
    const after = scene.state();
    expect(scene.summary()).toBe('0 1* 2* 3* 4');
    expect(history.undo()).toBe(true);
    // They follow the end as it was drawn, not as it is after the patch.
    const line = () => scene.on(2)[0].data.contour.polyline;
    const undone = structuredClone(line());
    state.triggerAnnotationModified(end);
    await settled();
    expect(line()).toEqual(undone);
    history.redo();
    expect(scene.state()).toEqual(after);
    history.undo();
    expect(history.undo()).toBe(true);
    expect(scene.summary()).toBe('0');
    expect(history.redo(2)).toBe(true);
    expect(scene.state()).toEqual(after);
  });

  it('takes a late result along when Undo does not wait for it', async () => {
    await openInterpolated();
    const before = scene.state();
    const [end] = scene.on(4);
    patch(end, moved(end));
    // A conditional undo does not go through the input handling.
    expect(history.undoIf(() => true)).toBe(true);
    await settled();
    expect(scene.state()).toEqual(before);
  });

  it('leaves an interpolated contour alone that the application changed', async () => {
    await openInterpolated();
    const [end] = scene.on(4);
    patch(end, moved(end));
    await settled();
    const [middle] = scene.on(2);
    const own = moved(middle, 3).contour.polyline;
    middle.data.contour.polyline = own;
    const others = () =>
      [1, 3].map((z) => scene.on(z)[0].data.contour.polyline);
    const after = others();
    expect(history.undo()).toBe(true);
    expect(middle.data.contour.polyline).toBe(own);
    for (const n of [0, 1]) expect(others()[n]).not.toEqual(after[n]);
  });

  it('is held by a signed-off contour that it changed', async () => {
    await openInterpolated();
    const [end] = scene.on(4);
    patch(end, moved(end));
    await settled();
    const after = scene.state();
    const target = { annotationUID: scene.on(2)[0].annotationUID };
    setReadOnly(target, true);
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBe(false);
    expect(scene.state()).toEqual(after);
    setReadOnly(target, false);
    expect(history.undo()).toBe(true);
    expect(scene.state()).not.toEqual(after);
  });

  it('takes no step without the option, and interpolation still follows', async () => {
    await openInterpolated();
    const { cursor } = history;
    const line = () => scene.on(2)[0].data.contour.polyline;
    const before = line();
    const [end] = scene.on(4);
    patch(end, moved(end), {});
    await settled();
    expect(line()).not.toEqual(before);
    expect(history.cursor).toBe(cursor);
  });
});

describe('the fields of an annotation', () => {
  const arrow = () => {
    const record = measure('arrow', { note: { code: 1 } });
    record.data.handles.arrowFirst = true;
    state.addAnnotation(record);
    return record;
  };

  it('come back one by one, also those that only one tool knows', async () => {
    await open();
    const { data } = arrow();
    const { handles } = data;
    const change = {
      handles: { points: [...handles.points].reverse(), arrowFirst: false },
      note: { code: 2 },
      added: [1],
    };
    patch({ annotationUID: 'arrow' }, change);
    expect(data).toMatchObject(change);
    history.undo();
    expect(data.handles).toMatchObject(handles);
    expect(data.note).toEqual({ code: 1 });
    expect('added' in data).toBe(false);
    history.redo();
    expect(data).toMatchObject(change);
  });

  it('are apart from what the drawing and the application change later', async () => {
    await open();
    const { data } = arrow();
    const { points } = data.handles;
    data.handles.activeHandleIndex = 0;
    patch(
      { annotationUID: 'arrow' },
      {
        handles: { points: [...points].reverse(), arrowFirst: false },
        note: { code: 2 },
        frames: [1, 2],
      }
    );
    // A drawing places the text, and Undo takes no handle in hand.
    data.handles.textBox = { hasMoved: false, worldPosition: [1, 2, 0] };
    data.note = { code: 3 };
    expect(history.undo()).toBe(true);
    expect(data.handles).toMatchObject({ points, arrowFirst: true });
    expect(data.handles.activeHandleIndex).toBeUndefined();
    expect(data.note).toEqual({ code: 3 });
    expect('frames' in data).toBe(false);
    data.note = { code: 1 };
    expect(history.redo()).toBe(true);
    expect(data.handles.arrowFirst).toBe(false);
    // The conflict ended the part of the step for this field.
    expect(data.note).toEqual({ code: 1 });
    expect(data.frames).toEqual([1, 2]);
  });

  it('keep the place of a moved text that the patch leaves out', async () => {
    await open();
    const { data } = arrow();
    data.handles.textBox = { hasMoved: true, worldPosition: [5, 5, 0] };
    patch({ annotationUID: 'arrow' }, { handles: { points: [[1, 1, 0]] } });
    // Tools expect a text box on every annotation.
    expect(data.handles.textBox).toEqual({});
    history.undo();
    expect(data.handles).toMatchObject({
      arrowFirst: true,
      textBox: { hasMoved: true, worldPosition: [5, 5, 0] },
    });
    history.redo();
    expect('arrowFirst' in data.handles).toBe(false);
    expect(data.handles.textBox.hasMoved).toBe(false);
  });

  it.each(['contour', 'handles'])(
    'can come and go as a whole: %s',
    async (key) => {
      await open();
      const { data } = arrow();
      data.contour = { closed: true, polyline: [[1, 1, 0]] };
      const value = JSON.parse(JSON.stringify(data[key]));
      patch({ annotationUID: 'arrow' }, { [key]: undefined });
      history.undo();
      expect(data[key]).toMatchObject(value);
      history.redo();
      if (key === 'contour') expect(data.contour).toBeUndefined();
      else expect(data.handles.points).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect(data[key]).toMatchObject(value);
    }
  );

  it('take no step without the option', async () => {
    await open();
    const { data } = arrow();
    const heard = await eventsOf(() => {
      state.updateAnnotationData('arrow', { note: { code: 2 } });
      patch({ annotationUID: 'arrow' }, { note: { code: 3 } }, {});
      setAnnotationLabel(stored('arrow'), undefined, 'named');
      setAnnotationLabel(stored('arrow'), undefined, 'again', {});
    });
    expect([data.note, data.label]).toEqual([{ code: 3 }, 'again']);
    expect(heard).toHaveLength(4);
    expect(history.canUndo).toBe(false);
  });

  it('belong to the drawing while it is not complete', async () => {
    await open({ interpolation: false });
    const drag = scene.press([4, 4]);
    const [record] = scene.contours().length
      ? scene.contours()
      : state.getAllAnnotations();
    patch(record, { note: 1 });
    setAnnotationLabel(record, undefined, 'named', recorded);
    expect(history.cursor).toBe(0);
    for (const point of scene.circle([6, 6], 3)) drag.move(point);
    drag.release();
    await settled();
    expect(history.cursor).toBe(1);
  });

  it('take no press once the application replaced all of them', async () => {
    await open();
    arrow();
    const other = measure('other');
    state.addAnnotation(other);
    setAnnotationLabel(other, undefined, 'first', recorded);
    patch({ annotationUID: 'arrow' }, { note: { code: 2 } });
    patch({ annotationUID: 'arrow' }, { note: { code: 3 } }, {});
    expect(history.undo()).toBe(true);
    expect(stored('arrow').data.note).toEqual({ code: 3 });
    expect(other.data.label).toBe('');
    expect(history.canUndo).toBe(false);
  });
});

describe('a spline', () => {
  async function openSpline() {
    await open({ interpolation: false });
    const record = scene.store(Spline.toolName, corners(3, 12));
    await scene.redraw();
    history.clear();
    return record;
  }
  const outline = ({ data }) => data.contour.polyline;

  it.each([
    [
      'its controls',
      ({ data }) => ({
        handles: {
          ...data.handles,
          points: data.handles.points.map(([x, y, z], i) => [x, y - i, z]),
        },
      }),
    ],
    ['its type', () => ({ spline: { type: 'LINEAR', resolution: 20 } })],
    [
      'its type, with a copy of the live curve',
      ({ data }) => ({
        spline: { ...data.spline, type: 'BSPLINE' },
      }),
    ],
  ])('draws the shape of each step after a patch of %s', async (_, change) => {
    const record = await openSpline();
    const before = structuredClone(outline(record));
    const { spline } = record.data;
    expect(patch(record, change(record))).toBe(true);
    // The live curve returns, and not a copy without its functions.
    history.undo();
    expect(record.data.spline.instance).toBe(spline.instance);
    history.redo();
    await scene.redraw();
    const after = structuredClone(outline(record));
    expect(after).not.toEqual(before);
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      await scene.redraw();
      expect(outline(record)).toEqual(before);
      expect(record.data.spline.instance.setControlPoints).toBeDefined();
      expect(history.redo()).toBe(true);
      await scene.redraw();
      expect(outline(record)).toEqual(after);
    }
  });

  it('takes no press for an outline that the controls draw over', async () => {
    const record = await openSpline();
    setAnnotationLabel(record, undefined, 'named', recorded);
    const before = structuredClone(outline(record));
    patch(record, moved(record));
    history.undo();
    expect(outline(record)).toEqual(before);
    history.redo();
    expect(outline(record)).not.toEqual(before);
    await scene.redraw();
    expect(outline(record)).toEqual(before);
    expect(history.undo()).toBe(true);
    expect(record.data.label).toBe('imported');
  });
});

describe('updateSegment', () => {
  it('is always one step, and statistics alone are none', async () => {
    await open();
    const target = scene.target(1);
    await replays(scene, [
      () => segmentation.updateSegment(target, { label: 'Liver' }),
      () => segmentation.updateSegment(target, { label: 'Hepar' }),
    ]);
    const { cursor } = history;
    segmentation.updateSegment(target, { cachedStats: { volume: 1 } });
    expect(segmentation.updateSegment(target, { label: 'Hepar' })).toBe(false);
    load({ 1: { label: 'loaded' } });
    expect(history.cursor).toBe(cursor);
    expect(history.undo()).toBe(false);
    expect(label(1)).toBe('loaded');
  });

  it('refuses a locked segment and takes no step', async () => {
    await open();
    row(1).lock();
    const { cursor } = history;
    expect(segmentation.updateSegment(scene.target(1), { label: 'x' })).toBe(
      false
    );
    expect(history.cursor).toBe(cursor);
  });
});

describe('groups', () => {
  const group = (...edits) => {
    history.startGroupRecording();
    for (const edit of edits) edit();
    history.endGroupRecording();
  };

  it('replay the others when the application replaced one member', async () => {
    await open();
    const record = measure('a');
    state.addAnnotation(record);
    group(
      () => segmentation.updateSegment(scene.target(1), { label: 'one' }),
      () => segmentation.updateSegment(scene.target(2), { label: 'two' }),
      () => patch(record, { note: 1 }),
      () => row(2).lock()
    );
    load({ 1: { label: 'loaded' } });
    expect(history.undo()).toBe(true);
    expect([label(1), label(2)]).toEqual(['loaded', 'Segment 2']);
    expect('note' in record.data).toBe(false);
    expect(row(2).isLocked).toBe(false);
    expect(history.redo()).toBe(true);
    expect([label(1), label(2), record.data.note]).toEqual([
      'loaded',
      'two',
      1,
    ]);
    expect(row(2).isLocked).toBe(true);
  });

  it('tell only about the members that changed something', async () => {
    await open();
    state.addAnnotations([measure('a'), measure('b')]);
    group(
      () => patch(stored('a'), { note: 1 }),
      () => patch(stored('b'), { note: 1 }),
      () => patch(stored('b'), { note: 2 })
    );
    patch(stored('a'), { note: 3 }, {});
    const about = async (move) =>
      (await eventsOf(move)).map(
        ({ detail }) => detail.annotation.annotationUID
      );
    expect(await about(() => history.undo())).toEqual(['b', 'b']);
    expect('note' in stored('b').data).toBe(false);
    expect(await about(() => history.redo())).toEqual(['b', 'b']);
    expect([stored('a').data.note, stored('b').data.note]).toEqual([3, 2]);
  });

  it('replay a lock that was changed twice', async () => {
    await open();
    row(1).lock();
    group(
      () => row(1).unlock(),
      () => row(1).lock(),
      () => row(2).lock()
    );
    const locks = () => [row(1).isLocked, row(2).isLocked];
    expect(history.undo()).toBe(true);
    expect(locks()).toEqual([true, false]);
    expect(history.redo()).toBe(true);
    expect(locks()).toEqual([true, true]);
  });

  it('tell a replay from an edit, also for a memo and a listener of the application', async () => {
    await open();
    const seen = [];
    const listener = ({ type, detail }) =>
      seen.push([
        type.split('_').at(-1),
        detail.annotation.annotationUID,
        announcingReplay(),
      ]);
    const types = [Events.ANNOTATION_ADDED, Events.ANNOTATION_REMOVED];
    for (const type of types) eventTarget.addEventListener(type, listener);
    const take = () => seen.splice(0);
    try {
      state.addAnnotations([measure('a'), measure('b')], recorded);
      expect(take().some(([, , replay]) => replay)).toBe(false);
      // An edit of a listener is no replay, and the rest of the Undo still is.
      const edit = ({ detail }) => {
        eventTarget.removeEventListener(Events.ANNOTATION_REMOVED, edit);
        state.addAnnotation(measure('c'), recorded);
        expect(detail.annotation.annotationUID).not.toBe('c');
      };
      eventTarget.addEventListener(Events.ANNOTATION_REMOVED, edit);
      history.undo();
      expect(take().sort()).toEqual([
        ['ADDED', 'c', false],
        ['REMOVED', 'a', true],
        ['REMOVED', 'b', true],
      ]);
      expect(announcingReplay()).toBe(false);
      // The memo of an application edits with the same calls.
      for (const options of [recorded, {}]) {
        const own = measure('own');
        const add = () => state.addAnnotation(own, options);
        const remove = () => state.removeAnnotation('own', options);
        add();
        history.push({ restoreMemo: (undo) => (undo ? remove() : add()) });
        history.undo();
        history.redo();
        expect(take()).toEqual([
          ['ADDED', 'own', false],
          ['REMOVED', 'own', true],
          ['ADDED', 'own', true],
        ]);
        remove();
        take();
      }
      // Without a step the events come in the middle, as they always did.
      expect(loud.splice(0)).toHaveLength(2);
    } finally {
      for (const type of types) eventTarget.removeEventListener(type, listener);
    }
  });

  it('replay edits of every kind as one step, and tell when all are done', async () => {
    await openInterpolated();
    const [end] = scene.on(4);
    history.clear();
    await replays(scene, [
      () =>
        group(
          () => patch(end, moved(end)),
          () => segmentation.updateSegment(scene.target(1), { label: 'one' }),
          () => setAnnotationLabel(end, undefined, 'named', recorded),
          () => {
            const copy = JSON.parse(JSON.stringify(end));
            copy.annotationUID = 'copy';
            copy.data.segmentation.segmentIndex = 6;
            delete copy.interpolationUID;
            state.addAnnotation(copy, recorded);
          },
          () => segmentation.removeSegment(scene.key, 2),
          () => row(1).lock()
        ),
    ]);
    const done = scene.state();
    const seen = await eventsOf(
      () => history.undo(),
      () => [JSON.stringify(scene.state()), history.cursor]
    );
    const states = new Set(seen.map(({ state: [text] }) => text));
    expect([...states]).toEqual([JSON.stringify(scene.state())]);
    expect(new Set(seen.map(({ state: [, cursor] }) => cursor))).toEqual(
      new Set([0])
    );
    expect(scene.state()).not.toEqual(done);
  });

  it.each(['held', 'broken'])(
    'change and tell nothing when a member is %s',
    async (how) => {
      await openInterpolated();
      const [end] = scene.on(4);
      const held = measure('held');
      state.addAnnotation(held);
      let broken = false;
      group(
        () =>
          history.push({
            restoreMemo() {
              if (broken) throw new Error('broken');
            },
          }),
        () => setAnnotationLabel(held, undefined, 'named', recorded),
        () => patch(end, moved(end)),
        () => segmentation.updateSegment(scene.target(1), { label: 'one' }),
        () => row(2).lock()
      );
      await settled();
      const before = scene.state();
      if (how === 'held') setReadOnly({ annotationUID: 'held' }, true);
      else broken = true;
      const seen = await eventsOf(() => {
        if (how === 'held') expect(history.undo()).toBe(false);
        else expect(() => history.undo()).toThrow('broken');
      });
      await settled();
      expect(seen).toEqual([]);
      expect(scene.state()).toEqual(before);
      if (how === 'broken') return;
      setReadOnly({ annotationUID: 'held' }, false);
      expect(history.undo()).toBe(true);
      expect(scene.state()).not.toEqual(before);
    }
  );
});

describe('a labelmap, contours and measurements on one timeline', () => {
  const rowOf = (index) => ({
    segmentationId: scene.maskKey,
    segmentIndex: index,
  });
  /** The contours and the voxels, names and locks of the labelmap. */
  const everything = () => ({
    ...scene,
    state: () => ({
      ...scene.state(),
      voxels: scene.voxels(),
      mask: Object.values(
        segmentation.state.getSegmentation(scene.maskKey).segments
      ).map((segment) => [segment.label, segment.locked]),
      notes: state.getAllAnnotations().map(({ data }) => [data.note ?? null]),
    }),
  });
  const paint = (points) => {
    const pane = context.forViewport(scene.viewport);
    pane.configure({ activeSegmentationId: scene.maskKey });
    expect(scene.stroke('paint', points)).toBe(true);
    pane.configure({ activeSegmentationId: scene.key });
    scene.group.setToolDisabled('paint');
    scene.group.setToolActive(Freehand.toolName, {
      bindings: [{ mouseButton: 1 }],
    });
  };
  const actions = () => [
    () => paint([[4, 4]]),
    () => segmentation.updateSegment(rowOf(1), { label: 'Liver' }),
    () => scene.ring([8, 8], 3),
    () => patch(stored('a'), { note: 1 }),
    () => segmentation.get(scene.maskKey).segment(2).lock(),
    () => patch(scene.on(0)[0], moved(scene.on(0)[0])),
    () => paint([[10, 10]]),
  ];

  it('replay one by one', async () => {
    await open();
    state.addAnnotation(measure('a'));
    await replays(everything(), [
      ...actions(),
      () => segmentation.removeSegment(scene.maskKey, 1),
    ]);
  });

  it('replay as one step, or not at all', async () => {
    await open();
    const held = { annotationUID: 'a' };
    state.addAnnotation(measure('a'));
    const all = everything();
    const before = all.state();
    history.startGroupRecording();
    for (const action of actions()) {
      action();
      await settled();
    }
    history.endGroupRecording();
    const after = all.state();
    expect(before.voxels).toEqual({});
    expect(after.voxels[1].length).toBeGreaterThan(1);
    expect(history.cursor).toBe(1);
    for (let round = 0; round < 2; round++) {
      setReadOnly(held, true);
      expect(await eventsOf(() => history.undo())).toEqual([]);
      expect(all.state()).toEqual(after);
      setReadOnly(held, false);
      expect(history.undo()).toBe(true);
      expect(all.state()).toEqual(before);
      setReadOnly(held, true);
      expect(await eventsOf(() => history.redo())).toEqual([]);
      expect(all.state()).toEqual(before);
      setReadOnly(held, false);
      expect(history.redo()).toBe(true);
      expect(all.state()).toEqual(after);
    }
  });
});

describe('edits that a listener makes', () => {
  const other = () =>
    segmentation.updateSegment(scene.target(2), { label: 'mine' });
  const edits = {
    'a segment name': [
      Events.SEGMENTATION_MODIFIED,
      () => segmentation.updateSegment(scene.target(1), { label: 'one' }),
    ],
    'a lock': [Events.ANNOTATION_LOCK_CHANGE, () => annotation.get('a').lock()],
    'annotation data': [
      Events.ANNOTATION_MODIFIED,
      () => patch(stored('a'), { note: 1 }),
    ],
    'an annotation label': [
      Events.ANNOTATION_MODIFIED,
      () => setAnnotationLabel(stored('a'), undefined, 'named', recorded),
    ],
    'a deletion': [
      Events.ANNOTATION_REMOVED,
      () => state.removeAnnotation('a', recorded),
      Events.ANNOTATION_ADDED,
    ],
    'an addition': [
      Events.ANNOTATION_ADDED,
      () => state.addAnnotation(measure('b'), recorded),
      Events.ANNOTATION_REMOVED,
    ],
    'a copy': [
      Events.ANNOTATIONS_ADDED,
      () =>
        state.copyAnnotations(['a'], { collectionId: 'copies', ...recorded }),
      Events.ANNOTATION_REMOVED,
    ],
  };

  it.each(Object.keys(edits))(
    'follow %s as steps of their own',
    async (name) => {
      await open();
      const [event, edit, back = event] = edits[name];
      state.addAnnotation(measure('a'));
      const names = () => [label(2), history.cursor, history.canRedo];
      once(event, other);
      edit();
      expect(names()).toEqual(['mine', 2, false]);
      history.undo();
      expect(names()).toEqual(['Segment 2', 1, true]);
      // During Undo the edit comes after the step that has just moved.
      once(back, other);
      expect(history.undo()).toBe(true);
      expect(names()).toEqual(['mine', 1, false]);
      expect(history.undo()).toBe(true);
      expect(names()).toEqual(['Segment 2', 0, true]);
      expect(history.redo()).toBe(true);
      expect(names()).toEqual(['mine', 1, false]);
    }
  );

  it('are kept when the memo of an application makes the first edit', async () => {
    await open();
    const seen = [];
    const target = scene.target(1);
    history.push({
      restoreMemo(undo = true) {
        segmentation.updateSegment(target, { label: undo ? 'old' : 'new' });
        annotation.get('a')[undo ? 'unlock' : 'lock']();
        // The data is there at once, and nobody has heard of it.
        seen.push(label(1));
      },
    });
    state.addAnnotation(measure('a'));
    annotation.get('a').lock();
    history.discard(history.entries.at(-1));
    once(Events.SEGMENTATION_MODIFIED, () => {
      seen.push(timelineOf(history).replaying(), history.cursor);
      other();
    });
    expect(history.undo()).toBe(true);
    expect(seen).toEqual(['old', false, 0]);
    expect([label(2), history.cursor]).toEqual(['mine', 1]);
    expect(annotation.get('a').isLocked).toBe(false);
    expect(history.undo()).toBe(true);
    expect(label(2)).toBe('Segment 2');
    expect(history.canUndo).toBe(false);
  });

  it('hear of the edit also when that memo clears the history', async () => {
    await open();
    const heard = jest.fn();
    history.push({
      restoreMemo() {
        segmentation.updateSegment(scene.target(1), { label: 'old' });
        history.clear();
      },
    });
    once(Events.SEGMENTATION_MODIFIED, heard);
    history.undo();
    expect(heard).toHaveBeenCalledTimes(1);
    // The clear itself tells about the edit, while the memo still runs.
    loud = [];
  });

  it('leave the history event to the one step that moved', async () => {
    await open();
    segmentation.updateSegment(scene.target(1), { label: 'one' });
    const ids = [];
    const listen = ({ detail }) => ids.push([detail.isUndo, detail.id]);
    for (const name of [HISTORY_UNDO, HISTORY_REDO])
      eventTarget.addEventListener(name, listen);
    history.undo();
    history.redo();
    for (const name of [HISTORY_UNDO, HISTORY_REDO])
      eventTarget.removeEventListener(name, listen);
    expect(ids.map(([undo]) => undo)).toEqual([true, false]);
    expect(ids[0][1]).toBe(ids[1][1]);
  });
});

describe('a UID that is used again', () => {
  const at = (uid) => stored(uid)?.data.label;
  const walk = (undo) => {
    const labels = [];
    while (undo ? history.undo() : history.redo()) labels.push(at('u'));
    return labels;
  };
  const add = (name, options) =>
    state.addAnnotation(measure('u', { label: name }), options);

  it('by a recorded addition keeps the older steps', async () => {
    await open();
    add('A', recorded);
    state.removeAnnotation('u', recorded);
    add('B', recorded);
    for (let round = 0; round < 2; round++) {
      expect(walk(true)).toEqual([undefined, 'A', undefined]);
      expect(walk(false)).toEqual(['A', undefined, 'B']);
    }
  });

  it('by an import without a step ends them, also after the import is gone', async () => {
    await open();
    add('A', recorded);
    state.removeAnnotation('u', recorded);
    add('B');
    state.removeAnnotation('u');
    expect(walk(true)).toEqual([]);
    expect(at('u')).toBeUndefined();
  });

  it('by a recorded edit of that import does not revive them', async () => {
    await open();
    add('A', recorded);
    state.removeAnnotation('u', recorded);
    add('B');
    setAnnotationLabel(stored('u'), undefined, 'C', recorded);
    expect(walk(true)).toEqual(['B']);
    state.removeAnnotation('u');
    expect(walk(false)).toEqual([]);
    expect(walk(true)).toEqual([]);
  });
});

describe('a contour in a segment that does not exist yet', () => {
  const select = (index) =>
    segmentation.segmentIndex.setActiveSegmentIndex(scene.key, index);
  const imported = (record, segmentIndex, annotationUID) => {
    const copy = JSON.parse(JSON.stringify(record));
    copy.annotationUID = annotationUID;
    copy.data.segmentation.segmentIndex = segmentIndex;
    return copy;
  };

  it('creates it in the same step', async () => {
    await open();
    select(5);
    await replays(scene, [
      () => scene.ring([8, 8], 3),
      () => scene.ring([8, 8], 1, { cut: true }),
      () => segmentation.updateSegment(scene.target(5), { label: 'five' }),
    ]);
    expect(scene.state().rows).toEqual([1, 2, 5]);
  });

  it('keeps the handle that a listener took while it was drawn', async () => {
    await open();
    select(5);
    const drag = scene.press([4, 4]);
    const handle = row(5);
    for (const point of scene.circle([6, 6], 3)) drag.move(point);
    drag.release();
    await settled();
    expect(scene.on(0, 5)).toHaveLength(1);
    expect(row(5)).toBe(handle);
  });

  it.each(['Escape', 'a stroke without length', 'a line', 'a cut'])(
    'leaves no segment after %s, and an older one can return',
    async (how) => {
      await open();
      segmentation.addSegment(scene.key, { segmentIndex: 5, label: 'old' });
      segmentation.removeSegment(scene.key, 5);
      select(5);
      const before = scene.state();
      if (how === 'a line')
        scene.draw([4, 5, 6, 7, 8, 7, 6, 5].map((x) => [x, 4]));
      else if (how === 'a cut') scene.ring([8, 8], 3, { cut: true });
      else {
        const drag = scene.press([4, 4]);
        drag.move(how === 'Escape' ? [8, 8] : [4.2, 4]);
        if (how === 'Escape')
          scene.group
            .getToolInstance(Freehand.toolName)
            .cancel(scene.viewport.element);
        drag.release();
      }
      await settled();
      expect(scene.state()).toEqual(before);
      expect(history.undo()).toBe(true);
      expect(label(5)).toBe('old');
    }
  );

  it('leaves no segment after a stroke that is refused when it is complete', async () => {
    await open();
    scene.ring([8, 8], 3);
    await settled();
    const stroke = imported(scene.on(0)[0], 5, 'stroke');
    stroke.data.contour.polyline.length = 2;
    const before = scene.state();
    state.addAnnotation(stroke, { viewport: scene.viewport });
    expect(scene.state().rows).toEqual([1, 2, 5]);
    state.triggerAnnotationCompleted(stroke);
    await settled();
    expect(scene.state()).toEqual(before);
  });

  it('of an import with a step goes again with all its segments', async () => {
    await open();
    scene.ring([8, 8], 3);
    await settled();
    const [source] = scene.on(0);
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { activeSegmentIndex: undefined } },
    ]);
    history.clear();
    const active = () =>
      segmentation.state.getSegmentation(scene.key).activeSegmentIndex;
    await replays(scene, [
      () =>
        state.addAnnotations(
          [
            imported(source, 7, 'x'),
            imported(source, 7, 'y'),
            imported(source, 9, 'z'),
          ],
          recorded
        ),
    ]);
    expect(scene.state().rows).toEqual([1, 2, 7, 9]);
    expect(active()).toBe(7);
    history.undo();
    expect(active()).toBeUndefined();
  });

  it('of an import leaves a segment that the application uses', async () => {
    await open();
    scene.ring([8, 8], 3);
    await settled();
    const [source] = scene.on(0);
    state.addAnnotation(imported(source, 7, 'x'), recorded);
    state.addAnnotation(imported(source, 7, 'later'));
    expect(history.undo()).toBe(true);
    expect(scene.on(0, 7).map((item) => item.annotationUID)).toEqual(['later']);
    expect(history.redo()).toBe(true);
    expect(scene.on(0, 7)).toHaveLength(2);
  });

  it('of an import without a step stays', async () => {
    await open();
    scene.ring([8, 8], 3);
    await settled();
    const { cursor } = history;
    state.addAnnotation(imported(scene.on(0)[0], 7, 'x'));
    expect(scene.state().rows).toEqual([1, 2, 7]);
    expect(history.cursor).toBe(cursor);
  });
});

describe('a recorded addition of a contour', () => {
  it('takes the contours along that were made between it and another one', async () => {
    await open();
    const link = { interpolationUID: 'link' };
    await scene.go(0);
    const first = scene.store(Freehand.toolName, scene.circle([8, 8], 3), {
      z: 0,
      ...link,
    });
    history.clear();
    const last = JSON.parse(JSON.stringify(first));
    Object.assign(last, { annotationUID: 'last', ...link });
    last.data.contour.polyline = dense(corners(4, 12)).map(([x, y]) => [
      x,
      y,
      4,
    ]);
    last.metadata = {
      ...last.metadata,
      ...scene.viewport.getViewReference({ sliceIndex: 4 }),
      sliceIndex: 4,
    };
    state.addAnnotation(last, recorded);
    await scene.go(4);
    // The application lets interpolation run, which is no step.
    state.triggerAnnotationModified(stored('last'));
    await settled();
    const full = scene.state();
    expect(scene.summary()).toBe('0 1* 2* 3* 4');
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(scene.summary()).toBe('0');
      expect(history.redo()).toBe(true);
      expect(scene.state()).toEqual(full);
    }
  });
});

describe('locks', () => {
  it('are held by a sign-off, and skip a lock that is already back', async () => {
    await open();
    segmentation.updateSegment(scene.target(1), { label: 'one' });
    row(2).lock();
    setReadOnly(scene.target(2), true);
    expect(history.undo()).toBe(false);
    setReadOnly(scene.target(2), false);
    // The memo of an application takes the lock away without a step.
    history.push({ restoreMemo: () => row(2).unlock() });
    expect(history.undo()).toBe(true);
    expect(row(2).isLocked).toBe(false);
    expect(history.undo()).toBe(true);
    expect(label(1)).toBe('Segment 1');
    expect(history.canUndo).toBe(false);
  });

  it('of one batch are complete for every listener', async () => {
    await open();
    state.addAnnotations([measure('a'), measure('b')]);
    const { batch } = await import('../src');
    const locks = () => [
      row(1).isLocked,
      annotation.get('a').isLocked,
      annotation.get('b').isLocked,
    ];
    const seen = [];
    const listen = ({ detail }) =>
      seen.push([...locks(), detail.locked, history.cursor]);
    eventTarget.addEventListener(Events.ANNOTATION_LOCK_CHANGE, listen);
    batch(() => {
      row(1).lock();
      annotation.get('a').lock();
      annotation.get('b').lock();
    });
    history.undo();
    history.redo();
    eventTarget.removeEventListener(Events.ANNOTATION_LOCK_CHANGE, listen);
    const on = [true, true, true, ['a', 'b'], 1];
    expect(seen).toEqual([on, [false, false, false, [], 0], on]);
  });
});
