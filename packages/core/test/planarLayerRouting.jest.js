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
