/* eslint-disable @typescript-eslint/no-explicit-any */
import { Enums, metaData, utilities as csUtils } from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import registerWadors from '../imageLoader/wadors/register';
import metaDataManager from '../imageLoader/wadors/metaDataManager';

const { MetadataModules } = Enums;

const IMAGE_ID =
  'wadors:https://server/studies/1.2.3.study/series/1.2.3.series/instances/1.2.3.instance/frames/1';
const THICK_IMAGE_ID =
  'wadors:https://server/studies/1.2.3.study/series/1.2.3.series/instances/1.2.3.thick/frames/1';

// A single MR instance with Spacing Between Slices (0018,0088) and without
// Slice Thickness (0018,0050), stored the way createImageIdsAndCacheMetaData
// stores DICOMweb instances by default: in the wadors metaDataManager and
// in the @cornerstonejs/metadata NATURALIZED cache.
function buildInstance() {
  return {
    '00080016': { vr: 'UI', Value: ['1.2.840.10008.5.1.4.1.1.4'] },
    '00080018': { vr: 'UI', Value: ['1.2.3.instance'] },
    '00080060': { vr: 'CS', Value: ['MR'] },
    '0020000D': { vr: 'UI', Value: ['1.2.3.study'] },
    '0020000E': { vr: 'UI', Value: ['1.2.3.series'] },
    '00200052': { vr: 'UI', Value: ['1.2.3.for'] },
    '00280010': { vr: 'US', Value: [4] },
    '00280011': { vr: 'US', Value: [4] },
    '00200037': {
      vr: 'DS',
      Value: ['0.866025', '0.5', '0', '-0.5', '0.866025', '0'],
    },
    '00200032': { vr: 'DS', Value: ['-120.5', '33.25', '-17.75'] },
    '00280030': { vr: 'DS', Value: ['0.8', '0.6'] },
    '00180088': { vr: 'DS', Value: ['3.3'] },
  };
}

describe('wadors imagePlaneModule spacingBetweenSlices (default registration)', () => {
  beforeAll(() => {
    registerWadors();
    metaDataManager.add(IMAGE_ID, buildInstance() as any);
    metadataUtilities.addDicomWebInstance(IMAGE_ID, buildInstance());

    const thick = {
      ...buildInstance(),
      '00080018': { vr: 'UI', Value: ['1.2.3.thick'] },
      '00180050': { vr: 'DS', Value: ['5'] },
    };
    metaDataManager.add(THICK_IMAGE_ID, thick as any);
    metadataUtilities.addDicomWebInstance(THICK_IMAGE_ID, { ...thick });
  });

  afterAll(() => {
    metaDataManager.purge();
  });

  it('returns spacingBetweenSlices through metaData.get', () => {
    const imagePlane = metaData.get(MetadataModules.IMAGE_PLANE, IMAGE_ID);

    expect(imagePlane.sliceThickness).toBeUndefined();
    expect(imagePlane.spacingBetweenSlices).toBe(3.3);
  });

  it('uses spacingBetweenSlices as the spacing of a single image', () => {
    expect(csUtils.calculateSpacingBetweenImageIds([IMAGE_ID])).toBe(3.3);
  });

  it('still prefers sliceThickness for a single image when both are present', () => {
    const imagePlane = metaData.get(
      MetadataModules.IMAGE_PLANE,
      THICK_IMAGE_ID
    );

    expect(imagePlane.sliceThickness).toBe(5);
    expect(csUtils.calculateSpacingBetweenImageIds([THICK_IMAGE_ID])).toBe(5);
  });
});
