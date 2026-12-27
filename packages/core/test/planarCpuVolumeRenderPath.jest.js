jest.mock('../src/RenderingEngine/helpers/cpuFallback/drawImageSync', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { BlendModes, Events, InterpolationType } from '../src/enums';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import drawImageSync from '../src/RenderingEngine/helpers/cpuFallback/drawImageSync';
import * as setDefaultVolumeVOIModule from '../src/RenderingEngine/helpers/setDefaultVolumeVOI';
import { CanvasCpuSliceRenderPath } from '../src/RenderingEngine/Viewports/Planar/CanvasCpuSliceRenderPath';
import {
  PlanarCpuSliceCanvas,
  getSliceCanvasTransform,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceCanvas';
import {
  PlanarSliceSampler,
  getScreenSliceGeometry,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';
import { worldToCanvasPlanarViewState } from '../src/RenderingEngine/Viewports/Planar/planarAdapterCoordinateTransforms';
import { CPU_SLICE_REST_DELAY_MS } from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceRest';
import VoxelManager from '../src/utilities/VoxelManager';
import eventTarget from '../src/eventTarget';
import { getConfiguration } from '../src/init';
import { shownStateOf } from '../src/RenderingEngine/helpers/fidelityIndicator/fidelityIndicatorState';
import { fidelityLinesFromBindings } from '../src/RenderingEngine/helpers/fidelityIndicator/collectFidelityLines';

/**
 * The value of voxel (i, j, k) of the test volume: its three indices as the
 * digits of one number, so a pixel tells which voxel it came from.
 */
function voxelValue(i, j, k) {
  return i + j * 10 + k * 100;
}

/**
 * A 4 x 4 x 4 volume with unit spacing at the origin, whose voxels hold
 * `voxelValue` (plus `offset`), with a real voxel manager.
 */
function createTestVolume({
  volumeId = 'cpu-volume',
  ArrayType = Int16Array,
  modality = 'CT',
  offset = 0,
  dynamic = false,
  side = 4,
} = {}) {
  const dimensions = [side, side, 4];
  const scalarData = new ArrayType(side * side * 4);
  const fill = (add) => {
    for (let k = 0; k < 4; k++) {
      for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
          scalarData[i + j * side + k * side * side] =
            voxelValue(i % 4, j % 4, k) + add;
        }
      }
    }
  };

  fill(offset);

  const imageData = vtkImageData.newInstance();

  imageData.setDimensions(dimensions);
  imageData.setSpacing([1, 1, 1]);
  imageData.setOrigin([0, 0, 0]);
  imageData.setDirection([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  const volume = {
    volumeId,
    imageIds: ['image-0', 'image-1', 'image-2', 'image-3'],
    dimensions,
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    imageData,
    metadata: { Modality: modality, FrameOfReferenceUID: 'cpu-frame' },
    loadStatus: { loaded: true, loading: false },
    load: jest.fn(),
    voxelGrid: { dimensions, spacing: [1, 1, 1] },
    getVoxelQuality: jest.fn(() => undefined),
    isDynamicVolume: () => dynamic,
    dimensionGroupNumber: 1,
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData,
    }),
    refill: fill,
  };

  volume.voxelManager.invalidateCache = jest.fn();

  return volume;
}

/**
 * A 4 x 4 x 4 colour volume with unit spacing at the origin and a real voxel
 * manager. Component c of voxel (i, j, k) is i + 4 j + 16 k + 64 c, so a
 * pixel tells which voxel it came from and the components of one pixel
 * differ by 64.
 */
function createColourVolume(numberOfComponents) {
  const volume = createTestVolume({
    volumeId: `colour-volume-${numberOfComponents}`,
    ArrayType: Uint8Array,
  });
  const scalarData = new Uint8Array(64 * numberOfComponents);

  for (let voxel = 0; voxel < 64; voxel++) {
    for (let component = 0; component < numberOfComponents; component++) {
      scalarData[voxel * numberOfComponents + component] =
        voxel + 64 * component;
    }
  }

  volume.voxelManager = VoxelManager.createScalarVolumeVoxelManager({
    dimensions: volume.dimensions,
    scalarData,
    numberOfComponents,
  });
  volume.voxelManager.invalidateCache = jest.fn();

  return volume;
}

function createCanvas(width = 1, height = 1) {
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  return canvas;
}

function coronalCamera(focalPoint, parallelScale = 0.5) {
  return {
    focalPoint,
    parallelScale,
    viewPlaneNormal: [0, 1, 0],
    viewUp: [0, 0, 1],
  };
}

function axialCamera(k, parallelScale = 2) {
  return {
    focalPoint: [1.5, 1.5, k],
    parallelScale,
    viewPlaneNormal: [0, 0, 1],
    viewUp: [0, -1, 0],
  };
}

function obliqueCamera() {
  const normal = [Math.SQRT1_2, 0, Math.SQRT1_2];

  return {
    focalPoint: [1.5, 1.5, 1.5],
    parallelScale: 2,
    viewPlaneNormal: normal,
    viewUp: [0, 1, 0],
  };
}

/**
 * The context of the CPU volume path. The display set is an overlay
 * (`isCurrentDisplaySetId` is false), which follows the camera of the view and
 * needs no resolved view of the viewport.
 */
function createContext(canvas, camera) {
  const element = document.createElement('div');

  return {
    viewportId: 'viewport-1',
    renderingEngineId: 'rendering-engine',
    viewport: {
      element,
      getViewState: jest.fn(() => ({})),
      isCurrentDisplaySetId: jest.fn(() => false),
      invalidateResolvedView: jest.fn(),
    },
    view: { activeSourceICamera: camera },
    display: {
      activateRenderMode: jest.fn(),
      markRendered: jest.fn(),
      renderNow: jest.fn(),
      setNeedsRender: jest.fn(),
      requestRender: jest.fn(),
    },
    cpu: {
      canvas,
      context: canvas.getContext('2d'),
      composition: { clearedRenderPassId: -1, renderPassId: 1 },
    },
  };
}

/**
 * Mounts a volume on the CPU volume path and makes `renderNow` render it, as
 * the viewport does.
 */
async function mount({
  volume = createTestVolume(),
  canvas = createCanvas(),
  camera = coronalCamera([1.5, 1.5, 1.5]),
  appearance,
  reference,
} = {}) {
  const ctx = createContext(canvas, camera);
  const path = new CanvasCpuSliceRenderPath();
  const attachment = await path.addData(
    ctx,
    {
      id: `${volume.volumeId}:data`,
      type: 'image',
      volumeId: volume.volumeId,
      imageIds: volume.imageIds,
      imageVolume: volume,
      initialImageIdIndex: 0,
      reference,
    },
    {}
  );

  ctx.display.renderNow.mockImplementation(() => attachment.render());

  if (appearance) {
    attachment.updateAppearance(appearance);
  }

  return { ctx, attachment, volume, rendering: attachment.rendering };
}

let drawSpy;
let putImageDataSpy;

/** The image of the slice that the draw step drew last. */
function lastDrawnImage() {
  return drawSpy.mock.contexts.at(-1).getImage();
}

/** The RGBA bytes of the slice that the draw step coloured last. */
function lastColouredPixels() {
  return Array.from(putImageDataSpy.mock.calls.at(-1)[0].data);
}

function lastDrawnPixels() {
  return Array.from(lastDrawnImage().getPixelData());
}

describe('CanvasCpuSliceRenderPath', () => {
  let voiSpy;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    voiSpy = jest
      .spyOn(setDefaultVolumeVOIModule, 'getDefaultVolumeVOISync')
      .mockReturnValue({ voiRange: { lower: 0, upper: 400 } });
    drawSpy = jest.spyOn(PlanarCpuSliceCanvas.prototype, 'draw');
    putImageDataSpy = jest.spyOn(
      CanvasRenderingContext2D.prototype,
      'putImageData'
    );
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    voiSpy.mockRestore();
    drawSpy.mockRestore();
    putImageDataSpy.mockRestore();
  });

  it('samples once and redraws from the kept slice while the plane stays', async () => {
    const { attachment, rendering } = await mount();

    attachment.render();
    attachment.render();

    expect(rendering.getSliceCacheStatistics().misses).toBe(1);
    expect(drawSpy).toHaveBeenCalledTimes(2);
    expect(drawSpy.mock.calls[0][0].invalidated).toBe(true);
    expect(drawSpy.mock.calls[1][0].invalidated).toBe(false);
    expect(putImageDataSpy).toHaveBeenCalledTimes(1);
    expect(rendering.renderingInvalidated).toBe(false);
  });

  it('reports each draw, including a cached slice, and leaves IMAGE_RENDERED to the viewport', async () => {
    const { attachment, ctx } = await mount();
    const listener = jest.fn();

    ctx.viewport.element.addEventListener(Events.IMAGE_RENDERED, listener);
    attachment.render();
    attachment.render();

    expect(listener).not.toHaveBeenCalled();
    expect(ctx.display.markRendered).toHaveBeenCalledTimes(2);
  });

  it('keeps the actor entry, the image data and the frame of reference of the volume', async () => {
    const { attachment, rendering, volume } = await mount();
    const entry = attachment.getActorEntry({
      id: 'cpu-volume:data',
      volumeId: volume.volumeId,
      imageIds: volume.imageIds,
    });
    const imageData = attachment.getImageData();

    expect(entry.displaySetId).toBe('cpu-volume:data');
    expect(entry.actor).toBe(rendering.compatibilityActor);
    expect(entry.actor.getClassName()).toBe('CanvasActor');
    expect(imageData.dimensions).toEqual([4, 4, 4]);
    expect(imageData.voxelManager).toBe(volume.voxelManager);
    expect(attachment.getFrameOfReferenceUID()).toBe('cpu-frame');
  });

  it('draws a LINEAR straight cut of voxel size first, then the screen grid at rest', async () => {
    const { attachment, rendering } = await mount();

    attachment.render();

    expect(lastDrawnImage().width).toBe(4);
    expect(lastDrawnImage().height).toBe(4);

    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);

    expect(rendering.getSliceCacheStatistics().refined).toBe(1);
    expect(lastDrawnImage().width).toBe(1);
    expect(lastDrawnPixels()).toEqual([166.5]);
  });

  it('samples a linear plane through the half-voxel boundary of the volume', async () => {
    const { attachment } = await mount({
      camera: coronalCamera([1.5, -0.25, 1.5]),
    });

    attachment.render();
    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);

    expect(lastDrawnPixels()).toEqual([151.5]);
  });

  it('draws nothing for a plane outside the volume', async () => {
    const { attachment, ctx } = await mount({
      camera: coronalCamera([1.5, -0.75, 1.5]),
    });

    attachment.render();

    expect(drawSpy).not.toHaveBeenCalled();
    expect(ctx.display.markRendered).not.toHaveBeenCalled();
  });

  it('keeps a NEAREST straight cut at voxel size, on the nearest slice, without smoothing', async () => {
    const { attachment, ctx, rendering } = await mount({
      appearance: { interpolationType: InterpolationType.NEAREST },
    });
    const smoothing = [];

    jest.spyOn(ctx.cpu.context, 'drawImage').mockImplementation(function () {
      smoothing.push(this.imageSmoothingEnabled);
    });
    attachment.render();
    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);

    expect(rendering.getSliceCacheStatistics().refined).toBe(0);
    expect(lastDrawnImage().width).toBe(4);
    expect(smoothing.at(-1)).toBe(false);
    expect(
      lastDrawnPixels().every((value) => Math.floor(value / 10) % 10 === 1)
    ).toBe(true);
  });

  it('samples an oblique slice on the screen grid at rest', async () => {
    const { attachment, rendering } = await mount({
      canvas: createCanvas(20, 10),
      camera: obliqueCamera(),
      appearance: { interpolationType: InterpolationType.NEAREST },
    });

    attachment.render();

    const voxelSize = lastDrawnImage();

    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);

    expect(voxelSize.width).not.toBe(20);
    expect(rendering.getSliceCacheStatistics().refined).toBe(1);
    expect(lastDrawnImage().width).toBe(20);
    expect(lastDrawnImage().height).toBe(10);
  });

  it('does not sample again for zoom, pan or VOI', async () => {
    const camera = axialCamera(1);
    const { attachment, ctx, rendering } = await mount({
      canvas: createCanvas(8, 8),
      camera,
      appearance: { interpolationType: InterpolationType.NEAREST },
    });

    attachment.render();
    ctx.view.activeSourceICamera = { ...camera, parallelScale: 1 };
    attachment.render();
    ctx.view.activeSourceICamera = {
      ...camera,
      parallelScale: 1,
      focalPoint: [1, 1, 1],
    };
    attachment.render();
    attachment.updateAppearance({
      interpolationType: InterpolationType.NEAREST,
      voiRange: { lower: 0, upper: 100 },
    });
    attachment.render();

    expect(rendering.getSliceCacheStatistics().misses).toBe(1);
    expect(drawSpy.mock.calls.at(-1)[0].invalidated).toBe(true);
    expect(lastDrawnImage().minPixelValue).toBeGreaterThanOrEqual(100);
    expect(lastColouredPixels().every((value) => value === 255)).toBe(true);
  });

  it('finds a prefetched neighbour slice on a scroll', async () => {
    const { attachment, ctx, rendering } = await mount({
      canvas: createCanvas(8, 8),
      camera: axialCamera(1),
      appearance: { interpolationType: InterpolationType.NEAREST },
    });

    attachment.render();
    ctx.view.activeSourceICamera = axialCamera(2);
    attachment.render();
    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);
    jest.runOnlyPendingTimers();

    expect(rendering.getSliceCacheStatistics().prefetched).toBeGreaterThan(0);

    const misses = rendering.getSliceCacheStatistics().misses;

    ctx.view.activeSourceICamera = axialCamera(3);
    attachment.render();

    expect(rendering.getSliceCacheStatistics().misses).toBe(misses);
    expect(rendering.getSliceCacheStatistics().hits).toBe(1);
    expect(
      lastDrawnPixels().every((value) => Math.floor(value / 100) === 3)
    ).toBe(true);
  });

  it('draws maximum, minimum and average slabs', async () => {
    const pixelsOf = async (blendMode) => {
      const { attachment } = await mount({
        canvas: createCanvas(8, 8),
        camera: axialCamera(1),
        appearance: {
          interpolationType: InterpolationType.NEAREST,
          slabThickness: 2,
          blendMode,
        },
      });

      attachment.render();

      return lastDrawnPixels();
    };
    const maximum = await pixelsOf(BlendModes.MAXIMUM_INTENSITY_BLEND);
    const minimum = await pixelsOf(BlendModes.MINIMUM_INTENSITY_BLEND);
    const average = await pixelsOf(BlendModes.AVERAGE_INTENSITY_BLEND);

    expect(maximum.every((value) => value >= 100)).toBe(true);
    expect(minimum.every((value) => value < 100)).toBe(true);
    expect(
      average.every(
        (value, index) => value > minimum[index] && value < maximum[index]
      )
    ).toBe(true);
  });

  it('draws a coarse slab, never the plain slice, for a slab beyond the work done at once, then the slab sampled in steps at rest', async () => {
    const planar = getConfiguration().rendering.planar;
    const { cpuSlab } = planar;

    planar.cpuSlab = { ...cpuSlab, maxVoxelSamples: 0 };

    try {
      await drawsCoarseSlabThenStepsAtRest();
    } finally {
      planar.cpuSlab = cpuSlab;
    }
  });

  /**
   * Mounts a slab far thicker than the volume, which the work at once does
   * not cover, and checks that the first draw is a coarse slab and the draw
   * at rest the slab.
   */
  async function drawsCoarseSlabThenStepsAtRest() {
    // Four actual planes must exceed the budget, independent of how
    // far beyond the data the slab extends.
    const { attachment, rendering } = await mount({
      volume: createTestVolume({ side: 512 }),
      canvas: createCanvas(8, 8),
      camera: { ...axialCamera(1, 256), focalPoint: [255.5, 255.5, 1] },
      appearance: {
        interpolationType: InterpolationType.NEAREST,
        slabThickness: 2e5,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      },
    });

    attachment.render();
    rendering.refreshFidelity();

    expect(
      lastDrawnPixels().some((value) => Math.floor(value / 100) !== 1)
    ).toBe(true);
    expect(rendering.qualityPending).toBe(true);

    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);
    jest.runAllTimers();
    rendering.refreshFidelity();

    expect(
      lastDrawnPixels().every((value) => Math.floor(value / 100) === 3)
    ).toBe(true);
    expect(rendering.qualityPending).toBe(false);
  }

  it('draws the full slab of a plane of the voxel grid within the work bound of rendering.planar.cpuSlab at once, with no coarse slab', async () => {
    const { attachment, rendering } = await mount({
      canvas: createCanvas(8, 8),
      camera: axialCamera(1),
      appearance: {
        interpolationType: InterpolationType.NEAREST,
        slabThickness: 2e5,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      },
    });

    attachment.render();
    rendering.refreshFidelity();

    expect(
      lastDrawnPixels().every((value) => Math.floor(value / 100) === 3)
    ).toBe(true);
    expect(rendering.qualityPending).toBe(false);
  });

  it('samples again and renders when the dimension group of a dynamic volume changes', async () => {
    const volume = createTestVolume({ dynamic: true });
    const { attachment, ctx, rendering } = await mount({
      volume,
      canvas: createCanvas(8, 8),
      camera: axialCamera(1),
      appearance: { interpolationType: InterpolationType.NEAREST },
    });

    attachment.render();
    volume.dimensionGroupNumber = 2;
    volume.refill(1000);
    eventTarget.dispatchEvent(
      new CustomEvent(Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED, {
        detail: { volumeId: volume.volumeId },
      })
    );

    expect(ctx.display.renderNow).toHaveBeenCalledTimes(1);
    expect(rendering.getSliceCacheStatistics().misses).toBe(2);
    expect(lastDrawnPixels().every((value) => value >= 1100)).toBe(true);

    attachment.removeData();
  });

  it('drops the kept slices at once on IMAGE_VOLUME_MODIFIED and renders at most once per throttle period', async () => {
    const cpuVolume = getConfiguration().rendering.planar.cpuVolume;
    const throttleMs = cpuVolume.volumeModifiedThrottleMs;

    cpuVolume.volumeModifiedThrottleMs = 50;

    const { attachment, ctx, rendering, volume } = await mount();
    const modified = () =>
      eventTarget.dispatchEvent(
        new CustomEvent(Events.IMAGE_VOLUME_MODIFIED, {
          detail: { volumeId: volume.volumeId },
        })
      );

    attachment.render();
    modified();
    modified();

    expect(ctx.display.renderNow).toHaveBeenCalledTimes(1);
    expect(volume.voxelManager.invalidateCache).toHaveBeenCalledTimes(2);

    attachment.render();

    expect(rendering.getSliceCacheStatistics().misses).toBe(3);

    jest.advanceTimersByTime(50);

    expect(ctx.display.renderNow).toHaveBeenCalledTimes(2);

    attachment.removeData();
    cpuVolume.volumeModifiedThrottleMs = throttleMs;
  });

  it('reads a streaming VOI once across samples, then refreshes the curve at completion', async () => {
    const volume = createTestVolume();
    volume.loadStatus = { loaded: false, loading: true };
    const { attachment, rendering } = await mount({ volume });
    const initialReads = voiSpy.mock.calls.length;
    expect(initialReads).toBe(1);
    attachment.render();
    attachment.render();
    expect(voiSpy).toHaveBeenCalledTimes(1);
    const voiLUT = {
      firstValueMapped: 0,
      numBitsPerEntry: 8,
      lut: [0, 64, 255],
    };
    voiSpy.mockReturnValue({
      voiRange: { lower: 0, upper: 2 },
      voiLUTFunction: 'SIGMOID',
      voiLUT,
    });
    volume.loadStatus = { loaded: true, loading: false };
    const completed = () =>
      eventTarget.dispatchEvent(
        new CustomEvent(Events.IMAGE_VOLUME_LOADING_COMPLETED, {
          detail: { volumeId: volume.volumeId },
        })
      );
    completed();
    expect(rendering.defaultVOILUT).toEqual(voiLUT);
    expect(rendering.defaultVOILUTFunction).toBe('SIGMOID');
    expect(rendering.defaultVOIRange).toEqual({ lower: 0, upper: 2 });
    attachment.render();
    completed();
    expect(voiSpy).toHaveBeenCalledTimes(2);
    attachment.removeData();
  });

  it('clears the voxel cache again on the deferred loading-completed render', async () => {
    let animationFrameCallback;
    const requestAnimationFrame = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        animationFrameCallback = callback;

        return 1;
      });
    const cancelAnimationFrame = jest
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation(jest.fn());
    const { attachment, ctx, volume } = await mount();

    ctx.display.renderNow.mockImplementation(jest.fn());
    eventTarget.dispatchEvent(
      new CustomEvent(Events.IMAGE_VOLUME_LOADING_COMPLETED, {
        detail: { volumeId: volume.volumeId },
      })
    );

    expect(volume.voxelManager.invalidateCache).toHaveBeenCalledTimes(1);
    expect(ctx.display.renderNow).toHaveBeenCalledTimes(1);

    animationFrameCallback();

    expect(volume.voxelManager.invalidateCache).toHaveBeenCalledTimes(2);
    expect(ctx.display.renderNow).toHaveBeenCalledTimes(2);

    attachment.removeData();
    requestAnimationFrame.mockRestore();
    cancelAnimationFrame.mockRestore();
  });

  it('starts the load of a volume with no voxels yet and draws nothing', async () => {
    const volume = createTestVolume();

    volume.loadStatus = { loaded: false, loading: false };

    const { attachment, ctx } = await mount({ volume });

    attachment.render();
    attachment.render();

    expect(volume.load).toHaveBeenCalledTimes(1);
    expect(ctx.display.setNeedsRender).toHaveBeenCalled();
    expect(drawSpy).not.toHaveBeenCalled();
  });

  it('records the volume quality and never reports an interactive reduction', async () => {
    const volume = createTestVolume();
    const record = {
      grid: { spacing: [1, 1, 1] },
      missing: 0,
      voxels: 1,
      lowest: 8,
      reduction: 'none',
    };

    volume.getVoxelQuality = jest.fn(() => record);

    const { attachment, rendering } = await mount({ volume });

    attachment.render();

    expect(rendering.voxelQuality).toBe(record);
    expect(rendering.fullGrid).toBe(volume.voxelGrid);
    expect(rendering.interactiveReduction).toBe(false);
    expect(
      shownStateOf(
        fidelityLinesFromBindings(undefined, [
          {
            record: rendering.voxelQuality,
            fullGrid: rendering.fullGrid,
            interactiveReduction: rendering.interactiveReduction,
          },
        ])
      )
    ).toBe('done');
  });

  it.each([
    [3, false],
    [4, true],
  ])(
    'draws a colour volume of %p components as a colour image',
    async (numberOfComponents, rgba) => {
      const { attachment } = await mount({
        volume: createColourVolume(numberOfComponents),
        canvas: createCanvas(8, 8),
        camera: axialCamera(1),
        appearance: { interpolationType: InterpolationType.NEAREST },
      });

      attachment.render();

      const image = lastDrawnImage();
      const pixels = lastDrawnPixels();

      expect(image.color).toBe(true);
      expect(image.rgba).toBe(rgba);
      expect(image.numberOfComponents).toBe(numberOfComponents);
      expect(image.getPixelData()).toBeInstanceOf(Uint8Array);
      expect(pixels).toHaveLength(16 * numberOfComponents);

      const voxels = [];

      for (let pixel = 0; pixel < 16; pixel++) {
        const first = pixels[pixel * numberOfComponents];

        voxels.push(first);
        expect(Math.floor(first / 16)).toBe(1);

        for (let component = 1; component < numberOfComponents; component++) {
          expect(pixels[pixel * numberOfComponents + component]).toBe(
            first + 64 * component
          );
        }
      }

      expect(voxels.sort((a, b) => a - b)).toEqual(
        Array.from({ length: 16 }, (_, index) => 16 + index)
      );
    }
  );

  it('draws a LINEAR oblique slice of a colour volume on the screen grid at rest', async () => {
    const { attachment, rendering } = await mount({
      volume: createColourVolume(3),
      canvas: createCanvas(12, 10),
      camera: obliqueCamera(),
    });

    attachment.render();
    jest.advanceTimersByTime(CPU_SLICE_REST_DELAY_MS);

    const image = lastDrawnImage();
    const pixels = lastDrawnPixels();

    expect(rendering.getSliceCacheStatistics().refined).toBe(1);
    expect(image.color).toBe(true);
    expect(image.width).toBe(12);
    expect(pixels).toHaveLength(12 * 10 * 3);
    expect(pixels.some((value) => value > 0)).toBe(true);
    expect(image.maxPixelValue).toBeLessThanOrEqual(255);
  });

  it('colours a labelmap with its canvas actor and not with the VOI pipeline', async () => {
    const { attachment, rendering } = await mount({
      volume: createTestVolume({ ArrayType: Uint8Array }),
      reference: { kind: 'segmentation' },
      appearance: { interpolationType: InterpolationType.NEAREST },
    });
    const renderActor = jest
      .spyOn(rendering.compatibilityActor, 'render')
      .mockImplementation(jest.fn());

    attachment.render();

    const actorImage = rendering.compatibilityActor.getImage();

    expect(drawImageSync).not.toHaveBeenCalled();
    expect(renderActor).toHaveBeenCalledTimes(1);
    expect(actorImage.width).toBe(4);
    expect(actorImage.getScalarData()).toBeInstanceOf(Uint8Array);
  });
});

describe('PlanarCpuSliceCanvas', () => {
  const slice = (pixelData, overrides = {}) => ({
    pixelData,
    width: 2,
    height: 1,
    origin: [0, 0, 0],
    xDirection: [1, 0, 0],
    yDirection: [0, 1, 0],
    zDirection: [0, 0, 1],
    spacing: [1, 1],
    min: Math.min(...pixelData),
    max: Math.max(...pixelData),
    insideVolume: true,
    sampledFor: { interpolationType: InterpolationType.LINEAR, sliceIndex: 0 },
    ...overrides,
  });

  it('keeps fractional CT and PT samples until display mapping', () => {
    const ct = new PlanarCpuSliceCanvas(
      createTestVolume({ ArrayType: Float32Array })
    );
    const pt = new PlanarCpuSliceCanvas(
      createTestVolume({ ArrayType: Float32Array, modality: 'PT' })
    );
    const samples = new Float32Array([1.4, 2.6]);
    const ctImage = ct.setSlice(slice(samples)).image;
    const ptImage = pt.setSlice(slice(samples)).image;

    expect(ctImage.getPixelData()).toBe(samples);
    expect(ctImage.minPixelValue).toBeCloseTo(1.4);
    expect(ctImage.maxPixelValue).toBeCloseTo(2.6);
    expect(ptImage.getPixelData()).toBe(samples);
    expect(ptImage.minPixelValue).toBeCloseTo(1.4);
  });

  it('makes an RGBA image of a slice with 4 components', () => {
    const canvas = new PlanarCpuSliceCanvas(createColourVolume(4));
    const pixels = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
    const image = canvas.setSlice(
      slice(pixels, { numberOfComponents: 4 })
    ).image;

    expect(image.color).toBe(true);
    expect(image.rgba).toBe(true);
    expect(image.numberOfComponents).toBe(4);
    expect(image.getPixelData()).toBe(pixels);
    expect(image.voxelManager.getAtIndex(1)).toEqual([4, 5, 6]);
  });

  /**
   * Draws a slice of float values with a presentation on a fresh target and
   * returns the RGBA bytes of the coloured slice and the transform it was
   * drawn with.
   */
  const drawSlice = (volume, sliceToDraw, appearance) => {
    const canvas = new PlanarCpuSliceCanvas(volume);
    const target = createCanvas(4, 4);
    const context = target.getContext('2d');
    const putImageData = jest.spyOn(
      context.constructor.prototype,
      'putImageData'
    );
    const setTransform = jest.spyOn(context, 'setTransform');

    canvas.setSlice(sliceToDraw);
    canvas.draw({
      target: {
        canvas: target,
        context,
        composition: { clearedRenderPassId: -1, renderPassId: 1 },
      },
      camera: {
        focalPoint: [2, 0.5, 0],
        parallelScale: 2,
        viewPlaneNormal: [0, 0, -1],
        viewUp: [0, -1, 0],
      },
      appearance,
      invalidated: true,
    });

    const pixels = Array.from(putImageData.mock.calls.at(-1)[0].data);
    const transform = setTransform.mock.calls.at(-1);

    putImageData.mockRestore();

    return { pixels, transform };
  };
  const channel = (pixels, offset) => pixels.filter((_, i) => i % 4 === offset);

  it('colours a slice with the colour table of the GPU draw step, over the VOI and between whole values', () => {
    const { pixels } = drawSlice(
      createTestVolume(),
      slice(new Float32Array([0, 100, 200.5, 400]), { width: 4 }),
      { voiRange: { lower: 0, upper: 400 } }
    );

    channel(pixels, 0).forEach((red, index) => {
      expect(
        Math.abs(red - (255 * [0, 100, 200.5, 400][index]) / 400)
      ).toBeLessThanOrEqual(1);
    });
    expect(channel(pixels, 0)).toEqual(channel(pixels, 1));
    expect(channel(pixels, 3)).toEqual([255, 255, 255, 255]);
  });

  it('reads the values of a colormap opacity mapping as values of the data, as the legacy volume viewport and the GPU draw step do', () => {
    const { pixels } = drawSlice(
      createTestVolume({ ArrayType: Float32Array, modality: 'PT' }),
      slice(new Float32Array([0, 1, 5, 10]), { width: 4 }),
      {
        voiRange: { lower: 0, upper: 20 },
        colormap: {
          name: 'hsv',
          opacityMapping: [
            { value: 0, opacity: 0 },
            { value: 10, opacity: 1 },
          ],
        },
      }
    );
    const alphas = channel(pixels, 3);

    [0, 25.5, 127.5, 255].forEach((alpha, index) => {
      expect(Math.abs(alphas[index] - alpha)).toBeLessThanOrEqual(1);
    });
  });

  it('multiplies the alpha by the opacity of the presentation', () => {
    const { pixels } = drawSlice(
      createTestVolume(),
      slice(new Float32Array([0, 400])),
      { voiRange: { lower: 0, upper: 400 }, opacity: 0.5 }
    );

    expect(channel(pixels, 3)).toEqual([128, 128]);
  });

  it('leaves the pixels outside the faces of the volume clear', () => {
    const { pixels } = drawSlice(
      createTestVolume(),
      slice(new Float32Array([100, 100, 100, 100]), {
        width: 4,
        origin: [-1.25, 1, 1],
        insideVolume: false,
      }),
      { voiRange: { lower: 0, upper: 400 } }
    );

    expect(channel(pixels, 3)).toEqual([0, 255, 255, 255]);
  });

  it('moves a NEAREST slice back by a small part of a pixel, so that a tie shows the next pixel as the GPU does', () => {
    const appearance = { voiRange: { lower: 0, upper: 400 } };
    const values = new Float32Array([0, 400]);
    const linear = drawSlice(createTestVolume(), slice(values), appearance);
    const nearest = drawSlice(createTestVolume(), slice(values), {
      ...appearance,
      interpolationType: InterpolationType.NEAREST,
    });
    const [a, b, c, d, e, f] = linear.transform;

    expect(nearest.transform[4]).toBeCloseTo(e - (a + c) / 8192, 9);
    expect(nearest.transform[5]).toBeCloseTo(f - (b + d) / 8192, 9);
    expect(nearest.transform[4]).toBeLessThan(e);
  });

  it('blends a translucent slice of the screen grid with its alpha before rounding, as the GPU blends a layer', () => {
    const camera = axialCamera(1);
    const screen = getScreenSliceGeometry({
      camera,
      canvasWidth: 4,
      canvasHeight: 4,
    });
    const values = new Float32Array(16).fill(0);

    values[0] = 255;
    values[1] = 1;

    const canvas = new PlanarCpuSliceCanvas(createTestVolume());
    const target = createCanvas(4, 4);
    const context = target.getContext('2d');
    const below = context.createImageData(4, 4);

    below.data.forEach((_, index) => {
      below.data[index] = index % 4 === 3 ? 255 : 128;
    });
    jest.spyOn(context, 'getImageData').mockReturnValue(below);

    const putImageData = jest.spyOn(context, 'putImageData');

    canvas.setSlice(slice(values, { ...screen, zDirection: [0, 0, 1] }));
    canvas.draw({
      target: {
        canvas: target,
        context,
        composition: { clearedRenderPassId: -1, renderPassId: 1 },
      },
      camera,
      appearance: {
        voiRange: { lower: 0, upper: 255 },
        colormap: {
          name: 'hsv',
          opacityMapping: [
            { value: 0, opacity: 0 },
            { value: 255, opacity: 0.6 },
          ],
        },
      },
      invalidated: true,
    });

    const call = putImageData.mock.calls.find(([data]) => data === below);
    const pixel = (index) =>
      Array.from(below.data.slice(index * 4, index * 4 + 4));

    expect(getSliceCanvasTransform(screen, camera, target)).toEqual([
      1, 0, 0, 1, 0, 0,
    ]);
    expect(call).toBeDefined();
    expect(pixel(0)).toEqual([204, 51, 51, 255]);
    expect(pixel(1)).toEqual([128, 128, 128, 255]);
    expect(pixel(2)).toEqual([128, 128, 128, 255]);
  });

  function nearestLookups(draw) {
    const floor = jest.spyOn(Math, 'floor');
    try {
      draw();
      return floor.mock.calls.length;
    } finally {
      floor.mockRestore();
    }
  }

  it('redraws a translucent CT at screen resolution with no coordinate lookup and one alpha rounding', () => {
    const width = 24;
    const height = 16;
    const camera = axialCamera(1);
    const geometry = getScreenSliceGeometry({
      camera,
      canvasWidth: width,
      canvasHeight: height,
    });
    const values = new Float32Array(width * height).fill(255);
    values[0] = 1;
    values[1] = 0;
    const canvas = new PlanarCpuSliceCanvas(createTestVolume());
    canvas.setSlice(slice(values, { ...geometry, zDirection: [0, 0, 1] }));
    const target = createCanvas(width, height);
    const context = target.getContext('2d');
    const below = context.createImageData(width, height);
    const get = jest.spyOn(context, 'getImageData').mockReturnValue(below);
    const draw = () =>
      canvas.draw({
        target: {
          canvas: target,
          context,
          composition: { clearedRenderPassId: -1, renderPassId: 1 },
        },
        camera,
        appearance: {
          voiRange: { lower: 0, upper: 255 },
          colormap: {
            name: 'hsv',
            opacityMapping: [
              { value: 0, opacity: 0 },
              { value: 255, opacity: 0.6 },
            ],
          },
        },
        invalidated: false,
      });
    try {
      draw();
      below.data.fill(128);
      const lookups = nearestLookups(draw);
      // A value of 1 has opacity 0.6/255. Rounding its opacity to 1/255
      // before the blend would change a channel.
      expect(Array.from(below.data.slice(0, 8))).toEqual(Array(8).fill(128));
      expect(Array.from(below.data.slice(8, 12))).toEqual([204, 51, 51, 128]);
      expect(lookups).toBe(0);
    } finally {
      get.mockRestore();
      canvas.release();
    }
  });

  it.each([
    ['exact 2:1 ties', -1, 0, 0, false],
    ['a flipped image panned past the canvas', 1, 4.25, -3.5, false],
    ['a transparent background', -1, -2, 1.25, true],
  ])(
    'redraws an unchanged CT under a brush by row and column with %s',
    (_, flip, dx, dy, transparent) => {
      const width = 48,
        height = 32;
      const screen = createCanvas(width / 2, height / 2);
      const context = screen.getContext('2d');
      const below = context.createImageData(screen.width, screen.height);
      const background = Uint8ClampedArray.from(below.data, (_, i) => i % 199);
      const camera = {
        ...axialCamera(0, height / 2),
        focalPoint: [(width - 1) / 2 + dx, (height - 1) / 2 + dy, 0],
        viewPlaneNormal: [0, 0, flip],
      };
      const image = slice(
        Uint8Array.from({ length: width * height }, (_, i) =>
          transparent ? (i % 5 ? 255 : 0) : i % 251
        ),
        { width, height }
      );
      const canvas = new PlanarCpuSliceCanvas(createTestVolume());
      canvas.setSlice(image);
      const args = {
        target: {
          canvas: screen,
          context,
          composition: { clearedRenderPassId: -1, renderPassId: 1 },
        },
        camera,
        invalidated: false,
        appearance: {
          interpolationType: InterpolationType.NEAREST,
          voiRange: { lower: 0, upper: 255 },
          ...(transparent
            ? {
                colormap: {
                  name: 'hsv',
                  opacityMapping: [
                    { value: 0, opacity: 0 },
                    { value: 255, opacity: 1 },
                  ],
                },
              }
            : {}),
        },
      };
      const get = jest.spyOn(context, 'getImageData').mockReturnValue(below);
      const put = jest.spyOn(context.constructor.prototype, 'putImageData');
      try {
        canvas.draw(args);
        const source = put.mock.calls.find(([pixels]) => pixels !== below)[0]
          .data;
        expect(source[3]).toBe(transparent ? 0 : 255);
        expect(source[7]).toBe(255);
        const [a, b, c, d, e, f] = getSliceCanvasTransform(
          image,
          camera,
          screen
        );
        expect([b, c]).toEqual([0, 0]);
        const expected = background.slice();
        for (let y = 0; y < screen.height; y++) {
          for (let x = 0; x < screen.width; x++) {
            const i = Math.floor((x + 0.5 - e) / a + 1e-6);
            const j = Math.floor((y + 0.5 - f) / d + 1e-6);
            const offset = 4 * (j * width + i);
            if (
              i >= 0 &&
              j >= 0 &&
              i < width &&
              j < height &&
              source[offset + 3]
            )
              expected.set(
                source.subarray(offset, offset + 3),
                4 * (y * screen.width + x)
              );
          }
        }
        // The LUT and slice are already ready when the next mark is drawn.
        below.data.set(background);
        const lookups = nearestLookups(() => canvas.draw(args));
        expect(below.data).toEqual(expected);
        // Nearest sampling on either axis is independent of the other one.
        expect(lookups).toBeLessThanOrEqual(screen.width + screen.height);
      } finally {
        put.mockRestore();
        get.mockRestore();
        canvas.release();
      }
    }
  );

  it('makes the image again only for another slice', () => {
    const canvas = new PlanarCpuSliceCanvas(createTestVolume());
    const first = slice(new Int16Array([1, 2]));

    expect(canvas.setSlice(first).changed).toBe(true);
    expect(canvas.setSlice(first).changed).toBe(false);
    expect(canvas.setSlice(slice(new Int16Array([1, 2]))).changed).toBe(true);
  });
});

describe('getSliceCanvasTransform', () => {
  const apply = (transform, [u, v]) => [
    transform[0] * u + transform[2] * v + transform[4],
    transform[1] * u + transform[3] * v + transform[5],
  ];

  it('puts each pixel centre where the world to canvas function puts its world position, for a rotated, flipped and zoomed camera', () => {
    const canvas = { width: 40, height: 30 };
    const camera = {
      focalPoint: [1, 2, 0],
      parallelScale: 7,
      viewPlaneNormal: [0, 0, -1],
      viewUp: [Math.sin(0.4), Math.cos(0.4), 0],
    };
    const slice = {
      origin: [-3, -2, 0],
      xDirection: [1, 0, 0],
      yDirection: [0, 1, 0],
      spacing: [0.5, 2],
      width: 12,
      height: 4,
    };
    const transform = getSliceCanvasTransform(slice, camera, canvas);

    [
      [0, 0],
      [11, 0],
      [0, 3],
      [7, 2],
    ].forEach(([column, row]) => {
      const world = [
        slice.origin[0] + column * slice.spacing[0],
        slice.origin[1] + row * slice.spacing[1],
        0,
      ];
      const expected = worldToCanvasPlanarViewState({
        camera,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        worldPos: world,
      });
      const actual = apply(transform, [column + 0.5, row + 0.5]);

      expect(actual[0]).toBeCloseTo(expected[0], 3);
      expect(actual[1]).toBeCloseTo(expected[1], 3);
    });
  });

  it('maps a slice of the screen grid to the canvas one to one', () => {
    const camera = {
      focalPoint: [10, -4, 7],
      parallelScale: 33,
      viewPlaneNormal: [Math.SQRT1_2, 0, Math.SQRT1_2],
      viewUp: [0, 1, 0],
    };
    const screen = getScreenSliceGeometry({
      camera,
      canvasWidth: 300,
      canvasHeight: 200,
    });

    expect(
      getSliceCanvasTransform(screen, camera, { width: 300, height: 200 })
    ).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe('PlanarSliceSampler for a draw step that enlarges colours', () => {
  it('samples a LINEAR straight cut on the screen grid at rest, a NEAREST one not', () => {
    const volume = createTestVolume();
    const camera = axialCamera(1);
    const screen = getScreenSliceGeometry({
      camera,
      canvasWidth: 8,
      canvasHeight: 8,
    });
    const colours = new PlanarSliceSampler({ enlargesColours: true });
    const values = new PlanarSliceSampler();
    const linear = { interpolationType: InterpolationType.LINEAR };
    const nearest = { interpolationType: InterpolationType.NEAREST };

    colours.sample(volume, camera, linear, screen);
    values.sample(volume, camera, linear, screen);

    expect(colours.sampleFiner(volume, camera, linear, screen)).toBeDefined();
    expect(values.sampleFiner(volume, camera, linear, screen)).toBeUndefined();

    colours.sample(volume, camera, nearest, screen);

    expect(
      colours.sampleFiner(volume, camera, nearest, screen)
    ).toBeUndefined();
  });
});
