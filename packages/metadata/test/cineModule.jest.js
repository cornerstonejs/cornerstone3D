/**
 * cineModule with the default providers: the same values for a WADO-RS and a
 * WADO-URI image.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { DicomDict } from '@dcmjs-org/legacy';
import { getMetaData, removeAllProviders } from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import { clearCacheData } from '../src/utilities/metadataProvider/cacheData';
import {
  addDicomPart10Instance,
  addDicomWebInstance,
} from '../src/utilities/metadataProvider/addDicomPart10Instance';
import { MetadataModules } from '../src/enums';

const US_MULTIFRAME = '1.2.840.10008.5.1.4.1.1.3.1';

const json = (attributes) => ({
  '00080016': { vr: 'UI', Value: [US_MULTIFRAME] },
  '00080018': { vr: 'UI', Value: ['1.2.3'] },
  '00080060': { vr: 'CS', Value: ['US'] },
  '00280008': { vr: 'IS', Value: [12] },
  ...attributes,
});

const register = {
  'a WADO-RS instance': async (attributes) => {
    const imageId = 'wadors:https://example.com/studies/1/series/2/instances/3';
    addDicomWebInstance(imageId, json(attributes));
    return `${imageId}/frames/1`;
  },
  'a WADO-URI file': async (attributes) => {
    const imageId = 'wadouri:https://example.com/cine.dcm';
    const file = new DicomDict({
      '00020002': { vr: 'UI', Value: [US_MULTIFRAME] },
      '00020003': { vr: 'UI', Value: ['1.2.3'] },
      '00020010': { vr: 'UI', Value: ['1.2.840.10008.1.2.1'] },
    });
    file.dict = json(attributes);
    await addDicomPart10Instance(imageId, file.write());
    return `${imageId}?frame=1`;
  },
};

const CINE_RATE = { '00180040': { vr: 'IS', Value: [25] } };
const FRAME_TIME = { '00181063': { vr: 'DS', Value: [40] } };
const DISPLAY_RATE = { '00082144': { vr: 'IS', Value: [30] } };

describe.each(Object.keys(register))('cineModule of %s', (source) => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
  });

  it.each([
    ['the cine rate', CINE_RATE, { cineRate: 25 }],
    ['the frame time', FRAME_TIME, { frameTime: 40 }],
    ['the recommended rate', DISPLAY_RATE, { recommendedDisplayFrameRate: 30 }],
    [
      'every value that the file has',
      { ...CINE_RATE, ...FRAME_TIME, ...DISPLAY_RATE },
      { cineRate: 25, frameTime: 40, recommendedDisplayFrameRate: 30 },
    ],
  ])('has the number of frames and %s', async (_name, attributes, expected) => {
    const imageId = await register[source](attributes);

    expect(getMetaData(MetadataModules.CINE, imageId)).toEqual({
      numberOfFrames: 12,
      ...expected,
    });
    expect(
      getMetaData(MetadataModules.GENERAL_IMAGE, imageId).numberOfFrames
    ).toBe(12);
  });
});
