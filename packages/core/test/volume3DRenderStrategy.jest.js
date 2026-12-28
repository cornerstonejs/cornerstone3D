import * as renderingCapabilities from '../src/utilities/renderingCapabilities';
import {
  describe,
  it,
  expect,
  jest,
  afterEach,
  beforeEach,
  beforeAll,
  afterAll,
} from '@jest/globals';
import { VtkVolume3DRenderPath } from '../src/RenderingEngine/Viewports/Volume3D/VtkVolume3DRenderPath';
import { VtkGpuVolumeSliceRenderPath } from '../src/RenderingEngine/Viewports/Planar/VtkGpuVolumeSliceRenderPath';
import {
  defaultVolumeStrategyProvider,
  provisionFullResolutionStrategy,
  provisionReducedResolutionStrategy,
} from '../src/RenderingEngine/helpers/volumeRenderStrategy';
import ImageVolume from '../src/cache/classes/ImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import { VoxelManager } from '../src/utilities';
import {
  getGpuSettingsPreset,
  resetGpuSettingsPreset,
  setGpuSettingsPreset,
} from '../src/utilities/gpuSettingsPresets';
import { setLossyDownsampling, setRenderBackend } from '../src/init';

const mockVolumes = new Map();

jest.mock('../src/loaders/volumeLoader', () => ({
  loadVolume: async (volumeId) => mockVolumes.get(volumeId),
}));
jest.mock('../src/RenderingEngine/helpers/setDefaultVolumeVOI', () => ({
  __esModule: true,
  default: async () => undefined,
  getDefaultVolumeVOISync: () => undefined,
  getVolumeVOIShape: () => ({}),
  volumeVOIIsCurve: () => false,
}));

// These tests check the reductions of final downsampling, which is off by
// default.
beforeAll(() => setLossyDownsampling({ final: true }));
afterAll(() => setLossyDownsampling({ final: false }));

// The 3D render path chooses a strategy in the same way that the slice render
// path does. A 3D render samples the whole texture, where a slice render
// samples one plane of it, so the two can report a different quality at the
// same moment.
//
// None of these tests needs a GPU. `setScalarTexture` is a spy.

const identityDirection = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const dimensions = [512, 512, 8];

function makeVolume({ volumeId = 'volume-3d' } = {}) {
  const [width, height, depth] = dimensions;

  return new ImageVolume({
    volumeId,
    metadata: { FrameOfReferenceUID: 'for-1' },
    dimensions,
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: identityDirection,
    imageIds: Array.from({ length: depth }, (_, k) => `image:${volumeId}:${k}`),
    dataType: 'Uint16Array',
    numberOfComponents: 1,
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData: new Uint16Array(width * height * depth).fill(7),
      numberOfComponents: 1,
    }),
  });
}

function makeRendering(volume, viewportId = 'viewport-3d') {
  return {
    imageVolume: volume,
    viewportId,
    mapper: { setScalarTexture: jest.fn(), modified: jest.fn() },
  };
}

function provision(path, rendering, reason = 'initial') {
  path.provisionStrategies(rendering, reason);
}

function render(path, rendering) {
  path.applyStrategy(rendering);
}

let rendererClassSpy;

beforeEach(() => {
  volumeTextureStore.clear();
  volumeTextureStore.setBudget(0);
  /**
   * The default `auto` reads a WebGL probe, which jest does not have, and the
   * GPU settings apply to a GPU renderer only, which jsdom does not have.
   */
  setGpuSettingsPreset('high');
  rendererClassSpy = jest
    .spyOn(renderingCapabilities, 'getRendererClass')
    .mockReturnValue('desktop');
});

afterEach(() => {
  resetGpuSettingsPreset();
  rendererClassSpy.mockRestore();
});

describe('the 3D render path chooses a strategy', () => {
  it('binds the texture that the strategy offers', () => {
    const volume = makeVolume();
    const rendering = makeRendering(volume);
    const path = new VtkVolume3DRenderPath();

    provision(path, rendering);
    render(path, rendering);

    expect(rendering.strategy.name).toBe('full-resolution/full-extent');
    expect(rendering.mapper.setScalarTexture).toHaveBeenCalledTimes(1);
    expect(
      rendering.mapper.setScalarTexture.mock.calls[0][0].getGrid().dimensions
    ).toEqual(dimensions);
  });

  it('never provisions on the frame path', () => {
    const provider = jest.fn(defaultVolumeStrategyProvider);
    const volume = makeVolume();
    const rendering = makeRendering(volume);
    const path = new VtkVolume3DRenderPath(provider);

    provision(path, rendering);
    render(path, rendering);
    render(path, rendering);

    expect(provider).toHaveBeenCalledTimes(1);
    expect(rendering.mapper.setScalarTexture).toHaveBeenCalledTimes(1);
  });

  it('gives its strategy back when the actor is removed', () => {
    const volume = makeVolume();
    const rendering = makeRendering(volume);
    const path = new VtkVolume3DRenderPath();

    provision(path, rendering);
    render(path, rendering);

    expect(volume.getTextureSet('full-resolution/full-extent').references).toBe(
      1
    );

    path.removeData(
      { vtk: { renderer: { removeVolume: jest.fn() } } },
      rendering
    );

    expect(volume.getTextureSet('full-resolution/full-extent').references).toBe(
      0
    );
    expect(rendering.strategy).toBeUndefined();
  });
});

describe('two viewports over one volume report independently', () => {
  it('holds a different record at the same moment', () => {
    // One volume, one moment, two
    // viewports: the 3D viewport draws reduced data because it samples the
    // whole texture, and the slice viewport draws the full-resolution data.
    const volume = makeVolume();

    const volume3D = new VtkVolume3DRenderPath(({ volume: aVolume }) => [
      provisionReducedResolutionStrategy({
        volume: aVolume,
        gpuSettings: getGpuSettingsPreset('low-tablet'),
      }),
    ]);
    const slice = new VtkGpuVolumeSliceRenderPath(({ volume: aVolume }) => [
      provisionFullResolutionStrategy({
        volume: aVolume,
        gpuSettings: getGpuSettingsPreset('high'),
      }),
    ]);

    const rendering3D = makeRendering(volume, 'viewport-3d');
    const renderingSlice = makeRendering(volume, 'viewport-slice');

    provision(volume3D, rendering3D);
    render(volume3D, rendering3D);
    provision(slice, renderingSlice);
    render(slice, renderingSlice);

    // The two viewports bound a different grid at the same moment.
    expect(rendering3D.strategy.name).toBe('reduced-2x2x1/full-extent/average');
    expect(renderingSlice.strategy.name).toBe('full-resolution/full-extent');
    expect(rendering3D.boundTexture.getGrid().dimensions).toEqual([
      256, 256, 8,
    ]);
    expect(renderingSlice.boundTexture.getGrid().dimensions).toEqual(
      dimensions
    );
  });

  it('shares one texture set when both choose one strategy', () => {
    const volume = makeVolume();
    const first = new VtkVolume3DRenderPath();
    const second = new VtkVolume3DRenderPath();
    const renderingFirst = makeRendering(volume, 'viewport-a');
    const renderingSecond = makeRendering(volume, 'viewport-b');

    provision(first, renderingFirst);
    render(first, renderingFirst);
    provision(second, renderingSecond);
    render(second, renderingSecond);

    expect(volume.textureSets.length).toBe(1);
    expect(renderingFirst.boundTexture).toBe(renderingSecond.boundTexture);
    expect(volume.getTextureSet('full-resolution/full-extent').references).toBe(
      2
    );
  });
});

describe('the GPU renders when planar viewports prefer the CPU', () => {
  afterEach(() => {
    setRenderBackend('auto');
  });

  it('binds the reduced texture of the preset in a 3D viewport', () => {
    const volume = makeVolume({ volumeId: 'volume-3d-cpu-preference' });
    const rendering = makeRendering(volume);
    const path = new VtkVolume3DRenderPath();

    setGpuSettingsPreset('low');
    setRenderBackend('cpu');
    provision(path, rendering);
    render(path, rendering);

    expect(rendering.boundTexture.getGrid().dimensions).toEqual([256, 256, 8]);
  });

  it('binds the reduced texture of the preset in a planar layer that draws on the GPU', () => {
    const volume = makeVolume({ volumeId: 'volume-slice-cpu-preference' });
    const rendering = makeRendering(volume, 'viewport-slice');
    const path = new VtkGpuVolumeSliceRenderPath();

    setGpuSettingsPreset('low');
    setRenderBackend('cpu');
    provision(path, rendering);
    render(path, rendering);

    expect(rendering.boundTexture.getGrid().dimensions).toEqual([256, 256, 8]);
  });
});

describe('the 3D render path follows a change of the GPU settings', () => {
  it('binds a texture that fits the new preset when it changes before the first render', async () => {
    const volume = makeVolume({ volumeId: 'volume-preset' });
    const requestRender = jest.fn();
    const ctx = {
      viewportId: 'viewport-3d',
      viewport: { element: document.createElement('div') },
      display: { requestRender },
      vtk: {
        renderer: {
          // A volume is already there, so the path sets no initial camera.
          getVolumes: () => [{}],
          addVolume: () => undefined,
          removeVolume: () => undefined,
          getActiveCamera: () => ({
            getParallelProjection: () => false,
            setClippingRange: () => undefined,
          }),
          resetCameraClippingRange: () => undefined,
        },
      },
    };

    mockVolumes.set(volume.volumeId, volume);

    const { rendering, removeData } = await new VtkVolume3DRenderPath().addData(
      ctx,
      { type: 'image', volumeId: volume.volumeId, imageVolume: volume },
      {}
    );

    expect(rendering.boundTexture.getGrid().dimensions).toEqual(dimensions);

    setGpuSettingsPreset('low');

    expect(rendering.boundTexture.getGrid().dimensions).toEqual([256, 256, 8]);
    expect(rendering.mapper.getScalarTexture()).toBe(rendering.boundTexture);
    expect(requestRender).toHaveBeenCalled();

    removeData();
    mockVolumes.clear();
  });
});
