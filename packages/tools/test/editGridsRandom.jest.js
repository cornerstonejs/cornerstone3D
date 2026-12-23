import { actionsOf, play, SCENES, shorten } from './editGridsRandom';

/** `SEEDS=500` runs more sequences than the default for a commit. */
const count = Number(process.env.SEEDS ?? 8);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 1000));

const cases = Object.keys(SCENES).flatMap((name) =>
  [1, 2].flatMap((groups) =>
    ['all', 'none'].map((mode) => [name, groups, mode])
  )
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
