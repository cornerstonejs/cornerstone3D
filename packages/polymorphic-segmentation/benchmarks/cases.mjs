export const fixtures = [
  { path: 'Trans.dat', n: 9 },
  { path: 'Saggital.dat', n: 7 },
  { path: 'coronal.dat', n: 7 },
  { path: 'mixed.dat', n: 7 },
  { path: 'BODY.dat', n: 5 },
  { path: 'body.nii.gz', n: 5, iso: [1] },
  { path: 'segmentator.nii.gz', n: 5, iso: [13, 14, 15, 16, 17] },
  { path: 'lungs.nii.gz', n: 3, iso: [1, 2] },
];

export const synthetic = [
  { path: 'geometry', kind: 'geometry', n: 5 },
  ...[1000, 10000, 100000, 1000000].map((points) => ({
    path: 'points-' + points,
    kind: 'points',
    slices: points / 250,
    density: 250,
    n: points >= 100000 ? 3 : 7,
  })),
  // Same total point count as points-100000, ten times more per ring.
  { path: 'dense-100000', kind: 'points', slices: 40, density: 2500, n: 3 },
  ...[128, 256, 512].map((side) => ({
    path: 'volume-' + side,
    kind: 'volume',
    side,
    n: side === 512 ? 3 : 7,
  })),
  ...[1, 10, 50, 100].map((labels) => ({
    path: 'labels-' + labels,
    kind: 'labels',
    labels,
    n: 5,
  })),
  {
    path: 'edit',
    kind: 'edit',
    workerOnly: true,
    slices: 40,
    density: 250,
    n: 20,
  },
  { path: 'mpr', kind: 'mpr', workerOnly: true, n: 5 },
  ...[128, 256].map((side) => ({
    path: 'transport-' + side,
    kind: 'transport',
    workerOnly: true,
    side,
    n: 20,
  })),
  { path: 'memory-256', kind: 'memory', side: 256, n: 20 },
  { path: 'memory-512', kind: 'memory', side: 512, n: 3 },
];

export const cases = [...fixtures, ...synthetic];
const quick = [
  'Trans.dat',
  'geometry',
  'points-1000',
  'volume-128',
  'labels-1',
  'edit',
  'mpr',
  'transport-128',
];
const profile = [
  'Trans.dat',
  'BODY.dat',
  'lungs.nii.gz',
  'points-100000',
  'dense-100000',
  'points-1000000',
  'volume-256',
  'volume-512',
  'labels-100',
];

export function selectCases(options) {
  const named = options.case ?? [];
  const modes = ['quick', 'full', 'all', 'profile'].filter((k) => options[k]);
  if (modes.length > 1 || (options.profile && options.reference)) {
    throw new Error('Choose one suite and one implementation');
  }
  const suite = modes[0] ?? 'single';
  let inputs = {
    quick: cases.filter((x) => quick.includes(x.path)),
    full: cases,
    all: fixtures,
    profile: cases.filter((x) => profile.includes(x.path)),
    single: [fixtures[0]],
  }[suite];
  if (named.length) {
    if (new Set(named).size !== named.length)
      throw new Error('Duplicate --case');
    inputs = named.map((name) => {
      const input = cases.find((x) => x.path === name);
      if (!input) throw new Error('Unknown --case ' + name + '. Use --list.');
      if (
        options.profile &&
        (input.workerOnly || ['geometry', 'memory'].includes(input.kind))
      ) {
        throw new Error('Profile requires a direct conversion case');
      }
      return input;
    });
  }
  const count = Number(options.samples);
  if (
    options.samples !== undefined &&
    !(Number.isSafeInteger(count) && count >= 1)
  ) {
    throw new Error('Expected a positive integer for --samples');
  }
  return inputs.map((input) => ({
    ...input,
    profile: !!options.profile,
    n:
      count ||
      (options.profile ? 3 : options.quick && !input.workerOnly ? 3 : input.n),
  }));
}
