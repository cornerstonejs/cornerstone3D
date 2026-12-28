import { actionsOf, play, playWrites, shorten } from './editTimelineRandom';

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

const STROKES = [
  ...PREVIEWS.filter((kind) => kind !== 'predict'),
  'paint',
  'erase',
  'sphere',
  'eraseSphere',
  'first',
  'move',
  'lock',
];
const TRAVEL = ['group', 'undo', 'undo', 'redo'];
/** Nothing here gets to the second image, where the application writes. */
const APPLICATION = [
  ...STROKES.filter((kind) => !/sphere/i.test(kind)),
  'add',
  'convert',
  'write',
  'write',
  'evict',
  ...TRAVEL,
];
const WRITES = [
  ...STROKES,
  'predict',
  'edit',
  'copy',
  'clear',
  'remove',
  'write',
  'write',
  'write',
  'evict',
  'lock',
  'protect',
];
const PHASES = [
  ...STROKES,
  'predict',
  'edit',
  'copy',
  'clear',
  'remove',
  'page',
  'page',
  'evict',
  ...TRAVEL,
];

const LABELS = [
  ...STROKES,
  'first',
  'predict',
  'edit',
  'add',
  'add',
  'copy',
  'clear',
  'remove',
  ...TRAVEL,
];

async function search(kinds, options, run = play) {
  const failures = [];
  for (let seed = first; seed < first + count; seed++) {
    const actions = actionsOf(seed, 6 + (seed % 9), kinds);
    if (!(await run(actions, options))) continue;
    const shortest = await shorten(actions, options, run);
    failures.push(`seed ${seed}: ${JSON.stringify(shortest, null, 1)}`);
    if (failures.length === 3) break;
  }
  expect(failures).toEqual([]);
}

describe.each([
  ['all', MIXED],
  ['none', MIXED],
  ['visible', MIXED],
  ['none', [...PREVIEWS, 'paint', 'move', 'lock', 'undo', 'redo']],
  ['all', [...PREVIEWS, 'add', 'remove', 'lock', 'undo', 'redo']],
  ['all', TOOLS],
  ['none', TOOLS],
  ['visible', TOOLS],
])('random edits with overwriteMode %s', (mode, kinds) => {
  it(`${count} sequences replay exactly in both directions (${kinds.length} kinds)`, () =>
    search(kinds, { mode, value: kinds === TOOLS ? value : undefined }));
});

describe.each(['all', 'none', 'visible'])(
  'random edits with overwriteMode %s around other changes',
  (mode) => {
    it(`${count} sequences replay with a history of three steps`, () =>
      search(MIXED, { mode, capacity: 3 }));

    it(`${count} sequences replay on two time points`, () =>
      search(PHASES, { mode, phases: 2 }));

    it(`${count} sequences replay around the last label of a byte`, () =>
      search(LABELS, { mode, count: 253, slices: 1 }));

    it(`${count} sequences replay beside writes of the application`, () =>
      search(APPLICATION, { mode }));

    it(`${count} sequences show what Accept stores under writes of the application`, () =>
      search(WRITES, { mode }, playWrites));
  }
);

/** One step for each line, as `kind``segment` and its points. A plus joins the
 * members of a group. */
const sequence = (text) =>
  text
    .trim()
    .split('\n')
    .map((line) => {
      const members = line.split(' + ').map((member) => {
        const [name, ...points] = member.trim().split(' ');
        return {
          kind: name.slice(0, -1),
          segment: Number(name.at(-1)),
          points: points.map((point) => point.split(',').map(Number)),
        };
      });
      return members.length > 1
        ? { kind: 'group', actions: members }
        : members[0];
    });

// Found by a random search and cut down to the steps that matter.
describe('sequences that went wrong before', () => {
  it.each([
    [
      'a new segment on the layer of a pending erase (5012)',
      'none',
      `preview3 4,7 10,8 7,6
       preview4 13,12 11,12 2,7
       preview2 11,4 10,4 11,12
       previewErase5 8,3 9,10 2,13
       first3 11,4 12,4`,
    ],
    [
      'a copy on the layer of a pending stroke (6145)',
      'visible',
      `sphere2 10,7 3,8 6,6
       move2 11,7 5,2 3,11
       preview4 3,11 3,8
       copy2 10,2 4,6 3,3
       move3 3,11 9,4 9,13`,
      { value },
    ],
    [
      'a stroke at the number that its group deletes (5122)',
      'all',
      `remove2 7,12 4,10 + first0 10,11 9,10 9,3`,
    ],
    [
      'a pending segment that its group deletes and creates again (20179)',
      'all',
      `remove2 7,2 5,11
       preview0 5,6 7,4 2,7 + remove1 12,4 10,3 8,3 + first4 2,6 7,2 2,4`,
    ],
    [
      'a voxel that Undo gives back under an older pending stroke (5255)',
      'all',
      `fill5 2,11 13,12 + predict4 13,2 12,6 + move3 6,12 6,13 9,10
       copy5 9,6 12,9
       click5 12,3 8,5
       preview2 9,7 6,8 10,10
       edit1 4,3 12,3 8,7
       copy2 12,5 2,9 13,3`,
    ],
    [
      'a voxel that another segment gets under a pending one (5363)',
      'visible',
      `edit4 9,12 10,4
       move1 8,9 4,12
       preview0 7,4 8,10
       first0 3,8 5,13 13,12
       edit3 11,10 2,5 8,11
       first2 2,10 13,5 9,6`,
    ],
    [
      'two pending segments on two layers (5317)',
      'visible',
      `preview1 10,12 13,5 6,4
       preview0 8,9 9,7
       paint1 6,6 6,12 + paint0 12,4 8,6 + move0 7,7 3,4 2,8
       previewErase2 11,6 6,2 7,13
       first3 8,4 10,10`,
    ],
    [
      'a new segment in a group under a pending erase (20419)',
      'visible',
      `preview2 4,13 9,4 9,13
       previewErase2 5,12 5,13
       add5 9,13 8,8
       click2 12,7 6,3 + paint3 7,6 11,12 10,5 + click3 6,10 10,5
       evict0 5,7 8,9`,
    ],
    [
      'a rejected stroke at a number that a later stroke uses (20249)',
      'none',
      `first0 10,10 2,13
       accept5 11,8 11,8 8,13
       undo0 9,2 8,3 7,9
       reject3 11,13 7,5 10,4
       lock3 9,13 8,2 10,13 + first3 5,12 7,8 7,3`,
    ],
    [
      'a group that adds a segment where it rejected a stroke (40530)',
      'all',
      `first0 8,12 13,9 + reject4 7,12 11,5 + add5 8,12 9,6`,
    ],
    [
      'a stroke at the number that its segment had before (1281)',
      'visible',
      `preview0 11,7 3,6 5,12
       first3 8,11 2,11 4,12 + paint5 2,11 3,8 + predict0 4,10 11,12 7,13
       preview1 8,8 13,6
       move1 9,7 11,12
       remove5 2,9 5,9 + first4 7,4 11,4 12,11`,
      { count: 253, slices: 1 },
    ],
    [
      'a locked segment that waits below another one on its own layer (700116)',
      'visible',
      `preview3 11,7 7,3 5,8
       remove4 3,13 2,11 + remove2 11,5 13,12 4,3 + remove0 3,5 10,10 7,9
       lock4 9,10 5,2 2,11
       preview1 9,3 11,10 11,10
       first4 3,13 7,11`,
      { count: 253, slices: 1 },
    ],
    [
      'a group that accepts the first stroke of a segment (40642)',
      'none',
      `preview3 3,3 12,10 + erase2 7,9 11,4
       first4 2,7 10,10 2,6 + accept2 4,12 10,11`,
    ],
  ])('%s, with overwriteMode %s', async (_name, mode, steps, ...[options]) =>
    expect(await play(sequence(steps), { mode, ...options })).toBeUndefined()
  );

  it.each([
    [
      'a write of the application under a pending result (20073)',
      'all',
      `click0 4,4 4,3 8,7
       predict3 11,12 6,9
       write4 5,4 4,7 4,3`,
    ],
    [
      'a write of the application under a pending erase (20095)',
      'visible',
      `sphere2 5,5 10,8 11,7
       previewErase2 4,4 10,10 7,5
       first3 12,12 11,5 11,9
       write3 6,3 4,5 6,4`,
    ],
    [
      'a stroke that keeps a pending segment on its layer (20174)',
      'none',
      `preview0 3,10 5,12
       move2 12,11 5,10 2,4
       preview4 11,5 4,12
       first1 8,2 5,3`,
    ],
  ])('%s, with overwriteMode %s', async (_name, mode, steps) =>
    expect(await playWrites(sequence(steps), { mode })).toBeUndefined()
  );
});
