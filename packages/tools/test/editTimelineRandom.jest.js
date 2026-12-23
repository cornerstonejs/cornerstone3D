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
const ROWS = ['add', 'remove', 'copy', 'move', 'lock', 'first'];
const BRUSHES = [
  'paint',
  'erase',
  'sphere',
  'eraseSphere',
  'threshold',
  'dynamic',
  'center',
  'island',
  'cut',
  'first',
];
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

const TOOLS = [
  ...BRUSHES,
  'previewIsland',
  'preview',
  'click',
  'predict',
  'accept',
  'reject',
  'copy',
  'move',
  'lock',
  'undo',
  'undo',
  'redo',
];
/** Stripes for the threshold, with islands and holes. */
const value = (x, y) => ((x * 7 + y * 5) % 11 < 7 ? 100 : 900);

describe.each([
  ['all', MIXED],
  ['none', MIXED],
  ['visible', MIXED],
  ['none', [...PREVIEWS, 'paint', 'move', 'undo', 'redo']],
  ['all', [...PREVIEWS, 'add', 'remove', 'undo', 'redo']],
  ['all', TOOLS],
  ['none', TOOLS],
  ['visible', TOOLS],
])('random edits with overwriteMode %s', (mode, kinds) => {
  it(`${count} sequences replay exactly in both directions (${kinds.length} kinds)`, async () => {
    const failures = [];
    const options = { mode, value: kinds === TOOLS ? value : undefined };
    for (let seed = first; seed < first + count; seed++) {
      const actions = actionsOf(seed, 6 + (seed % 9), kinds);
      if (!(await play(actions, options))) continue;
      const shortest = await shorten(actions, options);
      failures.push(`seed ${seed}: ${JSON.stringify(shortest, null, 1)}`);
      if (failures.length === 3) break;
    }
    expect(failures).toEqual([]);
  });
});
