import { afterEach, expect, test } from 'vitest';
import { Enums, type Types } from '@cornerstonejs/core';
import {
  createPlanarViewport,
  renderAndWait,
  type PlanarViewportContext,
} from './harness';
import {
  cross,
  registerPlacedSeries,
  removePlacedSeries,
} from './harness/placedSeries';
import { readScreen } from './harness/screenPixels';

/**
 * Random layers over a random source: any orientation, a turn between the two
 * from a rounding to some degrees, any spacing, missing slices and offsets. What
 * has to show at a pixel is worked out here from the positions of the images
 * alone, and compared with the screen.
 *
 * A longer run: VITE_LAYER_SCENES=300 VITE_LAYER_SEED=5.
 */
const SCENES = Number(import.meta.env.VITE_LAYER_SCENES ?? 24);
const SEED = Number(import.meta.env.VITE_LAYER_SEED ?? 1);
const PANE = 160;

type Vector = Types.Point3;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (start: Vector, ...steps: [Vector, number][]) =>
  start.map((value, i) =>
    steps.reduce((sum, [direction, step]) => sum + step * direction[i], value)
  ) as Vector;
const minus = (a: Vector, b: Vector) => along(a, [b, -1]);

/** Turns a vector about an axis of unit length. */
function turn(vector: Vector, axis: Vector, angle: number): Vector {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];

  return along(
    [0, 0, 0],
    [vector, c],
    [cross(axis, vector), s],
    [axis, dot(axis, vector) * (1 - c)]
  );
}

function randomNumbers(seed: number) {
  let state = seed * 2654435761;

  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    between: (from: number, to: number) => from + (to - from) * next(),
    chance: (part: number) => next() < part,
    pick: <T>(...values: T[]) => values[Math.floor(next() * values.length)],
    direction(): Vector {
      const z = 2 * next() - 1;
      const angle = 2 * Math.PI * next();
      const r = Math.sqrt(1 - z * z);

      return [r * Math.cos(angle), r * Math.sin(angle), z];
    },
  };
}

/** An image is brighter in one half, and in one of its quarters. */
const patternOf = (column: number, row: number, size: number) =>
  (column < size / 2 ? 0 : 24) + (row < size / 2 ? 0 : 12);
const valueOf = (index: number) => 60 + 14 * index;

type Scene = ReturnType<typeof createScene>;

function createScene(random: ReturnType<typeof randomNumbers>) {
  const degree = Math.PI / 180;
  const about = random.direction();
  const byAngle = random.chance(0.3) ? 0 : random.between(0, Math.PI);
  const row = turn([1, 0, 0], about, byAngle);
  const column = turn([0, 1, 0], about, byAngle);
  const normal = cross(row, column);
  const center = random.direction().map((v) => v * 150) as Vector;
  const step = random.pick(1, 2.5, 5, 8);
  // The turn between the two, about any axis in the plane.
  const angle = random.chance(0.15)
    ? 0
    : degree * 10 ** random.between(-5, 0.7);
  const axisAngle = random.between(0, 2 * Math.PI);
  const axis = along(
    [0, 0, 0],
    [row, Math.cos(axisAngle)],
    [column, Math.sin(axisAngle)]
  );
  const spin = random.pick(0, 0, 90, 180, random.between(0, 360)) * degree;
  const tilt = (vector: Vector) => turn(vector, axis, angle);
  const layerRow = tilt(turn(row, normal, spin));
  const layerColumn = tilt(turn(column, normal, spin));
  const count = 9;
  const layerStep = random.pick(step, step, 0.7 * step, 2 * step);
  const isUneven = random.chance(0.65);
  const kept = Array.from({ length: count + 4 }, (_, k) => k).filter(
    (k) => !isUneven || k === 0 || k === 5 || random.chance(0.75)
  );
  const slices = kept.slice(0, count);
  const missing = slices.some((k, i) => i > 0 && k - slices[i - 1] > 1);
  const start = random.between(-1, 1) * layerStep;
  const size = 32;
  const spacing = random.pick(4, 8, 16);

  return {
    step,
    ct: {
      orientation: [...row, ...column],
      center,
      places: Array.from({ length: 11 }, (_, k) => k * step),
      size,
      spacing: 16,
      thickness: step,
    },
    layer: {
      orientation: [...layerRow, ...layerColumn],
      center: along(
        center,
        [row, random.between(-60, 60)],
        [column, random.between(-60, 60)],
        [normal, start]
      ),
      places: slices.map((k) => k * layerStep),
      size,
      spacing,
      thickness: layerStep,
    },
    isEven: !missing,
    angle: angle / degree,
    showsVolume: random.chance(0.5),
    /** A turn of the view, for a source that is cut from its volume. */
    viewTurn: random.chance(0.5) ? degree * 10 ** random.between(-5, -0.3) : 0,
    viewAxis: axis,
    slice: random.pick(1, 2, 3, 4, 5, 6),
    textureMode: random.pick('auto', '3d') as 'auto' | '3d',
  };
}

/**
 * The grey of the layer at a point of the plane of the view, by the positions of
 * its images: undefined where a pixel is too near to an edge to tell.
 */
function createExpected(
  { layer, isEven }: Scene,
  {
    focalPoint,
    viewPlaneNormal,
  }: { focalPoint: Vector; viewPlaneNormal: Vector }
) {
  const { places, size, spacing, center, thickness } = layer;
  const row = layer.orientation.slice(0, 3) as Vector;
  const column = layer.orientation.slice(3) as Vector;
  const normal = cross(row, column);
  const centers = places.map((place) => along(center, [normal, place]));

  const inImage = (point: Vector, origin: Vector) => {
    // Along the view, as the picture is a projection.
    const depth =
      dot(minus(origin, point), normal) / dot(viewPlaneNormal, normal);
    const onImage = along(point, [viewPlaneNormal, depth]);
    const offset = minus(onImage, origin);
    const [x, y] = [row, column].map(
      (direction) => dot(offset, direction) / spacing + (size - 1) / 2
    );
    const edge = Math.min(
      ...[x, y].flatMap((v) =>
        [v + 0.5, v - size / 2 + 0.5, v - size + 0.5].map(Math.abs)
      )
    );

    return {
      isNearEdge: edge < Math.max(1.5, 8 / spacing),
      isInside: [x, y].every((v) => v > -0.5 && v < size - 0.5),
      pattern: patternOf(Math.round(x), Math.round(y), size),
    };
  };

  if (isEven) {
    const step = places[1] - places[0];

    return {
      shows: true,
      isClear: true,
      at(point: Vector) {
        const slice = dot(minus(point, centers[0]), normal) / step;
        const { isNearEdge, isInside, pattern } = inImage(
          point,
          along(centers[0], [normal, slice * step])
        );
        const last = places.length - 1;

        if (
          isNearEdge ||
          Math.abs(slice + 0.5) < 0.1 ||
          Math.abs(slice - last - 0.5) < 0.1
        ) {
          return;
        }

        return isInside && slice > -0.5 && slice < last + 0.5
          ? valueOf(Math.min(last, Math.max(0, slice))) + pattern
          : 0;
      },
    };
  }

  const gaps = places.slice(1).map((place, i) => place - places[i]);
  const usual = [...gaps].sort((a, b) => a - b)[
    Math.floor((gaps.length - 1) / 2)
  ];
  const images = places.map((_, k) => ({
    k,
    distance: Math.abs(dot(minus(centers[k], focalPoint), viewPlaneNormal)),
    reach:
      Math.min(
        gaps[k - 1] ?? Infinity,
        gaps[k] ?? Infinity,
        Math.max(usual, thickness)
      ) / 2,
  }));
  const [nearest, second] = [...images].sort((a, b) => a.distance - b.distance);
  const sine = Math.sqrt(Math.max(0, 1 - dot(normal, viewPlaneNormal) ** 2));
  const moved = sine * Math.hypot(size - 1, size - 1) * (spacing / 2);
  const isThere = nearest.distance <= nearest.reach + 0.05;
  const shows = isThere && moved < nearest.reach;

  return {
    shows,
    /** Far enough from each limit of the rule to know the answer. */
    isClear:
      Math.abs(nearest.distance - nearest.reach) > 0.1 &&
      Math.abs(moved - nearest.reach) > 0.05 * nearest.reach &&
      second.distance - nearest.distance > 0.15,
    at(point: Vector) {
      const { isNearEdge, isInside, pattern } = inImage(
        point,
        centers[nearest.k]
      );

      if (isNearEdge) {
        return;
      }

      return shows && isInside ? valueOf(nearest.k) + pattern : 0;
    },
    /** An image lies on the plane, and is turned too far to show whole. */
    isTurnedTooFar: isThere && !shows,
  };
}

let context: PlanarViewportContext | undefined;

afterEach(() => {
  context?.cleanup();
  context = undefined;
  removePlacedSeries();
});

test.each(['cpu', 'gpu'] as const)(
  'random layers show what the positions of their images say, on the %s',
  async (renderBackend) => {
    const random = randomNumbers(SEED);
    const wrong: string[] = [];
    let compared = 0;

    context = await createPlanarViewport({
      skipDisplaySets: true,
      width: PANE,
      height: PANE,
    });

    const { viewport, element } = context;

    for (let run = 0; run < SCENES; run++) {
      const scene = createScene(random);
      const { ct, layer, step, slice, textureMode } = scene;
      const names = [`ct${run}`, `layer${run}`];

      registerPlacedSeries(names[0], { ...ct, value: () => 0 });
      registerPlacedSeries(names[1], {
        ...layer,
        modality: 'MR',
        value: (index, column, row) =>
          valueOf(index) + patternOf(column, row, layer.size),
      });

      const row = ct.orientation.slice(0, 3) as Vector;
      const column = ct.orientation.slice(3) as Vector;
      const normal = cross(row, column);
      const turned = (vector: Vector) =>
        turn(vector, scene.viewAxis, scene.viewTurn);
      const orientation = scene.showsVolume
        ? {
            viewPlaneNormal: turned(normal.map((value) => -value) as Vector),
            viewUp: turned(column.map((value) => -value) as Vector),
          }
        : Enums.OrientationAxis.ACQUISITION;

      await viewport.setDisplaySets(
        {
          displaySetId: names[0],
          options: { renderBackend, orientation, textureMode },
        },
        {
          displaySetId: names[1],
          options: { renderBackend, orientation, textureMode },
        }
      );
      viewport.setDisplaySetAppearance(names[0], {
        voiRange: { lower: 1000, upper: 2000 },
      });
      viewport.setDisplaySetAppearance(names[1], {
        voiRange: { lower: 0, upper: 255 },
      });

      if (scene.showsVolume) {
        viewport.setViewState({
          slice: {
            kind: 'volumePoint',
            sliceWorldPoint: along(ct.center, [normal, slice * step]),
          },
        });
      } else {
        await viewport.setImageIdIndex(slice);
      }

      const { focalPoint, viewPlaneNormal } = viewport
        .getResolvedView()
        .toICamera();
      const expected = createExpected(scene, {
        focalPoint: focalPoint as Vector,
        viewPlaneNormal: viewPlaneNormal as Vector,
      });

      if (!expected.isClear) {
        continue;
      }

      let differences: string[] = [];

      // The images of the layer load, and a turned slice gets finer at rest.
      for (let attempt = 0; attempt < 12; attempt++) {
        await renderAndWait(element, viewport);

        const pixel = await readScreen(element);

        differences = [];

        for (const x of [12, 46, 80, 114, 148]) {
          for (const y of [12, 46, 80, 114, 148]) {
            const wanted = expected.at(
              viewport.canvasToWorld([x + 0.5, y + 0.5]) as Vector
            );

            if (wanted === undefined) {
              continue;
            }

            compared++;

            const grey = pixel(x, y)[0];

            if (Math.abs(grey - wanted) > 5) {
              differences.push(`${x},${y}: ${grey} for ${Math.round(wanted)}`);
            }
          }
        }

        if (!differences.length) {
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
      }

      const issues =
        viewport.getFidelityState().issues?.map(({ code }) => code) ?? [];

      if (!!expected.isTurnedTooFar !== issues.includes('planeNotInLayer')) {
        // A gap says so too when none of the images can show at this turn.
        if (expected.isTurnedTooFar || expected.shows) {
          differences.push(`issues ${issues}`);
        }
      }

      if (differences.length) {
        wrong.push(
          `scene ${run}: ${JSON.stringify({
            even: scene.isEven,
            angle: scene.angle,
            viewTurn: (scene.viewTurn * 180) / Math.PI,
            volume: scene.showsVolume,
            mode: viewport.getCurrentMode(names[1]),
            textureMode,
            step,
            places: layer.places,
            spacing: layer.spacing,
            slice,
            shows: expected.shows,
          })} | ${differences.length} wrong | ${differences.slice(0, 5).join(' | ')}`
        );
      }
    }

    expect(wrong).toEqual([]);
    expect(compared).toBeGreaterThan(5 * SCENES);
  },
  120000
);
