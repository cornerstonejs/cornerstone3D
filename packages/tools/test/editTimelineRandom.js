import { segmentation } from '../src';
import { setReadOnly } from '../src/stateManagement/records';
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
    if (nested && ['undo', 'redo', 'group', 'convert', 'page'].includes(kind))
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

/** What each action does to a scene. `report` hears of a broken rule. */
export function performer(
  scene,
  { slices, phases = 1, count },
  report = () => {}
) {
  const { key, viewport } = scene;
  const rows = () => scene.state().rows;
  // With many segments, the first and the last ones are of interest.
  const pick = ({ segment }) =>
    count && segment > 2
      ? rows().at(segment - 6)
      : rows()[segment % rows().length];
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
  let page = 0;
  /** A decision is about one time point. */
  const decided = (state) => {
    const size = SIZE * SIZE * slices;
    const phase = Math.floor(page / slices);
    return JSON.stringify(
      Object.entries(state)
        .map(([index, own]) => [
          index,
          own.filter((voxel) => Math.floor(voxel / size) === phase),
        ])
        .filter(([, own]) => own.length)
    );
  };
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
    accept: () => {
      const expected = decided(scene.picture());
      if (open()?.accept() && decided(scene.state().stored) !== expected)
        report('Accept stored something else than the panes showed');
    },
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
    lock: (action) => {
      const row = scene.segment(pick(action));
      return row && (row.isLocked ? row.unlock() : row.lock());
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
    // None of the others is a step of the user.
    evict: () => scene.dropVolumes(),
    page: ({ segment }) => {
      page = segment % (slices * phases);
      return scene.page(page);
    },
  };
  return run;
}

/**
 * Run the actions on real brushes, segments and previews. Undo has to give
 * every earlier state back, and Redo every later one. Each action that changes
 * something is exactly one step. Returns the first difference.
 *
 * A `capacity` limits the history, and `count` segments fill the labels of the
 * mask, which has three without it. An action `write` comes from the
 * application. It uses the second image, where a stroke on the first one never
 * gets, and Undo and Redo never touch it there.
 */
export async function play(
  actions,
  { mode = 'all', slices = 2, value, phases, capacity, count, inspect } = {}
) {
  const segments =
    count &&
    Object.fromEntries(Array.from({ length: count }, (_, n) => [n + 1, {}]));
  const scene = await openBrushScene({ slices, value, phases, segments });
  scene.setMode(mode);
  if (capacity) history.size = capacity;
  let problem;
  const run = performer(scene, { slices, phases, count }, (text) => {
    problem ??= text;
  });
  /** The segment of each voxel that the application wrote. */
  const written = new Map();
  run.write = ({ segment, points: [[x, y]] }) => {
    const index = 1 + (segment % 3);
    const voxel = (SIZE + y) * SIZE + x;
    // With one label for a voxel, another layer would keep its own.
    if (written.has(voxel)) return;
    written.set(voxel, index);
    scene.write(index, voxel);
  };
  /** The scene, and the voxels of the application apart from it. */
  const split = (state) => {
    const own = {};
    const apart = (voxels) =>
      Object.fromEntries(
        Object.entries(voxels).flatMap(([index, list]) => {
          const rest = list.filter((voxel) => !written.has(voxel));
          for (const voxel of list)
            if (written.has(voxel)) (own[voxel] ??= []).push(Number(index));
          return rest.length ? [[index, rest]] : [];
        })
      );
    return [
      { ...state, stored: apart(state.stored), shown: apart(state.shown) },
      own,
    ];
  };
  /** Steps that a small history has forgotten. */
  let dropped = 0;
  // The steps themselves are private. Their count is what this test is about.
  const steps = () => dropped + history.cursor;
  /** A layer that comes along later is not the first member of the step. */
  const latest = () => [history.entries[history.cursor - 1]].flat()[0];
  const look = () => split(scene.state())[0];
  const states = [look()];
  const text = JSON.stringify;
  const compare = (label, position) => {
    const [state, own] = split(scene.state());
    if (problem) problem = `${label}: ${problem}`;
    else if (steps() !== position) problem = `${label}: ${steps()} steps`;
    else if (text(state) !== text(states[position]))
      problem = `${label}: another state than after step ${position}`;
    // Once in the stored voxels, and once in what the panes show.
    else if (
      [...written].some(
        ([voxel, index]) => text(own[voxel]) !== text([index, index])
      )
    )
      problem = `${label}: a voxel of the application is gone`;
    return !problem;
  };
  const walk = (undo) => {
    const position = steps() + (undo ? -1 : 1);
    if (position < dropped || position >= states.length) return true;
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
      const newest = latest();
      await run[action.kind](action);
      const label = `${n} ${action.kind}`;
      const full = history.cursor === history.size;
      if (full && steps() === before && latest() !== newest) dropped++;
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
      while (!problem && steps() > dropped && walk(true));
      if (!problem && history.canUndo) problem = 'a step without an effect';
      while (!problem && steps() < states.length - 1 && walk(false));
      if (!problem && history.canRedo) problem = 'a redo without an effect';
    }
  } catch (error) {
    problem = error.stack;
  } finally {
    if (problem) inspect?.(scene, states[steps()]);
    scene.close();
    history.size = 50;
  }
  return problem;
}

/**
 * The same actions while the application writes anywhere, also under pending
 * marks. The steps cannot give such states back exactly. These rules hold: the
 * panes show what Accept would store at any time, a decision and its Undo give
 * the same scene back, and Undo of everything keeps the voxels where the
 * application wrote last.
 */
export async function playWrites(
  actions,
  { mode = 'all', slices = 2, value } = {}
) {
  const scene = await openBrushScene({ slices, value });
  scene.setMode(mode);
  const run = performer(scene, { slices });
  const text = JSON.stringify;
  /** What the application wrote last, as `segment:voxel`. */
  const last = new Map();
  /** Every voxel that a segment ever had. */
  const known = new Set();
  const namesOf = (stored) =>
    Object.entries(stored).flatMap(([index, own]) =>
      own.map((voxel) => `${index}:${voxel}`)
    );
  const holds = (stored, name) => {
    const [index, voxel] = name.split(':').map(Number);
    return !!stored[index]?.includes(voxel);
  };
  run.write = ({ segment, points: [[x, y], [z]] }) => {
    const rows = scene.state().rows;
    const index = rows[segment % rows.length];
    const voxel = ((z % slices) * SIZE + y) * SIZE + x;
    const name = `${index}:${voxel}`;
    const { stored } = scene.state();
    const value = !holds(stored, name);
    scene.write(index, voxel, value);
    // It can replace what it wrote before.
    const now = scene.state().stored;
    forget(stored, now);
    // A voxel that comes back looks like the one that an earlier step made.
    last.set(name, value && known.has(name) ? undefined : value);
  };
  /** The application protects a segment, or gives it free again. */
  run.protect = ({ segment: n }) => {
    const { rows } = scene.state();
    const target = {
      segmentationId: scene.key,
      segmentIndex: rows[n % rows.length],
    };
    if (!target.segmentIndex) return;
    const { isReadOnly } = scene.segment(target.segmentIndex);
    setReadOnly(target, !isReadOnly);
  };
  const release = () => {
    for (const segmentIndex of scene.state().rows)
      setReadOnly({ segmentationId: scene.key, segmentIndex }, false);
  };
  /** A later change of a voxel counts, and not the write before it. */
  const forget = (before, after) => {
    for (const name of last.keys())
      if (holds(before, name) !== holds(after, name)) last.set(name);
  };
  function decide() {
    const before = text(scene.state());
    const expected = text(scene.picture());
    if (!segmentation.getPreview(scene.viewport)?.accept()) return;
    const accepted = text(scene.state());
    if (text(scene.state().stored) !== expected)
      return 'Accept stored something else than the panes showed';
    if (!history.undo() || text(scene.state()) !== before)
      return 'Undo of Accept gave another proposal back';
    if (!history.redo() || text(scene.state()) !== accepted)
      return 'Redo of Accept stored something else';
    if (!history.undo() || text(scene.state()) !== before)
      return 'the second Undo of Accept gave another proposal back';
  }
  let problem;
  try {
    for (const [n, action] of actions.entries()) {
      const { stored } = scene.state();
      await run[action.kind](action);
      const now = scene.state().stored;
      if (action.kind !== 'write') forget(stored, now);
      for (const name of namesOf(now)) known.add(name);
      problem = decide();
      if (problem) problem = `${n} ${action.kind}: ${problem}`;
      if (problem) break;
    }
    if (!problem) {
      release();
      while (history.undo());
      const { stored } = scene.state();
      for (const [name, value] of last)
        if (value !== undefined && holds(stored, name) !== value)
          problem = `Undo changed ${name}, which the application wrote`;
      while (history.redo());
      while (history.undo());
    }
  } catch (error) {
    problem = error.stack;
  } finally {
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
export async function shorten(actions, options, run = play) {
  let list = actions;
  for (let n = list.length - 1; n >= 0; n--) {
    const rest = list.filter((_, i) => i !== n);
    if (await run(rest, options)) list = rest;
  }
  return { actions: list, problem: await run(list, options) };
}
