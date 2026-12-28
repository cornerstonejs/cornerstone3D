import { MetadataModules } from '../../enums';
import * as metaData from '../../metaData';
import { registerScalingFromInstanceProvider } from './scalingFromInstance';

const PET = {
  Modality: 'PT',
  SeriesDate: '20260101',
  SeriesTime: '120000',
  AcquisitionDate: '20260101',
  AcquisitionTime: '120000',
  PatientWeight: 70,
  CorrectedImage: ['ATTN', 'DECY'],
  Units: 'BQML',
  DecayCorrection: 'START',
};
const DOSE = {
  RadiopharmaceuticalStartTime: '110000',
  RadionuclideTotalDose: 3.5e8,
  RadionuclideHalfLife: 6586.2,
};

let instance: Record<string, unknown>;

/** The factors of a PET image of these attributes, through the metadata. */
function factorsOf(change = {}, dose = {}) {
  instance = {
    ...PET,
    ...change,
    RadiopharmaceuticalInfo: [{ ...DOSE, ...dose }],
  };

  return metaData.get(MetadataModules.SCALING, `pet:${Math.random()}`);
}

describe('the SUV factor of a PET image', () => {
  beforeAll(() => {
    metaData.addProvider(metaData.metadataModuleProvider);
    registerScalingFromInstanceProvider();
    metaData.addTypedProvider(
      MetadataModules.SCALING,
      ((next, query, _data, options) =>
        next(query, instance, options)) as never,
      { priority: 1000 }
    );
  });

  it('is given for a complete file', () => {
    expect(factorsOf().suvbw).toBeGreaterThan(0);
  });

  // 0 kg gives a factor of 0, and no dose or half life one of Infinity or NaN.
  it.each([
    ['a weight of 0', { PatientWeight: 0 }, {}],
    ['an empty weight', { PatientWeight: '' }, {}],
    ['a dose of 0', {}, { RadionuclideTotalDose: 0 }],
    ['a half life of 0', {}, { RadionuclideHalfLife: 0 }],
  ])('is not given for %s', (_name, change, dose) => {
    expect(factorsOf(change, dose)?.suvbw).toBeUndefined();
  });
});
