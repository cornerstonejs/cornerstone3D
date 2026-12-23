import { cache } from '@cornerstonejs/core';
import { segmentation } from '../src';
import {
  getLabelmaps,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import { getDynamicLabelmapGroups } from '../src/stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { random } from './editTimelineRandom';
import {
  closeScene,
  grid,
  history,
  imagePixels,
  openScene,
  refused,
  segment,
  segmentationId,
  voxels,
} from './labelmapScene';

// Random edits of whole segments on every kind of storage, against a model
// that knows no layers: a set of voxels for each segment. Each action is one
// step, a change of storage is none, and Undo and Redo give every state back.

const SLICES = 2;
const SIZE = 16;
const { helpers } = segmentation;
const mask = () => masks.getSegmentation(segmentationId);
const labelmap = () => mask().representationData.Labelmap;

const SCENES = {
  'one layer': {
    layers: { A: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2] },
  },
  'overlapping layers': {
    layers: { A: undefined, C: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
  },
  'a layer for some slices': {
    layers: { A: undefined, C: [1] },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
  },
  'several images for a slice': {
    layers: { A: undefined, B: [1], C: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] },
    merge: true,
  },
};

function open({ merge, ...scene }, groups) {
  openScene({ ...scene, slices: SLICES, groups });
  if (!merge) return;
  const { labelmaps } = labelmap();
  const { A, B } = labelmaps;
  A.imageIds = [...A.imageIds, ...B.imageIds];
  A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
  delete labelmaps.B;
}

/** What the images of the mask store, as `group * 100 + voxel`. */
function stored(groups) {
  const result = Object.fromEntries(
    Object.keys(mask().segments).map((index) => [index, []])
  );
  for (let group = 1; group <= groups; group++)
    for (const [index, own] of Object.entries(voxels(group)))
      result[index].push(...[...new Set(own)].map((i) => group * 100 + i));
  return result;
}

/** A volume that a pane draws shows what the images store. */
function checkVolumes() {
  for (const layer of getLabelmaps(mask())) {
    const volume = getOrCreateLabelmapVolume(layer);
    if (!volume) return 'no volume for ' + layer.labelmapId;
    const parts = volume.isDynamicVolume?.()
      ? getDynamicLabelmapGroups(volume)
      : [volume];
    for (const { voxelManager, imageIds } of parts)
      for (const [k, imageId] of imageIds.entries()) {
        const { referencedImageId: reference } = cache.getImage(imageId);
        const images = layer.imageIds
          .filter((_, n) => layer.referencedImageIds[n] === reference)
          .map((id) => cache.getImage(id).voxelManager);
        for (let i = 0; i < SIZE; i++) {
          const labels = images.map((image) => image.getAtIndex(i));
          const shown = voxelManager.getAtIndex(k * SIZE + i);
          if (shown !== (labels.findLast(Boolean) ?? 0))
            return `${imageId} shows ${shown} for ${labels}`;
        }
      }
  }
}

function actionsOf(seed, length, kinds) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const action = (nested) => {
    let kind = kinds[int(kinds.length)];
    if (nested && ['undo', 'redo', 'group', 'convert', 'purge'].includes(kind))
      kind = 'edit';
    const start = int(SLICES * SIZE - 6);
    return {
      kind,
      segment: int(6),
      other: int(6),
      group: 1 + int(2),
      run: [start, start + 1 + int(5)],
      ...(kind === 'group'
        ? { actions: Array.from({ length: 2 + int(2) }, () => action(true)) }
        : {}),
    };
  };
  return Array.from({ length }, () => action(false));
}

async function play(actions, scene, groups) {
  open(scene, groups);
  // Segment index to its voxels. The order of the rows is part of the state.
  let model = new Map(Object.keys(scene.segments).map((i) => [+i, new Set()]));
  const locked = new Set();
  if (scene.merge) {
    // Voxels of one segment on both images of a slice.
    imagePixels('A', 1).setAtIndex(0, 1);
    imagePixels('B', 1).setAtIndex(1, 1);
    imagePixels('B', 1).setAtIndex(2, 2);
    model.get(1).add(116).add(117);
    model.get(2).add(118);
  }
  const pick = (n) => [...model.keys()][n % model.size];
  /** A layer for some slices has another grid, and no place for the others. */
  const isSparse = (index) => {
    const { labelmaps, segmentBindings } = labelmap();
    const { imageIds } = labelmaps[segmentBindings[index].labelmapId];
    return imageIds.length < SLICES * groups;
  };
  const phaseOf = ({ group }) => (groups > 1 ? Math.min(group, groups) : 1);
  const chosen = (action) => (groups > 1 ? phaseOf(action) : undefined);
  const heldByLock = (voxel, except) =>
    [...locked].some((i) => i !== except && model.get(i)?.has(voxel));
  const run = {
    add() {
      const index = segmentation.addSegment(segmentationId);
      model.set(index, new Set());
    },
    remove(action) {
      const index = pick(action.segment);
      if (model.size < 2) return;
      const done = segmentation.removeSegment(segmentationId, index);
      expect(done).toBe(!locked.has(index));
      if (done) model.delete(index);
    },
    clear(action) {
      const index = pick(action.segment);
      const done = helpers.clearSegmentValue(segmentationId, index);
      expect(done).toBe(!locked.has(index) && model.get(index).size > 0);
      if (done) model.set(index, new Set());
    },
    copy(action) {
      const from = pick(action.segment);
      const to = action.other % 2 ? pick(action.other) : undefined;
      if (to && isSparse(to)) return;
      const phase = action.other > 2 ? chosen(action) : undefined;
      const result = segmentation.copySegment({
        from: { segmentationId, segmentIndex: from },
        to: { segmentationId, segmentIndex: to },
        dimensionGroupNumber: phase,
      });
      if (from === to || (to && locked.has(to))) {
        expect(result).toBe(locked.has(to) ? false : to);
        return;
      }
      const wanted = [...model.get(from)].filter(
        (v) =>
          (!phase || Math.floor(v / 100) === phase) && !model.get(to)?.has(v)
      );
      const copied = wanted.filter((v) => !heldByLock(v, to));
      expect(!!result).toBe(copied.length > 0 || (!!to && !wanted.length));
      if (!copied.length) return;
      const target = model.get(result) ?? new Set();
      model.set(result, new Set([...target, ...copied]));
    },
    edit(action) {
      const index = pick(action.segment);
      if (isSparse(index)) return;
      const [start, end] = action.run;
      const group = phaseOf(action);
      refused.mockClear();
      const done = segmentation.modifySegment(
        segment(index),
        action.other % 3 ? 'add' : 'remove',
        { grid: grid(SLICES), runs: [start, end] },
        { dimensionGroupNumber: chosen(action) }
      );
      const before = model.get(index);
      const after = new Set(before);
      const others = new Map(model);
      for (let i = start; i < end; i++) {
        const voxel = group * 100 + i;
        if (!(action.other % 3)) after.delete(voxel);
        else if (!heldByLock(voxel, index)) {
          after.add(voxel);
          for (const [other, own] of others)
            if (other !== index && own.has(voxel))
              others.set(other, new Set([...own].filter((v) => v !== voxel)));
        }
      }
      // A slice with several images has no place for an edit of the segment.
      const blocked = !!scene.merge && refused.mock.calls.length > 0;
      if (!locked.has(index) && !blocked) {
        others.set(index, after);
        model = new Map([...model.keys()].map((i) => [i, others.get(i)]));
      }
      return done;
    },
    move(action) {
      helpers.moveSegmentToPrivateLabelmap(
        segmentationId,
        pick(action.segment)
      );
    },
    lock(action) {
      const index = pick(action.segment);
      const row = segment(index);
      if (locked.delete(index)) row.unlock();
      else {
        locked.add(index);
        row.lock();
      }
    },
    convert: ({ segment: n }) =>
      n % 2
        ? helpers.convertStackToVolumeLabelmap({ segmentationId })
        : helpers.convertVolumeToStackLabelmap({
            segmentationId,
            options: { removeOriginal: true },
          }),
    purge: () => cache.purgeVolumeCache(),
    group: async ({ actions: members }) => {
      history.startGroupRecording();
      try {
        for (const member of members) run[member.kind](member);
      } finally {
        history.endGroupRecording();
      }
    },
  };
  const text = JSON.stringify;
  const look = () =>
    text([
      stored(groups),
      mask().segmentOrder,
      mask().activeSegmentIndex,
      Object.values(mask().segments).map((row) => row.locked),
    ]);
  const steps = () => history.cursor;
  const states = [look()];
  // The model of every position, for the actions after an Undo.
  const save = () => ({ model: new Map(model), locked: new Set(locked) });
  const models = [save()];
  const load = (saved) => {
    model = new Map(saved.model);
    locked.clear();
    for (const i of saved.locked) locked.add(i);
  };
  const compare = (label, position) => {
    if (steps() !== position) return `${label}: ${steps()} steps`;
    if (look() !== states[position]) return `${label}: another state`;
    const wrong = checkVolumes();
    return wrong && `${label}: ${wrong}`;
  };
  const walk = (undo) => {
    const position = steps() + (undo ? -1 : 1);
    if (position < 0 || position >= states.length) return;
    const moved = undo ? history.undo() : history.redo();
    load(models[position]);
    return compare(
      `${undo ? 'undo' : 'redo'} to ${position} (${moved})`,
      position
    );
  };
  let problem;
  try {
    for (const [n, action] of actions.entries()) {
      if (action.kind === 'undo' || action.kind === 'redo') {
        if ((problem = walk(action.kind === 'undo'))) break;
        continue;
      }
      const before = steps();
      await run[action.kind](action);
      const label = `${n} ${action.kind}`;
      const wanted = text(
        Object.fromEntries(
          [...model].map(([i, own]) => [i, [...own].sort((a, b) => a - b)])
        )
      );
      if (text(stored(groups)) !== wanted) {
        problem = `${label}: ${text(stored(groups))} instead of ${wanted}`;
        break;
      }
      const position = steps();
      if (position > before + 1)
        problem = `${label}: ${position - before} steps`;
      else if (position > before || !history.canRedo) {
        states.length = models.length = position;
        // A hidden move ends redo, and nobody can see it.
        if (position === before && look() !== (states[position] ?? look()))
          problem = `${label}: a change without a step`;
        states[position] = look();
        models[position] = save();
      }
      if ((problem ??= compare(label, position))) break;
    }
    for (let round = 0; round < 2 && !problem; round++) {
      while (!problem && steps() < states.length - 1) problem = walk(false);
      while (!problem && steps() > 0) problem = walk(true);
      if (!problem && history.canUndo) problem = 'a step without an effect';
      while (!problem && steps() < states.length - 1) problem = walk(false);
      if (!problem && history.canRedo) problem = 'a redo without an effect';
    }
  } catch (error) {
    problem = error.stack;
  } finally {
    closeScene();
  }
  return problem;
}

const KINDS = [
  'add',
  'remove',
  'clear',
  'copy',
  'copy',
  'edit',
  'edit',
  'edit',
  'move',
  'lock',
  'convert',
  'purge',
  'group',
  'undo',
  'undo',
  'redo',
];

/** `SEEDS=2000` runs more sequences than the default for a commit. */
const count = Number(process.env.SEEDS ?? 15);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 1000));

describe.each(Object.keys(SCENES))('whole segments on %s', (name) => {
  it.each([1, 2])(
    `${count} random sequences agree with the model (%i phases)`,
    async (groups) => {
      const failures = [];
      const test = (list) => play(list, SCENES[name], groups);
      for (let seed = first; seed < first + count; seed++) {
        let list = actionsOf(seed, 6 + (seed % 9), KINDS);
        if (!(await test(list))) continue;
        for (let n = list.length - 1; n >= 0; n--) {
          const rest = list.filter((_, i) => i !== n);
          if (await test(rest)) list = rest;
        }
        failures.push(
          `seed ${seed}: ${await test(list)}\n${JSON.stringify(list)}`
        );
        if (failures.length === 2) break;
      }
      expect(failures).toEqual([]);
    }
  );
});
