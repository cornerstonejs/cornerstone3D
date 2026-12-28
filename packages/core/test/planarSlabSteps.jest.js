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

const voxels = new Map();

/** Values that change from voxel to voxel, made once: the sampler only reads. */
function voxelsOf(ArrayType) {
  if (!voxels.has(ArrayType)) {
    const [columns, rows, slices] = DIMENSIONS;
    const scalarData = new ArrayType(columns * rows * slices);
    let seed = 7;

    for (let index = 0; index < scalarData.length; index++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      scalarData[index] =
        ArrayType === Float32Array ? (seed % 100000) / 977 : seed % 3000;
    }

    voxels.set(ArrayType, scalarData);
  }

  return voxels.get(ArrayType);
}

/** A volume of real voxels. */
function createVolume(ArrayType = Int16Array) {
  const scalarData = voxelsOf(ArrayType);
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

describe('the fidelity of a slab on the CPU', () => {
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
  const fits = { canvas: [200, 300] };
  const tooLarge = { canvas: [400, 600], spacing: 0.5 };
  const LOADING = {
    shownState: 'loading',
    cause: 'incompleteLoad',
    transient: true,
  };
  const STANDING = {
    shownState: 'lossy',
    cause: 'performanceTarget',
    transient: false,
  };
  const DONE = { shownState: 'done' };

  /**
   * A pane of the slab, driven as a render path drives it: `show` moves the
   * view, at a number of millimetres per pixel, `steps` runs the steps that
   * wait, and `rest` starts the pass at rest.
   */
  function openPane(limit = maxSlabSamples) {
    const volume = createVolume();
    const sampler = new PlanarSliceSampler({
      sampleSlabsInSteps: true,
      maxSlabSamples: limit,
      outsideValue,
    });
    const grid = { spacing: [1, 1, 1], dimensions: DIMENSIONS };
    const quality = {
      grid,
      reduction: 'none',
      source: 'directLoad',
      status: 8,
      lowest: 8,
      missing: 0,
      voxels: 10,
    };
    let request;

    Object.assign(volume, { voxelGrid: grid, getVoxelQuality: () => quality });

    return {
      volume,
      sampler,
      quality,
      show({ canvas, spacing = 1, slab = inputs, ...view }) {
        const [canvasWidth, canvasHeight] = canvas;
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

        request = [camera, slab, screen];
        sampler.sample(volume, ...request);

        return screen;
      },
      steps: () => finishSteps(sampler, volume).slice,
      rest: () => sampler.sampleFiner(volume, ...request),
      fidelity() {
        const rendering = { imageVolume: volume };

        refreshCpuSliceFidelity(rendering, sampler);

        const { shownState, cause, transient } = buildViewportFidelityState(
          fidelityLinesFromBindings(undefined, [
            { ...rendering, record: rendering.voxelQuality },
          ])
        );

        return { shownState, cause, transient };
      },
    };
  }

  /** A pane at rest on a slab over the limit. */
  function openTooLarge() {
    const pane = openPane();

    pane.show(tooLarge);
    pane.steps();
    pane.rest();
    expect(pane.fidelity()).toEqual(STANDING);

    return pane;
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
    'is done once each pixel on the volume is sampled, whatever canvas lies around it: %s',
    (_name, view) => {
      const pane = openPane();
      const options = {
        volume: pane.volume,
        geometry: pane.show(view),
        interpolationType: InterpolationType.LINEAR,
        outsideValue,
        slab: inputs.slab,
      };

      pane.steps();
      pane.rest();

      expect(
        sampleVolumeSliceModule.getVolumeSliceSampleCount(options)
      ).toBeGreaterThan(maxSlabSamples);
      expect(pane.sampler.isSlabTooLarge()).toBe(false);
      expect(pane.fidelity()).toEqual(LOADING);

      const slice = pane.steps();
      const whole = sampleVolumeSliceModule.sampleVolumeSlice(options);

      expect([slice.width, slice.height]).toEqual(view.canvas);
      expect([slice.min, slice.max]).toEqual([whole.min, whole.max]);
      expect(slice.pixelData.length).toBe(whole.pixelData.length);
      // The first pixel that differs: a diff of all of them takes minutes to print.
      expect(
        slice.pixelData.findIndex(
          (value, index) => value !== whole.pixelData[index]
        )
      ).toBe(-1);
      expect(pane.fidelity()).toEqual(DONE);
    }
  );

  it('is a standing reduction over the limit, only once nothing more is to come', () => {
    const pane = openPane();

    pane.show(tooLarge);
    expect(pane.fidelity()).toEqual(LOADING);
    pane.steps();
    // The pass at rest has not looked at the slab yet.
    expect(pane.fidelity()).toEqual(LOADING);
    pane.rest();
    expect(pane.sampler.getSlice().width).toBeLessThan(tooLarge.canvas[0]);
    expect(pane.fidelity()).toEqual(STANDING);

    // The same view again, as for a new window.
    pane.show(tooLarge);
    expect(pane.fidelity()).toEqual(STANDING);

    // New voxels sample it again.
    pane.sampler.invalidate();
    expect(pane.fidelity()).toEqual(LOADING);
    pane.show(tooLarge);
    pane.steps();
    pane.rest();
    expect(pane.fidelity()).toEqual(STANDING);
  });

  it('looks at the slab again after a pan or a zoom, and recovers where it fits', () => {
    const pane = openTooLarge();

    pane.show({
      ...tooLarge,
      focalPoint: [focalPoint[0] + 5, ...focalPoint.slice(1)],
    });
    expect(pane.fidelity()).toEqual(LOADING);
    pane.rest();
    expect(pane.fidelity()).toEqual(STANDING);

    pane.show(fits);
    expect(pane.fidelity()).toEqual(LOADING);
    pane.rest();
    expect(pane.fidelity()).toEqual(LOADING);
    pane.steps();
    expect(pane.fidelity()).toEqual(DONE);

    pane.show(tooLarge);
    pane.rest();
    expect(pane.fidelity()).toEqual(STANDING);
    // Back to the grid whose full slab is kept.
    pane.show(fits);
    expect(pane.sampler.getSlice().width).toBe(fits.canvas[0]);
    expect(pane.fidelity()).toEqual(DONE);
  });

  it('clears on another plane, without a slab and beside the volume', () => {
    const pane = openTooLarge();
    const beside = { ...tooLarge, focalPoint: [63.5, 47.5, 500] };

    pane.show(beside);
    expect(pane.sampler.getSlice()).toBeUndefined();
    expect(pane.fidelity()).toEqual(DONE);

    pane.show({ ...tooLarge, focalPoint: [63.5, 47.5, 40] });
    expect(pane.sampler.isSlabTooLarge()).toBe(false);
    expect(pane.fidelity()).toEqual(LOADING);
    // The steps that waited for that plane draw nothing beside the volume.
    pane.show(beside);
    expect(pane.steps()).toBeUndefined();
    expect(pane.fidelity()).toEqual(DONE);

    // The first plane is kept, and its slab is still too large.
    pane.show(tooLarge);
    expect(pane.sampler.hasPendingSteps()).toBe(false);
    expect(pane.fidelity()).toEqual(LOADING);
    pane.rest();
    expect(pane.fidelity()).toEqual(STANDING);

    pane.show({
      ...tooLarge,
      slab: { interpolationType: InterpolationType.LINEAR },
    });
    expect(pane.fidelity()).toEqual(DONE);
  });

  it('waits for the pass at rest where only the voxel grid is over the limit, also after a stop', () => {
    const pane = openPane(1_200_000);
    const view = { canvas: [170, 100], spacing: 1.2 };

    pane.show(view);
    pane.steps();
    expect(pane.sampler.getSlice().coarse).toBe(true);
    expect(pane.sampler.isSlabTooLarge()).toBe(true);
    expect(pane.fidelity()).toEqual(LOADING);

    pane.rest();
    expect(pane.fidelity()).toEqual(LOADING);
    // A new window drops the steps of the pass, which then starts again.
    pane.show(view);
    expect(pane.sampler.hasPendingSteps()).toBe(false);
    expect(pane.fidelity()).toEqual(LOADING);
    pane.rest();
    pane.steps();
    expect(pane.fidelity()).toEqual(DONE);
  });

  it('waits for a load, and keeps the cause of a loss in the data', () => {
    const pane = openTooLarge();

    pane.volume.loadStatus = { loading: true };
    expect(pane.fidelity()).toEqual(LOADING);
    pane.quality.missing = 1;
    expect(pane.fidelity().shownState).not.toBe('lossy');

    // The load ends without that frame.
    pane.volume.loadStatus = { loading: false };
    expect(pane.fidelity()).toEqual({ ...STANDING, cause: 'missingFrames' });
    Object.assign(pane.quality, { missing: 0, lowest: 7 });
    expect(pane.fidelity()).toEqual({ ...STANDING, cause: 'lossyDecode' });
    pane.quality.lowest = 8;
    expect(pane.fidelity()).toEqual(STANDING);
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
    let pending = false;
    const refreshRenderPlan = jest.fn();
    const mount = {
      displaySetId: 'ct',
      sampler: {
        isSlabTooLarge: () => slabTooLarge,
        hasPendingWork: () => pending,
      },
      ctx: { viewport: { refreshRenderPlan, getViewState: () => ({}) } },
      rendering: {},
    };

    expect(reportSamplingState(mount)).toBe(false);
    expect(refreshRenderPlan).not.toHaveBeenCalled();

    slabTooLarge = true;

    expect(reportSamplingState(mount)).toBe(true);
    expect(refreshRenderPlan).toHaveBeenCalledWith('ct');
    expect(reportSamplingState(mount)).toBe(false);

    // A move of the view, and the pass at rest that finds it too large again.
    pending = true;
    reportSamplingState(mount);
    expect(mount.rendering.standingReduction).toBe(false);
    pending = false;

    expect(reportSamplingState(mount)).toBe(true);
    expect(mount.rendering.standingReduction).toBe(true);
    expect(refreshRenderPlan).toHaveBeenCalledTimes(1);
  });
});
