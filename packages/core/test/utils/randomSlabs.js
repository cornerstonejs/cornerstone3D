// Seeded random volumes, planes and slabs for the tests of tilted slabs, with
// the cases in which rounding decides: sides along an axis of the plane, a
// normal along an edge or a face, a plane on a corner or an edge, a slab that
// only just reaches the volume, one slice, gantry tilt, and every scale from
// 0.1 mm to 2 m.

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const unit = (v) => v.map((x) => x / Math.hypot(...v));

/** Numbers from 0 to 1, the same ones for the same seed. */
export function createRandom(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;

    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);

    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (random, list) => list[Math.floor(random() * list.length)];
const anyVector = (random) => unit([0, 1, 2].map(() => random() - 0.5));

/** Unit axes of a volume, one after the other. */
export function randomDirection(random) {
  const tilt = ((random() * 50 - 25) * Math.PI) / 180;
  const first = anyVector(random);
  const second = unit(cross(first, anyVector(random)));

  return pick(random, [
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, -1, 0, 1, 0],
    [0, 1, 0, 0, 0, 1, -1, 0, 0],
    // Gantry tilt: the frames lie shifted against each other.
    [1, 0, 0, 0, 1, 0, 0, Math.sin(tilt), Math.cos(tilt)],
    [1, 0, 0, 0, Math.cos(tilt), Math.sin(tilt), 0, 0, 1],
    [...first, ...second, ...cross(first, second)],
  ]);
}

/**
 * The normal of a plane. Half of them have three components of any size, the
 * others lie on or close to an axis, an edge or a diagonal.
 */
export function randomNormal(random, direction) {
  const axis = () => {
    const a = Math.floor(random() * 3);

    return direction.slice(3 * a, 3 * a + 3);
  };
  const turn = random() * 2 * Math.PI;
  const whole = (Math.floor(random() * 360) * Math.PI) / 180;
  const nudge = 10 ** -(1 + random() * 17);

  return unit(
    pick(random, [
      () => anyVector(random),
      () => anyVector(random),
      () => anyVector(random),
      () => anyVector(random),
      () => axis(),
      () => axis().map((x, a) => x + nudge * (a - 0.7)),
      () => [Math.sin(turn), -Math.cos(turn), 0],
      () => [Math.sin(whole), 0, Math.cos(whole)],
      () =>
        pick(random, [
          [1, 1, 0],
          [1, -1, 0],
          [1, 1, 1],
          [0, 1, -1],
        ]),
      () => cross(axis(), anyVector(random)),
    ])()
  );
}

/** The corners of a volume, by corner number, around a centre. */
export function boxCorners(size, direction, centre) {
  return [0, 1, 2, 3, 4, 5, 6, 7].map((corner) =>
    [0, 1, 2].map((x) =>
      [0, 1, 2].reduce(
        (sum, a) =>
          sum +
          direction[3 * a + x] * size[a] * ((corner >> a) & 1 ? 0.5 : -0.5),
        centre[x]
      )
    )
  );
}

/**
 * A plane and the reach of a slab on each side of it: any one that can reach
 * the volume, one on a corner or in the middle of an edge, or one beside the
 * volume that ends on its nearest corner.
 */
export function randomSlab(random, corners, normal) {
  const levels = corners.map((corner) => dot(corner, normal));
  const [low, high] = [Math.min(...levels), Math.max(...levels)];
  const depth = high - low;
  const pointAt = (level) =>
    corners[0].map((x, a) => x + (level - levels[0]) * normal[a]);
  const half = pick(random, [
    2 * depth,
    depth * 10 ** -(random() * 3),
    depth * random(),
  ]);

  return pick(random, [
    () => ({ point: pointAt(low + depth * (1.4 * random() - 0.2)), half }),
    () => ({ point: pointAt(low + depth * (1.4 * random() - 0.2)), half }),
    () => ({ point: pointAt(low + depth * random()), half }),
    () => ({ point: pick(random, corners), half }),
    () => ({
      point: corners[0].map(
        (x, a) => (x + corners[pick(random, [1, 2, 4])][a]) / 2
      ),
      half,
    }),
    () => ({ point: pointAt(high + half), half }),
    () => ({ point: pointAt((low + high) / 2), half }),
  ])();
}
