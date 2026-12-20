import { describe, it, expect, jest, afterEach } from '@jest/globals';

const mockCreate = jest.fn(() => true);
const mockRelease = jest.fn();

jest.mock('../src/utilities/gpuAllocationTracker', () => ({
  ...jest.requireActual('../src/utilities/gpuAllocationTracker'),
  noteTextureAllocation: jest.fn(),
  cancelTextureAllocation: jest.fn(),
  checkTextureOutOfMemory: jest.fn(() => false),
}));
jest.mock('../src/RenderingEngine/vtkClasses/gridFitsGpuSettings', () => ({
  __esModule: true,
  default: () => true,
}));
/** The upload alone, with no WebGL. */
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
        publicAPI.create3DFilterableFromDataArray = mockCreate;
        publicAPI.releaseGraphicsResources = mockRelease;
      },
    },
  };
});

import { uploadFullResolutionTexture } from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLImageResliceMapper';
import {
  OUT_OF_MEMORY_RETRY_MS,
  checkTextureOutOfMemory,
  noteTextureAllocation,
  resetOutOfMemoryRetry,
} from '../src/utilities/gpuAllocationTracker';

/** The parts of the mapper model that an upload reads. */
function newModel() {
  const context = { getExtension: () => null };

  return {
    context,
    _openGLRenderWindow: { getContext: () => context },
  };
}

/** Full-resolution 16-bit scalars of a 256^3 volume. */
const imageData = {
  getDimensions: () => [256, 256, 256],
  get: () => ({ id: { id: 'volume' } }),
};
function newScalars() {
  return {
    getNumberOfComponents: () => 1,
    getDataType: () => 'Int16Array',
  };
}

afterEach(() => {
  resetOutOfMemoryRetry();
  jest.restoreAllMocks();
});

describe('a full-resolution reslice texture that runs out of GPU memory', () => {
  it('reports one failure and allocates once over the renders that follow', () => {
    const model = newModel();
    const scalars = newScalars();

    checkTextureOutOfMemory.mockClear();
    checkTextureOutOfMemory.mockReturnValueOnce(true);
    noteTextureAllocation.mockClear();
    mockCreate.mockClear();
    mockRelease.mockClear();

    for (let render = 0; render < 5; render++) {
      expect(
        uploadFullResolutionTexture(model, imageData, scalars)
      ).toBeUndefined();
    }

    expect(checkTextureOutOfMemory).toHaveBeenCalledTimes(1);
    expect(noteTextureAllocation).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    /** The GL texture goes, not only the vtk.js object. */
    expect(mockRelease).toHaveBeenCalledWith(model._openGLRenderWindow);
  });

  it('reports one failure for all the viewports that share the scalars', () => {
    const scalars = newScalars();
    const models = [newModel(), newModel(), newModel()];

    checkTextureOutOfMemory.mockClear();
    checkTextureOutOfMemory.mockReturnValueOnce(true);
    mockCreate.mockClear();

    for (const model of models) {
      expect(
        uploadFullResolutionTexture(model, imageData, scalars)
      ).toBeUndefined();
    }

    expect(checkTextureOutOfMemory).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('uploads the same shape again after the retry time', () => {
    const model = newModel();
    const scalars = newScalars();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);

    checkTextureOutOfMemory.mockReturnValueOnce(true);

    expect(
      uploadFullResolutionTexture(model, imageData, scalars)
    ).toBeUndefined();

    clock.mockReturnValue(now + OUT_OF_MEMORY_RETRY_MS);
    mockCreate.mockClear();

    expect(uploadFullResolutionTexture(model, imageData, scalars)).toBeTruthy();
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});
