import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { BlendModes, OrientationAxis } from '../src/enums';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import cache from '../src/cache/cache';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import VoxelManager from '../src/utilities/VoxelManager';
import * as metaData from '../src/metaData';
import { getVolumeDataType } from '../src/cache/volumeDataType';
import { canRenderFloatTextures, setTextureMode } from '../src/init';
import { getRenderingCapabilities } from '../src/utilities/renderingCapabilities';
import {
  PlanarRenderPathDecisionService,
  getGpuVolumePathLimit,
} from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';

jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRenderingCapabilities: jest.fn(),
}));

const PHONE = {
  webgl: true,
  floatLinear: false,
  norm16: true,
  norm16Linear: true,
};
const DESKTOP = { webgl: true, floatLinear: true };
const NO_WEBGL = { webgl: false, floatLinear: false };

/** A volume with the fields that the decision reads, of the given array type. */
function createVolume(volumeId, ArrayType) {
  const dimensions = [128, 128, 100];
  const spacing = [4, 4, 3];
  const direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const imageData = vtkImageData.newInstance({
    spacing,
    origin: [0, 0, 0],
    direction,
  });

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
    origin: [0, 0, 0],
    dataType: ArrayType.name,
    imageData,
    isDynamicVolume: () => false,
    voxelManager: {
      numberOfComponents: 1,
      getConstructor: () => ArrayType,
    },
  };
}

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

describe('getGpuVolumePathLimit', () => {
  it('keeps a float layer off the GPU volume path on a device that cannot filter float textures', () => {
    expect(getGpuVolumePathLimit({ arrayType: 'Float32Array' }, PHONE)).toBe(
      'floatFilter'
    );
  });

  it('lets an integer layer go there on the same device', () => {
    ['Int16Array', 'Uint16Array', 'Uint8Array'].forEach((arrayType) => {
      expect(getGpuVolumePathLimit({ arrayType }, PHONE)).toBeUndefined();
    });
  });

  it('lets every layer go there on a device that filters float textures', () => {
    ['Float32Array', 'Int16Array'].forEach((arrayType) => {
      expect(getGpuVolumePathLimit({ arrayType }, DESKTOP)).toBeUndefined();
    });
  });

  it('does not limit the GPU path without a profile of a WebGL2 context', () => {
    expect(
      getGpuVolumePathLimit({ arrayType: 'Float32Array' }, NO_WEBGL)
    ).toBeUndefined();
  });
});

describe('slab routing of each layer of a fusion viewport', () => {
  const ct = createVolume('ct-volume', Int16Array);
  const pt = createVolume('pt-volume', Float32Array);
  const ctDataSet = { imageIds: ct.imageIds, volumeId: 'ct-volume' };
  const ptDataSet = { imageIds: pt.imageIds, volumeId: 'pt-volume' };
  const blendModes = [
    BlendModes.MAXIMUM_INTENSITY_BLEND,
    BlendModes.MINIMUM_INTENSITY_BLEND,
    BlendModes.AVERAGE_INTENSITY_BLEND,
  ];
  let service;

  beforeEach(() => {
    service = new PlanarRenderPathDecisionService();
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((id) => ({ 'ct-volume': ct, 'pt-volume': pt })[id]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    getRenderingCapabilities.mockReset();
  });

  function modeOf(dataSet, options) {
    return service.select(dataSet, {
      orientation: OrientationAxis.CORONAL,
      ...options,
    }).renderMode;
  }

  it.each([
    ['complete', true],
    ['late outlier', false],
    ['negative outlier in another phase', false],
    ['changed scaling', false],
    ['eviction', false],
    ['live texture', true],
  ])(
    'uses the proven texture type of a streamed CT on a phone (%s)',
    (scenario, compact) => {
      setProfile(PHONE);
      const dynamic = scenario === 'negative outlier in another phase';
      const imageIdGroups = [['stream:1', 'stream:2', 'stream:3']];
      if (dynamic) imageIdGroups.push(['stream:4', 'stream:5', 'stream:6']);
      const imageIds = imageIdGroups.flat();
      const dimensions = [2, 2, 3];
      const volumeId = 'stream-ct';
      const metadata = {
        Modality: 'CT',
        BitsStored: 16,
        BitsAllocated: 16,
        PixelRepresentation: dynamic || scenario === 'changed scaling' ? 1 : 0,
      };
      const scalingParameters = { rescaleSlope: 1, rescaleIntercept: -1024 };
      let currentScaling = scalingParameters;
      const provider = (type, id) => {
        if (!imageIds.includes(id)) return;
        if (type === 'generalSeriesModule') return { modality: 'CT' };
        if (type === 'modalityLutModule') return currentScaling;
      };
      metaData.addProvider(provider, 10000);
      const images = new Map();
      jest.spyOn(cache, 'getImage').mockImplementation((id) => images.get(id));
      try {
        const dataType = getVolumeDataType(imageIds, metadata);
        expect(dataType).toBe('Float32Array');
        const Volume = dynamic
          ? StreamingDynamicImageVolume
          : StreamingImageVolume;
        const volume = new Volume(
          {
            volumeId,
            imageIds,
            metadata,
            dataType,
            dimensions,
            ...(dynamic && {
              imageIdGroups,
              splittingTag: 'TemporalPositionIdentifier',
              voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
                dimensions,
                imageIdGroups,
                dimensionGroupNumber: 1,
                numberOfComponents: 1,
                dataType,
              }),
            }),
            origin: [0, 0, 0],
            direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
            spacing: [1, 1, 1],
            numberOfComponents: 1,
          },
          {
            loadStatus: {
              loading: false,
              loaded: false,
              cancelled: false,
              callbacks: [],
            },
          }
        );
        cache.getVolume.mockReturnValue(volume);
        const options = {
          textureMode: 'auto',
          slabThickness: 20,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          preferVolumePath: true,
        };
        const mode = () => modeOf({ imageIds, volumeId }, options);
        const requests = volume.getImageLoadRequests(1);
        if (scenario === 'live texture')
          jest
            .spyOn(volume, 'textureSets', 'get')
            .mockReturnValue([{ markDirty: jest.fn() }]);
        for (const {
          imageId,
          options: { additionalDetails },
        } of requests) {
          expect(additionalDetails.volumeId).toBe(volumeId);
          expect(volume.imageData.get('dataType').dataType).toBe('Int16Array');
          expect(mode()).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
          const wide =
            (dynamic || scenario === 'late outlier') &&
            imageId === imageIds.at(-1);
          const frame = {
            voxelManager: { clear: jest.fn() },
            dataType: wide ? 'Float32Array' : 'Int16Array',
            minPixelValue: dynamic && wide ? -33792 : -1024,
            maxPixelValue: !dynamic && wide ? 64511 : 3071,
            preScale: { scaled: true, scalingParameters },
          };
          images.set(imageId, frame);
          if (scenario === 'eviction') images.delete(imageIds[0]);
          if (scenario === 'changed scaling' && imageId === imageIds.at(-1)) {
            currentScaling = { ...scalingParameters, rescaleIntercept: 0 };
          }
          volume.successCallback(imageId, frame);
          if (wide) {
            expect(volume.imageData.get('dataType').dataType).toBe(
              'Float32Array'
            );
            if (dynamic) expect(volume.dimensionGroupNumber).toBe(1);
          }
        }
        expect(volume.dataType).toBe('Float32Array');
        expect(volume.voxelManager.getConstructor()).toBe(Float32Array);
        expect(volume.imageData.get('dataType').dataType).toBe(
          compact ? 'Int16Array' : 'Float32Array'
        );
        expect(mode()).toBe(
          compact
            ? PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
            : PlanarRenderModeId.VTK_CPU_SLICE
        );
        const clear = jest.spyOn(volume.voxelManager, 'clear');
        volume.destroy();
        expect(clear).toHaveBeenCalledTimes(1);
        // The dynamic volume owns a separate group manager. A static
        // volume clears the individual frames still present in the cache.
        if (!dynamic) {
          for (const frame of images.values()) {
            expect(frame.voxelManager.clear).toHaveBeenCalledTimes(1);
          }
        }
      } finally {
        metaData.removeProvider(provider);
      }
    }
  );

  it('samples the slab of the float layer on the CPU and draws the slab of the integer layer on the GPU above 10 mm', () => {
    setProfile(PHONE);

    blendModes.forEach((blendMode) => {
      [10, 40, 300].forEach((slabThickness) => {
        const options = { textureMode: 'auto', blendMode, slabThickness };

        expect(modeOf(ptDataSet, options)).toBe(
          PlanarRenderModeId.VTK_CPU_SLICE
        );
        expect(modeOf(ctDataSet, options)).toBe(
          slabThickness > 10
            ? PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
            : PlanarRenderModeId.VTK_CPU_SLICE
        );
      });
    });
  });

  it('samples a plain slice of both layers', () => {
    setProfile(PHONE);

    [ctDataSet, ptDataSet].forEach((dataSet) => {
      expect(modeOf(dataSet, { textureMode: 'auto', slabThickness: 0 })).toBe(
        PlanarRenderModeId.VTK_CPU_SLICE
      );
    });
  });

  it('draws the slab of both layers on the GPU above 10 mm on a device that filters float textures', () => {
    setProfile(DESKTOP);

    [ctDataSet, ptDataSet].forEach((dataSet) => {
      expect(
        modeOf(dataSet, {
          textureMode: 'auto',
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          slabThickness: 20,
        })
      ).toBe(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
      expect(
        modeOf(dataSet, {
          textureMode: 'auto',
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          slabThickness: 10,
        })
      ).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
    });
  });

  it('honors 3d when supported and falls back for fractional PT data on a phone', () => {
    setProfile(PHONE);
    for (const slabThickness of [0, 10]) {
      const options = {
        textureMode: '3d',
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        slabThickness,
      };
      expect(modeOf(ctDataSet, options)).toBe(
        PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
      );
      expect(modeOf(ptDataSet, options)).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
    }
  });

  it('keeps a thick slab on 2d when requested, including during a GPU hold', () => {
    setProfile(DESKTOP);
    expect(
      modeOf(ctDataSet, {
        textureMode: '2d',
        slabThickness: 20,
        holdsGpuSlab: true,
      })
    ).toBe(PlanarRenderModeId.VTK_CPU_SLICE);
  });

  it('rejects invalid texture mode names', () => {
    expect(() => setTextureMode(true)).toThrow(/textureMode/);
    expect(() => setTextureMode('2D')).toThrow(/textureMode/);
  });

  it('does not change the CPU backend', () => {
    setProfile(PHONE);

    expect(
      modeOf(ptDataSet, {
        renderBackend: 'cpu',
        textureMode: 'auto',
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        slabThickness: 10,
      })
    ).toBe(PlanarRenderModeId.CANVAS_CPU_SLICE);
  });
});

describe('canRenderFloatTextures', () => {
  afterEach(() => {
    setTextureMode('3d');
    getRenderingCapabilities.mockReset();
  });

  it('is true on a device that filters float textures, in any texture mode', () => {
    setProfile(DESKTOP);

    expect(canRenderFloatTextures()).toBe(true);
    setTextureMode('auto');
    expect(canRenderFloatTextures()).toBe(true);
  });

  it('keeps floats on a device without 3D float filtering in any mode', () => {
    setProfile(PHONE);

    expect(canRenderFloatTextures()).toBe(true);
    setTextureMode('auto');
    expect(canRenderFloatTextures()).toBe(true);
    setTextureMode('3d');
    expect(canRenderFloatTextures()).toBe(true);
  });
});
