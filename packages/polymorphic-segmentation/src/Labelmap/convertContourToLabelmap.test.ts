import { cache, metaData, Enums } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';
import { convertContourToStackLabelmap } from './convertContourToLabelmap';

const mockWorker = { api: null };
const mockCreateLabelmapImages = jest.fn();

// Run the worker code in the test itself.
jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (api) => {
    mockWorker.api = api;
  },
}));

jest.mock('@cornerstonejs/core', () => {
  const core = jest.requireActual('@cornerstonejs/core');
  return {
    ...core,
    imageLoader: {
      ...core.imageLoader,
      createAndCacheDerivedLabelmapImages: (...args) =>
        mockCreateLabelmapImages(...args),
    },
    getWebWorkerManager: () => ({
      executeTask: (_worker, method, args, { callbacks }) =>
        mockWorker.api[method](args, ...callbacks),
    }),
  };
});

describe('convertContourToStackLabelmap', () => {
  const columns = 8;
  const rows = 6;
  const imagePlaneModule = {
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    columnPixelSpacing: 1,
    rowPixelSpacing: 2,
    imagePositionPatient: [0, 0, 0],
  };
  const provider = (type) =>
    type === Enums.MetadataModules.IMAGE_PLANE ? imagePlaneModule : undefined;

  beforeAll(() => import('../workers/polySegConverters'));

  beforeEach(() => metaData.addProvider(provider));

  afterEach(() => {
    metaData.removeProvider(provider);
    annotation.state.removeAllAnnotations();
    jest.restoreAllMocks();
  });

  it('fills the pixels inside the contour when row and column spacing differ', async () => {
    let labelmap = new Uint8Array(columns * rows);
    const segImage = {
      imageId: 'segImage',
      width: columns,
      height: rows,
      voxelManager: {
        getScalarData: () => labelmap,
        setFromScalarData: (data) => {
          labelmap = data;
        },
      },
    };
    mockCreateLabelmapImages.mockReturnValue([segImage]);
    jest.spyOn(cache, 'getImageLoadObject').mockReturnValue({} as never);
    jest.spyOn(cache, 'getImage').mockReturnValue(segImage as never);
    jest.spyOn(mockWorker.api, 'initializePolySeg').mockResolvedValue(null);

    // Columns 2 to 5 (x is 1 mm per column) and rows 1 to 3 (y is 2 mm per row).
    annotation.state.addAnnotation(
      {
        annotationUID: 'contour',
        metadata: {
          toolName: 'PlanarFreehandContourSegmentation',
          FrameOfReferenceUID: 'frameOfReference',
          referencedImageId: 'image',
        },
        data: {
          contour: {
            polyline: [
              [1.5, 1, 0],
              [5.5, 1, 0],
              [5.5, 7, 0],
              [1.5, 7, 0],
            ],
            closed: true,
          },
        },
      } as never,
      'frameOfReference'
    );

    await convertContourToStackLabelmap(
      { annotationUIDsMap: new Map([[1, new Set(['contour'])]]) },
      { viewport: { getImageIds: () => ['image'] } as never }
    );

    const rowsOfLabelmap = Array.from({ length: rows }, (_, row) =>
      Array.from(labelmap.slice(row * columns, (row + 1) * columns)).join('')
    );
    expect(rowsOfLabelmap).toEqual([
      '00000000',
      '00111100',
      '00111100',
      '00111100',
      '00000000',
      '00000000',
    ]);
  });
});
