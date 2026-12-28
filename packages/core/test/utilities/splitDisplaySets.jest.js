import {
  Enums,
  metaData,
  registerDefaultProviders,
} from '@cornerstonejs/metadata';
import {
  getNaturalizedInstanceForDisplaySetSplit,
  splitDisplaySetsFromImageIds,
} from '../../../../utils/demo/helpers/splitDisplaySetsFromImageIds';

jest.mock('../../../../utils/demo/helpers/createImageIdsAndCacheMetaData', () =>
  jest.fn()
);

it('keeps the root video tags and frame overrides when splitting a multiframe instance', () => {
  const base = 'wadors:https://example.test/instances/1/frames/';
  const root = {
    SOPInstanceUID: '1',
    SeriesInstanceUID: '2',
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.7',
    NumberOfFrames: 2,
    Rows: 128,
    Columns: 192,
    AvailableTransferSyntaxUID: ['1.2.840.10008.1.2.4.102'],
    ImagePositionPatient: [0, 0, 0],
    PerFrameFunctionalGroupsSequence: [
      {},
      {
        PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 10] }],
      },
    ],
  };

  registerDefaultProviders();
  metaData.addTypedProvider(Enums.MetadataModules.NATURALIZED, () => root, {
    priority: 100000,
  });
  const ids = [base + '1', base + '2'];
  const frame = getNaturalizedInstanceForDisplaySetSplit(ids[1]);
  expect(frame).toMatchObject({
    SOPInstanceUID: '1',
    ImagePositionPatient: [0, 0, 10],
    imageId: ids[0],
  });
  expect(root.ImagePositionPatient).toEqual([0, 0, 0]);
  const sets = splitDisplaySetsFromImageIds(ids);
  expect(sets).toHaveLength(1);
  expect(sets[0].handler).toBe('video');
  expect(sets[0].instances).toHaveLength(1);
});
