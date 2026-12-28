/**
 * What the SUV factor of a PET needs depends on its Units (0054,1001). Values
 * in g/mL are SUV, and a Philips factor (7053,1000) takes counts to SUV: neither
 * needs the injected dose. Bq/mL does, and so do counts with the Philips factor
 * to Bq/mL (7053,1009).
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

const PHILIPS = 'Philips PET Private Group';
const PT_STORAGE = '1.2.840.10008.5.1.4.1.1.128';
const EXPLICIT = '1.2.840.10008.1.2.1';
const IMPLICIT = '1.2.840.10008.1.2';

const cs = (...Value) => ({ vr: 'CS', Value });
const ds = (value) => ({ vr: 'DS', Value: [value] });

/** 70 kg, and 400 MBq two hours before the scan. */
const DOSE = {
  '00080021': { vr: 'DA', Value: ['20200101'] },
  '00080022': { vr: 'DA', Value: ['20200101'] },
  '00080031': { vr: 'TM', Value: ['120000'] },
  '00080032': { vr: 'TM', Value: ['120000'] },
  '00101020': ds(1.75),
  '00101030': ds(70),
  '00100040': cs('F'),
  '00541102': cs('START'),
  '00540016': {
    vr: 'SQ',
    Value: [
      {
        '00181072': { vr: 'TM', Value: ['100000'] },
        '00181074': ds(400000000),
        '00181075': ds(6588),
      },
    ],
  },
};
const PER_BQML = 0.00037327816;

const pet = (units, attributes) => ({
  '00080016': { vr: 'UI', Value: [PT_STORAGE] },
  '00080018': { vr: 'UI', Value: ['1.2.3'] },
  '00080060': cs('PT'),
  '00280051': cs('ATTN', 'DECY'),
  '00541001': cs(units),
  ...attributes,
});

const philips = (elements, creator = PHILIPS) => ({
  70530010: { vr: 'LO', Value: [creator] },
  ...elements,
});

let instances = 0;

function fromDicomWeb(json) {
  const imageId = `wadors:https://example.com/studies/1/series/2/instances/${++instances}`;
  addDicomWebInstance(imageId, json);
  return getMetaData(MetadataModules.SCALING, imageId);
}

async function fromFile(json, transferSyntax) {
  const imageId = 'wadouri:https://example.com/pt.dcm';
  const file = new DicomDict({
    '00020002': { vr: 'UI', Value: [PT_STORAGE] },
    '00020003': { vr: 'UI', Value: ['1.2.3'] },
    '00020010': { vr: 'UI', Value: [transferSyntax] },
  });
  file.dict = json;
  await addDicomPart10Instance(imageId, file.write());
  return getMetaData(MetadataModules.SCALING, imageId);
}

describe('the SUV factor of a PET by its units', () => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
  });

  describe('CNTS with the Philips factor to SUV', () => {
    const counts = pet('CNTS', philips({ 70531000: ds(0.000551) }));

    it.each([
      ['DICOMweb', () => fromDicomWeb(counts)],
      ['an explicit VR file', () => fromFile(counts, EXPLICIT)],
      // The type of a private tag is not known there: its text comes as bytes.
      ['an implicit VR file', () => fromFile(counts, IMPLICIT)],
      [
        'a server that does not know the private tag',
        () =>
          fromDicomWeb({
            ...counts,
            70531000: { vr: 'UN', InlineBinary: btoa('0.000551') },
          }),
      ],
    ])('needs no dose, from %s', async (_name, scaling) => {
      expect(await scaling()).toEqual({ suvbw: 0.000551 });
    });

    it('is taken before the factor to Bq/mL', () => {
      const both = { 70531000: ds(0.000551), 70531009: ds(1.602563) };

      expect(
        fromDicomWeb(pet('CNTS', { ...DOSE, ...philips(both) })).suvbw
      ).toBe(0.000551);
    });

    it.each([
      ['of another creator', philips({ 70531000: ds(2) }, 'OTHER VENDOR')],
      ['of 0', philips({ 70531000: ds(0) })],
      ['that is empty', philips({ 70531000: { vr: 'DS' } })],
    ])('is not taken from a value %s', (_name, attributes) => {
      expect(
        fromDicomWeb(pet('CNTS', { ...DOSE, ...attributes }))
      ).toBeUndefined();
    });

    it('is not used for values in other units', () => {
      expect(
        fromDicomWeb(
          pet('BQML', { ...DOSE, ...philips({ 70531000: ds(0.000551) }) })
        ).suvbw
      ).toBeCloseTo(PER_BQML, 10);
    });
  });

  describe('CNTS with the Philips factor to Bq/mL', () => {
    const factor = philips({ 70531009: ds(2) });

    it('gives the factors of Bq/mL times that factor', () => {
      const perBqml = fromDicomWeb(pet('BQML', DOSE));
      const scaling = fromDicomWeb(pet('CNTS', { ...DOSE, ...factor }));

      expect(scaling.suvbw).toBeCloseTo(2 * PER_BQML, 10);
      expect(scaling.suvlbm / scaling.suvbw).toBeCloseTo(
        perBqml.suvlbm / perBqml.suvbw
      );
      expect(scaling.suvbsa / scaling.suvbw).toBeCloseTo(
        perBqml.suvbsa / perBqml.suvbw
      );
    });

    it('needs the dose', () => {
      expect(fromDicomWeb(pet('CNTS', factor))).toBeUndefined();
    });
  });

  describe('GML', () => {
    it('is SUV without a dose', () => {
      expect(fromDicomWeb(pet('GML'))).toEqual({ suvbw: 1 });
    });

    it('is SUV with an SUV Type of body weight', () => {
      expect(fromDicomWeb(pet('GML', { '00541006': cs('BW') }))).toEqual({
        suvbw: 1,
      });
    });

    it('is not called SUV by body weight when it is by lean body mass', () => {
      expect(
        fromDicomWeb(pet('GML', { '00541006': cs('LBMJAMES128') }))
      ).toBeUndefined();
    });
  });

  describe('BQML', () => {
    it('gives the factor of the dose', () => {
      expect(fromDicomWeb(pet('BQML', DOSE)).suvbw).toBeCloseTo(PER_BQML, 10);
    });

    it('needs the dose', () => {
      const { '00540016': _dose, ...rest } = DOSE;

      expect(fromDicomWeb(pet('BQML', rest))).toBeUndefined();
    });
  });

  it.each([
    ['CNTS', philips({ 70531000: ds(0.000551) })],
    ['GML', {}],
  ])(
    'gives %s without attenuation and decay correction no factor',
    (units, attributes) => {
      expect(
        fromDicomWeb(pet(units, { ...attributes, '00280051': cs('DECY') }))
      ).toBeUndefined();
    }
  );
});
