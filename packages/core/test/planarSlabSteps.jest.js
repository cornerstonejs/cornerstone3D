import {
  describe,
  it,
  expect,
  jest,
  afterEach,
  beforeEach,
} from '@jest/globals';
import { getConfiguration } from '../src/init';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { BlendModes, InterpolationType } from '../src/enums';
import VoxelManager from '../src/utilities/VoxelManager';
import * as sampleVolumeSliceModule from '../src/utilities/sampleVolumeSlice';
import { getSlabSampleOffsets } from '../src/utilities/sampleVolumeSlice';
import {
  MAX_PREVIEW_SLAB_SAMPLES,
  MAX_SLAB_SAMPLES_AT_ONCE,
  PlanarSliceSampler,
  getOutsideValue,
  getScreenSliceGeometry,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';
import {
  VtkCpuSliceRenderPath,
  refreshCpuSliceFidelity,
  reportSamplingState,
} from '../src/RenderingEngine/Viewports/Planar/VtkCpuSliceRenderPath';
import { buildViewportFidelityState } from '../src/RenderingEngine/helpers/fidelityIndicator/buildViewportFidelityState';
import { fidelityLinesFromBindings } from '../src/RenderingEngine/helpers/fidelityIndicator/collectFidelityLines';
import {
  CPU_SLICE_REST_DELAY_MS,
  scheduleCpuSliceRestWork,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceRest';

const DIMENSIONS = [192, 96, 80];

/** A volume of real voxels with values that change from voxel to voxel. */
function createVolume(ArrayType = Int16Array) {
  const [columns, rows, slices] = DIMENSIONS;
  const scalarData = new ArrayType(columns * rows * slices);
  let seed = 7;

  for (let index = 0; index < scalarData.length; index++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    scalarData[index] =
      ArrayType === Float32Array ? (seed % 100000) / 977 : seed % 3000;
  }

  const imageData = vtkImageData.newInstance({
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  });

  imageData.setDimensions(DIMENSIONS);

  return {
    volumeId: 'steps-volume',
    imageData,
    dimensions: DIMENSIONS,
    spacing: [1, 1, 1],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    origin: [0, 0, 0],
    dataType: ArrayType.name,
    isDynamicVolume: () => false,
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions: DIMENSIONS,
      scalarData,
    }),
  };
}

const CAMERAS = {
  axial: {
    focalPoint: [63.5, 47.5, 30.2],
    viewPlaneNormal: [0, 0, 1],
    viewUp: [0, -1, 0],
  },
  coronal: {
    focalPoint: [63.5, 47.3, 29.5],
    viewPlaneNormal: [0, 1, 0],
    viewUp: [0, 0, 1],
  },
  oblique: {
    focalPoint: [63.5, 47.5, 29.5],
    viewPlaneNormal: [0, Math.sin(0.3), Math.cos(0.3)],
    viewUp: [0, Math.cos(0.3), -Math.sin(0.3)],
  },
};

function slabInputs(blendMode, interpolationType, thickness = 80) {
  return { interpolationType, slab: { thickness, blendMode } };
}

/** Runs the steps one band at a time and counts them. */
function finishSteps(sampler, volume) {
  let steps = 0;
  let slice;

  while (sampler.hasPendingSteps()) {
    slice = sampler.continueSampling(volume, -Infinity) ?? slice;
    steps++;
  }

  return { slice, steps };
}

describe('a slab sampled in steps', () => {
  const planar = getConfiguration().rendering.planar;
  const { cpuSlab } = planar;

  beforeEach(() => {
    planar.cpuSlab = { ...cpuSlab, maxVoxelSamples: 0 };
  });

  afterEach(() => {
    planar.cpuSlab = cpuSlab;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('samples a slab of a plane of the voxel grid at once, as a gather, while its work is within rendering.planar.cpuSlab', () => {
    planar.cpuSlab = cpuSlab;

    const volume = createVolume();
    const gather = jest.spyOn(sampleVolumeSliceModule, 'gatherVolumeSlice');

    ['axial', 'coronal'].forEach((view) => {
      const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
      const inputs = slabInputs(
        BlendModes.MAXIMUM_INTENSITY_BLEND,
        InterpolationType.LINEAR
      );
      const slice = sampler.sample(volume, CAMERAS[view], inputs);
      const expected = sampleVolumeSliceModule.sampleVolumeSlice({
        volume,
        geometry: {
          ...slice,
          sliceIndex: slice.sampledFor.sliceIndex,
        },
        interpolationType: InterpolationType.LINEAR,
        outsideValue: getOutsideValue(volume),
        slab: inputs.slab,
      });

      expect(slice.coarse).toBeUndefined();
      expect(sampler.hasPendingSteps()).toBe(false);
      expect(sampler.getStatistics()).toMatchObject({
        gatheredSlices: 1,
        generalSamples: 0,
      });
      expect(Array.from(slice.pixelData)).toEqual(
        Array.from(expected.pixelData)
      );
    });
    expect(gather.mock.results.some(({ value }) => value)).toBe(true);
  });

  it('refines and prefetches a voxel-stepped slab with a Float32 camera normal', () => {
    const volume = createVolume();
    volume.spacing = [0.976562, 0.976562, 3.27];
    volume.imageData.setSpacing(...volume.spacing);

    const angle = (25 * Math.PI) / 180;
    const sin = Math.fround(Math.sin(angle));
    const cos = Math.fround(Math.cos(angle));
    const camera = {
      focalPoint: [62, 47, 98],
      viewPlaneNormal: [0, sin, -cos],
      viewUp: [0, -cos, -sin],
      parallelScale: 55,
    };
    const inputs = {
      ...slabInputs(
        BlendModes.MAXIMUM_INTENSITY_BLEND,
        InterpolationType.LINEAR,
        10
      ),
    };
    const screen = getScreenSliceGeometry({
      camera,
      canvasWidth: 390,
      canvasHeight: 390,
    });
    const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
    const first = sampler.sample(volume, camera, inputs, screen);

    sampler.sampleFiner(volume, camera, inputs, screen);
    expect(sampler.hasPendingSteps()).toBe(true);
    const { slice } = finishSteps(sampler, volume);
    expect([slice.width, slice.height]).toEqual([390, 390]);
    expect(slice.sampledFor.slabSampleSpacing).toBe(
      first.sampledFor.slabSampleSpacing
    );
    expect(sampler.sample(volume, camera, inputs, screen)).toBe(slice);

    const next = { ...camera, focalPoint: [62, 47, 101] };
    expect(sampler.prefetch(volume, next, inputs)).toBe(true);
    sampler.sample(volume, next, inputs);
    expect(sampler.getStatistics()).toMatchObject({
      refined: 1,
      hits: 1,
      prefetched: 1,
    });
  });

  const cases = [];

  [Int16Array, Float32Array].forEach((ArrayType) => {
    Object.keys(CAMERAS).forEach((view) => {
      [InterpolationType.NEAREST, InterpolationType.LINEAR].forEach(
        (interpolationType) => {
          [
            BlendModes.MAXIMUM_INTENSITY_BLEND,
            BlendModes.MINIMUM_INTENSITY_BLEND,
            BlendModes.AVERAGE_INTENSITY_BLEND,
          ].forEach((blendMode) => {
            cases.push([ArrayType.name, view, interpolationType, blendMode]);
          });
        }
      );
    });
  });

  it.each(cases)(
    'gives the same slab as one sample (%s, %s, interpolation %s, blend %s)',
    (arrayType, view, interpolationType, blendMode) => {
      const volume = createVolume(
        arrayType === 'Float32Array' ? Float32Array : Int16Array
      );
      const inputs = slabInputs(blendMode, interpolationType);
      const oneShot = new PlanarSliceSampler().sample(
        volume,
        CAMERAS[view],
        inputs
      );
      const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
      const first = sampler.sample(volume, CAMERAS[view], inputs);

      expect(
        oneShot.width *
          oneShot.height *
          getSlabSampleOffsets(volume, inputs.slab.thickness).length
      ).toBeGreaterThan(MAX_SLAB_SAMPLES_AT_ONCE);
      expect(first.coarse).toBe(true);
      expect(first.sampledFor.slab).toEqual(inputs.slab);
      expect(sampler.hasPendingSteps()).toBe(true);

      const { slice, steps } = finishSteps(sampler, volume);

      expect(steps).toBeGreaterThan(1);
      expect(slice.sampledFor.slab).toEqual(inputs.slab);
      expect(slice.pixelData.constructor).toBe(oneShot.pixelData.constructor);
      expect(Array.from(slice.pixelData)).toEqual(
        Array.from(oneShot.pixelData)
      );
      expect([slice.min, slice.max]).toEqual([oneShot.min, oneShot.max]);
    }
  );

  it('shows a coarse slab of the plane at once, never the plain slice, within MAX_PREVIEW_SLAB_SAMPLES', () => {
    const volume = createVolume();
    const spy = jest.spyOn(sampleVolumeSliceModule, 'sampleVolumeSlice');
    const gather = jest.spyOn(sampleVolumeSliceModule, 'gatherVolumeSlice');
    const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
    const inputs = slabInputs(
      BlendModes.MAXIMUM_INTENSITY_BLEND,
      InterpolationType.LINEAR
    );
    const plain = new PlanarSliceSampler().sample(volume, CAMERAS.axial, {
      interpolationType: InterpolationType.LINEAR,
    });

    spy.mockClear();
    gather.mockClear();

    const first = sampler.sample(volume, CAMERAS.axial, inputs);

    expect(gather.mock.calls.filter(([options]) => !options.slab).length).toBe(
      0
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].slab).toMatchObject(inputs.slab);
    expect(
      sampleVolumeSliceModule.getVolumeSliceSampleCount(spy.mock.calls[0][0])
    ).toBeLessThanOrEqual(MAX_PREVIEW_SLAB_SAMPLES);
    expect(first.coarse).toBe(true);
    expect(Array.from(first.pixelData)).not.toEqual(
      Array.from(plain.pixelData)
    );
  });

  it('scrolls through a thick slab with one coarse sample per step and keeps only the steps of the last plane', () => {
    const volume = createVolume();
    const spy = jest.spyOn(sampleVolumeSliceModule, 'sampleVolumeSlice');
    const gather = jest.spyOn(sampleVolumeSliceModule, 'gatherVolumeSlice');
    const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
    const inputs = slabInputs(
      BlendModes.MAXIMUM_INTENSITY_BLEND,
      InterpolationType.NEAREST
    );

    for (let z = 20; z < 30; z++) {
      spy.mockClear();
      gather.mockClear();
      sampler.sample(
        volume,
        { ...CAMERAS.axial, focalPoint: [63.5, 47.5, z] },
        inputs
      );
      const preview = spy.mock.calls.length;

      sampler.continueSampling(volume, -Infinity);

      expect(
        gather.mock.calls.filter(([options]) => !options.slab).length
      ).toBe(0);
      expect(preview).toBe(1);
      expect(spy.mock.calls.filter(([options]) => !options.slab).length).toBe(
        0
      );
      expect(
        spy.mock.calls.filter(([options]) => options.slab).length
      ).toBeLessThanOrEqual(2);
    }

    const { slice } = finishSteps(sampler, volume);
    const last = new PlanarSliceSampler().sample(
      volume,
      { ...CAMERAS.axial, focalPoint: [63.5, 47.5, 29] },
      inputs
    );

    expect(Array.from(slice.pixelData)).toEqual(Array.from(last.pixelData));
  });

  it('cancels the steps when the presentation changes the inputs', () => {
    const volume = createVolume();
    const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
    const mip = slabInputs(
      BlendModes.MAXIMUM_INTENSITY_BLEND,
      InterpolationType.NEAREST
    );
    const minip = slabInputs(
      BlendModes.MINIMUM_INTENSITY_BLEND,
      InterpolationType.NEAREST
    );

    sampler.sample(volume, CAMERAS.axial, mip);
    sampler.continueSampling(volume, -Infinity);
    sampler.sample(volume, CAMERAS.axial, minip);

    const { slice } = finishSteps(sampler, volume);

    expect(slice.sampledFor.slab.blendMode).toBe(
      BlendModes.MINIMUM_INTENSITY_BLEND
    );
  });

  it('keeps the finished slab, so a return to the view samples nothing', () => {
    const volume = createVolume();
    const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
    const inputs = slabInputs(
      BlendModes.AVERAGE_INTENSITY_BLEND,
      InterpolationType.LINEAR
    );

    sampler.sample(volume, CAMERAS.coronal, inputs);

    const { slice } = finishSteps(sampler, volume);
    const spy = jest.spyOn(sampleVolumeSliceModule, 'sampleVolumeSlice');

    expect(sampler.sample(volume, CAMERAS.coronal, inputs)).toBe(slice);
    expect(sampler.hasPendingSteps()).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('says a slab is too large and shows a coarse slab of it within the limit, never the plain slice', () => {
    const volume = createVolume();
    const sampler = new PlanarSliceSampler({
      sampleSlabsInSteps: true,
      maxSlabSamples: 1_200_000,
    });
    const inputs = slabInputs(
      BlendModes.MAXIMUM_INTENSITY_BLEND,
      InterpolationType.NEAREST,
      20000
    );

    const first = sampler.sample(volume, CAMERAS.axial, inputs);

    expect(first.sampledFor.slab).toEqual(inputs.slab);
    expect(first.coarse).toBe(true);
    expect(sampler.isSlabTooLarge()).toBe(true);

    const { slice } = finishSteps(sampler, volume);
    const shown = slice ?? first;

    expect(shown.coarse).toBe(true);
    expect(shown.sampledFor.slab).toEqual(inputs.slab);
    expect(sampler.isSlabTooLarge()).toBe(true);

    sampler.sample(volume, CAMERAS.axial, {
      interpolationType: InterpolationType.NEAREST,
    });

    expect(sampler.isSlabTooLarge()).toBe(false);
  });

  it('samples every slab at once without the option, as before', () => {
    const volume = createVolume();
    const sampler = new PlanarSliceSampler();
    const slice = sampler.sample(
      volume,
      CAMERAS.axial,
      slabInputs(BlendModes.MAXIMUM_INTENSITY_BLEND, InterpolationType.NEAREST)
    );

    expect(slice.sampledFor.slab).toBeDefined();
    expect(sampler.hasPendingSteps()).toBe(false);
  });

  it('runs the steps at rest a frame at a time, draws the slab, and stops on cancel', () => {
    jest.useFakeTimers();

    const volume = createVolume();
    const sampler = new PlanarSliceSampler({ sampleSlabsInSteps: true });
    const inputs = slabInputs(
      BlendModes.AVERAGE_INTENSITY_BLEND,
      InterpolationType.NEAREST
    );
    const drawn = [];
    const start = () =>
      scheduleCpuSliceRestWork({
        sampler,
        volume,
        getCamera: () => CAMERAS.axial,
        getInputs: () => inputs,
        getScreen: () => undefined,
        getNeighbours: () => [],
        onFinerSlice: (slice) => drawn.push(slice),
      });
    const continueSampling = sampler.continueSampling.bind(sampler);
    const steps = jest
      .spyOn(sampler, 'continueSampling')
      .mockImplementation((stepVolume) =>
        continueSampling(stepVolume, -Infinity)
      );

    sampler.sample(volume, CAMERAS.axial, inputs);

    const cancel = start();

    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);
    jest.advanceTimersByTime(16);

    expect(steps).toHaveBeenCalledTimes(1);

    cancel();
    jest.advanceTimersByTime(1000);

    expect(steps).toHaveBeenCalledTimes(1);
    expect(drawn).toEqual([]);

    start();
    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS + 5000);

    expect(drawn.length).toBe(1);
    expect(drawn[0].sampledFor.slab).toEqual(inputs.slab);
    expect(sampler.hasPendingSteps()).toBe(false);
  });
});

describe('a slab at rest on a canvas larger than the volume', () => {
  // At one pixel per millimetre the pixels on the volume take 1.5 to 2.6
  // million samples. The whole canvas would take 9 million or more.
  const maxSlabSamples = 3_000_000;
  const outsideValue = -1000;
  const inputs = slabInputs(
    BlendModes.MAXIMUM_INTENSITY_BLEND,
    InterpolationType.LINEAR,
    10
  );
  const { focalPoint, viewUp } = CAMERAS.oblique;

  /** Shows the slab at a number of millimetres per pixel, and starts the work at rest. */
  function rest({ canvas: [canvasWidth, canvasHeight], spacing = 1, ...view }) {
    const volume = createVolume();
    const camera = {
      ...CAMERAS.oblique,
      ...view,
      parallelScale: (canvasHeight * spacing) / 2,
    };
    const screen = getScreenSliceGeometry({
      camera,
      canvasWidth,
      canvasHeight,
    });
    const sampler = new PlanarSliceSampler({
      sampleSlabsInSteps: true,
      maxSlabSamples,
      outsideValue,
    });

    sampler.sample(volume, camera, inputs, screen);
    finishSteps(sampler, volume);
    sampler.sampleFiner(volume, camera, inputs, screen);

    /** What the viewport reports of this layer, for a volume that is loaded. */
    const fidelity = () => {
      const grid = { spacing: [1, 1, 1], dimensions: DIMENSIONS };
      const voxelQuality = {
        grid,
        reduction: 'none',
        source: 'directLoad',
        status: 8,
        lowest: 8,
        missing: 0,
        voxels: 1,
      };
      const rendering = {
        imageVolume: { voxelGrid: grid, getVoxelQuality: () => voxelQuality },
      };

      refreshCpuSliceFidelity(rendering, sampler);

      const { shownState, cause, transient } = buildViewportFidelityState(
        fidelityLinesFromBindings(undefined, [
          {
            record: rendering.voxelQuality,
            fullGrid: rendering.fullGrid,
            qualityPending: rendering.qualityPending,
          },
        ])
      );

      return { shownState, cause, transient };
    };

    return { volume, screen, sampler, fidelity };
  }

  it.each([
    ['a tall canvas', { canvas: [200, 600] }],
    [
      'a wide canvas, with the view turned in its plane',
      {
        canvas: [700, 200],
        viewUp: viewUp.map(
          (up, axis) => up * Math.cos(0.3) + (axis === 0 ? Math.sin(0.3) : 0)
        ),
      },
    ],
    [
      'the volume panned out of the canvas',
      {
        canvas: [200, 600],
        focalPoint: [focalPoint[0] + 400, ...focalPoint.slice(1)],
      },
    ],
  ])(
    'samples each pixel on the volume, and is then done: %s',
    (_name, view) => {
      const { volume, screen, sampler, fidelity } = rest(view);
      const options = {
        volume,
        geometry: screen,
        interpolationType: InterpolationType.LINEAR,
        outsideValue,
        slab: inputs.slab,
      };

      expect(
        sampleVolumeSliceModule.getVolumeSliceSampleCount(options)
      ).toBeGreaterThan(maxSlabSamples);
      expect(sampler.isSlabTooLarge()).toBe(false);
      expect(fidelity()).toEqual({
        shownState: 'loading',
        cause: 'incompleteLoad',
        transient: true,
      });

      const { slice } = finishSteps(sampler, volume);
      const whole = sampleVolumeSliceModule.sampleVolumeSlice(options);

      expect([slice.width, slice.height]).toEqual(view.canvas);
      expect([slice.min, slice.max]).toEqual([whole.min, whole.max]);
      expect(Array.from(slice.pixelData)).toEqual(Array.from(whole.pixelData));
      expect(fidelity()).toEqual({ shownState: 'done' });
    }
  );

  it('stays unfinished where the volume alone needs more than the limit', () => {
    const { sampler, fidelity } = rest({ canvas: [400, 600], spacing: 0.5 });

    expect(sampler.isSlabTooLarge()).toBe(true);
    expect(sampler.hasPendingSteps()).toBe(false);
    expect(sampler.getSlice().width).toBeLessThan(400);
    expect(fidelity().shownState).not.toBe('done');
  });
});

describe('the sampled slice render path', () => {
  it('refuses a volume of several components per voxel', async () => {
    const ctx = { vtk: { renderer: { addActor: jest.fn() } } };

    await expect(
      new VtkCpuSliceRenderPath().addData(
        ctx,
        {
          id: 'rgb',
          imageVolume: { voxelManager: { numberOfComponents: 3 } },
          imageIds: [],
        },
        {}
      )
    ).rejects.toThrow('one value per voxel');
    expect(ctx.vtk.renderer.addActor).not.toHaveBeenCalled();
  });
});

describe('reportSamplingState', () => {
  it('says whether the state changed, so that the work at rest renders only then', () => {
    let slabTooLarge = false;
    const refreshRenderPlan = jest.fn();
    const mount = {
      displaySetId: 'ct',
      sampler: { isSlabTooLarge: () => slabTooLarge },
      ctx: { viewport: { refreshRenderPlan } },
      rendering: {},
    };

    expect(reportSamplingState(mount)).toBe(false);
    expect(refreshRenderPlan).not.toHaveBeenCalled();

    slabTooLarge = true;

    expect(reportSamplingState(mount)).toBe(true);
    expect(refreshRenderPlan).toHaveBeenCalledWith('ct');
    expect(reportSamplingState(mount)).toBe(false);
  });
});
