import { actionsOf, play, SCENES, shorten } from './editGridsRandom';

/** `SEEDS=500` runs more sequences than the default for a commit. */
const count = Number(process.env.SEEDS ?? 8);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 1000));

const cases = Object.keys(SCENES).flatMap((name) =>
  [1, 2].flatMap((groups) =>
    ['all', 'visible', 'none'].map((mode) => [name, groups, mode])
  )
);
// Found by a longer search, and cut down to the actions that matter.
it('draws a proposal on the volume that a time point gets again after Redo (60296)', async () => {
  const actions = [
    {
      kind: 'preview',
      group: 1,
      grid: 'reversed',
      parts: [
        { segment: 3, operation: 'add', start: 40, end: 60 },
        { segment: 2, operation: 'set', start: 39, end: 43 },
      ],
    },
    {
      kind: 'edit',
      group: 2,
      grid: 'reversed',
      parts: [
        { segment: 3, operation: 'set', start: 22, end: 30 },
        { segment: 1, operation: 'add', start: 17, end: 35 },
      ],
    },
  ];
  const scene = SCENES['a layer for the outer slices'];
  expect(await play(actions, scene, 2, 'all')).toBeUndefined();
});

it('gives marks a place that a lock holds back on a slice without an image', async () => {
  const actions = [
    {
      kind: 'edit',
      group: 1,
      grid: 'images',
      parts: [{ segment: 1, operation: 'add', start: 2, end: 9 }],
    },
    { kind: 'lock', segment: 1 },
    // Segment 3 has a layer for the last slice only.
    {
      kind: 'preview',
      group: 1,
      grid: 'images',
      parts: [
        { segment: 3, operation: 'add', start: 4, end: 7 },
        { segment: 2, operation: 'add', start: 20, end: 22 },
      ],
    },
    { kind: 'lock', segment: 1 },
    { kind: 'accept' },
  ];
  for (const name of ['a phase without its first slice', 'one layer'])
    for (const mode of ['all', 'visible', 'none'])
      expect(await play(actions, SCENES[name], 1, mode)).toBeUndefined();
});

// Few seeds lock a segment that a proposal takes voxels from.
it.each(cases)(
  'a lock comes and goes under a proposal: %s, %i phases, overwriteMode %s',
  async (name, groups, mode) => {
    const edit = (kind, segment, start, end) => ({
      kind,
      group: 1,
      grid: 'images',
      parts: [{ segment, operation: 'add', start, end }],
    });
    const lock = (segment) => ({ kind: 'lock', segment });
    const [accept, undo] = [{ kind: 'accept' }, { kind: 'undo' }];
    const actions = [
      edit('edit', 2, 2, 9),
      edit('edit', 3, 11, 13),
      edit('preview', 1, 5, 15),
      ...[lock(2), accept, undo, lock(3), accept, undo, lock(2)],
      ...[accept, undo, lock(3), accept, undo, lock(1), accept, lock(1)],
      accept,
    ];
    expect(await play(actions, SCENES[name], groups, mode)).toBeUndefined();
  }
);

it.each(cases)(
  '%s, %i phases, overwriteMode %s',
  async (name, groups, mode) => {
    const rest = [SCENES[name], groups, mode];
    for (let seed = first; seed < first + count; seed++) {
      const actions = actionsOf(seed, 6 + (seed % 12));
      if (!(await play(actions, ...rest))) continue;
      const short = await shorten(actions, ...rest);
      expect({
        seed,
        problem: await play(short, ...rest),
        actions: short,
      }).toBeUndefined();
    }
  }
);
