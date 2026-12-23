import { segmentation } from '../src';
import { history, openBrushScene, SIZE } from './brushScene';

/** Mulberry32, so that a seed names a sequence. */
export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Actions as data, so a failing sequence can be cut down and replayed. */
export function actionsOf(seed, length, kinds) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const action = (nested) => {
    let kind = kinds[int(kinds.length)];
    if (nested && ['undo', 'redo', 'group', 'convert'].includes(kind))
      kind = 'paint';
    return {
      kind,
      segment: int(6),
      points: Array.from({ length: 2 + int(2) }, () => [
        2 + int(12),
        2 + int(12),
      ]),
      ...(kind === 'group'
        ? { actions: Array.from({ length: 2 + int(2) }, () => action(true)) }
        : {}),
    };
  };
  return Array.from({ length }, () => action(false));
}

/** Two images of a box around the first point. */
function boxAt([[x, y]], width = 3) {
  return ({ mask }) => {
    mask.fill(0);
    for (let z = 0; z < 2; z++)
      for (let j = y; j < Math.min(SIZE, y + width); j++)
        for (let i = x; i < Math.min(SIZE, x + width); i++)
          mask[(z * SIZE + j) * SIZE + i] = 1;
    return mask;
  };
}

/**
 * Run the actions on real brushes, segments and previews. Undo has to give
 * every earlier state back, and Redo every later one. Each action that changes
 * something is exactly one step. Returns the first difference.
 */
export async function play(
  actions,
  { mode = 'all', slices = 2, value, inspect } = {}
) {
  const scene = await openBrushScene({ slices, value });
  scene.setMode(mode);
  const { key, viewport } = scene;
  const rows = () => scene.state().rows;
  const pick = ({ segment }) => rows()[segment % rows().length];
  const select = (action) => {
    const index = pick(action);
    if (index && segmentation.get(key).activeSegmentIndex !== index)
      scene.select(index);
    return index;
  };
  const stroke = (name, points) => (action) =>
    select(action) && scene.stroke(name, points(action));
  const all = ({ points }) => points;
  const predict = (options) => (action) =>
    pick(action) &&
    segmentation.modifySegment(
      scene.segment(pick(action)),
      action.segment % 2 ? 'set' : 'add',
      // A finished image is stored before the call returns, also in a group.
      {
        grid: gridOf(slices),
        data: boxAt(action.points)({
          mask: new Uint8Array(SIZE * SIZE * 2),
        }).slice(0, SIZE * SIZE * slices),
      },
      { viewport, ...options }
    );
  const open = () => segmentation.getPreview(viewport);
  const run = {
    paint: stroke('paint', all),
    erase: stroke('erase', all),
    sphere: stroke('sphere', all),
    eraseSphere: stroke('eraseSphere', all),
    threshold: stroke('threshold', all),
    dynamic: stroke('dynamic', all),
    center: stroke('center', all),
    island: stroke('island', all),
    previewIsland: stroke('previewIsland', all),
    cut: (action) =>
      select(action) &&
      scene.cut(
        ['Circle', 'Rectangle', 'Sphere'][action.segment % 3],
        action.points.slice(0, 2),
        action.segment % 2 ? 'FILL_INSIDE' : 'ERASE_INSIDE'
      ),
    // The first stroke on a number without a segment creates it, or waits there
    // for a decision while other segments are selected. Several can wait.
    first: (action) => {
      const { pending } = scene.state();
      const taken = [...rows(), ...pending.map(([index]) => index)];
      scene.select(Math.max(0, ...taken) + 1);
      const name = action.segment % 2 ? 'paint' : 'previewPaint';
      const click = action.segment % 3 ? all(action).slice(0, 1) : all(action);
      scene.stroke(name, click);
    },
    preview: stroke('previewPaint', all),
    previewErase: stroke('previewErase', all),
    click: stroke('previewPaint', ({ points }) => points.slice(0, 1)),
    fill: (action) => select(action) && scene.fill(...action.points[0]),
    accept: () => open()?.accept(),
    reject: () => open()?.reject(),
    predict: predict({ preview: true }),
    edit: predict({}),
    add: () => segmentation.addSegment(key),
    remove: (action) =>
      rows().length > 1 && segmentation.removeSegment(key, pick(action)),
    copy: (action) =>
      pick(action) &&
      segmentation.copySegment({
        from: { segmentationId: key, segmentIndex: pick(action) },
        to: {
          segmentationId: key,
          segmentIndex:
            action.segment % 3
              ? undefined
              : pick({ segment: action.points[0][0] }),
        },
      }),
    clear: (action) =>
      pick(action) && segmentation.helpers.clearSegmentValue(key, pick(action)),
    move: (action) =>
      pick(action) &&
      segmentation.helpers.moveSegmentToPrivateLabelmap(key, pick(action)),
    // Undo of Accept leaves out what a later lock blocked, so lock without one.
    lock: (action) => {
      const row = !open() && scene.segment(pick(action));
      return row && (row.locked ? row.unlock() : row.lock());
    },
    convert: ({ segment }) =>
      segment % 2
        ? segmentation.helpers.convertStackToVolumeLabelmap({
            segmentationId: key,
          })
        : segmentation.helpers.convertVolumeToStackLabelmap({
            segmentationId: key,
            options: { removeOriginal: true },
          }),
    group: async ({ actions: members }) => {
      history.startGroupRecording();
      try {
        for (const member of members) run[member.kind](member);
      } finally {
        history.endGroupRecording();
      }
    },
  };
  // The steps themselves are private. Their count is what this test is about.
  const steps = () => history.cursor;
  // With overlap a layer move can uncover a pending voxel.
  const look = () => scene.state({ picture: mode === 'all' });
  const states = [look()];
  const text = JSON.stringify;
  let problem;
  const compare = (label, position) => {
    if (steps() !== position) problem = `${label}: ${steps()} steps`;
    else if (text(look()) !== text(states[position]))
      problem = `${label}: another state than after step ${position}`;
    return !problem;
  };
  const walk = (undo) => {
    const position = steps() + (undo ? -1 : 1);
    if (position < 0 || position >= states.length) return true;
    const moved = undo ? history.undo() : history.redo();
    const label = `${undo ? 'undo' : 'redo'} to ${position} (${moved})`;
    return compare(label, position);
  };
  try {
    for (const [n, action] of actions.entries()) {
      if (action.kind === 'undo' || action.kind === 'redo') {
        if (!walk(action.kind === 'undo')) break;
        continue;
      }
      const before = steps();
      await run[action.kind](action);
      const label = `${n} ${action.kind}`;
      if (steps() !== before) {
        states.length = before + 1;
        states.push(look());
        if (!compare(label, before + 1)) break;
        continue;
      }
      // A move without a step of its own still ends redo.
      if (!history.canRedo) states.length = before + 1;
      if (!compare(label, before)) break;
    }
    for (let round = 0; round < 2 && !problem; round++) {
      while (steps() < states.length - 1 && walk(false));
      while (!problem && steps() > 0 && walk(true));
      if (!problem && history.canUndo) problem = 'a step without an effect';
      while (!problem && steps() < states.length - 1 && walk(false));
      if (!problem && history.canRedo) problem = 'a redo without an effect';
    }
  } catch (error) {
    problem = error.stack;
  } finally {
    if (problem) inspect?.(scene, states[steps()]);
    scene.close();
  }
  return problem;
}

const gridOf = (slices) => ({
  dimensions: [SIZE, SIZE, slices],
  origin: [0, 0, 0],
  spacing: [1, 1, 1],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
});

/** Drop actions while the sequence still fails. */
export async function shorten(actions, options) {
  let list = actions;
  for (let n = list.length - 1; n >= 0; n--) {
    const rest = list.filter((_, i) => i !== n);
    if (await play(rest, options)) list = rest;
  }
  return { actions: list, problem: await play(list, options) };
}
