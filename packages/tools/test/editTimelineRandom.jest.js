import { actionsOf, play, shorten } from './editTimelineRandom';

const EDITS = ['paint', 'erase', 'edit', 'fill', 'clear'];
const PREVIEWS = [
  'preview',
  'preview',
  'previewErase',
  'click',
  'predict',
  'accept',
  'reject',
];
const ROWS = ['add', 'remove', 'copy', 'move', 'lock'];
const MIXED = [
  ...EDITS,
  ...PREVIEWS,
  ...ROWS,
  'convert',
  'group',
  'undo',
  'undo',
  'redo',
];

/** `SEEDS=2000` runs more sequences than the default for a commit. */
const count = Number(process.env.SEEDS ?? 12);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 1000));

describe.each([
  ['all', MIXED],
  ['none', MIXED],
  ['visible', MIXED],
  ['none', [...PREVIEWS, 'paint', 'move', 'undo', 'redo']],
  ['all', [...PREVIEWS, 'add', 'remove', 'undo', 'redo']],
])('random edits with overwriteMode %s', (mode, kinds) => {
  it(`${count} sequences replay exactly in both directions (${kinds.length} kinds)`, async () => {
    const failures = [];
    for (let seed = first; seed < first + count; seed++) {
      const actions = actionsOf(seed, 6 + (seed % 9), kinds);
      if (!(await play(actions, { mode }))) continue;
      const shortest = await shorten(actions, { mode });
      failures.push(`seed ${seed}: ${JSON.stringify(shortest, null, 1)}`);
      if (failures.length === 3) break;
    }
    expect(failures).toEqual([]);
  });
});
