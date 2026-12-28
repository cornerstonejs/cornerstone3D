import { computeSurfaceFromLabelmapSegmentation } from './surfaceComputationStrategies';
import { createAndCacheSurfacesFromRaw } from './createAndCacheSurfacesFromRaw';
import { updateSurfaceData } from './updateSurfaceData';

/** The geometry map of the Surface representation of the segmentation. */
const mockGeometryIds = new Map<number, string>();

jest.mock('./surfaceComputationStrategies', () => ({
  computeSurfaceFromLabelmapSegmentation: jest.fn(),
}));
jest.mock('./createAndCacheSurfacesFromRaw', () => ({
  createAndCacheSurfacesFromRaw: jest.fn(),
}));
jest.mock('@cornerstonejs/core', () => ({
  cache: {
    getGeometry: jest.fn(),
    removeGeometryLoadObject: jest.fn(),
  },
  displaySetRegistry: { remove: jest.fn() },
  utilities: {
    logger: {
      polySegLog: { getLogger: () => ({ warn: jest.fn() }) },
    },
  },
}));
jest.mock('@cornerstonejs/tools', () => ({
  utilities: {
    captureRevision: () => () => true,
    segmentation: { getUniqueSegmentIndices: () => [2] },
  },
  segmentation: {
    state: {
      getViewportsWithSegmentation: () => [{ id: 'planar', type: 'planar' }],
      getSegmentation: () => ({
        segmentationId: 'seg',
        representationData: { Surface: { geometryIds: mockGeometryIds } },
      }),
    },
    triggerSegmentationEvents: { triggerSegmentationModified: jest.fn() },
  },
  Enums: {
    SegmentationRepresentations: { Surface: 'Surface', Labelmap: 'Labelmap' },
  },
}));

describe('updateSurfaceData with a new segment', () => {
  beforeEach(() => {
    mockGeometryIds.clear();
    (computeSurfaceFromLabelmapSegmentation as jest.Mock).mockResolvedValue([
      { segmentIndex: 2, data: { points: [1, 1, 1], polys: [] } },
    ]);
  });

  it('puts no geometry id of the segment in the map when its surface fails to be cached', async () => {
    (createAndCacheSurfacesFromRaw as jest.Mock).mockRejectedValue(
      new Error('Surface must have non-empty polys array')
    );

    await expect(updateSurfaceData('seg')).rejects.toThrow(
      'Surface must have non-empty polys array'
    );
    expect(mockGeometryIds.has(2)).toBe(false);
  });

  it('puts the geometry id of the segment in the map once its surface is cached', async () => {
    let cached = false;

    (createAndCacheSurfacesFromRaw as jest.Mock).mockImplementation(
      async () => {
        expect(mockGeometryIds.has(2)).toBe(false);
        cached = true;
        return { geometryIds: new Map([[2, 'new-geometry']]) };
      }
    );

    await updateSurfaceData('seg');

    expect(cached).toBe(true);
    expect(mockGeometryIds.get(2)).toBe('new-geometry');
  });

  it('caches the surface of the new segment as a surface converted from the labelmap', async () => {
    (createAndCacheSurfacesFromRaw as jest.Mock).mockReset();
    (createAndCacheSurfacesFromRaw as jest.Mock).mockResolvedValue({
      geometryIds: new Map([[2, 'new-geometry']]),
    });

    await updateSurfaceData('seg');

    expect(createAndCacheSurfacesFromRaw).toHaveBeenCalledWith(
      'seg',
      [{ segmentIndex: 2, data: { points: [1, 1, 1], polys: [] } }],
      expect.anything(),
      'Labelmap'
    );
  });
});
