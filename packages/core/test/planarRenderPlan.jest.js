import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import { BlendModes, Events, OrientationAxis } from '../src/enums';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import {
  getConfiguration,
  hasLostContext,
  getEffectiveRenderBackend,
  recordVolumeTextureFailure,
  retryGpu,
  setLossyDownsampling,
  setTextureMode,
} from '../src/init';
import {
  resetGpuSettingsPreset,
  setGpuSettingsPreset,
} from '../src/utilities/gpuSettingsPresets';
import { getRenderingCapabilities } from '../src/utilities/renderingCapabilities';
import {
  PlanarRenderPathDecisionService,
  getGpuVolumePathLimit,
} from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
import PlanarViewport, {
  CPU_SLAB_RETURN_DELAY_MS,
} from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { collectBindingFacts } from '../src/RenderingEngine/helpers/stats/collectBindingFacts';
import {
  WEBGL_CONTEXT_RESTORE_WAIT_MS,
  attachWebGLContextEvents,
} from '../src/RenderingEngine/helpers/attachWebGLContextEvents';
import { displaySetRegistry } from '@cornerstonejs/metadata';

jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRenderingCapabilities: jest.fn(),
}));

const PHONE = {
  webgl: true,
  floatLinear: false,
  norm16: true,
  norm16Linear: true,
  max3DTextureSize: 2048,
};
const DESKTOP = { webgl: true, floatLinear: true, max3DTextureSize: 2048 };

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

function setProfile(profile) {
  getRenderingCapabilities.mockReturnValue({
    maxTextureSize: 16384,
    renderer: 'test',
    softwareRasterizer: false,
    webglCanvasCopy: true,
    norm16: true,
    norm16Linear: true,
    float: true,
    halfFloat: true,
    halfFloatLinear: true,
    ...profile,
  });
}

/** A volume with the fields that the decision and the viewport read. */
function createVolume(
  volumeId,
  ArrayType,
  dimensions = [128, 128, 100],
  spacing = [2, 2, 3]
) {
  const direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const origin = [0, 0, 0];
  const imageData = vtkImageData.newInstance({ spacing, origin, direction });

  imageData.setDimensions(dimensions);

  return {
    volumeId,
    imageIds: Array.from(
      { length: dimensions[2] },
      (_, i) => `${volumeId}:${i}`
    ),
    dimensions,
    spacing,
    direction,
    origin,
    dataType: ArrayType.name,
    voxelGrid: { dimensions, spacing, direction, origin },
    imageData,
    isDynamicVolume: () => false,
    metadata: { FrameOfReferenceUID: 'plan-frame' },
    loadStatus: { loaded: true, loading: false },
    load: jest.fn(),
    getVoxelQuality: jest.fn(() => undefined),
    voxelManager: {
      numberOfComponents: 1,
      getConstructor: () => ArrayType,
      getRange: () => [0, 100],
    },
  };
}

const mip20 = {
  slabThickness: 20,
  blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
};

describe('getGpuVolumePathLimit', () => {
  const fits = { arrayType: 'Int16Array', textureDimensions: [512, 512, 300] };

  it('gives no limit for a layer that the device draws exactly', () => {
    expect(getGpuVolumePathLimit(fits, DESKTOP)).toBeUndefined();
    expect(getGpuVolumePathLimit(fits, PHONE)).toBeUndefined();
  });

  it('gives textureSize when an edge is larger than the largest 3D texture', () => {
    expect(
      getGpuVolumePathLimit(fits, { ...DESKTOP, max3DTextureSize: 512 })
    ).toBeUndefined();
    expect(
      getGpuVolumePathLimit(fits, { ...DESKTOP, max3DTextureSize: 256 })
    ).toBe('textureSize');
    expect(
      getGpuVolumePathLimit(fits, { ...DESKTOP, max3DTextureSize: 0 })
    ).toBeUndefined();
  });

  it('gives textureReduced, textureFailed and floatFilter for their facts', () => {
    expect(getGpuVolumePathLimit({ ...fits, wouldReduce: true }, DESKTOP)).toBe(
      'textureReduced'
    );
    expect(getGpuVolumePathLimit({ ...fits, failed: true }, DESKTOP)).toBe(
      'textureFailed'
    );
    expect(
      getGpuVolumePathLimit({ ...fits, arrayType: 'Float32Array' }, PHONE)
    ).toBe('floatFilter');
  });

  it('gives floatFilter for 16-bit data on a device without norm16 and without float linear filtering', () => {
    const noNorm16 = { ...PHONE, norm16: false, norm16Linear: false };

    expect(getGpuVolumePathLimit(fits, noNorm16)).toBe('floatFilter');
    expect(
      getGpuVolumePathLimit({ ...fits, arrayType: 'Uint16Array' }, noNorm16)
    ).toBe('floatFilter');
    expect(
      getGpuVolumePathLimit({ ...fits, arrayType: 'Uint8Array' }, noNorm16)
    ).toBeUndefined();
    expect(
      getGpuVolumePathLimit(fits, { ...DESKTOP, norm16: false })
    ).toBeUndefined();
  });

  it('gives the reasons in a fixed order: failed, size, reduced, float', () => {
    const all = {
      arrayType: 'Float32Array',
      textureDimensions: [4096, 4096, 10],
      wouldReduce: true,
      failed: true,
    };

    expect(getGpuVolumePathLimit(all, PHONE)).toBe('textureFailed');
    expect(getGpuVolumePathLimit({ ...all, failed: false }, PHONE)).toBe(
      'textureSize'
    );
    expect(
      getGpuVolumePathLimit(
        { ...all, failed: false, textureDimensions: [8, 8, 8] },
        PHONE
      )
    ).toBe('textureReduced');
  });

  it('does not limit the GPU path without a profile of a WebGL2 context', () => {
    expect(
      getGpuVolumePathLimit(
        { arrayType: 'Float32Array', failed: true },
        { webgl: false, floatLinear: false }
      )
    ).toBeUndefined();
  });
});

describe('the reason of each decision', () => {
  const ct = createVolume('ct-volume', Int16Array);
  const pt = createVolume('pt-volume', Float32Array);
  const big = createVolume('big-volume', Int16Array, [512, 512, 100]);
  const volumes = { 'ct-volume': ct, 'pt-volume': pt, 'big-volume': big };
  const dataSetOf = (volume) => ({
    imageIds: volume.imageIds,
    volumeId: volume.volumeId,
  });
  let service;

  beforeEach(() => {
    service = new PlanarRenderPathDecisionService();
    setProfile(DESKTOP);
    jest.spyOn(cache, 'getVolume').mockImplementation((id) => volumes[id]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    getRenderingCapabilities.mockReset();
    resetGpuSettingsPreset();
    setLossyDownsampling({ final: false });
    retryGpu();
  });

  function decide(volume, options) {
    const { renderMode, reason } = service.select(dataSetOf(volume), {
      orientation: OrientationAxis.CORONAL,
      ...options,
    });

    return [renderMode, reason];
  }

  it('reports explicit texture requests, automatic slabs and automatic planes', () => {
    expect(decide(ct, { textureMode: '3d', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'texture3d',
    ]);
    expect(decide(ct, { textureMode: '2d', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'texture2d',
    ]);
    expect(decide(ct, { textureMode: 'auto' })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      undefined,
    ]);
    expect(decide(ct, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);
  });

  it('moves only the float layer on a device that cannot filter float textures', () => {
    setProfile(PHONE);

    expect(decide(pt, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'floatFilter',
    ]);
    expect(decide(ct, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);
  });

  it('samples the slab of a volume larger than the largest 3D texture', () => {
    setProfile({ ...DESKTOP, max3DTextureSize: 256 });

    expect(decide(big, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'textureSize',
    ]);
    expect(decide(ct, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);
    expect(decide(big, { textureMode: '3d', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'textureSize',
    ]);
  });

  it('samples the slab of a volume that the GPU settings would reduce, unless the application asked for reduced textures', () => {
    setGpuSettingsPreset('low');

    expect(decide(big, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'textureReduced',
    ]);
    expect(decide(ct, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);

    setLossyDownsampling({ final: true });

    expect(decide(big, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);

    setProfile({ ...DESKTOP, max3DTextureSize: 128 });

    expect(decide(big, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'textureSize',
    ]);
  });

  it('samples the slab of a volume whose 3D texture failed until retryGpu', () => {
    recordVolumeTextureFailure('ct-volume');

    expect(decide(ct, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      'textureFailed',
    ]);
    expect(decide(pt, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);

    retryGpu();

    expect(decide(ct, { textureMode: 'auto', ...mip20 })).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'slab',
    ]);
  });

  it('says why a backend that draws on the CPU was chosen', () => {
    expect(decide(ct, { textureMode: 'auto', renderBackend: 'cpu' })).toEqual([
      PlanarRenderModeId.CANVAS_CPU_SLICE,
      'pinned',
    ]);

    setProfile({ ...DESKTOP, webgl: false });

    expect(decide(ct, { textureMode: 'auto', renderBackend: 'cpu' })).toEqual([
      PlanarRenderModeId.CANVAS_CPU_SLICE,
      'noWebGL',
    ]);
  });

  it('draws on the CPU after a failed WebGL draw, unless the application pinned the GPU', () => {
    const drawFailed = { textureMode: 'auto', drawFailed: true };

    // The error of the draw came with RENDER_PATH_ERROR.
    expect(decide(ct, drawFailed)).toEqual([
      PlanarRenderModeId.CANVAS_CPU_SLICE,
      undefined,
    ]);
    expect(decide(ct, { ...drawFailed, renderBackend: 'gpu' })).toEqual([
      PlanarRenderModeId.VTK_CPU_SLICE,
      undefined,
    ]);
    expect(decide(ct, { ...drawFailed, renderBackend: 'cpu' })[0]).toBe(
      PlanarRenderModeId.CANVAS_CPU_SLICE
    );
  });

  it('says nothing for the acquired frames of an image stack', () => {
    const { renderMode, reason } = service.select(
      { imageIds: ['stack:0', 'stack:1'] },
      { orientation: OrientationAxis.ACQUISITION, textureMode: 'auto' }
    );

    expect([renderMode, reason]).toEqual([
      PlanarRenderModeId.VTK_FRAME,
      undefined,
    ]);
  });
});

describe('PlanarViewport render plan', () => {
  const ctId = 'ct-display-set';
  const ptId = 'pt-display-set';
  const engineId = 'plan-engine';
  let viewport;
  let ct;
  let pt;
  let events;
  let elementEvents;
  let mountedModes;
  let failingMode;
  let failLoads;

  const onPlanChanged = (evt) => events.push(evt.detail);

  beforeEach(() => {
    const camera = vtkCamera.newInstance();
    let props = [];
    const renderer = {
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

    setProfile(PHONE);
    ct = createVolume('ct-volume', Int16Array);
    pt = createVolume('pt-volume', Float32Array);

    const volumeOf = { [ctId]: ct, [ptId]: pt };

    renderingEngineCache.set({
      id: engineId,
      getRenderer: jest.fn(() => renderer),
      getViewports: jest.fn(() => (viewport ? [viewport] : [])),
      renderViewport: jest.fn(),
    });
    viewport = new PlanarViewport({
      id: 'plan-viewport',
      element: document.createElement('div'),
      renderingEngineId: engineId,
      canvas: document.createElement('canvas'),
      sWidth: 200,
      sHeight: 100,
      defaultOptions: {},
    });
    [ctId, ptId].forEach((id) => {
      displaySetRegistry.add(id, {
        imageIds: volumeOf[id].imageIds,
        volumeId: volumeOf[id].volumeId,
      });
    });
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((id) => ({ 'ct-volume': ct, 'pt-volume': pt })[id]);
    jest
      .spyOn(viewport.dataProvider, 'load')
      .mockImplementation((id, options) =>
        failLoads
          ? Promise.reject(new Error('cannot load'))
          : Promise.resolve({
              id,
              type: 'image',
              imageIds: volumeOf[id].imageIds,
              imageVolume: volumeOf[id],
              renderMode: options.renderMode,
              volumeId: volumeOf[id].volumeId,
            })
      );
    mountedModes = [];
    failingMode = undefined;
    failLoads = false;
    viewport.renderPathResolver = {
      resolve: (_type, _data, options) => ({
        createRenderPath: () => ({
          addData: async (_ctx, data) => {
            if (options.renderMode === failingMode) {
              throw new Error(`cannot mount ${failingMode}`);
            }

            const actor = {
              displaySetId: data.id,
              renderMode: options.renderMode,
            };

            mountedModes.push([data.id, options.renderMode]);
            renderer.addViewProp(actor);

            return {
              rendering: {
                renderMode: options.renderMode,
                imageVolume: volumeOf[data.id],
                imageIds: volumeOf[data.id].imageIds,
                currentImageIdIndex: 0,
                maxImageIdIndex: volumeOf[data.id].imageIds.length - 1,
              },
              updateAppearance: jest.fn(),
              applyViewState: jest.fn(),
              getFrameOfReferenceUID: () => 'plan-frame',
              getActorEntry: () => ({ uid: `${data.id}-actor`, actor }),
              removeData: jest.fn(() => renderer.removeViewProp(actor)),
            };
          },
        }),
      }),
    };
    events = [];
    elementEvents = [];
    eventTarget.addEventListener(Events.RENDER_PLAN_CHANGED, onPlanChanged);
    viewport.element.addEventListener(Events.RENDER_PLAN_CHANGED, (evt) =>
      elementEvents.push(evt.detail)
    );
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.RENDER_PLAN_CHANGED, onPlanChanged);
    viewport.destroy();
    renderingEngineCache.delete(engineId);
    setTextureMode('3d');
    retryGpu();
    displaySetRegistry.clear();
    jest.restoreAllMocks();
    getRenderingCapabilities.mockReset();
  });

  async function mountFusion() {
    await viewport.setDisplaySets(
      {
        displaySetId: ctId,
        options: { orientation: OrientationAxis.CORONAL, textureMode: 'auto' },
      },
      {
        displaySetId: ptId,
        options: { orientation: OrientationAxis.CORONAL, textureMode: 'auto' },
      }
    );
    await flush();
  }

  async function setSlab(props) {
    viewport.setDisplaySetAppearance(ctId, props);
    viewport.setDisplaySetAppearance(ptId, props);
    await flush();
  }

  const planOf = () =>
    viewport
      .getRenderPlan()
      .map(({ displaySetId, reslice, slab, draw, backend, reason }) => [
        displaySetId,
        reslice,
        slab,
        draw,
        backend,
        reason,
      ]);

  const eventsOf = (displaySetId) =>
    events.filter((e) => e.displaySetId === displaySetId);

  it('gives the plan of each layer, source first, and fires one event for each added layer', async () => {
    await mountFusion();

    expect(planOf()).toEqual([
      [ctId, 'gather', 0, 'webgl', 'gpu', undefined],
      [ptId, 'gather', 0, 'webgl', 'gpu', undefined],
    ]);
    expect(viewport.getRenderPlan().map((layer) => layer.role)).toEqual([
      'source',
      'overlay',
    ]);
    expect(viewport.getRenderPlan().some((layer) => 'reason' in layer)).toBe(
      false
    );
    expect(events.map((e) => [e.displaySetId, e.previous, e.reason])).toEqual([
      [ctId, undefined, undefined],
      [ptId, undefined, undefined],
    ]);
    expect(elementEvents).toEqual(events);
    expect(viewport.getRenderPlan()).toEqual(viewport.getRenderPlan());
  });

  it('moves the integer layer to the GPU slab and keeps the float layer on the CPU, with one event each', async () => {
    await mountFusion();
    events.length = 0;

    await setSlab(mip20);

    expect(planOf()).toEqual([
      [ctId, 'texture3d', 20, 'webgl', 'gpu', 'slab'],
      [ptId, 'gather', 20, 'webgl', 'gpu', 'floatFilter'],
    ]);
    expect(eventsOf(ctId).length).toBe(1);
    expect(eventsOf(ptId).length).toBe(1);
    expect(eventsOf(ctId)[0].previous.reslice).toBe('gather');
    expect(eventsOf(ctId)[0].current.reslice).toBe('texture3d');
    expect(eventsOf(ctId)[0].current.backend).toBe('gpu');
  });

  it('updates the reason of layers that keep their render mode when a slab comes, with no remount', async () => {
    setProfile({ ...PHONE, norm16: false, norm16Linear: false });
    await mountFusion();
    events.length = 0;
    mountedModes.length = 0;

    await setSlab(mip20);

    expect(planOf()).toEqual([
      [ctId, 'gather', 20, 'webgl', 'gpu', 'floatFilter'],
      [ptId, 'gather', 20, 'webgl', 'gpu', 'floatFilter'],
    ]);
    expect(mountedModes).toEqual([]);
    expect(eventsOf(ctId).length).toBe(1);
    expect(eventsOf(ptId).length).toBe(1);

    await setSlab({ slabThickness: 0 });

    expect(planOf().map((layer) => layer.slice(2))).toEqual([
      [0, 'webgl', 'gpu', undefined],
      [0, 'webgl', 'gpu', undefined],
    ]);
  });

  it('sends a layer whose 3D texture failed to the CPU slab, keeps it there, and goes back up only on retryGpu', async () => {
    await mountFusion();
    await setSlab(mip20);
    events.length = 0;
    mountedModes.length = 0;

    recordVolumeTextureFailure('ct-volume');
    await nextTask();
    await flush();

    expect(planOf()[0]).toEqual([
      ctId,
      'gather',
      20,
      'webgl',
      'gpu',
      'textureFailed',
    ]);
    expect(eventsOf(ctId).length).toBe(1);
    expect(eventsOf(ptId).length).toBe(0);

    await setSlab({ slabThickness: 0 });
    await setSlab(mip20);
    await setSlab({ slabThickness: 0 });
    await setSlab(mip20);

    expect(planOf()[0][5]).toBe('textureFailed');
    expect(
      mountedModes.filter(
        ([id, mode]) =>
          id === ctId && mode === PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
      )
    ).toEqual([]);

    events.length = 0;
    retryGpu();
    await flush();

    expect(planOf()[0]).toEqual([
      ctId,
      'texture3d',
      20,
      'webgl',
      'gpu',
      'slab',
    ]);
    expect(eventsOf(ctId).length).toBe(1);
  });

  it('draws the new slab on the mounted path when the remount to another path throws', async () => {
    await mountFusion();
    failingMode = PlanarRenderModeId.VTK_GPU_VOLUME_SLICE;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await setSlab(mip20);

    const ct = viewport.bindings.get(ctId);
    const lastProps = ct.updateAppearance.mock.calls.at(-1)[0];

    expect(ct.rendering.renderMode).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
    expect(lastProps.slabThickness).toBe(20);
    expect(lastProps.blendMode).toBe(BlendModes.MAXIMUM_INTENSITY_BLEND);
    expect(viewport.withheldSlabByBinding.has(ct)).toBe(false);
    expect(planOf()[0].slice(0, 3)).toEqual([ctId, 'gather', 20]);
    expect(eventsOf(ctId).at(-1).current).toEqual(viewport.getRenderPlan()[0]);
  });

  it('draws the new slab on the mounted path when the load of a remount throws', async () => {
    await mountFusion();
    failLoads = true;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await setSlab(mip20);

    const ct = viewport.bindings.get(ctId);

    expect(ct.rendering.renderMode).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
    expect(ct.updateAppearance.mock.calls.at(-1)[0].slabThickness).toBe(20);
    expect(viewport.withheldSlabByBinding.has(ct)).toBe(false);
  });

  it('forgets the plan of a removed layer', async () => {
    await mountFusion();

    viewport.removeDisplaySet(ptId);

    expect(planOf().map(([displaySetId]) => displaySetId)).toEqual([ctId]);
  });

  it('reads one plane of a CPU slice by the axis of the voxel grid that the view follows: none, gather or resample', async () => {
    await mountFusion();

    const resliceOf = () => planOf().map(([, reslice]) => reslice);

    expect(resliceOf()).toEqual(['gather', 'gather']);

    viewport.setViewState({ orientation: OrientationAxis.AXIAL });
    await flush();

    expect(resliceOf()).toEqual(['none', 'none']);

    viewport.setViewState({ orientation: OrientationAxis.SAGITTAL });
    await flush();

    expect(resliceOf()).toEqual(['gather', 'gather']);

    viewport.setViewState({
      orientation: {
        viewPlaneNormal: [Math.cos(0.35), Math.sin(0.35), 0],
        viewUp: [0, 0, 1],
      },
    });
    await flush();

    expect(resliceOf()).toEqual(['resample', 'resample']);
    expect(mountedModes.length).toBe(2);
  });

  it('fires RENDER_PLAN_CHANGED once for each layer on a turn that reads the plane another way, and not on a turn that does not', async () => {
    await mountFusion();
    events.length = 0;

    viewport.setViewState({ orientation: OrientationAxis.AXIAL });
    await flush();

    expect(
      events.map((e) => [e.displaySetId, e.previous.reslice, e.current.reslice])
    ).toEqual([
      [ctId, 'gather', 'none'],
      [ptId, 'gather', 'none'],
    ]);
    expect(events.every((e) => e.current.draw === 'webgl')).toBe(true);

    events.length = 0;
    viewport.setViewState({ scale: 2 });
    viewport.setViewState({ orientation: OrientationAxis.AXIAL });
    await flush();

    expect(events).toEqual([]);
  });

  it('gives the slab in mm and fires RENDER_PLAN_CHANGED for a new thickness on the 3D texture, with no remount', async () => {
    setProfile(DESKTOP);
    await mountFusion();
    await setSlab(mip20);

    expect(planOf()).toEqual([
      [ctId, 'texture3d', 20, 'webgl', 'gpu', 'slab'],
      [ptId, 'texture3d', 20, 'webgl', 'gpu', 'slab'],
    ]);

    events.length = 0;
    mountedModes.length = 0;
    await setSlab({ ...mip20, slabThickness: 600 });

    expect(planOf().map(([, reslice, slab]) => [reslice, slab])).toEqual([
      ['texture3d', 600],
      ['texture3d', 600],
    ]);
    expect(mountedModes).toEqual([]);
    expect(
      events.map((e) => [e.displaySetId, e.previous.slab, e.current.slab])
    ).toEqual([
      [ctId, 20, 600],
      [ptId, 20, 600],
    ]);
  });

  it('gives no slab for a thickness of one sample along the normal, which the CPU still reads as a plane', async () => {
    await mountFusion();
    await setSlab({ ...mip20, slabThickness: 0.5 });

    expect(planOf()).toEqual([
      [ctId, 'gather', 0, 'webgl', 'gpu', undefined],
      [ptId, 'gather', 0, 'webgl', 'gpu', undefined],
    ]);
  });

  const gpuMountsOf = (displaySetId) =>
    mountedModes.filter(
      ([id, mode]) =>
        id === displaySetId && mode === PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    ).length;

  it('computes a slab of up to 10 mm on the CPU: gather on a plane of the voxel grid, also of the images, resample on any other plane, with no 3D texture', async () => {
    setProfile(DESKTOP);
    await mountFusion();
    mountedModes.length = 0;

    [
      BlendModes.MAXIMUM_INTENSITY_BLEND,
      BlendModes.MINIMUM_INTENSITY_BLEND,
      BlendModes.AVERAGE_INTENSITY_BLEND,
    ].forEach((blendMode) => {
      [4, 5, 10].forEach((slabThickness) => {
        viewport.setDisplaySetAppearance(ctId, { slabThickness, blendMode });
        viewport.setDisplaySetAppearance(ptId, { slabThickness, blendMode });

        expect(planOf()).toEqual([
          [ctId, 'gather', slabThickness, 'webgl', 'gpu', undefined],
          [ptId, 'gather', slabThickness, 'webgl', 'gpu', undefined],
        ]);
      });
    });

    viewport.setViewState({ orientation: OrientationAxis.AXIAL });
    await flush();

    expect(planOf().map(([, reslice, slab]) => [reslice, slab])).toEqual([
      ['gather', 10],
      ['gather', 10],
    ]);

    viewport.setViewState({
      orientation: {
        viewPlaneNormal: [Math.cos(0.35), Math.sin(0.35), 0],
        viewUp: [0, 0, 1],
      },
    });
    await flush();

    expect(planOf().map(([, reslice, slab]) => [reslice, slab])).toEqual([
      ['resample', 10],
      ['resample', 10],
    ]);
    expect(mountedModes).toEqual([]);

    await setSlab({ ...mip20, slabThickness: 10.5 });

    expect(planOf()).toEqual([
      [ctId, 'texture3d', 10.5, 'webgl', 'gpu', 'slab'],
      [ptId, 'texture3d', 10.5, 'webgl', 'gpu', 'slab'],
    ]);
    expect(gpuMountsOf(ctId)).toBe(1);
  });

  it('sends a slab under the threshold whose work is over rendering.planar.cpuSlab.maxVoxelSamples to the 3D texture, with the reason slabWork', async () => {
    const planar = getConfiguration().rendering.planar;
    const { cpuSlab } = planar;

    setProfile(DESKTOP);
    await mountFusion();

    try {
      planar.cpuSlab = { ...cpuSlab, maxVoxelSamples: 128 * 128 * 3 };
      await setSlab({ ...mip20, slabThickness: 5 });

      expect(planOf().map((layer) => layer.slice(1))).toEqual([
        ['texture3d', 5, 'webgl', 'gpu', 'slabWork'],
        ['texture3d', 5, 'webgl', 'gpu', 'slabWork'],
      ]);
    } finally {
      planar.cpuSlab = cpuSlab;
    }
  });

  it("keeps today's rule with a threshold of 0: every slab on the 3D texture", async () => {
    const planar = getConfiguration().rendering.planar;
    const { cpuSlab } = planar;

    setProfile(DESKTOP);
    await mountFusion();

    try {
      planar.cpuSlab = { ...cpuSlab, maxThicknessMm: 0 };
      await setSlab({ ...mip20, slabThickness: 4 });

      expect(planOf().map((layer) => layer.slice(1))).toEqual([
        ['texture3d', 4, 'webgl', 'gpu', 'slab'],
        ['texture3d', 4, 'webgl', 'gpu', 'slab'],
      ]);
    } finally {
      planar.cpuSlab = cpuSlab;
    }
  });

  it('fires one RENDER_PLAN_CHANGED for each layer when a slab crosses the threshold', async () => {
    setProfile(DESKTOP);
    await mountFusion();
    await setSlab({ ...mip20, slabThickness: 9 });
    events.length = 0;

    await setSlab({ ...mip20, slabThickness: 11 });

    expect(
      events.map((e) => [
        e.displaySetId,
        e.previous.reslice,
        e.previous.slab,
        e.current.reslice,
        e.current.slab,
        e.reason,
      ])
    ).toEqual([
      [ctId, 'gather', 9, 'texture3d', 11, 'slab'],
      [ptId, 'gather', 9, 'texture3d', 11, 'slab'],
    ]);
  });

  it('mounts the 3D texture once while a slab handle is dragged from 2 mm to 20 mm and back, draws every step, and goes back to the CPU when the slab rests under the threshold', async () => {
    jest.useFakeTimers();

    try {
      [ct, pt].forEach((volume) => {
        volume.spacing.splice(0, 3, 1, 1, 1);
        volume.imageData.setSpacing(volume.spacing);
      });
      setProfile(DESKTOP);
      await mountFusion();
      mountedModes.length = 0;

      const up = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20];
      const steps = [...up, ...up.slice(0, -1).reverse()];
      const removedGpu = [];

      for (const slabThickness of steps) {
        const before = viewport.bindings.get(ctId);

        await setSlab({
          slabThickness,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        });
        jest.advanceTimersByTime(100);

        const binding = viewport.bindings.get(ctId);

        if (
          before !== binding &&
          before.rendering.renderMode ===
            PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
        ) {
          removedGpu.push(slabThickness);
        }

        expect(
          binding.updateAppearance.mock.calls.at(-1)[0].slabThickness
        ).toBe(slabThickness);
        expect(planOf()[0][2]).toBe(slabThickness);
      }

      expect(gpuMountsOf(ctId)).toBe(1);
      expect(removedGpu).toEqual([]);
      expect(planOf()[0].slice(1)).toEqual([
        'texture3d',
        2,
        'webgl',
        'gpu',
        'slab',
      ]);

      await setSlab({
        slabThickness: 4,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      });
      jest.advanceTimersByTime(CPU_SLAB_RETURN_DELAY_MS - 1);
      await flush();

      expect(planOf()[0][1]).toBe('texture3d');

      jest.advanceTimersByTime(1);
      await flush();

      expect(planOf()[0].slice(1)).toEqual([
        'gather',
        4,
        'webgl',
        'gpu',
        undefined,
      ]);
      expect(gpuMountsOf(ctId)).toBe(1);
      expect(viewport.bindings.get(ctId).rendering.renderMode).toBe(
        PlanarRenderModeId.VTK_CPU_SLICE
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves the 3D texture at once when the slab is turned off', async () => {
    setProfile(DESKTOP);
    await mountFusion();
    await setSlab(mip20);
    await setSlab({ slabThickness: 0 });

    expect(planOf()[0].slice(1)).toEqual([
      'gather',
      0,
      'webgl',
      'gpu',
      undefined,
    ]);
    expect(viewport.gpuSlabHolds.size).toBe(0);
  });
});

describe('the render plan of a layer on its images and on a canvas', () => {
  const engineId = 'plan-frame-engine';
  let viewport;

  beforeEach(() => {
    const camera = vtkCamera.newInstance();
    const renderer = {
      getActiveCamera: jest.fn(() => camera),
      addActor: jest.fn(),
      removeActor: jest.fn(),
      getActors: jest.fn(() => []),
      resetCameraClippingRange: jest.fn(),
      computeVisiblePropBounds: () => [1, -1, 1, -1, 1, -1],
      getViewProps: () => [],
      addViewProp: jest.fn(),
      removeViewProp: jest.fn(),
    };

    setProfile(DESKTOP);
    renderingEngineCache.set({
      id: engineId,
      getRenderer: jest.fn(() => renderer),
      getViewports: jest.fn(() => (viewport ? [viewport] : [])),
      renderViewport: jest.fn(),
    });
    viewport = new PlanarViewport({
      id: 'plan-frame-viewport',
      element: document.createElement('div'),
      renderingEngineId: engineId,
      canvas: document.createElement('canvas'),
      sWidth: 200,
      sHeight: 100,
      defaultOptions: {},
    });
    viewport.renderPathResolver = {
      resolve: (_type, _data, options) => ({
        createRenderPath: () => ({
          addData: async (_ctx, data) => ({
            rendering: {
              renderMode: options.renderMode,
              imageIds: data.imageIds,
              currentImageIdIndex: 0,
              maxImageIdIndex: data.imageIds.length - 1,
            },
            updateAppearance: jest.fn(),
            applyViewState: jest.fn(),
            getFrameOfReferenceUID: () => 'plan-frame',
            getActorEntry: () => ({ uid: `${data.id}-actor`, actor: {} }),
            removeData: jest.fn(),
          }),
        }),
      }),
    };
    jest
      .spyOn(viewport.dataProvider, 'load')
      .mockImplementation((id, options) =>
        Promise.resolve({
          id,
          type: 'image',
          imageIds: ['stack:0', 'stack:1'],
          renderMode: options.renderMode,
        })
      );
    displaySetRegistry.add('stack', { imageIds: ['stack:0', 'stack:1'] });
  });

  afterEach(() => {
    viewport.destroy();
    renderingEngineCache.delete(engineId);
    displaySetRegistry.clear();
    jest.restoreAllMocks();
    getRenderingCapabilities.mockReset();
  });

  it('reads the images as they are, with no slab and no reason, drawn by WebGL', async () => {
    await viewport.setDisplaySets({ displaySetId: 'stack' });
    await flush();

    expect(viewport.getRenderPlan()).toEqual([
      {
        displaySetId: 'stack',
        role: 'source',
        reslice: 'none',
        slab: 0,
        draw: 'webgl',
        backend: 'gpu',
      },
    ]);
  });

  it('draws the images on a canvas with the reason of the CPU backend', async () => {
    await viewport.setDisplaySets({
      displaySetId: 'stack',
      options: { renderBackend: 'cpu' },
    });
    await flush();

    expect(viewport.getRenderPlan()).toEqual([
      {
        displaySetId: 'stack',
        role: 'source',
        reslice: 'none',
        slab: 0,
        draw: 'canvas',
        backend: 'cpu',
        reason: 'pinned',
      },
    ]);
  });
});

describe('the reason in the debug modal', () => {
  it('reads the reason of each binding from the render plan', () => {
    const facts = collectBindingFacts(
      {
        getDebugBindings: () => [
          { displaySetId: 'ct', role: 'source' },
          { displaySetId: 'pt', role: 'overlay' },
        ],
        getRenderPlan: () => [
          { displaySetId: 'ct', reason: 'slab' },
          { displaySetId: 'pt', reason: 'floatFilter' },
        ],
      },
      () => 0
    );

    expect(facts.get('ct').reason).toBe('slab');
    expect(facts.get('pt').reason).toBe('floatFilter');
  });

  it('gives no reason for a viewport without a render plan', () => {
    const facts = collectBindingFacts(
      { getDebugBindings: () => [{ displaySetId: 'ct' }] },
      () => 0
    );

    expect(facts.get('ct').reason).toBeUndefined();
  });
});

describe('a WebGL context that is lost', () => {
  const ct = createVolume('ct-volume', Int16Array);
  const dataSet = { imageIds: ct.imageIds, volumeId: 'ct-volume' };
  let canvas;
  let detach;

  beforeEach(() => {
    jest.useFakeTimers();
    setProfile(DESKTOP);
    jest.spyOn(cache, 'getVolume').mockImplementation(() => ct);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    canvas = document.createElement('canvas');
    detach = attachWebGLContextEvents(
      {
        getOpenGLRenderWindow: () => ({
          getCanvas: () => canvas,
          isDeleted: () => false,
          getInitialized: () => false,
        }),
      },
      'lost-engine'
    );
  });

  afterEach(() => {
    detach();
    retryGpu();
    setTextureMode('3d');
    jest.useRealTimers();
    jest.restoreAllMocks();
    getRenderingCapabilities.mockReset();
  });

  const decide = () => {
    const { renderMode, reason } = new PlanarRenderPathDecisionService().select(
      dataSet,
      { orientation: OrientationAxis.CORONAL }
    );

    return [renderMode, reason];
  };

  it('changes nothing when it comes back in time', () => {
    setTextureMode('auto');
    canvas.dispatchEvent(new Event('webglcontextlost'));
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS - 1);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    jest.advanceTimersByTime(10 * WEBGL_CONTEXT_RESTORE_WAIT_MS);

    expect(hasLostContext()).toBe(false);
    expect(decide()).toEqual([PlanarRenderModeId.VTK_CPU_SLICE, undefined]);
  });

  it('draws on the CPU during extended loss and allows a manual retry', () => {
    setTextureMode('auto');
    canvas.dispatchEvent(new Event('webglcontextlost'));
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);

    expect(hasLostContext()).toBe(true);
    expect(decide()).toEqual([
      PlanarRenderModeId.CANVAS_CPU_SLICE,
      'contextLost',
    ]);

    retryGpu();

    expect(decide()).toEqual([PlanarRenderModeId.VTK_CPU_SLICE, undefined]);
    canvas.dispatchEvent(new Event('webglcontextlost'));
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);
    expect(hasLostContext('lost-engine')).toBe(true);
  });

  it('keeps an actually lost context on Canvas when a retry happens before recovery', () => {
    const requestContextRestore = jest.fn();
    let lost = true;
    const second = document.createElement('canvas');
    const remove = attachWebGLContextEvents(
      {
        getOpenGLRenderWindow: () => ({
          getCanvas: () => second,
          isDeleted: () => false,
          getInitialized: () => false,
          getContext: () => ({ isContextLost: () => lost }),
          requestContextRestore,
        }),
      },
      'lost-engine',
      1
    );
    try {
      for (const c of [canvas, second])
        c.dispatchEvent(new Event('webglcontextlost'));
      jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);
      retryGpu();
      expect(hasLostContext('lost-engine')).toBe(true);
      expect(requestContextRestore).toHaveBeenCalledTimes(2);
      lost = false;
      second.dispatchEvent(new Event('webglcontextrestored'));
      expect(hasLostContext('lost-engine')).toBe(false);
    } finally {
      remove();
    }
  });

  it('recovers a late restore and isolates the lost engine even with 3D textures', () => {
    setTextureMode('3d');
    canvas.dispatchEvent(new Event('webglcontextlost'));
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);
    expect(getEffectiveRenderBackend('auto', 'lost-engine')).toBe('cpu');
    expect(getEffectiveRenderBackend('auto', 'other-engine')).toBe('gpu');
    expect(getEffectiveRenderBackend('gpu', 'lost-engine')).toBe('gpu');
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(hasLostContext()).toBe(false);
    expect(decide()).toEqual([
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      'texture3d',
    ]);
    expect(getEffectiveRenderBackend('cpu', 'lost-engine')).toBe('cpu');
  });

  it('does not count time spent in the background against the restore budget', () => {
    const visibility = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    canvas.dispatchEvent(new Event('webglcontextlost'));
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS * 5);
    expect(hasLostContext()).toBe(false);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);
    expect(hasLostContext()).toBe(true);
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(hasLostContext()).toBe(true);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(hasLostContext()).toBe(false);
  });

  it('keeps the engine on Canvas until the last timed-out context returns or is detached', () => {
    const other = document.createElement('canvas');
    const release = attachWebGLContextEvents(
      {
        getOpenGLRenderWindow: () => ({
          getCanvas: () => other,
          isDeleted: () => false,
          getInitialized: () => false,
        }),
      },
      'lost-engine',
      1
    );
    try {
      canvas.dispatchEvent(new Event('webglcontextlost'));
      other.dispatchEvent(new Event('webglcontextlost'));
      jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(hasLostContext()).toBe(true);
    } finally {
      release();
    }
    expect(hasLostContext()).toBe(false);
  });
});
