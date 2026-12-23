import { cache, displaySetRegistry, utilities } from '@cornerstonejs/core';
import { segmentation } from '../src';
import { draftPixels } from '../src/display/draftProjection';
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
  openScene,
  pane,
  segment,
  segmentationId,
  voxels,
} from './labelmapScene';

// Random edits of an application on every kind of storage, against a model that
// knows no layers and no images: a set of voxels for each segment, and one more
// for each while a proposal is open. Every overwrite mode and kind of grid.

const SLICES = 3;
const SIZE = 16;
const { helpers, modifySegments, getPreview } = segmentation;
const mask = () => masks.getSegmentation(segmentationId);
const labelmap = () => mask().representationData.Labelmap;
const source = (group, z) => `source:${group}:${z}`;

const three = { 1: ['A', 1], 2: ['A', 2], 3: ['C', 1] };
export const SCENES = {
  'one layer': {
    layers: { A: undefined },
    segments: { 1: ['A', 1], 2: ['A', 2], 3: ['A', 3] },
  },
  'a layer for one slice': {
    layers: { A: undefined, C: [1] },
    segments: three,
  },
  'a layer for the outer slices': {
    layers: { C: [0, 2], A: undefined },
    segments: three,
  },
  'several images for a slice': {
    layers: { A: undefined, B: [1], C: undefined },
    segments: three,
    merge: true,
  },
  'several images for every slice': {
    layers: { A: undefined, B: undefined, C: [1] },
    segments: three,
    merge: true,
  },
  'images that are no regular grid': {
    layers: { A: undefined, C: [2] },
    segments: three,
    gap: true,
  },
  'one image': {
    layers: { A: undefined, C: undefined },
    segments: three,
    slices: 1,
  },
  'labels above 255': {
    layers: { A: undefined, C: undefined },
    segments: { 1: ['A', 300], 2: ['A', 700], 3: ['C', 301] },
    wide: true,
  },
  'several images and a missing slice': {
    layers: { A: undefined, B: [2], C: undefined },
    segments: three,
    merge: true,
    lacks: [2, 1],
  },
  'phases that miss a slice': {
    layers: { A: undefined, C: undefined },
    segments: three,
    lacks: [2, 1],
  },
  'a phase without its first slice': {
    layers: { A: undefined, C: [2] },
    segments: three,
    lacks: [2, 0],
  },
};

/** The slice of a phase without a mask image, if any. The series tells the phases. */
const missing = ({ lacks }, groups) => (lacks && groups > 1 ? [lacks] : []);

function open(scene, groups) {
  const { slices = SLICES, merge, gap, wide } = scene;
  openScene({
    slices,
    groups,
    layers: scene.layers,
    segments: scene.segments,
    wide,
    gap: gap,
  });
  const { labelmaps } = labelmap();
  if (merge) {
    const { A, B } = labelmaps;
    A.imageIds = [...A.imageIds, ...B.imageIds];
    A.referencedImageIds = [...A.referencedImageIds, ...B.referencedImageIds];
    delete labelmaps.B;
  }
  const holes = missing(scene, groups).map(([g, z]) => source(g, z));
  const all = [];
  for (let g = 1; g <= groups; g++)
    for (let z = 0; z < slices; z++) all.push(source(g, z));
  for (const layer of Object.values(labelmaps)) {
    const kept = layer.referencedImageIds.map((id) => !holes.includes(id));
    layer.imageIds = layer.imageIds.filter((_, n) => kept[n]);
    layer.referencedImageIds = layer.referencedImageIds.filter(
      (_, n) => kept[n]
    );
  }
  displaySetRegistry.add('series', { imageIds: all });
}

/** What the images store or draw, as `group * 100 + voxel`. */
function read(groups, view) {
  const result = {};
  for (let group = 1; group <= groups; group++)
    for (const [index, own] of Object.entries(voxels(group, view)))
      (result[index] ??= []).push(
        ...[...new Set(own)].map((i) => group * 100 + i)
      );
  return result;
}

/** A volume that a pane draws shows what the images store and what is drawn over
 * them. */
async function checkVolumes() {
  const { forRender } = utilities.VoxelManager;
  for (const layer of getLabelmaps(mask())) getOrCreateLabelmapVolume(layer);
  // A proposal joins a volume that is made later, before the next frame.
  await Promise.resolve();
  for (const layer of getLabelmaps(mask())) {
    const volume = getOrCreateLabelmapVolume(layer);
    if (!volume) continue;
    const parts = volume.isDynamicVolume?.()
      ? getDynamicLabelmapGroups(volume)
      : [volume];
    for (const { voxelManager, imageIds } of parts)
      for (const [k, imageId] of imageIds.entries()) {
        const reference = imageId && cache.getImage(imageId).referencedImageId;
        const images = layer.imageIds
          .filter(
            (_, n) => reference && layer.referencedImageIds[n] === reference
          )
          .map((id) => cache.getImage(id).voxelManager);
        for (const [name, view] of [
          ['stores', (p) => p],
          ['draws', forRender],
        ])
          for (let i = 0; i < SIZE; i++) {
            const labels = images.map((image) => view(image).getAtIndex(i));
            const seen = view(voxelManager).getAtIndex(k * SIZE + i) || 0;
            if (seen !== (labels.findLast(Boolean) ?? 0))
              return `slice ${k} ${name} ${seen} for ${labels} at ${i}`;
          }
      }
  }
}

const KINDS = [
  'edit',
  'edit',
  'preview',
  'preview',
  'accept',
  'reject',
  'undo',
  'undo',
  'redo',
  'redo',
  'move',
  'lock',
  'lock',
  'purge',
  'hide',
];
export function actionsOf(seed, length) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const part = () => {
    const start = int(SLICES * SIZE - 4);
    return {
      segment: 1 + int(3),
      operation: ['add', 'add', 'remove', 'set'][int(4)],
      start,
      end: start + 1 + int(SIZE + 4),
    };
  };
  return Array.from({ length }, () => ({
    kind: KINDS[int(KINDS.length)],
    group: 1 + int(2),
    grid: ['whole', 'images', 'some', 'reversed', 'function'][int(5)],
    slice: int(SLICES),
    segment: 1 + int(3),
    parts: Array.from({ length: 1 + int(2) }, part),
  }));
}

export async function play(actions, scene, groups, overwriteMode) {
  const { slices = SLICES } = scene;
  open(scene, groups);
  const viewports = Array.from({ length: groups }, (_, g) =>
    pane(`pane${g + 1}`, groups > 1 ? g + 1 : undefined, source(g + 1, 0))
  );
  let stored = new Map([1, 2, 3].map((i) => [i, new Set()]));
  /** The marks of an open proposal that changed something, edit by edit. */
  let proposal;
  const locked = new Set();
  /** The segments whose eyes are closed. That is no step. */
  const hidden = new Set();
  /** Which other segments give way to an edit of this moment. */
  function policy() {
    const closed = new Set(hidden);
    return (index) =>
      overwriteMode === 'all' ||
      (overwriteMode === 'visible' && !closed.has(index));
  }
  const holes = missing(scene, groups);
  const regular = !scene.gap;
  const copyOf = (sets) =>
    new Map(Array.from(sets, ([i, own]) => [i, new Set(own)]));

  /** Another segment is locked and has the voxel. */
  const isHeld = (index, voxel) =>
    [...locked].some(
      (other) => other !== index && stored.get(other).has(voxel)
    );

  /** What is on display: the marks of the proposal over the stored voxels. A
   * lock hides marks, and they return when it goes. */
  function shown() {
    if (!proposal) return stored;
    const result = copyOf(stored);
    for (const { index, paint, erase } of proposal.marks) {
      for (const voxel of erase) result.get(index).delete(voxel);
      for (const voxel of paint) {
        if (isHeld(index, voxel)) continue;
        for (const [other, own] of result)
          if (proposal.replaces(other)) own.delete(voxel);
        result.get(index).add(voxel);
      }
    }
    return result;
  }

  /** Every mark of an action that no lock blocks, and those with an effect. A
   * proposal keeps the others for later. */
  function apply(parts, group, places) {
    const result = copyOf(stored);
    const replaces = policy();
    const edits = parts.map(({ segment: index, operation, start, end }) => {
      const own = result.get(index);
      const marks = {
        index,
        operation,
        replaces,
        all: new Map(),
        paint: [],
        erase: [],
      };
      places.forEach((z, n) => {
        for (let i = 0; i < SIZE && z !== undefined; i++) {
          const voxel = group * 100 + z * SIZE + i;
          const inside = n * SIZE + i >= start && n * SIZE + i < end;
          if (!inside && operation !== 'set') continue;
          if (!inside || operation === 'remove') {
            marks.all.set(voxel, false);
            if (own.delete(voxel)) marks.erase.push(voxel);
            continue;
          }
          const others = [...result].filter(
            ([other, set]) => other !== index && set.has(voxel)
          );
          if (others.some(([other]) => locked.has(other))) {
            marks.paint.push(voxel);
            continue;
          }
          marks.all.set(voxel, true);
          const lost = others.filter(([other]) => replaces(other));
          if (!own.has(voxel) || lost.length) marks.paint.push(voxel);
          own.add(voxel);
          for (const [, set] of lost) set.delete(voxel);
        }
      });
      return marks;
    });
    return { result, edits };
  }

  /** A stored edit is newer than the proposal and wins what both decide. */
  function trim(edits) {
    let lost = false;
    const keeps = (index) => (voxel) => {
      const taken = edits.some(
        (edit) =>
          edit.all.has(voxel) &&
          (edit.index === index ||
            (edit.all.get(voxel) && edit.replaces(index)))
      );
      lost ||= taken;
      return !taken;
    };
    const marks = proposal.marks.map(({ index, paint, erase }) => ({
      index,
      paint: paint.filter(keeps(index)),
      erase: erase.filter(keeps(index)),
    }));
    proposal = { ...proposal, marks };
    return lost;
  }

  async function edit(action, preview) {
    const group = groups > 1 ? action.group : 1;
    const has = (z) => !holes.some(([g, k]) => g === group && k === z);
    let places = Array.from({ length: slices }, (_, z) => z);
    let { grid: kind } = action;
    if (kind === 'whole' && !regular) kind = 'images';
    if (kind !== 'whole') places = places.filter(has);
    if (kind === 'some') places = [places[action.slice % places.length]];
    if (kind === 'reversed') places.reverse();
    const input =
      kind === 'whole'
        ? grid(slices)
        : { imageIds: places.map((z) => source(group, z)) };
    let problem;
    /** A model gets the stored segment and every other one. */
    const calculation = (index, start, end) => async (given, otherSegments) => {
      const { mask: own, imageIds, dimensions } = given;
      places = imageIds.map((id) => id && Number(id.split(':')[2]));
      const holds = (sets) => (_, i) => {
        const z = places[Math.floor(i / SIZE)];
        const voxel = group * 100 + z * SIZE + (i % SIZE);
        return Number(sets.some((set) => set.has(voxel)));
      };
      const others = [...stored].filter(([other]) => other !== index);
      const wanted = [[stored.get(index)], others.map(([, set]) => set)].map(
        (sets) => String(Array.from(own, holds(sets)))
      );
      if (String(own) !== wanted[0]) problem = 'another mask';
      if (String(otherSegments()) !== wanted[1]) problem = 'other neighbors';
      if (dimensions[2] !== imageIds.length) problem = 'other dimensions';
      await undefined;
      const data = new Uint8Array(own.length).fill(1, start, end);
      return data.map((value, i) =>
        places[Math.floor(i / SIZE)] === undefined ? 0 : value
      );
    };
    const edits = action.parts.map(
      ({ segment: index, operation, start, end }) => {
        const length = places.length * SIZE;
        const data = new Uint8Array(length).fill(1, start, end);
        const runs = start < length ? [start, Math.min(end, length)] : [];
        return {
          target: segment(index),
          operation,
          input:
            kind === 'function'
              ? calculation(index, start, end)
              : operation === 'set' || start % 2
                ? { grid: input, data }
                : { grid: input, runs },
        };
      }
    );
    // Only a pane knows what is visible. It then has a say in the access too.
    const viewport =
      overwriteMode === 'visible' ? viewports[group - 1] : undefined;
    // A finished region must not mark a slice that the phase does not have.
    const isOutside = ({ operation, start, end }) =>
      operation !== 'remove' &&
      places.some(
        (z, n) => !has(z) && start < (n + 1) * SIZE && end > n * SIZE
      );
    const isRefused =
      action.parts.some(
        ({ segment: index }) =>
          locked.has(index) || (viewport && hidden.has(index))
      ) ||
      (kind === 'whole' && action.parts.some(isOutside));
    const done = await modifySegments(edits, {
      overwriteMode,
      preview,
      viewport,
      dimensionGroupNumber:
        groups > 1 && ['whole', 'function'].includes(kind) ? group : undefined,
    });
    if (problem) return problem;
    if (isRefused) return done && 'an edit that had to be refused';
    if (kind === 'whole') places = places.map((z) => (has(z) ? z : undefined));
    const next = apply(action.parts, group, places);
    let effect = text(next.result) !== text(stored);
    if (preview) {
      const drawn = next.edits.filter(
        ({ paint, erase }) => paint.length + erase.length
      );
      if (effect)
        proposal = {
          group,
          replaces: next.edits[0].replaces,
          marks: next.edits,
          targets: drawn.map(({ index }) => index),
        };
    } else {
      if (proposal?.group === group && trim(next.edits)) effect = true;
      stored = next.result;
    }
    if (done !== effect)
      return `${done ? 'an edit without an effect' : 'a refused edit'}`;
    steps = Number(done);
  }

  const text = (sets) =>
    JSON.stringify(
      [...sets]
        .map(([i, own]) => [i, [...own].sort((a, b) => a - b)])
        .filter(([, own]) => own.length)
    );
  const seen = (sets) =>
    JSON.stringify(
      Object.entries(sets)
        .map(([i, own]) => [+i, own.sort((a, b) => a - b)])
        .filter(([, own]) => own.length)
    );
  const look = () =>
    [seen(read(groups)), seen(read(groups, draftPixels))].join(' | ');
  const save = () => ({
    look: look(),
    stored: copyOf(stored),
    proposal,
    locked: [...locked],
  });
  const load = (saved) => {
    stored = copyOf(saved.stored);
    ({ proposal } = saved);
    locked.clear();
    for (const index of saved.locked) locked.add(index);
  };
  /** How many steps the last action took. */
  let steps = 0;
  let states = [save()];
  let position = 0;
  const walk = async (undo) => {
    const next = position + (undo ? -1 : 1);
    if (next < 0 || next >= states.length) {
      const moved = undo ? history.undo() : history.redo();
      return moved && `${undo ? 'undo' : 'redo'} beyond the last step`;
    }
    if (!(undo ? history.undo() : history.redo()))
      return `no ${undo ? 'undo' : 'redo'} to ${next}`;
    position = next;
    load(states[next]);
    if (look() !== states[next].look)
      return `${undo ? 'undo' : 'redo'} to ${next}: ${look()} instead of ${states[next].look}`;
    return checkVolumes();
  };
  const decide = (accepts) => {
    const handle = getPreview(viewports[(proposal?.group ?? 1) - 1]);
    if (!proposal) return handle && 'a proposal that is not expected';
    const now = shown();
    // Nothing is stored for a locked segment, and nothing when locks hold back
    // all that is left. The proposal then stays open.
    const waits =
      accepts &&
      (proposal.targets.some(
        (index) => locked.has(index) || hidden.has(index)
      ) ||
        (text(now) === text(stored) &&
          proposal.marks.some(({ index, paint }) =>
            paint.some((voxel) => isHeld(index, voxel))
          )));
    if (waits) return handle?.accept() !== false && 'an Accept under a lock';
    if (!(accepts ? handle?.accept() : handle?.reject()))
      return 'a decision that is refused';
    if (accepts) stored = now;
    proposal = undefined;
    steps = 1;
  };
  const run = {
    edit: (action) => edit(action, false),
    // Each phase can have a proposal of its own. One at a time is enough here.
    preview: (action) =>
      proposal && groups > 1 && proposal.group !== action.group
        ? undefined
        : edit(action, true),
    accept: () => decide(true),
    reject: () => decide(false),
    move({ segment: index }) {
      helpers.moveSegmentToPrivateLabelmap(segmentationId, index);
    },
    lock({ segment: index }) {
      steps = 1;
      const row = segment(index);
      if (locked.delete(index)) row.unlock();
      else {
        locked.add(index);
        row.lock();
      }
    },
    purge: () => void cache.purgeVolumeCache(),
    hide({ segment: index }) {
      const isHidden = !hidden.delete(index);
      if (isHidden) hidden.add(index);
      segment(index).display.setVisible(!isHidden);
    },
  };
  let problem;
  let n = 0;
  try {
    for (const action of actions) {
      n++;
      if (action.kind === 'undo' || action.kind === 'redo') {
        problem = await walk(action.kind === 'undo');
      } else {
        steps = 0;
        problem = await run[action.kind](action);
        const now = `${text(stored)} | ${text(shown())}`;
        if (!problem && look() !== now) problem = `${look()} instead of ${now}`;
        if (!problem && history.cursor !== position + steps)
          problem = `${history.cursor - position} steps instead of ${steps}`;
        // A move of the storage is no step, and Redo stays.
        if (!problem && steps) {
          states = [...states.slice(0, position + 1), save()];
          position++;
        }
        problem ||= await checkVolumes();
      }
      if (problem) break;
    }
    for (const undo of [false, true, false])
      while (!problem && (undo ? position > 0 : position < states.length - 1))
        problem = await walk(undo);
  } catch (error) {
    problem = error.stack ?? String(error);
  } finally {
    displaySetRegistry.clear();
    closeScene();
  }
  return problem && `${n} ${actions[n - 1]?.kind}: ${problem}`;
}

export async function shorten(actions, ...rest) {
  let shorter = actions;
  for (let n = shorter.length - 1; n >= 0; n--) {
    const less = shorter.filter((_, i) => i !== n);
    if (await play(less, ...rest)) shorter = less;
  }
  return shorter;
}
