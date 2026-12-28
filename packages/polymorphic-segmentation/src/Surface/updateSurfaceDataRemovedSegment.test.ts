import { cache, displaySetRegistry } from '@cornerstonejs/core';
import { computeSurfaceFromLabelmapSegmentation } from './surfaceComputationStrategies';
import { updateSurfaceData } from './updateSurfaceData';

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
const mockPanes: unknown[] = [];

jest.mock('@cornerstonejs/tools', () => ({
  utilities: {
    captureRevision: () => () => true,
    segmentation: { getUniqueSegmentIndices: () => [1] },
  },
  segmentation: {
    state: {
      getViewportsWithSegmentation: () => mockPanes,
      getSegmentation: () => ({
        representationData: {
          Surface: {
            geometryIds: new Map([
              [1, 'segmentation_seg_surface_1'],
              [2, 'segmentation_seg_surface_2'],
            ]),
          },
        },
      }),
    },
    triggerSegmentationEvents: { triggerSegmentationModified: jest.fn() },
  },
  Enums: { SegmentationRepresentations: { Surface: 'Surface' } },
}));

/** The actor entries of the surfaces of segment 1 and of segment 2. */
function createSurfaceActorEntries(viewportId: string) {
  return [1, 2].map((segmentIndex) => ({
    uid: `${viewportId}-actor-${segmentIndex}`,
    referencedId: `segmentation_seg_surface_${segmentIndex}`,
    representationUID: `seg-Surface-${segmentIndex}`,
  }));
}

describe('updateSurfaceData with a deleted segment', () => {
  it('takes the surface of the deleted segment off two next 3D viewports, and its geometry out of the cache once', async () => {
    const other = {
      type: 'volume3d',
      getActors: () => createSurfaceActorEntries('other3D'),
      removeDisplaySet: jest.fn(),
      render: jest.fn(),
    };
    const next = {
      type: 'volume3d',
      getActors: () => createSurfaceActorEntries('next3D'),
      removeDisplaySet: jest.fn(),
      render: jest.fn(),
    };
    const surface = { points: [0, 0, 0], polys: [1, 0] };
    const cached = new Map(
      [1, 2].map((segmentIndex) => [
        `segmentation_seg_surface_${segmentIndex}`,
        { data: segmentIndex === 1 ? surface : { points: [], polys: [] } },
      ])
    );

    (computeSurfaceFromLabelmapSegmentation as jest.Mock).mockResolvedValue([
      { segmentIndex: 1, data: { points: [1, 1, 1], polys: [1, 0] } },
    ]);
    // Both engines deliberately use the same viewport ID.
    mockPanes.splice(
      0,
      mockPanes.length,
      { ...other, id: '3d', renderingEngineId: 'one' },
      { ...next, id: '3d', renderingEngineId: 'two' }
    );
    (cache.getGeometry as jest.Mock).mockImplementation((geometryId: string) =>
      cached.get(geometryId)
    );
    (cache.removeGeometryLoadObject as jest.Mock).mockImplementation(
      (geometryId: string) => {
        if (!cached.delete(geometryId)) {
          throw new Error('geometryId was not present in geometryCache');
        }
      }
    );

    await updateSurfaceData('seg');

    expect(other.removeDisplaySet).toHaveBeenCalledTimes(1);
    expect(other.removeDisplaySet).toHaveBeenCalledWith(
      'segmentation_seg_surface_2'
    );
    expect(next.removeDisplaySet).toHaveBeenCalledTimes(1);
    expect(next.removeDisplaySet).toHaveBeenCalledWith(
      'segmentation_seg_surface_2'
    );
    expect(displaySetRegistry.remove).toHaveBeenCalledWith(
      'segmentation_seg_surface_2'
    );
    expect(next.render).toHaveBeenCalled();
    expect(cache.removeGeometryLoadObject).toHaveBeenCalledTimes(1);
    expect(cache.removeGeometryLoadObject).toHaveBeenCalledWith(
      'segmentation_seg_surface_2'
    );
    expect(surface.points).toEqual([1, 1, 1]);
  });
});
