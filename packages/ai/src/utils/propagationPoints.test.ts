import { cache, utilities } from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';
import { propagationPoints } from './propagationPoints';

jest.mock('@cornerstonejs/tools', () => ({
  segmentation: {
    segmentIndex: { getActiveSegmentIndex: jest.fn() },
    helpers: { getLabelValueForSegment: jest.fn() },
    state: { getLabelmapImageIdsForImageId: jest.fn() },
  },
}));
jest.mock('@cornerstonejs/core', () => ({
  cache: { getImage: jest.fn() },
  utilities: { imageToWorldCoords: jest.fn() },
}));
afterEach(() => jest.restoreAllMocks());

it('uses the acquisition references on either side of the current slice and skips other phases', () => {
  const phases = [10, 20, 10, 10];
  const ids = ['last', 'other-phase', 'middle', 'first'];
  const viewport = {
    getNumberOfSlices: () => ids.length,
    getCurrentImageIdIndex: () => 2,
    getViewReference: ({ sliceIndex = 2 } = {}) => ({
      dimensionGroupNumber: phases[sliceIndex],
      referencedImageId: ids[sliceIndex],
    }),
  };
  jest
    .spyOn(segmentation.segmentIndex, 'getActiveSegmentIndex')
    .mockReturnValue(7);
  jest
    .spyOn(segmentation.helpers, 'getLabelValueForSegment')
    .mockReturnValue(3);
  const search = jest
    .spyOn(segmentation.state, 'getLabelmapImageIdsForImageId')
    .mockImplementation((imageId) => ['mask:' + imageId]);
  jest.spyOn(cache, 'getImage').mockReturnValue({
    voxelManager: {
      forEach: (visit) => {
        visit({ value: 7, pointIJK: [6, 4, 0] });
        visit({ value: 3, pointIJK: [8, 5, 0] });
      },
    },
  } as never);
  jest
    .spyOn(utilities, 'imageToWorldCoords')
    .mockImplementation(
      (id, point) =>
        [...point, id === 'mask:last' ? 0 : 3] as [number, number, number]
    );
  expect(
    propagationPoints(
      viewport as never,
      { segmentationId: 'mask' } as never,
      8,
      10
    )
  ).toEqual([
    [8.5, 5.5, 0],
    [8.5, 5.5, 3],
  ]);
  expect(search.mock.calls.map(([id]) => id)).toEqual(['last', 'first']);
});
