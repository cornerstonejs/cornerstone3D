import {
  cache,
  Enums,
  geometryLoader,
  getWebWorkerManager,
  volumeLoader,
} from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';
import { computeLabelmapData } from '../src';

// An id that was used before must convert the surfaces that it has now. Only
// the worker is replaced: what it gets is what the new labelmap holds.
const segmentationId = 'surfaces';

function open(segmentIndices) {
  const geometryIds = new Map();
  for (const segmentIndex of segmentIndices) {
    const id = 'mesh-' + segmentIndex;
    if (!cache.getGeometry(id))
      geometryLoader.createAndCacheGeometry(id, {
        type: Enums.GeometryType.SURFACE,
        geometryData: {
          id,
          segmentIndex,
          color: [0, 255, 0],
          frameOfReferenceUID: 'frame',
          points: [0, 0, 0, 1, 0, 0, 1, 1, 0],
          polys: [3, 0, 1, 2],
        },
      });
    geometryIds.set(segmentIndex, id);
  }
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: { type: 'Surface', data: { geometryIds } },
    },
  ]);
}

it('converts every surface of a segmentation whose id was used before', async () => {
  volumeLoader.createLocalVolume('ct', {
    dimensions: [2, 2, 1],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    scalarData: new Int16Array(4),
    metadata: { Modality: 'CT', FrameOfReferenceUID: 'frame' },
  });
  const converted = [];
  jest
    .spyOn(getWebWorkerManager(), 'executeTask')
    .mockImplementation(async (_worker, _method, { segmentsInfo }) => {
      converted.push([...segmentsInfo.keys()]);
      return new Uint8Array(4);
    });

  for (const segmentIndices of [[1], [1, 2], [2]]) {
    open(segmentIndices);
    await computeLabelmapData(segmentationId, {
      reference: { volumeId: 'ct' },
    });
    segmentation.removeSegmentation(segmentationId);
  }

  expect(converted).toEqual([[1], [1, 2], [2]]);
  jest.restoreAllMocks();
  cache.purgeCache();
});
