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

const mockSegmentations = new Map<string, unknown>();

jest.mock('@cornerstonejs/tools', () => ({
  utilities: {
    captureRevision: ({ segmentationId: id }: { segmentationId: string }) => {
      const start = mockSegmentations.get(id);
      return () => !!start && start === mockSegmentations.get(id);
    },
    segmentation: {
      getUniqueSegmentIndices: (segmentationId: string) => {
        if (!mockSegmentations.has(segmentationId)) {
          throw new Error(
            `No segmentation found for segmentationId ${segmentationId}`
          );
        }
        return [1];
      },
    },
  },
  segmentation: {
    state: {
      getViewportsWithSegmentation: () => {
        throw Error('A stale job reached the new viewport');
      },
      getSegmentation: (segmentationId: string) =>
        mockSegmentations.get(segmentationId),
    },
    triggerSegmentationEvents: { triggerSegmentationModified: jest.fn() },
  },
  Enums: { SegmentationRepresentations: { Surface: 'Surface' } },
}));

describe('updateSurfaceData after the segmentation is removed', () => {
  it('never gives a newly loaded segmentation with the same ID an old surface', async () => {
    const replacement = {
      representationData: { Surface: { geometryIds: new Map() } },
    };
    mockSegmentations.set('seg', {
      representationData: { Surface: { geometryIds: new Map() } },
    });
    (computeSurfaceFromLabelmapSegmentation as jest.Mock).mockImplementation(
      async () => {
        mockSegmentations.set('seg', replacement);
        return [
          { segmentIndex: 1, data: { points: [1, 1, 1], polys: [1, 0] } },
        ];
      }
    );
    await updateSurfaceData('seg');
    expect(replacement.representationData.Surface.geometryIds.size).toBe(0);
  });

  it('stops without an error when the segmentation went while its surfaces were computed', async () => {
    mockSegmentations.set('seg', {
      representationData: { Surface: { geometryIds: new Map() } },
    });
    (computeSurfaceFromLabelmapSegmentation as jest.Mock).mockImplementation(
      async () => {
        mockSegmentations.delete('seg');
        return [
          { segmentIndex: 1, data: { points: [1, 1, 1], polys: [1, 0] } },
        ];
      }
    );

    await expect(updateSurfaceData('seg')).resolves.toBeUndefined();
  });
});
