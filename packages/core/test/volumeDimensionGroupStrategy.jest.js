import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { applyDimensionGroup } from '../src/RenderingEngine/helpers/volumeStrategyLifecycle';
import { VtkGpuVolumeSliceRenderPath } from '../src/RenderingEngine/Viewports/Planar/VtkGpuVolumeSliceRenderPath';
import {
  defaultVolumeStrategyProvider,
  dimensionGroupStrategyName,
} from '../src/RenderingEngine/helpers/volumeRenderStrategy';
import ImageVolume, {
  FULL_RESOLUTION_TEXTURE_SET,
} from '../src/cache/classes/ImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import VoxelManager from '../src/utilities/VoxelManager';

/**
 * The GPU volume path of a planar viewport that shows a dimension group of
 * its own of a dynamic volume (#103): the viewport binds a texture of its
 * own that holds its dimension group, and the texture of the volume keeps
 * the dimension group of the volume for the other viewports. None of these
 * tests needs a GPU.
 */

const dimensions = [8, 8, 4];

function makeVolume({ volumeId = 'dimension-group-volume', groups = 3 } = {}) {
  const volume = new ImageVolume({
    volumeId,
    metadata: { FrameOfReferenceUID: 'for-1' },
    dimensions,
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    imageIds: Array.from({ length: 4 }, (_, k) => `image:${volumeId}:${k}`),
    dataType: 'Float32Array',
    numberOfComponents: 1,
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData: new Float32Array(8 * 8 * 4),
      numberOfComponents: 1,
    }),
  });

  volume.numDimensionGroups = groups;

  return volume;
}

function makeRendering(volume, viewportId = 'viewport-1') {
  return {
    imageVolume: volume,
    viewportId,
    mapper: { setScalarTexture: jest.fn(), modified: jest.fn() },
  };
}

beforeEach(() => {
  volumeTextureStore.clear();
  volumeTextureStore.setBudget(0);
});

describe('the default provider and a dimension group of the viewport', () => {
  it('builds a texture of the viewport that holds its dimension group', () => {
    const volume = makeVolume();
    const [strategy] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-1',
      dimensionGroupNumber: 2,
    });

    expect(strategy.name).toBe(dimensionGroupStrategyName('viewport-1'));
    expect(strategy.isReady()).toBe(true);
    expect(strategy.bindings()[0].texture.getDimensionGroupNumber()).toBe(2);
    expect(volume.getTextureSet(FULL_RESOLUTION_TEXTURE_SET)).toBeUndefined();
  });

  it('gives each viewport its own texture and keeps the texture of the volume on the dimension group of the volume', () => {
    const volume = makeVolume();
    const [first] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-1',
      dimensionGroupNumber: 1,
    });
    const [second] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-2',
      dimensionGroupNumber: 3,
    });
    const [shared] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-3',
    });
    const textureOf = (strategy) => strategy.bindings()[0].texture;

    expect(shared.name).toBe(FULL_RESOLUTION_TEXTURE_SET);
    expect(textureOf(first)).not.toBe(textureOf(second));
    expect(textureOf(first).getDimensionGroupNumber()).toBe(1);
    expect(textureOf(second).getDimensionGroupNumber()).toBe(3);
    expect(textureOf(shared).getDimensionGroupNumber()).toBeUndefined();
  });

  it('keeps the same viewport ID on two engines independent', () => {
    const volume = makeVolume({ groups: 20 });
    const texture = (renderingEngineId, dimensionGroupNumber) =>
      defaultVolumeStrategyProvider({
        volume,
        renderingEngineId,
        viewportId: 'axial',
        dimensionGroupNumber,
      })[0].bindings()[0].texture;
    const left = texture('left', 10);
    const right = texture('right', 20);
    expect(left).not.toBe(right);
    expect(left.getDimensionGroupNumber()).toBe(10);
    expect(right.getDimensionGroupNumber()).toBe(20);
  });

  it('builds the texture of the volume for a volume that is not dynamic', () => {
    const volume = makeVolume({ groups: 1 });
    const [strategy] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-1',
      dimensionGroupNumber: 2,
    });

    expect(strategy.name).toBe(FULL_RESOLUTION_TEXTURE_SET);
  });

  it('refills the texture of the viewport when its dimension group changes', () => {
    const volume = makeVolume();
    const [strategy] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-1',
      dimensionGroupNumber: 1,
    });
    const texture = strategy.bindings()[0].texture;
    const before = texture.getMTime();

    texture.setDimensionGroupNumber(1);

    expect(texture.getMTime()).toBe(before);

    defaultVolumeStrategyProvider({
      volume,
      viewportId: 'viewport-1',
      dimensionGroupNumber: 2,
    });

    expect(texture.getDimensionGroupNumber()).toBe(2);
    expect(texture.getMTime()).toBeGreaterThan(before);
  });
});

describe('the GPU volume slice path and the dimension group of its viewport', () => {
  it('binds the texture of the viewport for its own dimension group, and the texture of the volume without one', () => {
    const path = new VtkGpuVolumeSliceRenderPath();
    const volume = makeVolume();
    const rendering = makeRendering(volume);
    const setScalarTexture = rendering.mapper.setScalarTexture;

    path.provisionStrategies(rendering, 'initial');
    path.applyStrategy(rendering);

    const volumeTexture = rendering.boundTexture;

    expect(rendering.strategy.name).toBe(FULL_RESOLUTION_TEXTURE_SET);

    applyDimensionGroup(rendering, { dimensionGroupNumber: 2 }, path.hooks);

    const viewportTexture = rendering.boundTexture;

    expect(rendering.strategy.name).toBe(
      dimensionGroupStrategyName('viewport-1')
    );
    expect(viewportTexture).not.toBe(volumeTexture);
    expect(viewportTexture.getDimensionGroupNumber()).toBe(2);
    expect(setScalarTexture).toHaveBeenLastCalledWith(viewportTexture);

    applyDimensionGroup(rendering, { dimensionGroupNumber: 3 }, path.hooks);

    expect(rendering.boundTexture).toBe(viewportTexture);
    expect(viewportTexture.getDimensionGroupNumber()).toBe(3);

    applyDimensionGroup(rendering, {}, path.hooks);

    expect(rendering.strategy.name).toBe(FULL_RESOLUTION_TEXTURE_SET);
    expect(rendering.boundTexture).toBe(volumeTexture);
    expect(setScalarTexture).toHaveBeenLastCalledWith(volumeTexture);
  });

  it('keeps the texture of the volume for a dimension group that the volume does not have', () => {
    const path = new VtkGpuVolumeSliceRenderPath();
    const rendering = makeRendering(makeVolume());

    path.provisionStrategies(rendering, 'initial');
    path.applyStrategy(rendering);
    applyDimensionGroup(rendering, { dimensionGroupNumber: 4 }, path.hooks);

    expect(rendering.strategy.name).toBe(FULL_RESOLUTION_TEXTURE_SET);
    expect(rendering.dimensionGroupNumber).toBeUndefined();
  });
});
