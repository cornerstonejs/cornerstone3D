import { segmentation } from '../src';
import {
  closeScene,
  grid,
  history,
  imagePixels,
  openScene,
  pane,
  segment,
  setMode,
  shown,
  voxels,
} from './labelmapScene';

/** A slow and obvious version of the rules: a set of segments per voxel. */
function expected(before, { target, operation, region, mode, locked }) {
  return before.map((members, i) => {
    const inside = region[i] === 1;
    const after = new Set(members);
    if (operation === 'remove' ? inside : operation === 'set' && !inside)
      after.delete(target);
    else if (
      inside &&
      ![...members].some((s) => s !== target && locked.has(s))
    ) {
      if (mode === 'all')
        for (const other of members) if (other !== target) after.delete(other);
      after.add(target);
    }
    return after;
  });
}
const membersOf = (state) => {
  const members = Array.from({ length: 32 }, () => new Set());
  for (const [index, own] of Object.entries(state))
    for (const i of own) members[i].add(Number(index));
  return members;
};
const text = (members) => members.map((m) => [...m].sort().join('+')).join();

afterEach(closeScene);

// A fixed seed keeps a failure reproducible.
function random(seed) {
  let s = seed;
  return (n) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return (s >>> 8) % n;
  };
}

it.each(Array.from({ length: 24 }, (_, seed) => [seed]))(
  'direct edits, previews, Accept and undo agree with the rules, seed %i',
  async (seed) => {
    const pick = random(seed + 1);
    openScene({
      layers: { A: undefined, B: undefined },
      segments: { 1: ['A', 1], 2: ['A', 2], 3: ['B', 1], 4: ['B', 7] },
    });
    const locked = new Set();
    for (let i = 0; i < 32; i++) {
      imagePixels('A', i >> 4).setAtIndex(i % 16, pick(3));
      imagePixels('B', i >> 4).setAtIndex(i % 16, [0, 0, 1, 7][pick(4)]);
    }
    const viewport = pane();
    for (let step = 0; step < 10; step++) {
      const target = 1 + pick(4);
      const operation = ['add', 'remove', 'set'][pick(3)];
      const mode = ['all', 'none'][pick(2)];
      const preview = pick(2) === 1;
      const other = 1 + pick(4);
      locked.clear();
      for (const index of [1, 2, 3, 4]) {
        const on = index === other && index !== target && pick(2) === 1;
        if (on) locked.add(index);
        if (segment(index).isLocked !== on)
          on ? segment(index).lock() : segment(index).unlock();
      }
      // Whole words, single voxels and runs reach different paths.
      const kind = pick(3);
      const region = Uint8Array.from({ length: 32 }, (_, i) =>
        kind === 0 ? pick(2) : kind === 1 ? Number(i >> 3 === step % 4) : 1
      );
      history.clear();
      setMode(mode);
      const before = voxels();
      const want = text(
        expected(membersOf(before), { target, operation, region, mode, locked })
      );
      const same = want === text(membersOf(before));
      const changed = await segmentation.modifySegment(
        segment(target),
        operation,
        { grid: grid(), data: region },
        { preview }
      );
      expect(changed).toBe(!same);
      if (same) continue;
      if (preview) {
        expect(text(membersOf(voxels()))).toBe(text(membersOf(before)));
        // One layer shows one label per voxel, also for a coming overlap.
        if (mode === 'all') expect(text(membersOf(shown()))).toBe(want);
        expect(segmentation.getPreview(viewport).accept()).toBe(true);
      }
      expect(text(membersOf(voxels()))).toBe(want);
      expect(history.undo()).toBe(true);
      expect(text(membersOf(voxels()))).toBe(text(membersOf(before)));
      expect(history.redo()).toBe(true);
      expect(text(membersOf(voxels()))).toBe(want);
    }
  }
);
