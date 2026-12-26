/* eslint-disable @typescript-eslint/no-explicit-any */
import { Enums } from '@cornerstonejs/core';
import metaDataProvider from '../imageLoader/wadors/metaData/metaDataProvider';
import metaDataManager from '../imageLoader/wadors/metaDataManager';

const { MetadataModules } = Enums;

const BASE =
  'wadors:https://server/studies/1.2.nm/series/1.3.nm/instances/1.4.nm/frames/';

/**
 * A reconstructed NM tomo instance: the frames are slices, and the only
 * position is the one of the Detector Information Sequence, which is the
 * position of the first frame (PS3.3 C.8.4.11, C.8.4.15).
 */
function buildNMMetadata({
  orientation = ['1', '0', '0', '0', '1', '0'],
  position = ['-250.5', '-180.25', '120'],
  spacing = '4.8',
  imageSubType = 'RECON TOMO',
}: {
  orientation?: string[];
  position?: string[];
  spacing?: string;
  imageSubType?: string;
} = {}) {
  return {
    '00080060': { vr: 'CS', Value: ['NM'] },
    '00080008': { vr: 'CS', Value: ['ORIGINAL', 'PRIMARY', imageSubType] },
    '00280008': { vr: 'IS', Value: ['3'] },
    '00280030': { vr: 'DS', Value: ['3.9', '3.9'] },
    '00180050': { vr: 'DS', Value: ['4.8'] },
    '00180088': { vr: 'DS', Value: [spacing] },
    '00540022': {
      vr: 'SQ',
      Value: [
        {
          '00200037': { vr: 'DS', Value: orientation },
          '00200032': { vr: 'DS', Value: position },
        },
      ],
    },
  };
}

function framePosition(frame: number): number[] {
  return metaDataProvider(MetadataModules.IMAGE_PLANE, `${BASE}${frame}`)
    .imagePositionPatient;
}

function expectCloseTo(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 6));
}

describe('wadors imagePlaneModule of the frames of an NM tomo instance', () => {
  beforeEach(() => {
    metaDataManager.purge();
  });

  it('moves each frame SpacingBetweenSlices along the normal from the detector position', () => {
    metaDataManager.add(`${BASE}1`, buildNMMetadata() as any);

    expectCloseTo(framePosition(1), [-250.5, -180.25, 120]);
    expectCloseTo(framePosition(2), [-250.5, -180.25, 124.8]);
    expectCloseTo(framePosition(3), [-250.5, -180.25, 129.6]);
  });

  it('follows an oblique detector orientation', () => {
    const c = Math.SQRT1_2;
    // Row (1, 0, 0) and column (0, c, -c): the normal is (0, c, c).
    metaDataManager.add(
      `${BASE}1`,
      buildNMMetadata({
        orientation: ['1', '0', '0', '0', `${c}`, `${-c}`],
        spacing: '2',
      }) as any
    );

    expectCloseTo(framePosition(1), [-250.5, -180.25, 120]);
    expectCloseTo(framePosition(3), [-250.5, -180.25 + 4 * c, 120 + 4 * c]);
  });

  it('starts again at the first slice in each time slot of a gated tomo', () => {
    const metadata = buildNMMetadata({ imageSubType: 'RECON GATED TOMO' });
    metadata['00280008'] = { vr: 'IS', Value: ['4'] };
    // Two slices in each of two time slots.
    metadata['00540070'] = { vr: 'US', Value: [1, 1, 2, 2] } as any;
    metadata['00540080'] = { vr: 'US', Value: [1, 2, 1, 2] } as any;
    metaDataManager.add(`${BASE}1`, metadata as any);

    expectCloseTo(framePosition(2), [-250.5, -180.25, 124.8]);
    expectCloseTo(framePosition(3), [-250.5, -180.25, 120]);
    expectCloseTo(framePosition(4), [-250.5, -180.25, 124.8]);
  });

  it('keeps the detector position for the first frame (guard)', () => {
    metaDataManager.add(`${BASE}1`, buildNMMetadata() as any);

    expectCloseTo(framePosition(1), [-250.5, -180.25, 120]);
  });

  it('keeps the top-level Image Position (Patient) when the instance has one (guard)', () => {
    const metadata = buildNMMetadata();
    metadata['00200032'] = { vr: 'DS', Value: ['1', '2', '3'] };
    metaDataManager.add(`${BASE}1`, metadata as any);

    expect(framePosition(2)).toEqual([1, 2, 3]);
  });

  it('keeps the detector position without a SpacingBetweenSlices (guard)', () => {
    const metadata = buildNMMetadata();
    delete metadata['00180088'];
    metaDataManager.add(`${BASE}1`, metadata as any);

    expectCloseTo(framePosition(2), [-250.5, -180.25, 120]);
  });

  it('does not take the detector position of a static NM image (guard)', () => {
    metaDataManager.add(
      `${BASE}1`,
      buildNMMetadata({ imageSubType: 'STATIC' }) as any
    );

    // No position: the plane module falls back to the origin.
    expect(framePosition(2)).toEqual([0, 0, 0]);
  });

  it('keeps the first frame position in the NM multi-frame geometry module (guard)', () => {
    metaDataManager.add(`${BASE}1`, buildNMMetadata() as any);

    const geometry = metaDataProvider(
      MetadataModules.NM_MULTIFRAME_GEOMETRY,
      `${BASE}2`
    );
    expectCloseTo(geometry.imagePositionPatient, [-250.5, -180.25, 120]);
  });
});
