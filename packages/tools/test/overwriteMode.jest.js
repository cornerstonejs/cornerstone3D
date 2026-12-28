import {
  addTool,
  batch,
  context,
  destroy,
  init,
  LabelMapEditWithContourTool as Trace,
  segmentation,
} from '../src';
import { history, openBrushScene, SIZE } from './brushScene';
import { corners, dense, Freehand, openContourScene } from './contourScene';

// The overwrite mode that an application sets while it runs. Every other suite
// for overlaps, locks and previews sets its mode in the same way.
const { getOverwriteMode, modifySegment, modifySegments, setOverwriteMode } =
  segmentation;

describe('the setting', () => {
  // The first scene below starts the tools again.
  afterEach(destroy);

  it('is all without a configuration, and starts with the one of init', () => {
    init();
    expect(getOverwriteMode()).toBe('all');
    destroy();
    init({ segmentation: { overwriteMode: 'visible' } });
    expect(getOverwriteMode()).toBe('visible');
  });

  it('never changes the object of the application, and a new start reads it again', () => {
    const polySeg = { init: jest.fn() };
    const own = Object.freeze({
      addons: Object.freeze({ polySeg }),
      segmentation: Object.freeze({ overwriteMode: 'none' }),
    });
    init(own);
    for (const mode of ['all', 'visible', 'none', 'all']) {
      setOverwriteMode(mode);
      expect(getOverwriteMode()).toBe(mode);
    }
    expect(own.segmentation).toEqual({ overwriteMode: 'none' });
    // Everything else in the configuration still works.
    const { getAddOns } = require('../src/config');
    expect(getAddOns().polySeg).toBe(polySeg);
    // A second init is ignored, as before.
    init({ segmentation: { overwriteMode: 'visible' } });
    expect(getOverwriteMode()).toBe('all');
    destroy();
    init(own);
    expect(getOverwriteMode()).toBe('none');
  });

  it.each([undefined, null, '', 'ALL', 'some', true, {}])(
    'refuses %p and keeps the last mode',
    (value) => {
      init({ segmentation: { overwriteMode: 'none' } });
      expect(() => setOverwriteMode(value)).toThrow(RangeError);
      expect(getOverwriteMode()).toBe('none');
    }
  );

  it('replaces a wrong mode of a saved configuration', () => {
    init({ segmentation: { overwriteMode: 'some' } });
    setOverwriteMode('none');
    expect(getOverwriteMode()).toBe('none');
  });

  it('is no part of a batch, which could not take it back', () => {
    init();
    expect(() => batch(() => setOverwriteMode('none'))).toThrow('batch');
    expect(getOverwriteMode()).toBe('all');
  });
});

let scene;
const at = (x, y) => y * SIZE + x;
const wide = [
  [4, 8],
  [7, 8],
  [11, 8],
];
/** Segment 2 is stored under everything that segment 1 draws below. */
async function open(options) {
  scene = await openBrushScene(options);
  scene.select(2);
  scene.stroke('paint', wide);
  scene.select(1);
  history.clear();
  return scene.state().stored;
}
const stored = () => scene.state().stored;
const accept = () => segmentation.getPreview(scene.viewport).accept();
const switches = [
  ['all', 'none'],
  ['none', 'all'],
];

describe('while the application runs', () => {
  afterEach(() => scene.close());

  it('the next stroke follows it, and Undo and Redo keep what a step did', async () => {
    const before = await open();
    setOverwriteMode('none');
    scene.stroke('paint', wide);
    const shared = stored();
    expect(shared).toEqual({ 1: before[2], 2: before[2] });
    setOverwriteMode('all');
    scene.stroke('paint', wide);
    const taken = stored();
    expect(taken).toEqual({ 1: before[2] });
    for (const mode of ['none', 'all']) {
      setOverwriteMode(mode);
      expect(history.undo()).toBe(true);
      expect(stored()).toEqual(shared);
      expect(history.undo()).toBe(true);
      expect(stored()).toEqual(before);
      // The setting itself is no step.
      expect(history.canUndo).toBe(false);
      expect(history.redo(2)).toBe(true);
      expect(stored()).toEqual(taken);
    }
  });

  it('application edits inherit it, and a mode for one call stays with the call', async () => {
    const before = await open();
    const { imageIds, viewport } = scene;
    const input = { grid: { imageIds }, runs: [at(6, 8), at(9, 8)] };
    const marks = [at(6, 8), at(7, 8), at(8, 8)];
    const kept = { 1: marks, 2: before[2] };
    const taken = { 1: marks, 2: before[2].filter((i) => !marks.includes(i)) };
    const edits = [
      { target: scene.segment(1), operation: 'add', input },
      { target: scene.segment(3), operation: 'remove', input },
    ];
    const add = (options) =>
      modifySegment(scene.segment(1), 'add', input, options);
    for (const [mode, own, expected] of [
      ['none', undefined, kept],
      ['all', undefined, taken],
      ['none', 'all', taken],
      ['all', 'none', kept],
    ]) {
      setOverwriteMode(mode);
      // Without a pane, for a pane, and as a group.
      for (const edit of [
        () => add({ overwriteMode: own }),
        () => add({ overwriteMode: own, viewport }),
        () => modifySegments(edits, { overwriteMode: own }),
      ]) {
        expect(await edit()).toBe(true);
        expect(stored()).toEqual(expected);
        expect(getOverwriteMode()).toBe(mode);
        expect(history.undo()).toBe(true);
        expect(stored()).toEqual(before);
        expect(history.canUndo).toBe(false);
      }
    }
  });

  it('visible follows the eyes of the pane, and an edit needs one', async () => {
    const before = await open();
    setOverwriteMode('visible');
    const eye = scene.segment(2).display.forViewport(scene.viewport);
    eye.setVisible(false);
    scene.stroke('paint', wide);
    expect(stored()).toEqual({ 1: before[2], 2: before[2] });
    eye.setVisible(true);
    scene.stroke('paint', wide);
    expect(stored()).toEqual({ 1: before[2] });
    const input = { grid: { imageIds: scene.imageIds }, runs: [0, 1] };
    await expect(modifySegment(scene.segment(1), 'add', input)).rejects.toThrow(
      'viewport'
    );
  });

  it.each(['all', 'visible', 'none'])(
    'a locked segment keeps its voxels with %s',
    async (mode) => {
      const before = await open();
      scene.segment(2).lock();
      setOverwriteMode(mode);
      scene.stroke('paint', wide);
      expect(stored()).toEqual(before);
    }
  );
});

describe('a gesture keeps the mode of its start', () => {
  afterEach(() => scene.close());
  const pass = (brush, points) => (change) => {
    const drag = scene.press(brush, points[0]);
    change();
    for (const point of points.slice(1)) drag.move(point);
    drag.release();
  };
  const cut = (shape) => (change) => {
    scene.toolOf(shape + 'Scissor').setActiveStrategy('FILL_INSIDE');
    const drag = scene.press(shape + 'Scissor', [6, 6]);
    drag.move([9, 9]);
    change();
    drag.release();
  };
  const gestures = {
    'a drag': pass('paint', wide),
    'a click': pass('paint', [[7, 8]]),
    'a sphere': pass('sphere', wide),
    'an eraser': pass('erase', wide),
    'a preview drag': pass('previewPaint', wide),
    'a preview click': pass('previewPaint', [[7, 8]]),
    'a circle cut': cut('Circle'),
    'a rectangle cut': cut('Rectangle'),
  };

  it.each(
    Object.keys(gestures).flatMap((name) =>
      switches.map(([from, to]) => [name, from, to])
    )
  )('%s, from %s to %s', async (name, from, to) => {
    const result = async (first, next) => {
      const before = await open();
      // The eraser needs something of its own segment.
      if (name === 'an eraser') {
        setOverwriteMode('none');
        scene.stroke('paint', wide);
        history.clear();
      }
      const start = stored();
      setOverwriteMode(first);
      gestures[name](() => setOverwriteMode(next));
      if (segmentation.getPreview(scene.viewport)) {
        const { shown } = scene.state();
        expect(accept()).toBe(true);
        expect(stored()).toEqual(shown);
      }
      const after = stored();
      expect(after).not.toEqual(start);
      expect(getOverwriteMode()).toBe(next);
      while (history.undo());
      expect(stored()).toEqual(start);
      return { before, after };
    };
    const { after: expected } = await result(from, from);
    scene.close();
    const { after: other } = await result(to, to);
    scene.close();
    expect((await result(from, to)).after).toEqual(expected);
    expect(other).not.toEqual(expected);
  });

  it.each(switches)(
    'a stroke that reaches the next image later, from %s to %s',
    async (from, to) => {
      // No volume holds these images, so each one has marks of its own. Only
      // the right half of the second image passes the threshold.
      const options = {
        slices: 3,
        heights: [0, 1, 6],
        value: (x, _y, z) => (z === 0 || x > 8 ? 100 : 900),
      };
      await open(options);
      const onSecond = (index) =>
        (stored()[index] ?? []).filter(
          (i) => i >= SIZE * SIZE && i < 2 * SIZE * SIZE
        ).length;
      await scene.page(1);
      scene.select(2);
      scene.stroke('paint', wide);
      await scene.page(0);
      scene.select(1);
      history.clear();
      const before = onSecond(2);
      setOverwriteMode(from);
      const drag = scene.press('thresholdSphere', [4, 8]);
      drag.move([5, 8]);
      setOverwriteMode(to);
      drag.move([11, 8]);
      drag.release();
      const painted = onSecond(1);
      expect(painted).toBeGreaterThan(0);
      if (from === 'none') expect(onSecond(2)).toBe(before);
      else expect(onSecond(2)).toBeLessThan(before);
      expect(history.undo()).toBe(true);
      expect(history.canUndo).toBe(false);
    }
  );

  it.each(switches)(
    'a trace that fills itself, from %s to %s',
    async (from, to) => {
      scene = await openContourScene({ slices: 1 });
      context
        .forViewport(scene.viewport)
        .configure({ activeSegmentationId: scene.maskKey });
      const select = (index) =>
        segmentation.segmentIndex.setActiveSegmentIndex(scene.maskKey, index);
      select(2);
      scene.stroke('paint', [
        [7, 8],
        [8, 8],
      ]);
      select(1);
      const before = scene.voxels();
      addTool(Trace);
      scene.group.setToolDisabled('paint');
      scene.group.setToolPassive(Freehand.toolName);
      scene.group.addTool(Trace.toolName);
      scene.group.setToolActive(Trace.toolName, {
        bindings: [{ mouseButton: 1 }],
      });
      history.clear();
      setOverwriteMode(from);
      // The outline goes around segment 2.
      const points = dense(corners(2, 14), 3);
      const drag = scene.press(points[0]);
      for (const [n, point] of points.slice(1).entries()) {
        if (n === 5) setOverwriteMode(to);
        drag.move(point);
      }
      drag.release();
      const { 1: painted, 2: left } = scene.voxels();
      expect(painted).toEqual(expect.arrayContaining(before[2]));
      expect(left).toEqual(from === 'none' ? before[2] : undefined);
      expect(history.undo()).toBe(true);
      expect(scene.voxels()).toEqual(before);
    }
  );
});

describe('open work keeps its mode', () => {
  afterEach(() => scene.close());

  it.each(switches)(
    'a proposal from %s to %s, also after Undo, a new layer and a correction',
    async (from, to) => {
      const before = await open();
      setOverwriteMode(from);
      scene.stroke('previewPaint', [
        [3, 8],
        [4, 8],
      ]);
      const { shown } = scene.state();
      expect(shown[2].length < before[2].length).toBe(from === 'all');
      setOverwriteMode(to);
      expect(scene.state().shown).toEqual(shown);
      segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
      expect(scene.state().shown).toEqual(shown);
      scene.segment(2).lock();
      scene.segment(2).unlock();
      expect(scene.state().shown).toEqual(shown);
      expect(accept()).toBe(true);
      expect(stored()).toEqual(shown);
      expect(history.undo()).toBe(true);
      expect(scene.state().shown).toEqual(shown);
      expect(stored()).toEqual(before);
      // A correction is an edit of its own. It follows the new mode, and the
      // stroke below it keeps the old one.
      scene.stroke('previewPaint', [
        [12, 8],
        [13, 8],
      ]);
      const both = scene.state().shown;
      const newer = both[1].filter((i) => !shown[1].includes(i));
      const taken = from === 'all' ? shown[1] : newer;
      expect(newer.some((i) => before[2].includes(i))).toBe(true);
      expect(both[2]).toEqual(before[2].filter((i) => !taken.includes(i)));
      expect(accept()).toBe(true);
      expect(stored()).toEqual(both);
    }
  );

  it.each(
    switches.flatMap(([from, to]) => [
      [from, to, false],
      [from, to, true],
    ])
  )(
    'a running calculation from %s to %s, preview %s',
    async (from, to, preview) => {
      const before = await open();
      setOverwriteMode(from);
      let finish;
      const running = modifySegment(
        scene.segment(1),
        'add',
        ({ mask }) =>
          new Promise((resolve) => (finish = () => resolve(mask.fill(1)))),
        { viewport: scene.viewport, preview }
      );
      setOverwriteMode(to);
      finish();
      expect(await running).toBe(true);
      if (preview) expect(accept()).toBe(true);
      expect(stored()[1]).toHaveLength(SIZE * SIZE);
      expect(stored()[2]).toEqual(from === 'none' ? before[2] : undefined);
    }
  );

  it.each(switches)(
    'a prediction that was asked for under %s and comes under %s',
    async (from, to) => {
      const before = await open();
      const tool = scene.toolOf('previewPaint');
      setOverwriteMode(from);
      const request = tool.prepareMask(scene.viewport);
      setOverwriteMode(to);
      expect(request.publish(new Set(before[2]))).toBe(true);
      const { shown } = scene.state();
      expect(shown[1]).toEqual(before[2]);
      expect(shown[2]).toEqual(from === 'none' ? before[2] : undefined);
      expect(accept()).toBe(true);
      expect(stored()).toEqual(shown);
      // The next one follows the new mode.
      while (history.undo());
      expect(tool.prepareMask(scene.viewport).publish(new Set(before[2]))).toBe(
        true
      );
      expect(scene.state().shown[2]).toEqual(
        to === 'none' ? before[2] : undefined
      );
    }
  );

  it.each(switches)(
    'a session of markers from %s to %s, until it is accepted',
    async (from, to) => {
      const before = await open();
      const under = before[2];
      const [some, more] = [under.slice(0, 20), under.slice(0, 40)];
      const mark = (key, marks) =>
        scene
          .toolOf('previewPaint')
          .prepareMask(scene.viewport, {
            key,
            annotations: [{ id: key }],
            restore() {},
          })
          .publish(new Set(marks));
      const left = (marks, mode) =>
        mode === 'none' ? under : under.filter((i) => !marks.includes(i));
      setOverwriteMode(from);
      expect(mark('A', some)).toBe(true);
      setOverwriteMode(to);
      expect(mark('AB', more)).toBe(true);
      expect(scene.state().shown).toEqual({ 1: more, 2: left(more, from) });
      expect(history.undo()).toBe(true);
      expect(scene.state().shown).toEqual({ 1: some, 2: left(some, from) });
      expect(history.redo()).toBe(true);
      expect(accept()).toBe(true);
      expect(stored()).toEqual({ 1: more, 2: left(more, from) });
      while (history.undo());
      history.clear();
      expect(mark('C', some)).toBe(true);
      expect(scene.state().shown).toEqual({ 1: some, 2: left(some, to) });
    }
  );

  it('a hover of the old mode goes, and takes no step', async () => {
    const before = await open();
    scene.hover('previewPaint', [7, 8]);
    expect(scene.state().shown).not.toEqual(before);
    setOverwriteMode('all');
    expect(scene.state().shown).not.toEqual(before);
    setOverwriteMode('none');
    expect(scene.state().shown).toEqual(before);
    expect(history.canUndo).toBe(false);
    scene.stroke('previewPaint', [[7, 8]]);
    expect(stored()[2]).toEqual(before[2]);
  });
});
