import { cache, eventTarget } from '@cornerstonejs/core';
import { display, Enums, segmentation } from '../src';
import { draftFor } from '../src/display/draft';
import { prepareMask } from '../src/display/maskPreview';
import { proposalsOf } from '../src/display/proposals';
import { segmentationEntry } from '../src/stateManagement/records';
import { openBrushScene, SIZE } from './brushScene';
import { actionsOf, performer, random } from './editTimelineRandom';
import {
  changed,
  closeScene,
  history,
  imageOf,
  layerCount,
  openScene,
  pane,
  segment,
  segmentationId,
  shown,
  voxels,
} from './labelmapScene';

// Undo and Redo of a group run its members one by one. A step of the
// application among them can throw, or refuse when its turn comes. Then the
// others go back, and nothing may be different from before the press: not the
// proposals, not their pictures, and not the requests that still run.

const count = Number(process.env.SEEDS ?? 10);
const first = Number(process.env.FIRST_SEED ?? 1);
// These lost a part of a proposal: 12 in Redo, the others in Undo.
const KNOWN = [12, 27, 55];
jest.setTimeout(Math.max(30000, count * 1000));

const { getPreview, helpers, modifySegment } = segmentation;
const FAILURE = 'the application failed';
let fails = false;
/** The step of the application. The checks before the press know nothing. */
const application = (how) =>
  history.push({
    canRestore: (_undo, presence) =>
      !!presence || !(fails && how === 'refuses'),
    restoreMemo() {
      if (fails && how === 'throws') throw new Error(FAILURE);
    },
  });
function press(undo, how) {
  const { length } = history.entries;
  const go = () => (undo ? history.undo() : history.redo());
  fails = true;
  try {
    if (how === 'throws') expect(go).toThrow(FAILURE);
    else expect(go()).toBe(false);
  } finally {
    fails = false;
  }
  // Only a broken step leaves the list.
  expect(history.entries).toHaveLength(length - Number(how === 'throws'));
}
async function group(...members) {
  history.startGroupRecording();
  for (const member of members) await member();
  history.endGroupRecording();
}

const WAYS = ['throws', 'refuses'];

describe.each([1, 2])('with %i time points', (groups) => {
  let viewport;
  beforeEach(() => {
    openScene({ groups, segments: { 1: ['A', 1], 2: ['A', 2] } });
    viewport = pane('pane', groups > 1 ? groups : undefined);
  });
  afterEach(closeScene);
  const propose = () =>
    modifySegment(segment(1), 'add', imageOf([1, 2]), {
      viewport,
      preview: true,
    });
  const move = () => helpers.moveSegmentToPrivateLabelmap(segmentationId, 1);
  const look = () => ({
    shown: shown(groups),
    stored: voxels(groups),
    layers: layerCount(),
  });

  describe.each(WAYS)('and a step of the application that %s', (how) => {
    /** The proposal shows, works, and history goes on around it. */
    function goesOn(before) {
      expect(look()).toEqual(before);
      expect(changed).not.toHaveBeenCalled();
      expect(getPreview(viewport).accept()).toBe(true);
      expect(voxels(groups)).toEqual({ 1: [1, 2] });
      expect(history.undo()).toBe(true);
      expect(look()).toEqual(before);
      expect(getPreview(viewport).reject()).toBe(true);
      expect(shown(groups)).toEqual({});
    }

    it('Undo leaves a proposal where its segment is', async () => {
      await group(() => application(how), propose, move);
      const before = look();
      expect(before).toEqual({ shown: { 1: [1, 2] }, stored: {}, layers: 2 });
      changed.mockClear();
      press(true, how);
      goesOn(before);
    });

    it('Redo does too', async () => {
      await propose();
      await group(
        // A move belongs to the step before it, here in the group.
        () => history.push({ restoreMemo() {} }),
        move,
        () => getPreview(viewport).reject(),
        () => application(how)
      );
      expect(history.undo()).toBe(true);
      const before = look();
      expect(before).toEqual({ shown: { 1: [1, 2] }, stored: {}, layers: 1 });
      changed.mockClear();
      press(false, how);
      goesOn(before);
    });

    it('Redo still knows which proposal it decides about', async () => {
      await propose();
      await group(
        () => getPreview(viewport).accept(),
        () => application(how)
      );
      expect(history.undo()).toBe(true);
      press(false, how);
      display.cancel({ collectionId: 'default' });
      expect(shown(groups)).toEqual({});
      expect(history.redo()).toBe(false);
      expect(voxels(groups)).toEqual({});
    });

    it('a handle of the application stays valid', async () => {
      await group(() => application(how), propose);
      const handle = getPreview(viewport);
      press(true, how);
      expect(handle.accept()).toBe(true);
      expect(voxels(groups)).toEqual({ 1: [1, 2] });
    });

    it('a result that is still calculated arrives', async () => {
      await group(() => application(how), propose);
      let finish;
      const result = modifySegment(
        segment(2),
        'add',
        () => new Promise((resolve) => (finish = resolve)),
        { viewport, preview: true }
      );
      await Promise.resolve();
      press(true, how);
      finish(imageOf([5]).data);
      expect(await result).toBe(true);
      expect(shown(groups)).toEqual({ 2: [5] });
    });
  });

  it('a second step of the application that cannot go back takes no proposal along', async () => {
    const stubborn = () =>
      history.push({
        restoreMemo(undo) {
          if (fails && !undo) throw new Error('nor does it come back');
        },
      });
    await group(() => application('throws'), stubborn, propose, move);
    const before = look();
    press(true, 'throws');
    expect(look()).toEqual(before);
    expect(getPreview(viewport).accept()).toBe(true);
    expect(voxels(groups)).toEqual({ 1: [1, 2] });
  });
});

/** A model that answers to the markers of a pane. */
function modelOf(scene) {
  /** The markers that the pane has now. */
  const markers = new Set();
  const restore = jest.fn((enter, leave) => {
    for (const { id } of leave ?? []) markers.delete(id);
    for (const { id } of enter) markers.add(id);
  });
  return {
    markers,
    restore,
    ask(key, page = 0) {
      const { labelmaps, segmentBindings } = segmentation.state.getSegmentation(
        scene.key
      ).representationData.Labelmap;
      const binding = segmentBindings[1];
      const { imageIds, referencedImageIds } =
        labelmaps[binding?.labelmapId] ?? {};
      const imageId =
        imageIds?.[referencedImageIds.indexOf(scene.imageIds[page])];
      if (!imageId) return;
      const source = () => ({
        draft: draftFor({
          viewport: scene.viewport,
          target: { segmentationId: scene.key, segmentIndex: 1 },
          imageId,
          pixels: cache.getImage(imageId).voxelManager,
        }),
        segmentationImageData: { worldToIndex: (point) => point },
      });
      const annotations = [...key].map((id) => ({ annotationUID: id, id }));
      // The user has placed them.
      for (const id of key) markers.add(id);
      return prepareMask(scene.viewport, source, { key, annotations, restore });
    },
  };
}

describe('with real brushes', () => {
  let scene;
  afterEach(() => scene.close());
  const line = [
    [5, 5],
    [7, 5],
  ];

  describe.each(WAYS)('and a step of the application that %s', (how) => {
    it('Undo keeps what an application stored out of the proposal', async () => {
      scene = await openBrushScene({ segments: { 1: {}, 2: {} } });
      scene.select(1);
      await group(
        () => application(how),
        () => scene.stroke('previewPaint', line)
      );
      expect(getPreview(scene.viewport).accept()).toBe(true);
      const [voxel] = scene.state().stored[1];
      scene.pixels().setAtIndex(voxel, 2);
      expect(history.undo()).toBe(true);
      const before = scene.state();
      expect(before.shown[1]).not.toContain(voxel);
      press(true, how);
      expect(scene.state()).toEqual(before);
      // Accept would otherwise take the voxel from the application.
      expect(getPreview(scene.viewport).accept()).toBe(true);
      expect(scene.pixels().getAtIndex(voxel)).toBe(2);
    });

    it('Redo shows what was there, also where an application wrote since', async () => {
      scene = await openBrushScene({ segments: { 1: {}, 2: {} } });
      scene.select(1);
      scene.stroke('previewPaint', line);
      await group(
        () => getPreview(scene.viewport).accept(),
        () => application(how)
      );
      expect(history.undo()).toBe(true);
      const [voxel] = scene.state().pending[0][1];
      scene.pixels().setAtIndex(voxel, 2);
      const before = scene.state();
      press(false, how);
      expect(scene.state()).toEqual(before);
    });

    it('Redo lets a request of the model go on', async () => {
      scene = await openBrushScene({ segments: { 1: {}, 2: {} } });
      const { ask, restore } = modelOf(scene);
      scene.select(1);
      expect(ask('A').publish(new Set([1, 2]))).toBe(true);
      await group(
        () => getPreview(scene.viewport).reject(),
        () => application(how)
      );
      expect(history.undo()).toBe(true);
      const late = ask('AB');
      restore.mockClear();
      press(false, how);
      expect(restore).not.toHaveBeenCalled();
      expect(scene.shown()).toEqual({ 1: [1, 2] });
      expect(late.publish(new Set([3]))).toBe(true);
      expect(scene.shown()).toEqual({ 1: [3] });
      expect(history.undo()).toBe(true);
      expect(scene.shown()).toEqual({ 1: [1, 2] });
    });
  });
});

const USER = ['paint', 'erase', 'preview', 'preview', 'previewErase', 'click'];
const APPLICATION = [
  ...['edit', 'predict', 'predict', 'add', 'remove', 'copy', 'clear'],
  ...['move', 'move', 'move', 'lock', 'first'],
];
const KINDS = [
  ...[...USER, 'cut', ...APPLICATION],
  ...['answer', 'answer', 'accept', 'accept', 'reject', 'reject'],
];

/**
 * Strokes, edits, results and decisions in any order, some of them in a group
 * with a step of the application. Then comes the press, unless `how` is
 * missing, and what the user can do next. Returns everything there is to see.
 */
async function play(seed, { mode, phases, undo, how }) {
  const slices = 2;
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const scene = await openBrushScene({ slices, phases });
  scene.setMode(mode);
  const { ask, markers } = modelOf(scene);
  const page = int(slices * phases);
  await scene.page(page);
  let serial = 0;
  const run = {
    ...performer(scene, { slices, phases }),
    answer({ points: [[x, y]] }) {
      const own = Array.from({ length: 6 }, (_, i) => y * SIZE + x + i);
      const request = ask(String.fromCharCode(97 + serial++), page);
      // A lock can refuse the result.
      if (request && !request.publish(new Set(own))) request.cancel();
    },
  };
  const proposals = () => [...proposalsOf(segmentationEntry(scene.key))];
  /** The same strokes and requests, and not only equal ones. */
  const identity = () =>
    proposals().flatMap((item) => [item.pending, ...item.strokes]);
  const look = () =>
    JSON.stringify([scene.state(), scene.picture(), [...markers].sort()]);
  const { SEGMENTATION_DATA_MODIFIED } = Enums.Events;
  const heard = jest.fn();
  const seen = [];
  try {
    for (const action of actionsOf(seed, 1 + int(5), KINDS))
      await run[action.kind](action);
    // Often the segment of an action moves to another layer right after it.
    const members = actionsOf(seed + 0.5, 2 + int(3), KINDS)
      .flatMap((action) =>
        int(2) ? [action, { ...action, kind: 'move' }] : [action]
      )
      .map((action) => () => run[action.kind](action));
    members.splice(int(members.length + 1), 0, () => application(how));
    await group(...members);
    const { rows } = scene.state();
    if (!undo) expect(history.undo()).toBe(true);
    // Undo of Accept opens a proposal without what an application stored since.
    else if (int(2) && getPreview(scene.viewport)?.accept()) {
      const [[index, [voxel]] = [0, []]] = Object.entries(scene.state().stored);
      const other = rows.find((item) => item !== Number(index));
      if (voxel !== undefined && other) scene.write(other, voxel);
      expect(history.undo()).toBe(true);
    }
    // Neither is a step, so both can be there when the press comes. A segment
    // that Redo deletes is left out. Its new voxels end the step, and its
    // request goes with it. Undo takes a request back first.
    const [row] = scene.state().rows.filter((index) => rows.includes(index));
    if (row && int(2)) scene.write(row, int(SIZE * SIZE * slices));
    const request = !undo && row === 1 && int(2) ? ask('XY', page) : undefined;
    seen.push(look());
    const objects = identity();
    eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, heard);
    if (how) press(undo, how);
    expect(heard).not.toHaveBeenCalled();
    seen.push(look());
    const now = identity();
    expect(now).toHaveLength(objects.length);
    now.forEach((item, n) => expect(item === objects[n]).toBe(true));
    seen.push(request?.publish(new Set([0, 1])), look());
    seen.push(getPreview(scene.viewport)?.accept(), look());
    // The broken step is gone, and so its neighbors lost their place.
    if (how !== 'throws')
      for (const back of [true, true, false, false])
        seen.push(back ? history.undo() : history.redo(), look());
  } finally {
    eventTarget.removeEventListener(SEGMENTATION_DATA_MODIFIED, heard);
    scene.close();
  }
  return seen;
}

it.each(
  [1, 2].flatMap((phases) =>
    ['all', 'none'].flatMap((mode) =>
      [true, false].map((undo) => [undo ? 'Undo' : 'Redo', mode, phases, undo])
    )
  )
)(
  `${count} random groups are the same after a failed %s, with overwriteMode %s and %i phases`,
  async (_name, mode, phases, undo) => {
    const seeds = Array.from({ length: count }, (_, n) => first + n);
    for (const seed of new Set([...KNOWN, ...seeds])) {
      const seen = await play(seed, { mode, phases, undo });
      for (const how of WAYS) {
        const after = await play(seed, { mode, phases, undo, how });
        // The failed press changes nothing, also for what comes next.
        const same = seen.slice(0, after.length);
        expect([seed, how, ...after]).toEqual([seed, how, ...same]);
      }
    }
  }
);
