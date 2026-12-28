import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const mockConfig = { rendering: {} };
const mockVolumes = new Map();
const mockImages = new Map();

jest.mock('../src/init', () => ({
  getConfiguration: () => mockConfig,
  getShouldUseCPURendering: () => false,
  getLossyDownsampling: () => ({ final: false }),
}));
jest.mock('../src/utilities/autoLoad', () => ({
  __esModule: true,
  default: jest.fn(),
}));
// The real allocation needs a full GL context. This stands in for the
// superclass call alone, with the size that vtk.js records.
jest.mock('@kitware/vtk.js/Rendering/OpenGL/Texture', () => {
  const actual = jest.requireActual(
    '@kitware/vtk.js/Rendering/OpenGL/Texture'
  ).default;

  return {
    __esModule: true,
    default: {
      ...actual,
      extend: (publicAPI, model, initialValues) => {
        actual.extend(publicAPI, model, initialValues);
        publicAPI.create3DFromRaw = ({ width, height, depth, numComps }) => {
          model.allocatedGPUMemoryInBytes =
            width * height * depth * numComps * 4;
          return true;
        };
      },
    },
  };
});
jest.mock('../src/cache/cache', () => ({
  __esModule: true,
  default: {
    getVolume: (volumeId) => mockVolumes.get(volumeId),
    getImage: (id) => mockImages.get(id),
  },
}));

import { extend } from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLTexture';
import autoLoad from '../src/utilities/autoLoad';
import * as gpuAllocationTracker from '../src/utilities/gpuAllocationTracker';

const depth = 8;
const frameLength = 4 * 4;

/** A loaded volume whose composite holds the reduced grid of the texture. */
function loadedVolume() {
  const voxels = new Float32Array(frameLength * depth);

  return {
    isDynamicVolume: () => false,
    dataType: 'Float32Array',
    voxelGrid: {
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      spacing: [1, 1, 1],
      dimensions: [8, 8, depth],
    },
    compositeVoxelManager: {
      getRepresentation: () => ({
        voxelManager: { getWritableScalarData: () => voxels },
      }),
    },
  };
}

/** A reduced texture of a mounted volume, with every slice waiting. */
function reducedTexture(volume = loadedVolume()) {
  const publicAPI = {};
  const model = {};
  const gl = { texSubImage3D: jest.fn() };

  extend(publicAPI, model, {
    context: gl,
    _openGLRenderWindow: { activateTexture: jest.fn() },
  });
  Object.assign(publicAPI, {
    createTexture: jest.fn(),
    bind: jest.fn(),
    deactivate: jest.fn(),
    updateArrayDataTypeForGL: (_type, data) => data,
  });

  mockVolumes.set('vol', volume);
  publicAPI.setVolumeId('vol');
  publicAPI.setGrid({
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    spacing: [2, 2, 1],
    dimensions: [4, 4, depth],
  });
  publicAPI.markAllFramesUpdated();

  const uploadedSlices = () => gl.texSubImage3D.mock.calls.map((c) => c[4]);

  return { texture: publicAPI, model, uploadedSlices };
}

/** A volume whose frames have not arrived, so no slice holds data. */
function emptyVolume() {
  const volume = loadedVolume();

  volume.compositeVoxelManager.getRepresentation = () => undefined;
  volume.dimensions = [8, 8, depth];

  return volume;
}

it('widens compact CT uploads in one scratch slice per fill, with each value copied before reuse', () => {
  const imageIds = ['ct:0', 'ct:1', 'ct:2'];
  const volume = {
    dataType: 'Float32Array',
    isDynamicVolume: () => false,
    imageIds,
  };
  const { texture, model } = reducedTexture(volume);
  Object.assign(model, {
    width: 4,
    height: 4,
    depth: 3,
    components: 1,
    inputDataType: 'Float32Array',
  });
  const copies = [];
  const buffers = new Set();
  model.context.texSubImage3D.mockImplementation((...args) => {
    const data = args.at(-1);
    buffers.add(data);
    copies.push(data[0]);
  });
  imageIds.forEach((id, i) => {
    const frame = new Int16Array(16).fill(i * 2000 - 1024);
    mockImages.set(id, { voxelManager: { getScalarData: () => frame } });
  });
  try {
    texture.update3DFromRaw();
    expect(copies).toEqual([-1024, 976, 2976]);
    expect(buffers.size).toBe(1);
    expect([...buffers][0]).toBeInstanceOf(Float32Array);
    texture.markAllFramesUpdated();
    texture.update3DFromRaw();
    expect(copies.slice(3)).toEqual(copies.slice(0, 3));
    expect(buffers.size).toBe(2);
  } finally {
    mockImages.clear();
  }
});

describe('vtkStreamingOpenGLTexture budgeted fill of a reduced texture', () => {
  // An unreachable time budget makes the slice budget the only limit, so the
  // tests do not depend on the speed of the machine.
  beforeEach(() => {
    mockConfig.rendering = {
      reducedTextureFill: {
        maxSlicesPerRender: 2,
        maxMillisecondsPerRender: Infinity,
      },
    };
  });

  // The user experience must have this: the slice that a view shows fills
  // first, and the view leaves `loading` when the last slice fills.
  it('starts the fill at the hint, and reports the fill as pending until it ends', () => {
    const { texture, uploadedSlices } = reducedTexture();

    texture.setFillHint(5);
    texture.update3DFromRaw();

    expect(uploadedSlices()).toEqual([5, 6]);
    expect(texture.isFillPending()).toBe(true);

    for (let render = 0; render < 3; render++) {
      texture.update3DFromRaw();
    }

    expect(uploadedSlices()).toHaveLength(depth);
    expect(texture.isFillPending()).toBe(false);
  });

  // The API must do this: a budget of 0 slices still fills.
  it('fills one slice for each render with a budget of 0 slices', () => {
    mockConfig.rendering = {
      reducedTextureFill: {
        maxSlicesPerRender: 0,
        maxMillisecondsPerRender: Infinity,
      },
    };
    const { texture, uploadedSlices } = reducedTexture();

    texture.update3DFromRaw();

    expect(uploadedSlices()).toEqual([0]);
  });

  // The API must do this: a texture fills with the statistic that it reports,
  // also after the volume changed its statistic.
  it('fills with the statistic of the texture, not a later one of the volume', () => {
    const { texture } = reducedTexture();
    const volume = mockVolumes.get('vol');
    const composite = volume.compositeVoxelManager;
    const getRepresentation = jest.spyOn(composite, 'getRepresentation');
    texture.setStatistic('max');
    volume.reductionStatistic = 'min';
    texture.update3DFromRaw();

    expect(getRepresentation).toHaveBeenCalledWith(expect.anything(), 'max');
  });

  // The API must do this: fresh storage reads 0, so an empty slice uploads
  // nothing and costs no budget, but a slice that held data still clears.
  it('skips the zero upload of a slice that new storage never received', () => {
    const volume = emptyVolume();
    const { texture, model, uploadedSlices } = reducedTexture(volume);
    // What create3DFromRaw does for an allocation with `data: null`.
    model.writtenSlices = new Uint8Array(depth);

    texture.update3DFromRaw();

    expect(uploadedSlices()).toEqual([]);
    expect(texture.isFillPending()).toBe(false);

    model.writtenSlices[3] = 1;
    texture.markAllFramesUpdated();
    texture.update3DFromRaw();

    expect(uploadedSlices()).toEqual([3]);
  });
});

describe('vtkStreamingOpenGLTexture storage fence', () => {
  let gl;

  /** A texture allocated with `data: null`, of 1 GB or of 4 MB. */
  function allocated(large) {
    const { texture, model, uploadedSlices } = reducedTexture();

    gl = Object.assign(model.context, {
      SYNC_GPU_COMMANDS_COMPLETE: 1,
      SYNC_STATUS: 2,
      SIGNALED: 3,
      fenceSync: jest.fn(() => ({})),
      getSyncParameter: jest.fn(() => 0),
      deleteSync: jest.fn(),
      flush: jest.fn(),
      isContextLost: () => false,
    });
    texture.create3DFromRaw({
      width: 512,
      height: 512,
      depth: large ? 1024 : 4,
      numComps: 1,
      dataType: 'Float32Array',
      data: null,
    });
    jest.spyOn(texture, 'modified');

    return { texture, uploadedSlices };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    autoLoad.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // The API must do this: a large allocation starts the clear, waits for the
  // fence with no upload, and renders the volume once the fence signals.
  it('waits on the fence of a large allocation, then renders the volume', () => {
    const { texture, uploadedSlices } = allocated(true);

    expect(gl.texSubImage3D.mock.calls[0].slice(5, 8)).toEqual([1, 1, 1]);
    expect(texture.isInitializing()).toBe(true);
    gl.texSubImage3D.mockClear();
    texture.update3DFromRaw();
    expect(uploadedSlices()).toEqual([]);

    jest.advanceTimersByTime(32);
    expect(texture.modified).not.toHaveBeenCalled();

    // A render that sees the signal first still gets the poll's render.
    gl.getSyncParameter.mockReturnValue(gl.SIGNALED);
    expect(texture.isInitializing()).toBe(false);
    jest.advanceTimersByTime(16);

    expect(gl.deleteSync).toHaveBeenCalledTimes(1);
    expect(texture.modified).toHaveBeenCalledTimes(1);
    expect(autoLoad).toHaveBeenCalledWith('vol');
    expect(jest.getTimerCount()).toBe(0);
  });

  // The user experience must have this: a small volume draws on its first
  // render, as before the fence.
  it('creates no fence for a small allocation', () => {
    const { texture } = allocated(false);

    expect(gl.fenceSync).not.toHaveBeenCalled();
    expect(gl.texSubImage3D).not.toHaveBeenCalled();
    expect(texture.isInitializing()).toBe(false);
  });

  // The user experience must have this: a fence that never signals cannot
  // leave the volume undrawn.
  it('ends the wait at the deadline', () => {
    const { texture } = allocated(true);

    jest.advanceTimersByTime(3100);

    expect(texture.isInitializing()).toBe(false);
    expect(gl.deleteSync).toHaveBeenCalledTimes(1);
    expect(autoLoad).toHaveBeenCalledWith('vol');
  });

  // The API must do this: the poll does not outlive the texture.
  it('cancels the poll when the texture is deleted', () => {
    const { texture } = allocated(true);
    const modified = texture.modified;

    texture.delete();
    jest.advanceTimersByTime(100);

    expect(jest.getTimerCount()).toBe(0);
    expect(gl.getSyncParameter).not.toHaveBeenCalled();
    expect(modified).not.toHaveBeenCalled();
    expect(autoLoad).not.toHaveBeenCalled();
  });
});

describe('vtkStreamingOpenGLTexture allocation tracking', () => {
  it('cancels the noted allocation of this texture when it is released or deleted', () => {
    const cancel = jest.spyOn(gpuAllocationTracker, 'cancelTextureAllocation');

    try {
      const { texture } = reducedTexture();

      texture.releaseGraphicsResources();

      expect(cancel).toHaveBeenLastCalledWith(texture);

      cancel.mockClear();
      texture.delete();

      expect(cancel).toHaveBeenCalledWith(texture);
    } finally {
      cancel.mockRestore();
    }
  });
});

describe('the texture of a 4D volume', () => {
  const [A, B, C] = ['a', 'b', 'c'];

  /**
   * Three slices, whose phases hold the images of `groups`. The volume of a
   * series lists the images of all phases, and that of a mask those of the phase
   * that it shows, without the slices that this phase misses.
   */
  function phaseTexture(
    groups,
    { sizeOf = () => 16, isMask = false, ownGroup } = {}
  ) {
    const lists = groups.map((group) =>
      group.includes(undefined) ? group.filter(Boolean) : group
    );
    const allImageIds = lists.flat();
    const volume = {
      dataType: 'Int16Array',
      dimensions: [4, 4, 3],
      isDynamicVolume: () => true,
      dimensionGroupNumber: 1,
      get imageIds() {
        return isMask ? lists[volume.dimensionGroupNumber - 1] : allImageIds;
      },
      getDimensionGroupSliceImageIds: (group) => groups[group - 1] ?? [],
      getDimensionGroupImageIds: (group) => lists[group - 1] ?? [],
      getCurrentDimensionGroupImageIds: () =>
        lists[volume.dimensionGroupNumber - 1],
      voxelManager: {
        getDimensionGroupVoxelManager: (group) => ({
          getSliceData: ({ sliceIndex }) =>
            new Int16Array(16).fill(10 * group + sliceIndex),
        }),
      },
    };

    allImageIds.forEach((id, i) =>
      mockImages.set(id, {
        voxelManager: {
          getScalarData: () => new Int16Array(sizeOf(id)).fill(i + 1),
        },
      })
    );

    const { texture, model } = reducedTexture(volume);
    const shown = [0, 0, 0];

    Object.assign(model, {
      grid: undefined,
      width: 4,
      height: 4,
      depth: 3,
      components: 1,
      inputDataType: 'Int16Array',
      writtenSlices: new Uint8Array(3),
    });
    model.context.texSubImage3D.mockImplementation((...args) => {
      expect(args.at(-1)).toHaveLength(16);
      shown[args[4]] = args.at(-1)[0];
    });
    if (ownGroup) {
      texture.setDimensionGroupNumber(ownGroup);
    }

    return (group) => {
      volume.dimensionGroupNumber = group;
      texture.markAllFramesUpdated();
      texture.update3DFromRaw();
      return [...shown];
    };
  }

  describe.each([
    ['a series', false],
    ['a mask', true],
  ])('of %s', (_name, isMask) => {
    it('holds the slices of the phase on display, and nothing where it has none', () => {
      const show = phaseTexture(
        [
          [A, B, C],
          [undefined, 'd', undefined],
          ['e', undefined, undefined],
        ],
        { isMask }
      );

      expect(show(1)).toEqual([1, 2, 3]);
      expect(show(2)).toEqual([0, 4, 0]);
      expect(show(3)).toEqual([5, 0, 0]);
      expect(show(1)).toEqual([1, 2, 3]);
    });

    it('holds the slices of the phase of its pane, whichever one the volume shows', () => {
      const groups = [
        [A, B, C],
        [undefined, 'd', undefined],
        ['e', 'f', 'g'],
      ];
      const showsShort = phaseTexture(groups, { isMask, ownGroup: 2 });

      expect([1, 2, 3].map(showsShort)).toEqual(new Array(3).fill([0, 4, 0]));

      const showsFull = phaseTexture(groups, { isMask, ownGroup: 3 });

      expect([1, 2, 3].map(showsFull)).toEqual(new Array(3).fill([5, 6, 7]));
      // A mask can have no image at all at the phase of a pane.
      expect(phaseTexture(groups, { isMask, ownGroup: 4 })(1)).toEqual([
        0, 0, 0,
      ]);
    });
  });

  it('keeps phases apart that have as many images together as the grid has slices', () => {
    const show = phaseTexture([
      [A, undefined, undefined],
      [undefined, B, C],
    ]);

    expect(show(1)).toEqual([1, 0, 0]);
    expect(show(2)).toEqual([0, 2, 3]);
  });

  it('scales a reduced image to the slice', () => {
    const show = phaseTexture([[A, B, C]], {
      sizeOf: (id) => (id === B ? 4 : 16),
    });

    expect(show(1)).toEqual([1, 11, 3]);
  });
});
