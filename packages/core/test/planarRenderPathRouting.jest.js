import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import {
  BlendModes,
  Events,
  MetadataModules,
  OrientationAxis,
} from '../src/enums';
import eventTarget from '../src/eventTarget';
import triggerEvent from '../src/utilities/triggerEvent';
import * as capabilities from '../src/utilities/renderingCapabilities';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import * as metaData from '../src/metaData';
import cache from '../src/cache/cache';
import ImageVolume from '../src/cache/classes/ImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import VoxelManager from '../src/utilities/VoxelManager';
import { setTextureMode } from '../src/init';
import { getSlabSampleOffsets } from '../src/utilities/sampleVolumeSlice';
import {
  defaultVolumeStrategyProvider,
  selectFirstReadyStrategy,
} from '../src/RenderingEngine/helpers/volumeRenderStrategy';
import * as lifecycle from '../src/RenderingEngine/helpers/volumeStrategyLifecycle';
import {
  PlanarRenderPathDecisionService,
  getCpuSlabLimit,
  getCpuSlabWork,
  hasSlab,
} from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
import { VtkGpuVolumeSliceRenderPath } from '../src/RenderingEngine/Viewports/Planar/VtkGpuVolumeSliceRenderPath';
import PlanarViewport, {
  CPU_SLAB_RETURN_DELAY_MS,
  getRemountedViewPropOrder,
} from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { displaySetRegistry } from '@cornerstonejs/metadata';

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

/**
 * A volume with the fields that the decision and the viewport read. The
 * voxels are not read.
 */
function createVolume({
  volumeId = 'ct-volume',
  dimensions = [8, 6, 10],
  spacing = [1, 1, 2],
  direction = [1, 0, 0, 0, 1, 0, 0, 0, 1],
  imageIds = Array.from({ length: dimensions[2] }, (_, i) => `ct:${i}`),
} = {}) {
  const origin = [0, 0, 0];
  const imageData = vtkImageData.newInstance({ spacing, origin, direction });

  imageData.setDimensions(dimensions);

  return {
    volumeId,
    imageIds,
    dimensions,
    spacing,
    direction,
    origin,
    dataType: 'Int16Array',
    voxelGrid: { dimensions, spacing, direction, origin },
    isDynamicVolume: () => false,
    imageData,
    metadata: { FrameOfReferenceUID: 'routing-frame' },
    loadStatus: { loaded: true, loading: false },
    load: jest.fn(),
    getVoxelQuality: jest.fn(() => undefined),
    voxelManager: {
      numberOfComponents: 1,
      getConstructor: () => Int16Array,
      getRange: () => [-1000, 2000],
    },
  };
}

describe('automatic texture selection for slabs', () => {
  const dataSet = {
    imageIds: Array.from({ length: 135 }, (_, i) => `ct:${i}`),
    volumeId: 'ct-volume',
  };
  const ctSpacing = [0.98, 0.98, 3.27];
  const mip = {
    textureMode: 'auto',
    slabThickness: 20,
    blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
  };
  let service;
  let volume;

  beforeEach(() => {
    service = new PlanarRenderPathDecisionService();
    volume = createVolume({ dimensions: [512, 512, 135], spacing: ctSpacing });
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((id) => (id === 'ct-volume' ? volume : undefined));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('cuts a slab on the CPU while the texture budget has no room for the texture that the view needs', () => {
    const select = (options = {}) =>
      service.select(dataSet, { ...mip, viewportId: 'pane', ...options });
    const canHold = jest
      .spyOn(volumeTextureStore, 'canHold')
      .mockReturnValue(false);

    jest
      .spyOn(capabilities, 'getRenderingCapabilities')
      .mockReturnValue({ webgl: true, floatLinear: true });
    volume.isDynamicVolume = () => true;
    volume.numDimensionGroups = 5;

    for (const options of [
      {},
      { textureMode: '3d' },
      { dimensionGroupNumber: 3 },
      { role: 'overlay', holdsGpuSlab: true },
    ]) {
      expect(select(options)).toMatchObject({
        renderMode: PlanarRenderModeId.VTK_CPU_SLICE,
        reason: 'textureBudget',
      });
    }
    // The set of the volume, or the one of the pane for its own group.
    expect(canHold.mock.calls.map(([, name]) => name)).toEqual([
      'full-resolution/full-extent',
      'full-resolution/full-extent',
      expect.stringContaining('pane'),
      'full-resolution/full-extent',
    ]);

    canHold.mockReturnValue(true);
    expect(select({ dimensionGroupNumber: 3 })).toMatchObject({
      renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      reason: 'slab',
    });
  });

  it('cuts a segmentation overlay on the CPU for that reason only', () => {
    const mask = { ...dataSet, reference: { kind: 'segmentation' } };
    const select = () =>
      service.select(mask, { ...mip, viewportId: 'pane', role: 'overlay' });
    const canHold = jest.spyOn(volumeTextureStore, 'canHold');

    canHold.mockReturnValue(false);
    expect(select()).toMatchObject({
      renderMode: PlanarRenderModeId.VTK_CPU_SLICE,
      reason: 'textureBudget',
    });
    canHold.mockReturnValue(true);
    expect(select()).toMatchObject({
      renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      reason: 'notSampled',
    });
  });

  it('estimates the work of a CPU slab as the largest of the three planes of the voxel grid, one sample per voxel along the normal', () => {
    const ct = { dimensions: [512, 512, 135], spacing: ctSpacing };
    const thin = { dimensions: [512, 512, 600], spacing: [1.01, 1.01, 0.3] };
    const samplesAlong = (volume, axis, thickness) =>
      getSlabSampleOffsets(volume, thickness, volume.spacing[axis]).length;

    expect(samplesAlong(ct, 0, 10)).toBe(13);
    expect(samplesAlong(ct, 2, 10)).toBe(5);
    expect(getSlabSampleOffsets(ct, 10).length).toBe(13);
    expect(getCpuSlabWork(ct, 10)).toBe(
      Math.max(512 * 135 * 13, 512 * 512 * 5)
    );
    expect(getCpuSlabWork(thin, 10)).toBe(
      Math.max(
        512 * 600 * samplesAlong(thin, 0, 10),
        512 * 512 * samplesAlong(thin, 2, 10)
      )
    );
    expect(getCpuSlabWork(thin, 10) / getCpuSlabWork(ct, 10)).toBeGreaterThan(
      4
    );
    expect(getCpuSlabWork(ct, 0)).toBe(512 * 512);
    expect(getCpuSlabLimit(ct, 10)).toBeUndefined();
    expect(getCpuSlabLimit(ct, 10.01)).toBe('slab');
    expect(getCpuSlabLimit(thin, 10)).toBeUndefined();
    expect(
      getCpuSlabLimit(
        { dimensions: [1024, 1024, 2000], spacing: [0.5, 0.5, 0.5] },
        10
      )
    ).toBe('slabWork');
  });

  const orientations = [
    OrientationAxis.AXIAL,
    OrientationAxis.CORONAL,
    OrientationAxis.SAGITTAL,
    OrientationAxis.ACQUISITION,
    {
      viewPlaneNormal: [0, -Math.cos(0.3), Math.sin(0.3)],
      viewUp: [0, Math.sin(0.3), Math.cos(0.3)],
    },
  ];
  const blendModes = [
    BlendModes.COMPOSITE,
    BlendModes.MAXIMUM_INTENSITY_BLEND,
    BlendModes.MINIMUM_INTENSITY_BLEND,
    BlendModes.AVERAGE_INTENSITY_BLEND,
  ];

  function modeOf(options) {
    return service.select(dataSet, { preferVolumePath: true, ...options })
      .renderMode;
  }

  it('budgets the oblique sampling interval in voxel coordinates, including screen refinement', () => {
    volume = createVolume({
      dimensions: [512, 512, 200],
      spacing: [0.7, 0.7, 0.3],
    });
    const orientation = {
      viewPlaneNormal: [0.5, 0, Math.sqrt(0.75)],
      viewUp: [0, 1, 0],
    };
    const options = { ...mip, slabThickness: 10, orientation };
    expect(
      getCpuSlabWork(volume, 10, { orientation, screenPixels: 1024 ** 2 })
    ).toBe(233 * 1024 ** 2);
    expect(
      service.select(dataSet, { ...options, preferVolumePath: true })
    ).toMatchObject({
      reason: 'slabWork',
      renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
    });
    expect(modeOf({ ...options, textureMode: '2d' })).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(modeOf({ ...options, orientation: OrientationAxis.AXIAL })).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(modeOf({ ...options, slabThickness: 2 })).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(
      modeOf({ ...options, slabThickness: 2, screenPixels: 1024 ** 2 })
    ).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);

    volume = createVolume({
      dimensions: [512, 512, 200],
      spacing: [0.7, 0.7, 0.3],
      direction: [Math.sqrt(0.75), 0, -0.5, 0, 1, 0, 0.5, 0, Math.sqrt(0.75)],
    });
    expect(modeOf(options)).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
    expect(modeOf({ ...options, orientation: OrientationAxis.AXIAL })).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
  });

  it('computes a slab of any blend mode on the CPU up to 10 mm and draws a thicker one on the GPU volume path in automatic mode', () => {
    blendModes.forEach((blendMode) => {
      [2, 5, 10].forEach((slabThickness) => {
        orientations.forEach((orientation) => {
          expect(
            modeOf({
              textureMode: 'auto',
              blendMode,
              slabThickness,
              orientation,
            })
          ).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
        });
      });
      [10.5, 40, 300].forEach((slabThickness) => {
        orientations.forEach((orientation) => {
          expect(
            modeOf({
              textureMode: 'auto',
              blendMode,
              slabThickness,
              orientation,
            })
          ).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
        });
      });
    });
  });

  it('samples a plain slice, and a thickness that gives one sample, on the CPU', () => {
    expect(getSlabSampleOffsets(volume, 0.9).length).toBe(1);
    expect(getSlabSampleOffsets(volume, 1).length).toBeGreaterThan(1);

    blendModes.forEach((blendMode) => {
      [undefined, 0, 0.9].forEach((slabThickness) => {
        orientations.forEach((orientation) => {
          expect(
            modeOf({
              textureMode: 'auto',
              blendMode,
              slabThickness,
              orientation,
            })
          ).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
        });
      });
      expect(
        modeOf({
          textureMode: 'auto',
          blendMode,
          slabThickness: 1,
          orientation: OrientationAxis.CORONAL,
        })
      ).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
    });
  });

  it('goes back to the sampled slice when the slab is turned off', () => {
    const options = { ...mip, orientation: OrientationAxis.CORONAL };

    expect(modeOf(options)).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
    expect(modeOf({ ...options, slabThickness: 0 })).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(
      modeOf({ ...options, slabThickness: 0, blendMode: BlendModes.COMPOSITE })
    ).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
  });

  it('follows the global texture mode when the data set has none', () => {
    const options = { orientation: OrientationAxis.CORONAL };

    setTextureMode('3d');

    expect(modeOf(options)).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);

    setTextureMode('auto');

    try {
      expect(modeOf(options)).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
      expect(
        modeOf({
          ...options,
          slabThickness: 20,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        })
      ).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
      expect(modeOf({ ...options, textureMode: '3d' })).toBe(
        PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
      );
    } finally {
      setTextureMode('3d');
    }
  });

  it('does not change the GPU volume path with a 3D texture request', () => {
    blendModes.forEach((blendMode) => {
      [undefined, 0, 10, 300].forEach((slabThickness) => {
        orientations.forEach((orientation) => {
          expect(
            modeOf({ textureMode: '3d', blendMode, slabThickness, orientation })
          ).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
        });
      });
    });
  });

  it('does not change the CPU backend', () => {
    blendModes.forEach((blendMode) => {
      [undefined, 0, 10, 300].forEach((slabThickness) => {
        ['auto', '3d'].forEach((textureMode) => {
          expect(
            modeOf({
              renderBackend: 'cpu',
              textureMode,
              blendMode,
              slabThickness,
              orientation: OrientationAxis.CORONAL,
            })
          ).toBe(PlanarRenderModeId.CANVAS_CPU_SLICE);
        });
      });
    });
  });

  it('counts a slab by its samples along the normal, whatever the blend mode', () => {
    expect(hasSlab(volume, undefined)).toBe(false);
    expect(hasSlab(volume, null)).toBe(false);
    for (const invalid of [NaN, Infinity, -1, '10', false]) {
      expect(() => hasSlab(volume, invalid)).toThrow(RangeError);
    }
    expect(hasSlab(volume, 0)).toBe(false);
    expect(hasSlab(volume, 0.9)).toBe(false);
    expect(hasSlab(volume, 1)).toBe(true);
    expect(hasSlab(volume, 300)).toBe(true);
  });
});

describe('PlanarViewport remount after presentation changes', () => {
  const displaySetId = 'ct-display-set';
  const volumeId = 'ct-volume';
  const engineId = 'routing-engine';
  const imageIds = Array.from({ length: 10 }, (_, i) => `ct:${i}`);
  let viewport;
  let provider;
  let volume;
  let pendingLoads;
  let deferLoads;
  let props;
  let renderer;
  let renderViewport;
  let pendingAdds;
  let deferAdds;

  const binding = () => viewport.bindings.get(displaySetId);
  const overlayId = 'pt-display-set';

  beforeEach(() => {
    const camera = vtkCamera.newInstance();
    props = [];
    renderer = {
      getActiveCamera: jest.fn(() => camera),
      addActor: jest.fn(),
      removeActor: jest.fn(),
      getActors: jest.fn(() => []),
      resetCameraClippingRange: jest.fn(),
      computeVisiblePropBounds: () => [1, -1, 1, -1, 1, -1],
      getViewProps: () => props,
      addViewProp: (prop) => {
        if (!props.includes(prop)) {
          props.push(prop);
        }
      },
      removeViewProp: (prop) => {
        props = props.filter((item) => item !== prop);
      },
    };

    renderingEngineCache.set({
      id: engineId,
      getRenderer: jest.fn(() => renderer),
      getViewports: jest.fn(() => (viewport ? [viewport] : [])),
      renderViewport: (renderViewport = jest.fn()),
    });
    viewport = new PlanarViewport({
      id: 'routing-viewport',
      element: document.createElement('div'),
      renderingEngineId: engineId,
      canvas: document.createElement('canvas'),
      sWidth: 200,
      sHeight: 100,
      defaultOptions: {},
    });
    provider = (type, imageId) => {
      const i = imageIds.indexOf(imageId);

      if (i < 0 || type !== MetadataModules.IMAGE_PLANE) {
        return;
      }

      return {
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, i * 2],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        rows: 6,
        columns: 8,
        frameOfReferenceUID: 'routing-frame',
      };
    };
    metaData.addProvider(provider, 10000);
    [displaySetId, overlayId].forEach((id) => {
      displaySetRegistry.add(id, {
        imageIds,
        volumeId,
      });
    });
    volume = createVolume({ imageIds });
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((id) => (id === volumeId ? volume : undefined));
    pendingLoads = [];
    deferLoads = false;
    pendingAdds = [];
    deferAdds = false;
    jest
      .spyOn(viewport.dataProvider, 'load')
      .mockImplementation((id, options) => {
        const data = {
          id,
          type: 'image',
          imageIds,
          imageVolume: volume,
          renderMode: options.renderMode,
          volumeId,
        };

        if (!deferLoads) {
          return Promise.resolve(data);
        }

        return new Promise((resolve) => {
          pendingLoads.push(() => resolve(data));
        });
      });
    viewport.renderPathResolver = {
      resolve: (_type, _data, options) => ({
        createRenderPath: () => ({
          addData: async (_ctx, data) => {
            if (deferAdds) {
              await new Promise((resolve) => pendingAdds.push(resolve));
            }

            const actor = {
              displaySetId: data.id,
              renderMode: options.renderMode,
            };

            renderer.addViewProp(actor);

            return {
              rendering: {
                renderMode: options.renderMode,
                imageVolume: volume,
                imageIds,
                currentImageIdIndex: 0,
                maxImageIdIndex: imageIds.length - 1,
              },
              updateAppearance: jest.fn(),
              applyViewState: jest.fn(),
              getFrameOfReferenceUID: () => 'routing-frame',
              getActorEntry: () => ({ uid: `${data.id}-actor`, actor }),
              removeData: jest.fn(() => renderer.removeViewProp(actor)),
            };
          },
        }),
      }),
    };
  });

  afterEach(() => {
    viewport.destroy();
    renderingEngineCache.delete(engineId);
    setTextureMode('3d');
    metaData.removeProvider(provider);
    displaySetRegistry.clear();
    jest.restoreAllMocks();
  });

  async function resolvePendingLoads() {
    while (pendingLoads.length) {
      pendingLoads.shift()();
      await flush();
    }
  }

  it('reconsiders a float-filter fallback once a completed CT can use a compact texture', async () => {
    jest.spyOn(capabilities, 'getRenderingCapabilities').mockReturnValue({
      ...capabilities.getRenderingCapabilities(),
      webgl: true,
      floatLinear: false,
      norm16: true,
      norm16Linear: true,
    });
    volume.dataType = 'Float32Array';
    volume.voxelManager.getConstructor = () => Float32Array;
    volume.imageData.set({ dataType: 'Float32Array' }, true);
    await viewport.setDisplaySets({
      displaySetId,
      options: { orientation: OrientationAxis.CORONAL, textureMode: '3d' },
    });
    expect(viewport.getRenderPlan()[0].reason).toBe('floatFilter');
    volume.imageData.set({ dataType: 'Int16Array' }, true);
    triggerEvent(eventTarget, Events.IMAGE_VOLUME_LOADING_COMPLETED, {
      volumeId: 'another-volume',
    });
    await flush();
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    triggerEvent(eventTarget, Events.IMAGE_VOLUME_LOADING_COMPLETED, {
      volumeId,
    });
    await flush();
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
  });

  it('asks the viewport for the volume that a layer draws when a volume completes', async () => {
    jest.spyOn(capabilities, 'getRenderingCapabilities').mockReturnValue({
      ...capabilities.getRenderingCapabilities(),
      webgl: true,
      floatLinear: false,
      norm16: true,
      norm16Linear: true,
    });
    volume.dataType = 'Float32Array';
    volume.voxelManager.getConstructor = () => Float32Array;
    volume.imageData.set({ dataType: 'Float32Array' }, true);
    await viewport.setDisplaySets({
      displaySetId,
      options: { orientation: OrientationAxis.CORONAL, textureMode: '3d' },
    });
    // As a class that extends the viewport overrides it.
    viewport.getAppearanceEventVolumeId = () => 'another-volume';
    volume.imageData.set({ dataType: 'Int16Array' }, true);
    triggerEvent(eventTarget, Events.IMAGE_VOLUME_LOADING_COMPLETED, {
      volumeId: 'another-volume',
    });
    await flush();
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
  });

  it('re-evaluates the cost of the screen refinement after a resize', async () => {
    volume = createVolume({
      dimensions: [512, 512, 200],
      spacing: [0.7, 0.7, 0.3],
    });
    const canvas = viewport.getCanvas();
    const box = canvas.parentElement ?? viewport.element;
    const resize = async (size) => {
      // The context pool copies into the VTK canvas after routing the frame.
      // On the CPU path that canvas can retain its initial dimensions.
      box.getBoundingClientRect = () => ({ width: size, height: size });
      viewport.resize();
      await flush();
    };
    await viewport.setDisplaySets({
      displaySetId,
      options: {
        orientation: {
          viewPlaneNormal: [0.5, 0, Math.sqrt(0.75)],
          viewUp: [0, 1, 0],
        },
        textureMode: 'auto',
        appearance: {
          slabThickness: 2,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        },
      },
    });
    await resize(256);
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    await resize(1024);
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    await resize(256);
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
  });

  it('keeps the 3D texture during rotation and releases it once the acquired plane settles', async () => {
    volume = createVolume({
      dimensions: [512, 512, 200],
      spacing: [0.7, 0.7, 0.3],
    });
    await viewport.setDisplaySets({
      displaySetId,
      options: {
        orientation: OrientationAxis.AXIAL,
        textureMode: 'auto',
        appearance: {
          slabThickness: 10,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        },
      },
    });
    await flush();
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    viewport.setOrientation({
      viewPlaneNormal: [0.5, 0, Math.sqrt(0.75)],
      viewUp: [0, 1, 0],
    });
    await flush();
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    jest.useFakeTimers();
    try {
      viewport.setOrientation(OrientationAxis.AXIAL);
      jest.advanceTimersByTime(CPU_SLAB_RETURN_DELAY_MS - 1);
      await flush();
      expect(binding().rendering.renderMode).toBe(
        PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
      );
      jest.advanceTimersByTime(1);
      await flush();
      expect(binding().rendering.renderMode).toBe(
        PlanarRenderModeId.VTK_CPU_SLICE
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([false, true])(
    'shares a pending slab remount across tilts and respects the final view (reverse %s)',
    async (reverse) => {
      volume = createVolume({
        dimensions: [512, 512, 200],
        spacing: [0.7, 0.7, 0.3],
      });
      await viewport.setDisplaySets({
        displaySetId,
        options: {
          orientation: OrientationAxis.AXIAL,
          textureMode: 'auto',
          appearance: {
            slabThickness: 10,
            blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          },
        },
      });
      await flush();
      deferLoads = true;
      for (const x of [0.5, 0.51, 0.52, 0.53]) {
        viewport.setOrientation({
          viewPlaneNormal: [x, 0, Math.sqrt(1 - x * x)],
          viewUp: [0, 1, 0],
        });
      }
      expect(pendingLoads).toHaveLength(1);
      if (reverse) viewport.setOrientation(OrientationAxis.AXIAL);
      await resolvePendingLoads();
      expect(binding().rendering.renderMode).toBe(
        reverse
          ? PlanarRenderModeId.VTK_CPU_SLICE
          : PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
      );
    }
  );

  it('ends on the render mode of the final presentation when a slab comes and goes during a remount', async () => {
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: {
        orientation: OrientationAxis.AXIAL,
        textureMode: 'auto',
      },
    });
    await flush();

    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );

    deferLoads = true;
    viewport.setDisplaySetAppearance(displaySetId, {
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 1e6 });

    expect(pendingLoads.length).toBe(1);

    viewport.setDisplaySetAppearance(displaySetId, {
      slabThickness: undefined,
    });
    await resolvePendingLoads();

    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
  });

  it('still remounts when the final presentation needs the other render mode', async () => {
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: {
        orientation: OrientationAxis.AXIAL,
        textureMode: 'auto',
      },
    });
    await flush();

    deferLoads = true;
    viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 1e6 });
    viewport.setDisplaySetAppearance(displaySetId, {
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    await resolvePendingLoads();

    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
  });

  /** Mounts the source and an overlay, both on the axial view. */
  async function mountSourceAndOverlay(options = {}) {
    await viewport.setDisplaySets(
      {
        displaySetId: displaySetId,
        options: {
          orientation: OrientationAxis.AXIAL,
          ...options,
        },
      },
      {
        displaySetId: overlayId,
        options: {
          orientation: OrientationAxis.AXIAL,
          ...options,
        },
      }
    );
    await flush();
  }

  const mip20 = {
    slabThickness: 20,
    blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
  };

  it('keeps a remounted source actor in front of the overlays in the draw order', async () => {
    await mountSourceAndOverlay({ textureMode: 'auto' });

    expect(props.map((actor) => actor.displaySetId)).toEqual([
      displaySetId,
      overlayId,
    ]);

    viewport.setDisplaySetAppearance(displaySetId, mip20);
    await flush();

    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    expect(viewport.bindings.get(overlayId).rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(
      props.map((actor) => [actor.displaySetId, actor.renderMode])
    ).toEqual([
      [displaySetId, PlanarRenderModeId.VTK_GPU_VOLUME_SLICE],
      [overlayId, PlanarRenderModeId.VTK_CPU_SLICE],
    ]);

    viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 0 });
    await flush();

    expect(
      props.map((actor) => [actor.displaySetId, actor.renderMode])
    ).toEqual([
      [displaySetId, PlanarRenderModeId.VTK_CPU_SLICE],
      [overlayId, PlanarRenderModeId.VTK_CPU_SLICE],
    ]);
  });

  it('keeps the places of several bindings remounted in one pass', async () => {
    await mountSourceAndOverlay();

    const labelmap = { displaySetId: 'labelmap' };

    renderer.addViewProp(labelmap);
    setTextureMode('auto');
    await flush();

    expect(
      props.map((actor) => [actor.displaySetId, actor.renderMode])
    ).toEqual([
      [displaySetId, PlanarRenderModeId.VTK_CPU_SLICE],
      [overlayId, PlanarRenderModeId.VTK_CPU_SLICE],
      ['labelmap', undefined],
    ]);
  });

  it('holds the renders between the remount of the source and of the overlay', async () => {
    await mountSourceAndOverlay();

    deferAdds = true;
    setTextureMode('auto');
    await flush();

    const rendersBefore = renderViewport.mock.calls.length;

    expect(pendingAdds.length).toBe(1);

    pendingAdds.shift()();
    await flush();

    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(pendingAdds.length).toBe(1);

    viewport.render();

    expect(renderViewport.mock.calls.length).toBe(rendersBefore);

    pendingAdds.shift()();
    await flush();

    expect(viewport.bindings.get(overlayId).rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
    expect(renderViewport.mock.calls.length).toBeGreaterThan(rendersBefore);
  });

  it('holds the renders that a slab change asks for until its remount ends', async () => {
    await mountSourceAndOverlay({ textureMode: 'auto' });

    const rendersBefore = renderViewport.mock.calls.length;

    deferLoads = true;
    viewport.setDisplaySetAppearance(displaySetId, mip20);
    viewport.setDisplaySetAppearance(overlayId, mip20);
    viewport.render();
    await flush();

    expect(renderViewport.mock.calls.length).toBe(rendersBefore);

    await resolvePendingLoads();

    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    expect(viewport.bindings.get(overlayId).rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    expect(renderViewport.mock.calls.length).toBeGreaterThan(rendersBefore);
  });

  it('keeps the draw order when the remount goes stale', async () => {
    await mountSourceAndOverlay({ textureMode: 'auto' });

    const propsBefore = [...props];

    deferLoads = true;
    viewport.setDisplaySetAppearance(displaySetId, mip20);
    viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 0 });
    await resolvePendingLoads();

    expect(props).toEqual(propsBefore);
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_CPU_SLICE
    );
  });

  it('gives a slab that moves to another render mode to the remounted binding only', async () => {
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: {
        orientation: OrientationAxis.AXIAL,
        textureMode: 'auto',
      },
    });
    await flush();

    const mounted = binding();
    const voiRange = { lower: 0, upper: 100 };

    deferLoads = true;
    viewport.setDisplaySetAppearance(displaySetId, { ...mip20, voiRange });

    expect(mounted.updateAppearance).toHaveBeenLastCalledWith(
      expect.objectContaining({
        voiRange,
        slabThickness: undefined,
        blendMode: undefined,
      })
    );
    expect(viewport.getDisplaySetAppearance(displaySetId)).toEqual(
      expect.objectContaining({ ...mip20, voiRange })
    );

    viewport.setDisplaySetAppearance(displaySetId, { opacity: 0.5 });

    expect(mounted.updateAppearance).toHaveBeenLastCalledWith(
      expect.objectContaining({
        voiRange,
        opacity: 0.5,
        slabThickness: undefined,
        blendMode: undefined,
      })
    );

    await resolvePendingLoads();

    expect(binding()).not.toBe(mounted);
    expect(binding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    expect(binding().updateAppearance).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...mip20, voiRange, opacity: 0.5 })
    );
  });

  it('gives the mounted binding a slab that keeps its render mode at once', async () => {
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: {
        orientation: OrientationAxis.AXIAL,
        textureMode: 'auto',
      },
    });
    await flush();

    const mounted = binding();

    deferLoads = true;
    viewport.setDisplaySetAppearance(displaySetId, mip20);
    viewport.setDisplaySetAppearance(displaySetId, {
      slabThickness: 0.9,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });

    expect(mounted.updateAppearance).toHaveBeenLastCalledWith(
      expect.objectContaining({
        slabThickness: 0.9,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      })
    );

    await resolvePendingLoads();

    expect(binding()).toBe(mounted);
  });

  it('gives the whole presentation at once with a 3D texture request', async () => {
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: { orientation: OrientationAxis.AXIAL },
    });
    await flush();

    const mounted = binding();

    viewport.setDisplaySetAppearance(displaySetId, mip20);
    await flush();

    expect(binding()).toBe(mounted);
    expect(mounted.updateAppearance).toHaveBeenLastCalledWith(
      expect.objectContaining(mip20)
    );
  });
});

describe('order of the view props after a remount', () => {
  const [source, overlay, labelmap, frame] = [
    'source',
    'overlay',
    'labelmap',
    'frame',
  ];
  const newSource = 'new source';

  it('puts the new actor in the place of the actor it replaces', () => {
    expect(
      getRemountedViewPropOrder(
        [source, overlay, labelmap],
        [overlay, labelmap, newSource],
        [newSource]
      )
    ).toEqual([newSource, overlay, labelmap]);
  });

  it('takes the place of the first removed actor when the old binding drew an acquired frame', () => {
    expect(
      getRemountedViewPropOrder(
        [source, overlay, frame, labelmap],
        [overlay, labelmap, newSource],
        [newSource]
      )
    ).toEqual([newSource, overlay, labelmap]);
    expect(
      getRemountedViewPropOrder(
        [source, overlay],
        [overlay, newSource, frame],
        [newSource, frame]
      )
    ).toEqual([newSource, frame, overlay]);
  });

  it('keeps the order when nothing was removed or nothing was added', () => {
    expect(
      getRemountedViewPropOrder([overlay], [overlay, newSource], [newSource])
    ).toBeUndefined();
    expect(
      getRemountedViewPropOrder([source, overlay], [source, overlay], [source])
    ).toBeUndefined();
    expect(
      getRemountedViewPropOrder([source, overlay], [overlay], [])
    ).toBeUndefined();
  });

  it('leaves at the end a prop that something else added during the remount', () => {
    expect(
      getRemountedViewPropOrder(
        [source, overlay],
        [overlay, labelmap, newSource],
        [newSource]
      )
    ).toEqual([newSource, overlay, labelmap]);
  });

  it('returns undefined when the new actor already has the place', () => {
    expect(
      getRemountedViewPropOrder(
        [overlay, source],
        [overlay, newSource],
        [newSource]
      )
    ).toBeUndefined();
  });
});

describe('GPU volume texture lifetime', () => {
  const volumeId = 'texture-volume';
  let volume;

  /** A real volume, so the strategies provision and claim real texture sets. */
  function makeVolume() {
    const dimensions = [16, 16, 4];

    return new ImageVolume({
      volumeId,
      metadata: { FrameOfReferenceUID: 'texture-frame' },
      dimensions,
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds: [],
      dataType: 'Float32Array',
      numberOfComponents: 1,
      voxelManager: VoxelManager.createScalarVolumeVoxelManager({
        dimensions,
        scalarData: new Float32Array(dimensions[0] * dimensions[1] * 4),
        numberOfComponents: 1,
      }),
    });
  }

  /**
   * The strategy state of one GPU volume rendering of the volume, as the
   * render path builds it when it mounts: provision, then select and claim.
   */
  function mountRendering(viewportId) {
    const rendering = {
      imageVolume: volume,
      viewportId,
      actor: {},
      mapper: { setScalarTexture: jest.fn(), modified: jest.fn() },
    };

    lifecycle.provisionStrategies(
      rendering,
      defaultVolumeStrategyProvider,
      'initial'
    );
    lifecycle.applyStrategy(rendering, {
      provideStrategies: defaultVolumeStrategyProvider,
      selectStrategy: selectFirstReadyStrategy,
    });

    return rendering;
  }

  function removeRendering(rendering) {
    new VtkGpuVolumeSliceRenderPath().removeData(
      { vtk: { renderer: { removeActor: jest.fn() } } },
      rendering
    );
  }

  beforeEach(() => {
    volumeTextureStore.clear();
    volumeTextureStore.setBudget(0);
    volume = makeVolume();
  });

  afterEach(() => {
    setTextureMode('3d');
    volumeTextureStore.clear();
  });

  it('frees the sets of a volume when the last GPU volume rendering leaves in automatic mode', () => {
    const first = mountRendering('viewport-1');
    const second = mountRendering('viewport-2');
    const [set] = volume.textureSets;

    expect(volume.textureSets.length).toBe(1);
    expect(set.references).toBe(2);

    setTextureMode('auto');
    removeRendering(first);

    expect(volume.textureSets).toEqual([set]);
    expect(set.references).toBe(1);

    removeRendering(second);

    expect(volume.textureSets).toEqual([]);
    expect(ImageVolume.textureBytesUsed).toBe(0);
  });

  it('also frees the last unheld set with a 3D preference', () => {
    setTextureMode('3d');
    const first = mountRendering('viewport-1');
    const second = mountRendering('viewport-2');

    removeRendering(first);
    removeRendering(second);

    expect(volume.textureSets).toEqual([]);
    expect(ImageVolume.textureBytesUsed).toBe(0);
  });

  it('keeps a set that another consumer still holds', () => {
    const rendering = mountRendering('viewport-1');
    const [set] = volume.textureSets;

    volume.claimTextureSet(set.name);
    setTextureMode('auto');
    removeRendering(rendering);

    expect(volume.textureSets).toEqual([set]);
    expect(set.references).toBe(1);
  });
});
