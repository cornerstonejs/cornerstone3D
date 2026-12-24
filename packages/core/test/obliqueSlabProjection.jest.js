import { describe, expect, it } from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { BlendModes, InterpolationType } from '../src/enums';
import VoxelManager from '../src/utilities/VoxelManager';
import {
  getVolumeSlabGeometry,
  getVolumeSliceGeometry,
} from '../src/utilities/volumeSliceGeometry';
import { PlanarSliceSampler } from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';
import { getCpuSlabWork } from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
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

const unit = (v) => v.map((x) => x / Math.hypot(...v));
const turned = (degrees) => {
  const radians = (degrees * Math.PI) / 180;

  return [Math.sin(radians), -Math.cos(radians), 0];
};

/** A volume of balls around the centre of the world, and its projection. */
function createVolume({ size, spacing, direction = IDENTITY }) {
  const { dimensions, scalarData } = ballsPhantom(size, spacing);
  const origin = [0, 1, 2].map((axis) =>
    dimensions.reduce(
      (sum, count, a) =>
        sum - (direction[a * 3 + axis] * (count - 1) * spacing[a]) / 2,
      0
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

/** Compares each pixel of a slice with the projection of the voxels. */
function compare(slice, projection, thickness, blend, nearest) {
  const { width, height, origin, xDirection, yDirection, spacing } = slice;
  const result = { crossed: 0, missing: 0, extra: 0, worst: 0 };
  let sides = 0;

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
      const value = slice.pixelData[row * width + column];
      const isEmpty = value === OUTSIDE;

      if (!samples.length) {
        result.extra += isEmpty ? 0 : 1;
        continue;
      }

      result.crossed++;
      sides += projection.chordOf(point, slice.zDirection, 0) ? 0 : 1;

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

  return { ...result, sides };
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

      for (const blend of Object.keys(BLENDS)) {
        const { LINEAR, NEAREST } = InterpolationType;

        for (const type of blend === 'max' ? [LINEAR, NEAREST] : [LINEAR]) {
          const slice = sample(
            volume,
            cameraOf(view),
            { thickness, blendMode: BLENDS[blend] },
            type
          );
          const { crossed, sides, worst, ...wrong } = compare(
            slice,
            projection,
            thickness,
            blend,
            type === InterpolationType.NEAREST
          );

          expect({ blend, type, ...wrong }).toEqual({
            blend,
            type,
            missing: 0,
            extra: 0,
          });
          expect(crossed).toBeGreaterThan(100);
          expect(sides).toBeGreaterThan(0);

          // A nearest sample on the face of a voxel can take either side.
          if (type === InterpolationType.LINEAR) {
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

    expect(compare(slice, projection, 40, 'max')).toMatchObject({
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
