import { describe, expect, it } from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { BlendModes, InterpolationType } from '../src/enums';
import VoxelManager from '../src/utilities/VoxelManager';
import {
  getVolumeSlabGeometry,
  getVolumeSliceGeometry,
} from '../src/utilities/volumeSliceGeometry';
import { getFootprintRun } from '../src/internal/slabFootprint';
import {
  getScreenSliceGeometry,
  PlanarSliceSampler,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';
import { getCpuSlabWork } from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
import {
  boxCorners,
  createRandom,
  cross,
  randomDirection,
  randomNormal,
  randomSlab,
  unit,
} from './utils/randomSlabs';
import {
  ballsPhantom,
  createVoxelProjection,
  reduceSamples,
} from './utils/voxelProjection';

// The CPU samples a slab for each ray that crosses the volume, as the WebGL
// path draws it (tests/vitest-browser/obliqueSlab.browser.test.ts). The pixels
// are compared with a projection computed from the voxels.

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const OUTSIDE = -5000;
const BLENDS = {
  max: BlendModes.MAXIMUM_INTENSITY_BLEND,
  min: BlendModes.MINIMUM_INTENSITY_BLEND,
  mean: BlendModes.AVERAGE_INTENSITY_BLEND,
  sum: BlendModes.ADDITIVE_INTENSITY_BLEND,
};
const WIDE = { size: [160, 60, 100], spacing: [4, 4, 4] };
const CUBE = { size: [100, 100, 100], spacing: [4, 4, 4] };
const UNEVEN = { size: [96, 60, 100], spacing: [1.5, 3, 5] };

const turned = (degrees) => {
  const radians = (degrees * Math.PI) / 180;

  return [Math.sin(radians), -Math.cos(radians), 0];
};

/** A volume of balls around the centre of the world, and its projection. */
function createVolume({
  size,
  spacing,
  direction = IDENTITY,
  centre = [0, 0, 0],
}) {
  const { dimensions, scalarData } = ballsPhantom(size, spacing);
  const origin = [0, 1, 2].map((axis) =>
    dimensions.reduce(
      (sum, count, a) =>
        sum - (direction[a * 3 + axis] * (count - 1) * spacing[a]) / 2,
      centre[axis]
    )
  );
  const imageData = vtkImageData.newInstance({ spacing, origin, direction });

  imageData.setDimensions(dimensions);

  return {
    volume: {
      volumeId: 'balls',
      imageData,
      dimensions,
      spacing,
      direction,
      origin,
      dataType: 'Int16Array',
      isDynamicVolume: () => false,
      voxelManager: VoxelManager.createScalarVolumeVoxelManager({
        dimensions,
        scalarData,
      }),
    },
    // The sampler gives a point on a face to the volume with this tolerance.
    projection: createVoxelProjection(
      { dimensions, spacing, origin, direction, scalarData },
      1e-4
    ),
  };
}

function cameraOf({ normal, offset = 0, up = [0, 0, 1] }) {
  const viewPlaneNormal = unit(normal);

  return {
    focalPoint: viewPlaneNormal.map((x) => x * offset),
    viewPlaneNormal,
    viewUp: up,
  };
}

/** The slab that the sampler gives at rest, with all its steps done. */
function sample(volume, camera, slab, interpolationType, options) {
  const sampler = new PlanarSliceSampler({
    keepFractions: true,
    outsideValue: OUTSIDE,
    ...options,
  });
  const inputs = { interpolationType, slab };
  let slice = sampler.sample(volume, camera, inputs);

  while (sampler.hasPendingSteps()) {
    slice = sampler.continueSampling(volume, Infinity) ?? slice;
  }

  return slice;
}

/**
 * Compares each pixel of the slices of one plane, by blend mode, with the
 * projection of the voxels, and gives the result of each.
 */
function compare(slices, projection, thickness, nearest) {
  const blends = Object.keys(slices);
  const [slice] = Object.values(slices);
  const { width, height, origin, xDirection, yDirection, spacing } = slice;
  const results = Object.fromEntries(
    blends.map((blend) => [
      blend,
      { crossed: 0, missing: 0, extra: 0, worst: 0, sides: 0 },
    ])
  );

  // The rays are the same ones for every blend mode.
  for (const other of Object.values(slices)) {
    expect([other.width, other.height, other.origin, other.spacing]).toEqual([
      width,
      height,
      origin,
      spacing,
    ]);
    expect([other.xDirection, other.yDirection, other.zDirection]).toEqual([
      xDirection,
      yDirection,
      slice.zDirection,
    ]);
  }

  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const point = [0, 1, 2].map(
        (axis) =>
          origin[axis] +
          xDirection[axis] * spacing[0] * column +
          yDirection[axis] * spacing[1] * row
      );
      const samples = projection.samplesOf(
        point,
        slice.zDirection,
        thickness,
        nearest
      );
      const isSide =
        samples.length > 0 && !projection.chordOf(point, slice.zDirection, 0);

      for (const blend of blends) {
        const result = results[blend];
        const value = slices[blend].pixelData[row * width + column];
        const isEmpty = value === OUTSIDE;

        if (!samples.length) {
          result.extra += isEmpty ? 0 : 1;
          continue;
        }

        result.crossed++;
        result.sides += isSide ? 1 : 0;

        if (isEmpty) {
          result.missing++;
        } else {
          result.worst = Math.max(
            result.worst,
            Math.abs(value - reduceSamples[blend](samples))
          );
        }
      }
    }
  }

  return results;
}

const views = [
  ['the full depth', WIDE, { normal: turned(45) }, 400],
  ['the other way', WIDE, { normal: turned(-45) }, 400],
  ['40 mm', WIDE, { normal: turned(45) }, 40],
  ['10 mm', WIDE, { normal: turned(45) }, 10],
  ['off centre', CUBE, { normal: turned(45), offset: 30 }, 400],
  ['100 mm off centre', CUBE, { normal: turned(45), offset: 30 }, 100],
  ['30 degrees', CUBE, { normal: turned(30) }, 400],
  ['two tilts', WIDE, { normal: [0.5, -0.7, 0.6] }, 60],
  ['unequal voxels', UNEVEN, { normal: [0.6, 0, -0.8], offset: 12 }, 80],
  ['a plane beside the volume', CUBE, { normal: turned(45), offset: 80 }, 100],
];

describe('a tilted slab on the CPU', () => {
  it.each(views)(
    'shows every voxel in its depth: %s',
    (_name, grid, view, thickness) => {
      const { volume, projection } = createVolume(grid);
      const { LINEAR, NEAREST } = InterpolationType;

      for (const [type, blends] of [
        [LINEAR, Object.keys(BLENDS)],
        [NEAREST, ['max']],
      ]) {
        const slices = Object.fromEntries(
          blends.map((blend) => [
            blend,
            sample(
              volume,
              cameraOf(view),
              { thickness, blendMode: BLENDS[blend] },
              type
            ),
          ])
        );
        const results = compare(
          slices,
          projection,
          thickness,
          type === NEAREST
        );

        for (const blend of blends) {
          const { crossed, sides, worst, ...wrong } = results[blend];

          expect({ blend, type, ...wrong }).toEqual({
            blend,
            type,
            missing: 0,
            extra: 0,
          });
          expect(crossed).toBeGreaterThan(100);
          expect(sides).toBeGreaterThan(0);

          // A nearest sample on the face of a voxel can take either side.
          if (type === LINEAR) {
            expect(worst).toBeLessThan(blend === 'sum' ? 1 : 0.01);
          }
        }
      }
    }
  );

  it('is the same slab when it is sampled in steps', () => {
    const { volume } = createVolume(WIDE);
    const camera = cameraOf({ normal: turned(45), offset: 10 });
    const slab = { thickness: 400, blendMode: BLENDS.max };
    const whole = sample(volume, camera, slab, InterpolationType.LINEAR);
    const inSteps = sample(volume, camera, slab, InterpolationType.LINEAR, {
      sampleSlabsInSteps: true,
    });

    expect(inSteps.coarse).toBeUndefined();
    expect(inSteps.pixelData).toEqual(whole.pixelData);
  });

  it('keeps the pixels of the cut of its plane where they were', () => {
    const { volume } = createVolume(UNEVEN);
    const camera = cameraOf({ normal: [0.6, 0.2, -0.8], offset: 7 });
    const cut = getVolumeSliceGeometry(volume, camera);
    const slab = getVolumeSlabGeometry(volume, camera, {}, 30);
    const shift = slab.origin.map((x, axis) => x - cut.origin[axis]);
    const along = (direction) =>
      shift.reduce((sum, x, axis) => sum + x * direction[axis], 0);
    const columns = along(cut.xDirection) / cut.spacing[0];
    const rows = along(cut.yDirection) / cut.spacing[1];

    expect(slab.spacing).toEqual(cut.spacing);
    expect(slab.height).toBeGreaterThan(cut.height);
    expect(columns).toBeCloseTo(Math.round(columns), 6);
    expect(rows).toBeCloseTo(Math.round(rows), 6);
  });

  it('keeps the size of its pixels when the plane only touches a corner of the volume', () => {
    const { volume } = createVolume(CUBE);
    const normal = unit([1, 1, 1]);
    // The corner lies 50 * sqrt(3) mm from the centre.
    const camera = cameraOf({ normal, offset: 50 * Math.sqrt(3) - 0.01 });
    const cut = getVolumeSliceGeometry(volume, camera);
    const slab = getVolumeSlabGeometry(volume, camera, { maxSize: 16384 }, 100);

    expect(cut.spacing[0]).toBeLessThan(0.1);
    expect(slab.spacing[0]).toBeGreaterThan(2);
    expect(slab.width * slab.height).toBeLessThan(5000);
  });

  it('has the slice of the plane for a slab along an axis, also with its plane beside the volume', () => {
    const { volume, projection } = createVolume(CUBE);
    const inside = cameraOf({ normal: turned(0), offset: 30 });

    expect(getVolumeSlabGeometry(volume, inside, {}, 400)).toEqual(
      getVolumeSliceGeometry(volume, inside)
    );

    const beside = cameraOf({ normal: turned(0), offset: 60 });
    const slab = { thickness: 40, blendMode: BLENDS.max };
    const slice = sample(volume, beside, slab, InterpolationType.LINEAR);

    expect(compare({ max: slice }, projection, 40).max).toMatchObject({
      crossed: slice.width * slice.height,
      missing: 0,
      sides: slice.width * slice.height,
    });
    expect(
      sample(
        volume,
        beside,
        { ...slab, thickness: 19 },
        InterpolationType.LINEAR
      )
    ).toBeUndefined();
  });

  it('never paints a volume that it only just reaches in the outside value', () => {
    const { volume } = createVolume({
      ...CUBE,
      spacing: [0.7, 0.7, 0.7],
      size: [17.5, 17.5, 17.5],
    });

    for (const beyond of [0, 1e-13, -1e-13, 1e-9, -1e-9, 1e-7, 1e-5, 1e-3]) {
      for (const normal of [turned(0), turned(1e-6), turned(33)]) {
        const support = 8.75 * normal.reduce((sum, x) => sum + Math.abs(x), 0);
        const slice = sample(
          volume,
          cameraOf({ normal, offset: support + 5 + beyond }),
          { thickness: 10, blendMode: BLENDS.max },
          InterpolationType.LINEAR
        );
        const painted = Array.from(slice?.pixelData ?? []).filter(
          (value, at) => {
            const [first, last] = slice.footprint
              ? getFootprintRun(
                  slice.footprint,
                  slice.width,
                  Math.floor(at / slice.width)
                )
              : [0, slice.width - 1];
            const column = at % slice.width;

            return value === OUTSIDE && column >= first && column <= last;
          }
        );

        expect({ beyond, painted: painted.length }).toEqual({
          beyond,
          painted: 0,
        });
      }
    }
  });

  it('has no slice for a slab that touches one corner of the volume', () => {
    const { volume } = createVolume(CUBE);
    const normal = unit([1, 1, 1]);
    const support = 50 * Math.sqrt(3);

    for (const beyond of [0, 1e-12, -1e-12, -1e-9]) {
      expect(
        sample(
          volume,
          cameraOf({ normal, offset: support + 20 + beyond }),
          { thickness: 40, blendMode: BLENDS.max },
          InterpolationType.LINEAR
        )
      ).toBeUndefined();
    }
  });

  it('is sampled on the screen grid at rest, also for a volume turned against the world', () => {
    const [first, second] = [
      unit([0.31, 0.85, -0.42]),
      unit([0.2, -0.6, 0.77]),
    ];
    const across = unit(cross(first, second));
    const { volume } = createVolume({
      ...CUBE,
      direction: [...first, ...across, ...cross(first, across)],
      centre: [420, -310, 1180],
    });
    // The normal of the view is the axis of the volume in single precision.
    const viewPlaneNormal = first.map(Math.fround);
    const camera = {
      focalPoint: [420, -310, 1180],
      viewPlaneNormal,
      viewUp: across,
      position: [420, -310, 1180].map((x, a) => x + viewPlaneNormal[a]),
      parallelScale: 60,
      parallelProjection: true,
    };
    const inputs = {
      interpolationType: InterpolationType.LINEAR,
      slab: { thickness: 40, blendMode: BLENDS.max },
    };
    const sampler = new PlanarSliceSampler();

    sampler.sample(volume, camera, inputs);

    const screen = getScreenSliceGeometry({
      camera,
      canvasWidth: 90,
      canvasHeight: 90,
    });

    expect(sampler.sampleFiner(volume, camera, inputs, screen)).toMatchObject({
      width: 90,
      height: 90,
    });
  });

  it('covers the frames of a series with gantry tilt, which its rays cross at an angle', () => {
    const tilt = (15 * Math.PI) / 180;
    const { volume } = createVolume({
      size: [60, 60, 100],
      spacing: [3, 3, 4],
      direction: [1, 0, 0, 0, Math.cos(tilt), -Math.sin(tilt), 0, 0, 1],
    });
    // The acquired plane: its normal crosses the shifted frames.
    const normal = [0, Math.sin(tilt), Math.cos(tilt)];
    const camera = cameraOf({ normal, up: [0, 1, 0] });
    const slab = { thickness: 80, blendMode: BLENDS.max };
    const slice = sample(volume, camera, slab, InterpolationType.LINEAR);
    const cut = getVolumeSliceGeometry(volume, camera, { snapToSlice: false });
    // 40 mm along the normal move a ray by 40 * tan(15 degrees) in a frame.
    const reach = (40 * Math.tan(tilt)) / 3;

    expect(slice.insideVolume).toBe(false);
    expect(slice.footprint).toBeDefined();
    expect(slice.height - cut.height).toBe(2 * Math.ceil(reach));
    expect(slice.pixelData.filter((value) => value !== OUTSIDE).length).toBe(
      cut.width * (cut.height + 2 * Math.floor(reach + 0.5))
    );
  });

  it('plans the work of the rays beside the cut too', () => {
    const { volume } = createVolume({
      size: [40, 4, 40],
      spacing: [0.5, 1, 0.5],
    });
    const orientation = { viewPlaneNormal: turned(80), viewUp: [0, 0, 1] };
    const camera = {
      viewPlaneNormal: orientation.viewPlaneNormal,
      focalPoint: [0, 0, 0],
    };
    const cut = getVolumeSliceGeometry(volume, camera);
    const slab = getVolumeSlabGeometry(volume, camera, {}, 30);

    expect(slab.width).toBeGreaterThan(1.5 * cut.width);
    expect(getCpuSlabWork(volume, 30, { orientation })).toBeGreaterThan(
      cut.width * cut.height
    );
  });
});

describe('random slabs on the CPU', () => {
  /** A volume of a few thousand voxels with a value of its own in each. */
  function createRandomVolume(random) {
    const scale = 10 ** (-1 + random() * 3);
    const direction = randomDirection(random);
    const dimensions = [0, 1, 2].map(() => 2 + Math.floor(random() * 14));

    if (random() < 0.3) {
      dimensions[Math.floor(random() * 3)] = 1;
    }

    const spacing = dimensions.map(() => scale * (0.2 + random()));
    const size = dimensions.map((count, a) => count * spacing[a]);
    const centre = [0, 1, 2].map(() => 1500 * (random() - 0.5));
    const corners = boxCorners(size, direction, centre);
    const origin = [0, 1, 2].map((x) =>
      [0, 1, 2].reduce(
        (sum, a) => sum + (direction[3 * a + x] * spacing[a]) / 2,
        corners[0][x]
      )
    );
    const scalarData = Float32Array.from(
      { length: dimensions[0] * dimensions[1] * dimensions[2] },
      () => 100 + Math.floor(random() * 900)
    );
    const imageData = vtkImageData.newInstance({ spacing, origin, direction });

    imageData.setDimensions(dimensions);

    const grid = { dimensions, spacing, origin, direction, scalarData };

    return {
      corners,
      grid,
      volume: {
        ...grid,
        volumeId: 'random',
        imageData,
        dataType: 'Float32Array',
        isDynamicVolume: () => false,
        voxelManager: VoxelManager.createScalarVolumeVoxelManager({
          dimensions,
          scalarData,
        }),
      },
    };
  }

  /**
   * The values that a pixel can have. A sample on a face of the volume counts
   * or not, by rounding: there is one at most on each face that the ray meets.
   */
  function possibleValues(withFaces, withoutFaces, reduce) {
    const onFaces = [...withFaces];

    withoutFaces.forEach((value) => onFaces.splice(onFaces.indexOf(value), 1));

    return onFaces
      .reduce(
        (sets, value) => [...sets, ...sets.map((set) => [...set, value])],
        [withoutFaces]
      )
      .map(reduce);
  }

  // SLAB_CASES=20000 runs more of them. The first hundred find the slabs that
  // threw or were painted in the outside value when a volume was only touched.
  const count = Number(process.env.SLAB_CASES ?? 200);

  it(`draws every ray through the volume, and no other, for ${count} random slabs`, () => {
    const random = createRandom(31);
    const totals = {
      slabs: 0,
      drawn: 0,
      missing: 0,
      extra: 0,
      empty: 0,
      wrong: 0,
    };
    let first;

    for (let each = 0; each < count; each++) {
      const { corners, grid, volume } = createRandomVolume(random);
      const normal = randomNormal(random, grid.direction);
      const least = Math.min(...grid.spacing);
      const { point, half } = randomSlab(random, corners, normal);
      const thickness = 2 * Math.max(half, 0.51 * least);
      const blend = random() < 0.5 ? 'max' : 'mean';
      const slice = sample(
        volume,
        { focalPoint: point, viewPlaneNormal: normal, viewUp: [0, 0, 1] },
        { thickness, blendMode: BLENDS[blend] },
        InterpolationType.LINEAR
      );
      // A pixel this close to the edge of the shadow can go either way.
      const inner = createVoxelProjection(grid, -2e-3);
      const outer = createVoxelProjection(grid, 2e-3);
      const withFaces = createVoxelProjection(grid, 1e-4);
      const withoutFaces = createVoxelProjection(grid, -1e-4);

      if (!slice) {
        // Nothing of the volume lies in the slab: not its nearest corner.
        const nearest = Math.min(
          ...corners.map((corner) =>
            Math.abs(
              corner.reduce((sum, x, a) => sum + (x - point[a]) * normal[a], 0)
            )
          )
        );

        if (nearest < thickness / 2 - 2e-3 * least) {
          totals.missing++;
          first ??= { each, what: 'no slice', nearest, thickness };
        }
        continue;
      }

      totals.slabs++;

      for (let row = 0; row < slice.height; row++) {
        const [from, to] = slice.footprint
          ? getFootprintRun(slice.footprint, slice.width, row)
          : [0, slice.width - 1];

        for (let column = 0; column < slice.width; column++) {
          const at = [0, 1, 2].map(
            (axis) =>
              slice.origin[axis] +
              slice.xDirection[axis] * slice.spacing[0] * column +
              slice.yDirection[axis] * slice.spacing[1] * row
          );
          const value = slice.pixelData[row * slice.width + column];
          const isDrawn = column >= from && column <= to;
          const crosses = inner.chordOf(at, normal, thickness - 2e-3 * least);
          const touches = outer.chordOf(at, normal, thickness + 2e-3 * least);
          let what;

          totals.drawn += isDrawn ? 1 : 0;

          if (isDrawn && value === OUTSIDE) {
            what = 'empty';
          } else if (crosses && !isDrawn) {
            what = 'missing';
          } else if (!touches && isDrawn) {
            what = 'extra';
          } else if (crosses && crosses[1] - crosses[0] > least) {
            what =
              !possibleValues(
                withFaces.samplesOf(at, normal, thickness),
                withoutFaces.samplesOf(at, normal, thickness),
                reduceSamples[blend]
              ).some((expected) => Math.abs(value - expected) < 0.5) && 'wrong';
          }

          if (what) {
            totals[what]++;
            first ??= {
              each,
              what,
              row,
              column,
              value,
              normal,
              thickness,
              blend,
              dimensions: grid.dimensions,
            };
          }
        }
      }
    }

    if (process.env.SLAB_CASES) {
      console.log(JSON.stringify(totals));
    }

    expect(first).toBeUndefined();
    expect(totals).toMatchObject({ missing: 0, extra: 0, empty: 0, wrong: 0 });
    expect(totals.slabs).toBeGreaterThan(0.6 * count);
  });
});
