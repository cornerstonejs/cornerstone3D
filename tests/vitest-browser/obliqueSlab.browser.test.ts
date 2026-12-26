// A slab shows, on each pixel, the projection of the voxels on its ray within
// half the thickness on each side of the plane, also where the plane itself
// misses the volume. Every picture here is compared with a projection computed
// from the voxels.

import { afterEach, describe, expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import {
  context,
  Enums as ToolEnums,
  segmentation,
} from '@cornerstonejs/tools';
import {
  boxCorners,
  createRandom,
  cross,
  dot,
  randomDirection,
  randomNormal,
  randomSlab,
  unit as unitOf,
} from '../../packages/core/test/utils/randomSlabs';
import {
  ballsPhantom,
  createVoxelProjection,
  reduceSamples,
} from '../../packages/core/test/utils/voxelProjection';
import {
  createPlanarViewport,
  setupTools,
  type PlanarViewportContext,
} from './harness';

const { BlendModes, InterpolationType, OrientationAxis } = Enums;
const IDENTITY: Types.Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const SIZE = 121;
const VOI = { lower: 0, upper: 1100 };
// Pixels of the picture that lie this close to the edge of the projection can
// be covered in part.
const EDGE_PIXELS = 1.5;

const BLENDS = {
  max: BlendModes.MAXIMUM_INTENSITY_BLEND,
  min: BlendModes.MINIMUM_INTENSITY_BLEND,
  mean: BlendModes.AVERAGE_INTENSITY_BLEND,
  sum: BlendModes.ADDITIVE_INTENSITY_BLEND,
} as const;

type Blend = keyof typeof BLENDS;
type Grid = {
  /** In mm. */
  size: Types.Point3;
  spacing: Types.Point3;
  /** The centre of the volume. Default [0, 0, 0]. */
  centre?: Types.Point3;
  direction?: Types.Mat3;
};
type View = {
  normal: Types.Point3;
  up?: Types.Point3;
  /** The distance of the plane from the centre of the world, in mm. */
  offset?: number;
  /** The middle of the pane, a point of the plane, in place of an offset. */
  middle?: Types.Point3;
  thickness: number;
  /** The height of the pane in mm, so that all of the projection fits. */
  shows?: number;
};

const PATHS = {
  'the 3D texture': { renderBackend: 'gpu', textureMode: '3d' },
  'a 2D texture': { renderBackend: 'gpu', textureMode: '2d' },
  'the CPU canvas': { renderBackend: 'cpu', textureMode: 'auto' },
} as const;
type Path = keyof typeof PATHS;
const paths = Object.keys(PATHS) as Path[];

let ctx: PlanarViewportContext;

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});

const unit = (v: number[]) => unitOf(v) as Types.Point3;
/** The normal of a coronal view turned around the z axis. */
const turned = (degrees: number): Types.Point3 => {
  const radians = (degrees * Math.PI) / 180;

  return [Math.sin(radians), -Math.cos(radians), 0];
};

const phantoms = new Map<string, ReturnType<typeof ballsPhantom>>();

/** The balls of a size and a spacing, made once: nobody writes to them. */
function phantomOf({ size, spacing }: Grid) {
  const key = [...size, ...spacing].join();

  if (!phantoms.has(key)) {
    phantoms.set(key, ballsPhantom(size, spacing));
  }

  return phantoms.get(key);
}

/**
 * Registers a volume, of balls or of the voxels given, and gives its
 * projection from the voxels.
 */
function addVolume(
  name: string,
  grid: Grid,
  voxels?: (index: number, dimensions: number[]) => number
) {
  const { spacing, centre = [0, 0, 0], direction = IDENTITY } = grid;
  const phantom = phantomOf(grid);
  const { dimensions } = phantom;
  const scalarData = voxels
    ? Uint8Array.from(phantom.scalarData, (_, at) => voxels(at, dimensions))
    : phantom.scalarData;
  const origin = [0, 1, 2].map((axis) =>
    dimensions.reduce(
      (sum, count, a) =>
        sum - (direction[a * 3 + axis] * (count - 1) * spacing[a]) / 2,
      centre[axis]
    )
  ) as Types.Point3;
  const volumeId = 'local:' + name;

  volumeLoader.createLocalVolume(volumeId, {
    scalarData,
    dimensions: dimensions as Types.Point3,
    spacing,
    origin,
    direction,
    metadata: {
      Modality: 'CT',
      FrameOfReferenceUID: 'oblique-slab',
      PhotometricInterpretation: 'MONOCHROME2',
      BitsAllocated: 16,
      BitsStored: 16,
      HighBit: 15,
      ImageOrientationPatient: Array.from(direction).slice(0, 6),
      PixelSpacing: [spacing[1], spacing[0]],
      Rows: dimensions[1],
      Columns: dimensions[0],
      VOILUTFunction: 'LINEAR',
      PixelRepresentation: 1,
      SamplesPerPixel: 1,
      voiLut: [{ windowWidth: 1000, windowCenter: 500 }],
    },
  });
  displaySetRegistry.add(name, { volumeId });

  const volume = { dimensions, spacing, origin, direction, scalarData };

  return {
    ...createVoxelProjection(volume),
    /** With and without the samples on a face, which rounding can take. */
    readings: [1e-4, -1e-4].map((tolerance) =>
      createVoxelProjection(volume, tolerance)
    ),
  };
}

// The background is red, so that a pixel without a picture is red.
const PANE = {
  skipDisplaySets: true,
  orientation: OrientationAxis.AXIAL,
  width: SIZE / devicePixelRatio,
  height: SIZE / devicePixelRatio,
  background: [1, 0, 0] as Types.Point3,
};

async function openPane() {
  ctx = await createPlanarViewport(PANE);
}

function place(view: View) {
  const { normal, up = [0, 0, 1], offset = 0, middle, shows = 210 } = view;
  const viewPlaneNormal = unit(normal);
  const sliceWorldPoint =
    middle ?? (viewPlaneNormal.map((x) => x * offset) as Types.Point3);

  ctx.viewport.setViewState({
    orientation: { viewPlaneNormal, viewUp: up },
    slice: { kind: 'volumePoint', sliceWorldPoint },
    anchorWorld: middle ?? [0, 0, 0],
    anchorCanvas: [0.5, 0.5],
  });

  const { viewport } = ctx;
  const [a, b] = [
    viewport.canvasToWorld([0, 0]),
    viewport.canvasToWorld([0, 1]),
  ];
  const shown = Math.hypot(...a.map((x, i) => x - b[i])) * SIZE;

  viewport.setZoom((viewport.getZoom() * shown) / shows);
}

type Comparison = {
  /** Pixels on a ray that crosses the volume. */
  expected: number;
  /** Pixels of them that show the background. */
  missing: number;
  /** Pixels that show a picture where the ray misses the volume. */
  extra: number;
  /** The largest and the mean difference, in grey levels. */
  worst: number;
  mean: number;
};

/** Compares the pixels of the pane with the projection of the voxels. */
function compare(
  projection: ReturnType<typeof addVolume>,
  view: View,
  {
    blend = 'max',
    nearest = false,
    upper = VOI.upper,
    every = 2,
  }: { blend?: Blend; nearest?: boolean; upper?: number; every?: number } = {}
): Comparison {
  const { viewport } = ctx;
  const canvas = viewport.getCanvas();
  const { data } = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height);
  const normal = unit(view.normal);
  const toWorld = (x: number, y: number) =>
    viewport.canvasToWorld([x / devicePixelRatio, y / devicePixelRatio]);
  const crosses = (x: number, y: number) =>
    !!projection.chordOf(toWorld(x, y), normal, view.thickness);
  const result = { expected: 0, missing: 0, extra: 0, worst: 0, mean: 0 };

  for (let y = 0; y < canvas.height; y += every) {
    for (let x = 0; x < canvas.width; x += every) {
      const hit = crosses(x + 0.5, y + 0.5);
      const isEdge = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ].some(
        ([dx, dy]) =>
          crosses(x + 0.5 + dx * EDGE_PIXELS, y + 0.5 + dy * EDGE_PIXELS) !==
          hit
      );

      if (isEdge) {
        continue;
      }

      const [red, green] = data.slice(4 * (y * canvas.width + x));
      const isEmpty = red > 200 && green === 0;

      if (!hit) {
        result.extra += isEmpty ? 0 : 1;
        continue;
      }

      result.expected++;

      if (isEmpty) {
        result.missing++;
        continue;
      }

      const greys = projection.readings.map((reading) => {
        const value = reduceSamples[blend](
          reading.samplesOf(
            toWorld(x + 0.5, y + 0.5),
            normal,
            view.thickness,
            nearest
          )
        );

        return Math.min(255, (255 * value) / upper);
      });
      const difference = Math.max(
        0,
        green - Math.max(...greys),
        Math.min(...greys) - green
      );

      result.worst = Math.max(result.worst, difference);
      result.mean += difference;
    }
  }

  result.mean /= Math.max(1, result.expected - result.missing);

  return result;
}

/** Waits for the picture at rest and checks it against the voxels. */
async function expectProjection(
  projection: ReturnType<typeof addVolume>,
  view: View,
  options?: Parameters<typeof compare>[2]
) {
  ctx.viewport.render();

  await expect
    .poll(() => compare(projection, view, options), { timeout: 3000 })
    .toSatisfy(
      ({ expected, missing, extra, worst, mean }: Comparison) =>
        expected > 100 && !missing && !extra && worst <= 4 && mean < 1,
      'expected the projection of the voxels'
    );
}

async function mount(
  name: string,
  path: Path,
  view: View,
  blend: Blend = 'max'
) {
  await ctx.viewport.setDisplaySets({
    displaySetId: name,
    options: {
      ...PATHS[path],
      orientation: OrientationAxis.AXIAL,
      appearance: {
        slabThickness: view.thickness,
        blendMode: BLENDS[blend],
        interpolationType: InterpolationType.LINEAR,
        voiRange: VOI,
      },
    },
  });
}

const WIDE: Grid = { size: [160, 60, 100], spacing: [4, 4, 4] };
const CUBE: Grid = { size: [100, 100, 100], spacing: [4, 4, 4] };
const UNEVEN: Grid = { size: [96, 60, 100], spacing: [1.5, 3, 5] };

describe.each(paths)('a tilted slab on %s', (path) => {
  test.each<[string, Grid, View]>([
    ['the full depth', WIDE, { normal: turned(45), thickness: 400 }],
    ['the other way', WIDE, { normal: turned(-45), thickness: 400 }],
    ['40 mm', WIDE, { normal: turned(45), thickness: 40 }],
    ['10 mm', WIDE, { normal: turned(45), thickness: 10, shows: 110 }],
    ['off centre', CUBE, { normal: turned(45), offset: 30, thickness: 400 }],
    [
      '100 mm off centre',
      CUBE,
      { normal: turned(45), offset: 30, thickness: 100 },
    ],
    ['30 degrees', CUBE, { normal: turned(30), thickness: 400 }],
    [
      'two tilts',
      WIDE,
      { normal: [0.5, -0.7, 0.6], up: unit([0.6, 0, -0.5]), thickness: 60 },
    ],
    [
      'unequal voxels',
      UNEVEN,
      { normal: [0.6, 0, -0.8], up: [0, 1, 0], offset: 12, thickness: 80 },
    ],
    [
      'a plane beside the volume',
      CUBE,
      { normal: turned(45), offset: 80, thickness: 100 },
    ],
  ])('shows every voxel in its depth: %s', async (_name, grid, view) => {
    await openPane();
    const projection = addVolume('balls', grid);

    await mount('balls', path, view);
    place(view);
    await expectProjection(projection, view);
  });

  test.each<[Blend, number]>([
    ['min', 700],
    ['mean', 700],
    ['sum', 700 * 160],
  ])('counts only the samples in the volume: %s', async (blend, upper) => {
    await openPane();
    const projection = addVolume('balls', WIDE);
    const view = { normal: turned(45), offset: 10, thickness: 70 };

    await mount('balls', path, view, blend);
    ctx.viewport.setDisplaySetAppearance('balls', {
      voiRange: { lower: 0, upper },
    });
    place(view);
    await expectProjection(projection, view, { blend, upper });
  });

  test('shows a slab along an axis from the same rays as before', async () => {
    await openPane();
    const projection = addVolume('balls', CUBE);
    const view = { normal: turned(0), offset: 30, thickness: 400 };

    await mount('balls', path, view);
    place(view);
    await expectProjection(projection, view);
  });

  const angle = Math.PI / 9;
  const PET: Grid = {
    size: [90, 40, 60],
    spacing: [5, 5, 3],
    centre: [14, -8, 5],
    direction: [
      Math.cos(angle),
      Math.sin(angle),
      0,
      -Math.sin(angle),
      Math.cos(angle),
      0,
      0,
      0,
      1,
    ],
  };

  test.each<[string, Grid, View]>([
    [
      'on a tilted plane',
      PET,
      { normal: turned(50), offset: -18, thickness: 90 },
    ],
    [
      'along its axes, with the plane beside it',
      { size: [60, 24, 60], spacing: [4, 4, 4], centre: [10, 20, 0] },
      { normal: turned(0), offset: 10, thickness: 60 },
    ],
  ])(
    'projects a fused layer with a grid of its own %s',
    async (_name, grid, view) => {
      await openPane();
      addVolume('ct', CUBE);
      const pet = addVolume('pet', grid);

      await mount('ct', path, view);
      await ctx.viewport.addDisplaySet('pet', {
        role: 'overlay',
        ...PATHS[path],
        appearance: {
          slabThickness: view.thickness,
          blendMode: BLENDS.max,
          interpolationType: InterpolationType.LINEAR,
          voiRange: VOI,
          opacity: 1,
        },
      });
      ctx.viewport.setDisplaySetAppearance('ct', { visible: false });
      place(view);
      await expectProjection(pet, view);
    }
  );

  test.each([
    ['a fill', 1, { renderOutline: false, fillAlpha: 1 }],
    ['an outline', 1, { renderOutline: true, outlineWidth: 1, fillAlpha: 1 }],
    [
      'an outline of a label above 31',
      40,
      { renderOutline: true, outlineWidth: 1, fillAlpha: 1 },
    ],
  ] as const)(
    'projects a mask over the same rays, with %s',
    async (_name, label, style) => {
      ctx = await setupTools({ tools: [], viewport: PANE });
      addVolume('ct', CUBE);
      // Four posts at the corners, three of them far from the plane.
      const mask = addVolume('mask', CUBE, (at, [columns, rows]) => {
        const i = at % columns;
        const j = Math.floor(at / columns) % rows;
        const isPost = (x: number, size: number) =>
          Math.min(x, size - 1 - x) >= 2 && Math.min(x, size - 1 - x) < 8;

        return isPost(i, columns) && isPost(j, rows) ? label : 0;
      });
      const view = { normal: turned(45), offset: -36, thickness: 170 };

      await mount('ct', path, view);
      place(view);
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          segments: { [label]: { color: [0, 255, 0] } },
          representation: {
            type: ToolEnums.SegmentationRepresentations.Labelmap,
            data: { volumeId: 'local:mask' },
          },
        },
      ]);
      context.forViewport(ctx.viewport).setDefaultStyle('Labelmap', {
        renderFill: true,
        smoothEdges: false,
        ...style,
      } as never);

      const normal = unit(view.normal);
      const holds = (x: number, y: number) =>
        mask
          .samplesOf(
            ctx.viewport.canvasToWorld([
              x / devicePixelRatio,
              y / devicePixelRatio,
            ]),
            normal,
            view.thickness,
            true
          )
          .some((value) => value > 0);
      const points: Array<[number, number, boolean]> = [];

      for (let y = 4; y < SIZE - 4; y += 6) {
        const row = Array.from({ length: SIZE }, (_, x) =>
          holds(x + 0.5, y + 0.5)
        );

        for (let x = 2; x < SIZE - 2; x += 1) {
          const near = row.slice(x - 2, x + 3);

          // The outline can be a pixel beside the edge of the label.
          if (near.every((each) => each === near[2])) {
            points.push([x, y, near[2]]);
          }
        }
      }

      const countWrong = () => {
        const canvas = ctx.viewport.getCanvas();
        const { data } = canvas
          .getContext('2d')
          .getImageData(0, 0, canvas.width, canvas.height);

        return points.reduce(
          (wrong, [x, y, isLabel]) => {
            const [red, green] = data.slice(4 * (y * canvas.width + x));
            const isGreen = green > 200 && red < 60;

            return {
              missing: wrong.missing + (isLabel && !isGreen ? 1 : 0),
              extra: wrong.extra + (!isLabel && isGreen ? 1 : 0),
            };
          },
          { missing: 0, extra: 0 }
        );
      };

      expect(points.filter(([, , isLabel]) => isLabel).length).toBeGreaterThan(
        100
      );
      await expect
        .poll(countWrong, { timeout: 4000 })
        .toEqual({ missing: 0, extra: 0 });
    }
  );
});

// The cut of the plane is two lines there, which the 3D texture drew as nothing.
test.each([45, 135, -45])(
  'a tilted slab is not empty when its plane passes through two opposite edges, at %i degrees',
  async (degrees) => {
    await openPane();
    const projection = addVolume('balls', {
      size: [101, 101, 60],
      spacing: [1, 1, 4],
    });

    for (const thickness of [20, 400]) {
      const view = { normal: turned(degrees), thickness };

      await mount('balls', 'the 3D texture', view);
      place(view);
      await expectProjection(projection, view, { every: 5 });
    }
  }
);

// Grey levels at the edge of a ball. A GPU mixes voxels with weights of 8 bits,
// and a ray that loses its samples is 30 levels off or more.
const STEEP = 6;

// Views that nobody picked: any normal, gantry tilt, one slice, a turned
// volume, from a tenth of a millimetre to metres, far from the centre of the
// world. VITE_SLAB_VIEWS=600 runs more of them.
describe.each(['the 3D texture', 'a 2D texture'] as const)(
  'random slabs on %s',
  (path) => {
    const count = Number(import.meta.env.VITE_SLAB_VIEWS ?? 36);
    const viewsOfVolume = 6;

    test(
      `show every ray that crosses the volume, in ${count} views`,
      async () => {
        // Few views have a side of the picture along an axis of the plane. Of
        // the first 36 of this seed, three do.
        const random = createRandom(779);
        const totals = { views: 0, pixels: 0, missing: 0, extra: 0, wrong: 0 };
        const failures: unknown[] = [];

        while (totals.views < count) {
          const scale = 10 ** (random() * 3 - 1);
          const direction = randomDirection(random) as Types.Mat3;
          const counts = [0, 1, 2].map(() => 4 + Math.floor(random() * 22));

          if (random() < 0.25) {
            counts[Math.floor(random() * 3)] = 1;
          }

          const spacing = counts.map(
            () => scale * (0.3 + random())
          ) as Types.Point3;
          const size = counts.map((n, a) => n * spacing[a]) as Types.Point3;
          const centre = [0, 1, 2].map(
            () => 1500 * (random() - 0.5)
          ) as Types.Point3;
          const corners = boxCorners(size, direction, centre);

          await openPane();

          const projection = addVolume('random', {
            size,
            spacing,
            centre,
            direction,
          });

          for (let each = 0; each < viewsOfVolume; each++) {
            const normal = randomNormal(random, direction) as Types.Point3;
            const { point, half } = randomSlab(random, corners, normal);
            const distance = dot(
              centre.map((x, a) => x - point[a]),
              normal
            );
            const view: View = {
              normal,
              up: unit(
                cross(normal, Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0])
              ),
              middle: centre.map(
                (x, a) => x - distance * normal[a]
              ) as Types.Point3,
              thickness: Math.max(2 * half, 1.05 * Math.min(...spacing)),
              shows:
                1.2 *
                Math.hypot(...corners[7].map((x, a) => x - corners[0][a])),
            };

            await mount('random', path, view);
            place(view);
            ctx.viewport.render();

            let result: Comparison;

            await expect
              .poll(
                () => {
                  result = compare(projection, view, { every: 5 });

                  return (
                    !result.missing && !result.extra && result.worst <= STEEP
                  );
                },
                { timeout: 2500, interval: 60 }
              )
              .toBe(true)
              .catch(() => failures.push({ counts, spacing, ...view, result }));

            totals.views++;
            totals.pixels += result.expected;
            totals.missing += result.missing;
            totals.extra += result.extra;
            totals.wrong += result.worst > STEEP ? 1 : 0;
          }

          ctx.cleanup();
          ctx = undefined;
        }

        if (import.meta.env.VITE_SLAB_VIEWS) {
          console.log(path, JSON.stringify({ ...totals, failures }));
        }

        expect(failures).toEqual([]);
        expect(totals.pixels).toBeGreaterThan(40 * count);
      },
      30000 + 1500 * count
    );
  }
);

// Rows of pixels exactly on two faces of a turned volume: single precision puts
// their rays a little to either side of the face.
test.each(paths)(
  'a tilted slab keeps its rows on a face of the volume on %s',
  async (path) => {
    const random = createRandom(12);

    for (let volume = 0; volume < 3; volume++) {
      const spacing = 0.3 + 2 * random();
      const half = 12.5 * spacing;
      const [first, second] = [0, 1].map(() =>
        unit([0, 1, 2].map(() => random() - 0.5))
      );
      const across = unit(cross(first, second));
      const up = unit(cross(first, across));
      const centre = [0, 1, 2].map(
        () => 1500 * (random() - 0.5)
      ) as Types.Point3;

      await openPane();
      addVolume('turned', {
        size: [25 * spacing, 25 * spacing, 25 * spacing],
        spacing: [spacing, spacing, spacing],
        centre,
        direction: [...first, ...across, ...up] as unknown as Types.Mat3,
      });

      for (const turn of [0.4, 1.9, 5.1]) {
        const normal = first.map(
          (x, a) => x * Math.sin(turn) - across[a] * Math.cos(turn)
        ) as Types.Point3;
        // The rows 20 and 100 of the pane lie on the faces.
        const view: View = {
          normal,
          up,
          middle: centre,
          thickness: 100 * spacing,
          shows: (SIZE * half) / 40,
        };

        await mount('turned', path, view);
        place(view);
        ctx.viewport.render();

        const pixelsOf = (y: number) => {
          const canvas = ctx.viewport.getCanvas();
          const { data } = canvas
            .getContext('2d')
            .getImageData(0, y, canvas.width, 1);

          return Array.from({ length: canvas.width }, (_, x) =>
            data[4 * x] > 200 && data[4 * x + 1] === 0 ? 0 : 1
          ).reduce((sum: number, drawn) => sum + drawn, 0);
        };

        // The rows are as long as one in the middle, up to a pixel in part.
        await expect
          .poll(() => [20, 60, 100].map(pixelsOf), { timeout: 3000 })
          .toSatisfy(
            ([one, middle, other]: number[]) =>
              middle > 60 &&
              [one, other].every((row) => Math.abs(row - middle) <= 1),
            'expected whole rows on the faces'
          );
      }

      ctx.cleanup();
      ctx = undefined;
    }
  }
);
