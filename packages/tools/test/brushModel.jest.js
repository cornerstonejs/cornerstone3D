import { imageLoader } from '@cornerstonejs/core';
import { segmentation } from '../src';
import { random } from './editTimelineRandom';
import { history, openBrushScene, SIZE } from './brushScene';

/**
 * Real brushes against a model that knows nothing about layers: each segment is
 * a set of voxels, and one rule decides about each voxel of the brush region.
 * `SEEDS=500` runs more than the default for a commit.
 */
const count = Number(process.env.SEEDS ?? 25);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 1000));

const value = (x, y) => ((x * 7 + y * 5) % 11 < 7 ? 100 : 900);
/** The brush that paints the region of an eraser. */
const SHAPE = { erase: 'paint', eraseSphere: 'sphere' };
const BRUSHES = [
  'paint',
  'erase',
  'sphere',
  'eraseSphere',
  'threshold',
  'thresholdSphere',
];
const MODES = ['all', 'visible', 'none'];

/** What a stroke covers, read from an empty mask. */
async function openScout() {
  const scout = await openBrushScene({ value, segments: { 1: {} } });
  scout.select(1);
  return {
    region(brush, points) {
      scout.stroke(SHAPE[brush] ?? brush, points);
      const { 1: region = [] } = scout.voxels();
      history.undo();
      return region;
    },
    close: scout.close,
  };
}

function apply(sets, { brush, target, region }, { mode, locked, hidden }) {
  const others = [...sets.keys()].filter((index) => index !== target);
  const replaced = others.filter(
    (index) => mode === 'all' || (mode === 'visible' && !hidden.has(index))
  );
  for (const voxel of region) {
    if (others.some((i) => locked.has(i) && sets.get(i).has(voxel))) continue;
    if (brush in SHAPE) sets.get(target).delete(voxel);
    else sets.get(target).add(voxel);
    for (const index of replaced) sets.get(index).delete(voxel);
  }
}

/** The slice gets a second mask image, as an application can load it, with
 * voxels of some segments. */
function addImage({ key, imageIds }, sets, int) {
  const [image] = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  const { labelmaps, primaryLabelmapId } =
    segmentation.state.getSegmentation(key).representationData.Labelmap;
  const layer = labelmaps[primaryLabelmapId];
  layer.imageIds = [...layer.imageIds, image.imageId];
  layer.referencedImageIds = [...layer.referencedImageIds, ...imageIds];
  for (let n = 0; n < 40; n++) {
    const voxel = (3 + int(10)) * SIZE + 3 + int(10);
    const index = 1 + int(4);
    if ([...sets.values()].some((own) => own.has(voxel))) continue;
    image.voxelManager.setAtIndex(voxel, index);
    sets.get(index).add(voxel);
  }
}

const plain = (sets) =>
  Object.fromEntries(
    [...sets]
      .filter(([, own]) => own.size)
      .map(([index, own]) => [index, [...own].sort((a, b) => a - b)])
  );

async function check(seed) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const path = () =>
    Array.from({ length: 1 + int(3) }, () => [2 + int(12), 2 + int(12)]);
  const scout = await openScout();
  const scene = await openBrushScene({
    value,
    segments: { 1: {}, 2: {}, 3: {}, 4: {} },
  });
  const { key, viewport } = scene;
  const sets = new Map([1, 2, 3, 4].map((index) => [index, new Set()]));
  const state = { locked: new Set(), hidden: new Set() };
  const log = [];
  if (int(2)) addImage(scene, sets, int);
  try {
    for (let step = 0; step < 9; step++) {
      state.mode = MODES[int(3)];
      scene.setMode(state.mode);
      for (const index of sets.keys()) {
        if (!int(6))
          segmentation.helpers.moveSegmentToPrivateLabelmap(key, index);
        const lock = !int(6);
        if (lock !== state.locked.has(index)) {
          if (lock) scene.segment(index).lock();
          else scene.segment(index).unlock();
          state.locked[lock ? 'add' : 'delete'](index);
        }
        const hide = !int(6);
        scene.segment(index).display.forViewport(viewport).setVisible(!hide);
        state.hidden[hide ? 'add' : 'delete'](index);
      }
      const target = 1 + int(4);
      const brush = BRUSHES[int(BRUSHES.length)];
      const points = path();
      const stroke = { brush, target, region: scout.region(brush, points) };
      log.push([
        brush,
        target,
        points,
        state.mode,
        [...state.locked],
        [...state.hidden],
      ]);
      const before = plain(sets);
      // A pane does not edit a segment that it hides.
      if (!state.locked.has(target) && !state.hidden.has(target))
        apply(sets, stroke, state);
      scene.select(target);
      history.clear();
      scene.stroke(brush, points);
      const problem = (name) => ({
        seed,
        step,
        name,
        log: JSON.stringify(log),
      });
      const differs = (expected) =>
        JSON.stringify(scene.state().stored) !== JSON.stringify(expected);
      if (differs(plain(sets))) return problem('stroke');
      const changed = JSON.stringify(before) !== JSON.stringify(plain(sets));
      if (history.canUndo !== changed) return problem('step');
      if (!changed) continue;
      history.undo();
      if (differs(before) || history.canUndo) return problem('undo');
      history.redo();
      if (differs(plain(sets))) return problem('redo');
    }
  } finally {
    scene.close();
    scout.close();
  }
}

it(`stores what a model without layers says, for ${count} random scenes`, async () => {
  const problems = [];
  for (let seed = first; seed < first + count; seed++) {
    const problem = await check(seed);
    if (problem) problems.push(problem);
    if (problems.length === 3) break;
  }
  expect(problems).toEqual([]);
});

it('a direct stroke wins the pending voxels that its policy lets it take', async () => {
  for (let seed = 0; seed < 24; seed++) {
    const next = random(1000 + seed);
    const int = (n) => Math.floor(next() * n);
    const mode = MODES[seed % 3];
    const around = () => [
      [5 + int(4), 5 + int(4)],
      [7 + int(4), 7 + int(4)],
    ];
    const scout = await openScout();
    const scene = await openBrushScene({ value });
    try {
      scene.setMode(mode);
      // One or two layers must make no difference.
      if (int(2)) {
        scene.select(3);
        scene.stroke('paint', [[2, 2]]);
        segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
      }
      const { 3: third = [] } = scene.voxels();
      const brush = ['paint', 'erase', 'threshold'][int(3)];
      const target = 1 + int(2);
      const pending = around();
      const points = around();
      scene.select(1);
      scene.stroke('previewPaint', pending);
      scene.select(target);
      scene.stroke(brush, points);
      const taken = new Set(scout.region(brush, points));
      const proposed = scout.region('paint', pending);
      const wins = target === 1 || mode !== 'none';
      const left = proposed.filter((i) => !wins || !taken.has(i));
      const stored = new Map([
        [1, new Set()],
        [2, new Set()],
        [3, new Set(third)],
      ]);
      apply(
        stored,
        { brush, target, region: [...taken] },
        { mode, locked: new Set(), hidden: new Set() }
      );
      const label = { seed, brush, target, mode };
      const direct = plain(stored);
      expect({ ...label, voxels: scene.voxels() }).toEqual({
        ...label,
        voxels: direct,
      });
      expect(segmentation.getPreview(scene.viewport).accept()).toBe(true);
      for (const i of left) {
        stored.get(1).add(i);
        if (mode === 'none') continue;
        stored.get(2).delete(i);
        stored.get(3).delete(i);
      }
      expect({ ...label, voxels: scene.voxels() }).toEqual({
        ...label,
        voxels: plain(stored),
      });
      expect(history.undo()).toBe(true);
      expect(scene.voxels()).toEqual(direct);
    } finally {
      scene.close();
      scout.close();
    }
  }
});

it('the region of the scout is not empty', async () => {
  const scout = await openScout();
  const sizes = BRUSHES.map((brush) => scout.region(brush, [[8, 8]]).length);
  scout.close();
  expect(Math.min(...sizes)).toBeGreaterThan(4);
  expect(Math.max(...sizes)).toBeLessThan(SIZE * SIZE);
});
