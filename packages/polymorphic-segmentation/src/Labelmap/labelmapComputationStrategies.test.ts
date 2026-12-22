import {
  cache,
  displaySetRegistry,
  imageLoader,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';
import { convertContourToLabelmap } from './convertContourToLabelmap';
import { convertSurfaceToLabelmap } from './convertSurfaceToLabelmap';
import { computeLabelmapData } from './labelmapComputationStrategies';

jest.mock('@cornerstonejs/core', () => {
  const core = jest.requireActual('@cornerstonejs/core');
  return { ...core, utilities: { ...core.utilities } };
});
jest.mock('@cornerstonejs/tools', () => ({
  utilities: {
    captureRevision: () => () => true,
    segmentation: { getUniqueSegmentIndices: jest.fn(() => [1]) },
  },
  segmentation: { state: { getSegmentation: jest.fn() } },
}));
jest.mock('./convertContourToLabelmap', () => ({
  convertContourToLabelmap: jest.fn(),
}));
jest.mock('./convertSurfaceToLabelmap', () => ({
  convertSurfaceToLabelmap: jest.fn(),
}));

const grid = {
  dimensions: [2, 2, 2],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  origin: [11, 22, 33],
  spacing: [0.5, 1.25, 4],
};
const volume = { ...grid, volumeId: 'ct', isDynamicVolume: () => false };
const pixels = new Uint8Array([1, 0, 0, 0, 0, 1, 0, 0]);
const contour = { annotationUIDsMap: new Map() };
const surface = { geometryIds: new Map([[1, 'surface1']]) };
const getRecord = segmentation.state.getSegmentation as jest.Mock;
const write = jest.fn();
/** The contours went to this grid, with what tells their phase. */
const expectFilled = (target = grid, options = {}) =>
  expect(convertContourToLabelmap).toHaveBeenCalledWith(
    contour,
    [1],
    target,
    expect.objectContaining(options)
  );

beforeEach(() => {
  jest.clearAllMocks();
  getRecord.mockReturnValue({
    segmentationId: 'seg',
    representationData: { Contour: contour },
  });
  jest.spyOn(cache, 'getVolume').mockReturnValue(volume as never);
  jest
    .spyOn(volumeLoader, 'createAndCacheDerivedLabelmapVolume')
    .mockReturnValue({
      volumeId: 'derived',
      voxelManager: { setCompleteScalarDataArray: write },
      modified: jest.fn(),
    } as never);
  jest
    .spyOn(imageLoader, 'createAndCacheDerivedLabelmapImages')
    .mockImplementation(
      (ids) =>
        ids.map((id) => ({
          imageId: 'mask:' + id,
          voxelManager: { setFromScalarData: write },
        })) as never
    );
  (convertContourToLabelmap as jest.Mock).mockResolvedValue(pixels);
  (convertSurfaceToLabelmap as jest.Mock).mockResolvedValue(pixels);
});
afterEach(() => jest.restoreAllMocks());

it.each(['planar', 'volume3d'])(
  'uses the reference grid of a %s viewport without consulting render mode',
  async (type) => {
    const viewport = {
      type,
      getCurrentMode: () => {
        throw new Error('No render mode');
      },
      getViewReference: () => ({ volumeId: 'ct' }),
    };
    await expect(
      computeLabelmapData('seg', { viewport: viewport as never })
    ).resolves.toEqual({ volumeId: 'derived' });
    expectFilled();
    expect(write).toHaveBeenCalledWith(pixels);
  }
);

it('uses CT source geometry for a surface in a PET/CT fusion pane, independent of the active image', async () => {
  getRecord.mockReturnValue({
    segmentationId: 'seg',
    source: { displaySetId: 'CT' },
    representationData: { Surface: surface },
  });
  jest.spyOn(displaySetRegistry, 'get').mockReturnValue({ volumeId: 'ct' });
  const viewport = {
    getViewReference: () => ({ volumeId: 'pt', displaySetId: 'PT' }),
  };
  await expect(
    computeLabelmapData('seg', { viewport: viewport as never })
  ).resolves.toEqual({ volumeId: 'derived' });
  expect(volumeLoader.createAndCacheDerivedLabelmapVolume).toHaveBeenCalledWith(
    'ct',
    { viewport }
  );
  expect(convertSurfaceToLabelmap).toHaveBeenCalledWith(surface, [1], grid);
  expect(
    imageLoader.createAndCacheDerivedLabelmapImages
  ).not.toHaveBeenCalled();
});

it('fills a regular acquisition on one grid, for a cross-plane contour, and makes no volume for it', async () => {
  jest.spyOn(utilities, 'isRegularVolumeGrid').mockReturnValue(true);
  jest.spyOn(utilities, 'getDefaultVolumeId').mockReturnValue('of images');
  jest.spyOn(cache, 'getVolume').mockReturnValue(undefined);
  jest.spyOn(utilities, 'generateVolumePropsFromImageIds').mockReturnValue({
    ...grid,
    imageIds: ['ct:1', 'ct:0'],
  } as never);
  const viewport = { getImageIds: () => ['ct:0', 'ct:1'] };
  await expect(
    computeLabelmapData('seg', { viewport: viewport as never })
  ).resolves.toEqual({
    imageIds: ['mask:ct:1', 'mask:ct:0'],
    referencedImageIds: ['ct:1', 'ct:0'],
  });
  expectFilled(grid, { imageIds: ['ct:1', 'ct:0'] });
  expect(write.mock.calls).toEqual([
    [pixels.subarray(0, 4)],
    [pixels.subarray(4)],
  ]);
  // A pane that made the volume of these images shares it.
  jest.spyOn(cache, 'getVolume').mockReturnValue(volume as never);
  await expect(
    computeLabelmapData('seg', { viewport: viewport as never })
  ).resolves.toEqual({ volumeId: 'derived' });
});

it.each(['Contour', 'Surface'])(
  'projects %s onto each irregular frame in reference image order',
  async (kind) => {
    const isContour = kind === 'Contour';
    const convert = isContour
      ? convertContourToLabelmap
      : convertSurfaceToLabelmap;
    getRecord.mockReturnValue({
      segmentationId: 'seg',
      representationData: { [kind]: isContour ? contour : surface },
    });
    jest.spyOn(utilities, 'isRegularVolumeGrid').mockReturnValue(false);
    const images = { a: { imageId: 'a' }, b: { imageId: 'b' } };
    jest.spyOn(cache, 'getImage').mockImplementation((id) => images[id]);
    jest.spyOn(utilities, 'getImageDataMetadata').mockImplementation(
      (image) =>
        ({
          ...grid,
          dimensions: [2, 2, 1],
          origin: [11, 22, image.imageId === 'a' ? 3 : 8],
        }) as never
    );
    const first = new Uint8Array([1, 0, 0, 0]);
    const second = new Uint8Array([0, 1, 1, 0]);
    (convert as jest.Mock).mockResolvedValue(
      new Map([
        ['b', { scalarData: second }],
        ['a', { scalarData: first }],
      ])
    );
    const viewport = { getImageIds: () => ['a', 'b'] };
    await expect(
      computeLabelmapData('seg', { viewport: viewport as never })
    ).resolves.toEqual({
      imageIds: ['mask:a', 'mask:b'],
      referencedImageIds: ['a', 'b'],
    });
    const { segmentationsInfo } = (convert as jest.Mock).mock.calls[0][2];
    expect(segmentationsInfo.get('a').spacing).toEqual([0.5, 1.25, 1]);
    expect(segmentationsInfo.get('b').origin).toEqual([11, 22, 8]);
    expect(write.mock.calls).toEqual([[first], [second]]);
    expect(
      volumeLoader.createAndCacheDerivedLabelmapVolume
    ).not.toHaveBeenCalled();
  }
);

it('can use an explicit grid without any viewport and discards stale results before allocating data', async () => {
  const reference = { volumeId: 'ct' };
  const isCurrent = jest
    .fn()
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(false);
  await expect(
    computeLabelmapData('seg', { reference, isCurrent })
  ).resolves.toBeUndefined();
  expectFilled();
  expect(
    volumeLoader.createAndCacheDerivedLabelmapVolume
  ).not.toHaveBeenCalled();
  await expect(computeLabelmapData('seg', { reference })).resolves.toEqual({
    volumeId: 'derived',
  });
  await expect(computeLabelmapData('seg')).rejects.toThrow('source grid');
});

it('does not allocate a derived volume for an unsuccessful conversion', async () => {
  (convertContourToLabelmap as jest.Mock).mockRejectedValueOnce(
    new Error('worker failed')
  );
  await expect(
    computeLabelmapData('seg', { reference: { volumeId: 'ct' } })
  ).rejects.toThrow('worker failed');
  expect(
    volumeLoader.createAndCacheDerivedLabelmapVolume
  ).not.toHaveBeenCalled();
});

it('uses a registered source by id even when the descriptor omits the id and falls back to its own volume only', async () => {
  getRecord.mockReturnValue({
    segmentationId: 'seg',
    source: { displaySetId: 'CT' },
    representationData: { Surface: surface },
  });
  jest
    .spyOn(displaySetRegistry, 'get')
    .mockReturnValue({ imageIds: ['src:1', 'src:2'] });
  const viewport = {
    getViewReference: () => ({ displaySetId: 'CT', volumeId: 'ct' }),
  };
  await expect(
    computeLabelmapData('seg', { viewport: viewport as never })
  ).resolves.toEqual({ volumeId: 'derived' });
  expect(volumeLoader.createAndCacheDerivedLabelmapVolume).toHaveBeenCalledWith(
    'ct',
    { viewport }
  );
});

it('never uses a different series when a named source is missing', async () => {
  getRecord.mockReturnValue({
    segmentationId: 'seg',
    source: { displaySetId: 'CT' },
    representationData: { Surface: surface },
  });
  const viewport = {
    getViewReference: () => ({ displaySetId: 'PT', volumeId: 'pt' }),
  };
  await expect(
    computeLabelmapData('seg', { viewport: viewport as never })
  ).rejects.toThrow('source grid');
  expect(convertSurfaceToLabelmap).not.toHaveBeenCalled();
});

it('does not publish into a replaced reference frame or follow an array mutated during a job', async () => {
  const imageIds = ['ct:1'];
  const reference = { imageIds };
  const image = { imageId: imageIds[0] };
  jest.spyOn(cache, 'getImage').mockReturnValue(image as never);
  jest
    .spyOn(utilities, 'getImageDataMetadata')
    .mockReturnValue({ ...grid, dimensions: [2, 2, 1] } as never);
  (convertContourToLabelmap as jest.Mock).mockImplementationOnce(async () => {
    imageIds[0] = 'pt:1';
    return new Map([['ct:1', { scalarData: pixels.subarray(0, 4) }]]);
  });
  await expect(computeLabelmapData('seg', { reference })).resolves.toEqual({
    imageIds: ['mask:ct:1'],
    referencedImageIds: ['ct:1'],
  });
  imageIds[0] = 'ct:1';
  (convertContourToLabelmap as jest.Mock).mockImplementationOnce(async () => {
    jest.spyOn(cache, 'getImage').mockReturnValue({ ...image } as never);
    return new Map([['ct:1', { scalarData: pixels.subarray(0, 4) }]]);
  });
  await expect(
    computeLabelmapData('seg', { reference })
  ).resolves.toBeUndefined();
  expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenCalledTimes(
    1
  );
});

it('uses matching output storage for wide labels and rejects a label that would wrap', async () => {
  const reference = { volumeId: 'ct' };
  const wide = new Uint16Array(8);
  wide[2] = 256;
  (convertContourToLabelmap as jest.Mock).mockResolvedValueOnce(wide);
  await computeLabelmapData('seg', { reference, segmentIndices: [256] });
  expect(volumeLoader.createAndCacheDerivedLabelmapVolume).toHaveBeenCalledWith(
    'ct',
    expect.objectContaining({ targetBuffer: { type: 'Uint16Array' } })
  );
  expect(write).toHaveBeenCalledWith(wide);
  await expect(
    computeLabelmapData('seg', { reference, segmentIndices: [65536] })
  ).rejects.toThrow('labelmap');
  expect(convertContourToLabelmap).toHaveBeenCalledTimes(1);
});

it('discards a conversion when the originating viewport changes phase', async () => {
  const dynamic = {
    ...volume,
    isDynamicVolume: () => true,
    dimensionGroupNumber: 1,
    numDimensionGroups: 2,
  };
  jest.spyOn(cache, 'getVolume').mockReturnValue(dynamic as never);
  let dimensionGroupNumber = 1;
  const viewport = { getViewState: () => ({ dimensionGroupNumber }) };
  (convertContourToLabelmap as jest.Mock).mockImplementationOnce(async () => {
    dimensionGroupNumber = 2;
    return pixels;
  });
  await expect(
    computeLabelmapData('seg', {
      viewport: viewport as never,
      reference: { volumeId: 'ct' },
    })
  ).resolves.toBeUndefined();
  expect(
    volumeLoader.createAndCacheDerivedLabelmapVolume
  ).not.toHaveBeenCalled();
});
