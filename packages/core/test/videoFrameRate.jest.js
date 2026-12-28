import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  metaData,
  registerDefaultProviders,
  utilities,
} from '@cornerstonejs/metadata';
import { loadVideoStreamMetadata } from '../src/utilities/VideoUtilities';

const BASE = 'wadors:https://example.com/studies/1/series/2/instances/3';
const H264 = '1.2.840.10008.1.2.4.102';

/** The rate and the frames of a video with these attributes. */
function videoOf(attributes) {
  utilities.addDicomWebInstance(BASE, {
    '00080018': { vr: 'UI', Value: ['1.2.3'] },
    '00080060': { vr: 'CS', Value: ['XC'] },
    '00083002': { vr: 'UI', Value: [H264] },
    '00280004': { vr: 'CS', Value: ['YBR_PARTIAL_420'] },
    '00280008': { vr: 'IS', Value: [250] },
    '00280010': { vr: 'US', Value: [480] },
    '00280011': { vr: 'US', Value: [640] },
    ...attributes,
  });

  return loadVideoStreamMetadata(`${BASE}/frames/1`);
}

const cineRate = (value) => ({ '00180040': { vr: 'IS', Value: [value] } });
const frameTime = (value) => ({ '00181063': { vr: 'DS', Value: [value] } });
const displayRate = (value) => ({ '00082144': { vr: 'IS', Value: [value] } });

describe('the frame rate of a video with the default providers', () => {
  beforeEach(() => {
    metaData.removeAllProviders();
    utilities.clearCacheData();
    registerDefaultProviders();
  });
  afterEach(() => {
    metaData.removeAllProviders();
    utilities.clearCacheData();
  });

  it.each([
    ['its cine rate', cineRate(25), 25],
    ['its frame time', frameTime(40), 25],
    ['its recommended rate', displayRate(20), 20],
    // The cine rate is that of the stream, which gives a frame its time.
    [
      'its cine rate before the others',
      { ...cineRate(25), ...frameTime(33.33), ...displayRate(30) },
      25,
    ],
    [
      'its frame time when the cine rate is 0',
      { ...cineRate(0), ...frameTime(40) },
      25,
    ],
    [
      'its frame time when the cine rate is empty',
      { '00180040': { vr: 'IS' }, ...frameTime(40) },
      25,
    ],
  ])('is %s', (_name, attributes, expected) => {
    const video = videoOf(attributes);

    expect(Number(video.cineRate)).toBeCloseTo(expected);
    expect(video.numberOfFrames).toBe(250);
  });
});
