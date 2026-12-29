import { afterAll, beforeAll, expect, it } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import '../src/adapters/Cornerstone3D';
import MeasurementReport from '../src/adapters/Cornerstone3D/MeasurementReport';
import {
  annotationOf,
  first,
  IMAGE_ID,
  provider,
  roundTrip,
  SOP_INSTANCE_UID,
  STATS_KEY,
  throughFile,
  world,
} from './helpers/srRoundTrip';

beforeAll(() => metaData.addProvider(provider));
afterAll(() => metaData.removeProvider(provider));

function lengthReport() {
  const length = annotationOf(
    'Length',
    { handles: { points: [world(10, 10), world(30, 10)] } },
    { length: 18, unit: 'mm' }
  );
  const { file, items } = roundTrip('Length', [length]);
  const findConcept = (value) =>
    items.find((item) => {
      const concept = first(item.ConceptNameCodeSequence);
      return (
        concept?.CodingSchemeDesignator === 'DCM' && concept.CodeValue === value
      );
    });
  return { file, findConcept };
}

function importLength(file) {
  const state = MeasurementReport.generateToolState(
    throughFile(file),
    { [`${SOP_INSTANCE_UID}:1`]: IMAGE_ID },
    { get: provider }
  );
  expect(state.Length).toHaveLength(1);
  return state.Length[0];
}

it.each([
  ['126010', 'Bildmessungen'],
  ['125007', 'Messgruppe'],
  ['112039', 'Verfolgungskennung'],
  ['112040', 'Eindeutige Verfolgungskennung'],
])('imports DCM %s with a translated Code Meaning', (code, meaning) => {
  const { file, findConcept } = lengthReport();
  const uid = findConcept('112040').UID;
  first(findConcept(code).ConceptNameCodeSequence).CodeMeaning = meaning;

  const measurement = importLength(file);
  expect(measurement.TrackingUniqueIdentifier).toBe(uid);
  expect(measurement.annotation.data.cachedStats[STATS_KEY].length).toBeCloseTo(
    18
  );
});

it('still imports English concept names without codes', () => {
  const { file, findConcept } = lengthReport();
  const uid = findConcept('112040').UID;
  for (const code of ['126010', '125007', '112039', '112040']) {
    const concept = first(findConcept(code).ConceptNameCodeSequence);
    delete concept.CodeValue;
    delete concept.CodingSchemeDesignator;
  }

  expect(importLength(file).TrackingUniqueIdentifier).toBe(uid);
});

it.each(['CodingSchemeDesignator', 'CodeValue'])(
  'imports English concepts missing only %s when the other field agrees',
  (field) => {
    const { file, findConcept } = lengthReport();
    const uid = findConcept('112040').UID;
    for (const code of ['126010', '125007', '112039', '112040']) {
      delete first(findConcept(code).ConceptNameCodeSequence)[field];
    }

    expect(importLength(file).TrackingUniqueIdentifier).toBe(uid);
  }
);

it.each([
  ['999999', undefined, 'Tracking Unique Identifier'],
  [undefined, '99LOCAL', 'Tracking Unique Identifier'],
  ['112040', undefined, 'Eindeutige Verfolgungskennung'],
])(
  'does not infer a tracking UID from %s, %s and %s',
  (value, scheme, meaning) => {
    const { file, findConcept } = lengthReport();
    const concept = first(findConcept('112040').ConceptNameCodeSequence);
    concept.CodeValue = value;
    concept.CodingSchemeDesignator = scheme;
    concept.CodeMeaning = meaning;

    expect(importLength(file).TrackingUniqueIdentifier).toBeUndefined();
  }
);

it.each([
  ['CodeValue', '999999'],
  ['CodingSchemeDesignator', '99LOCAL'],
])(
  'does not use the English tracking UID name over a conflicting %s',
  (field, value) => {
    const { file, findConcept } = lengthReport();
    first(findConcept('112040').ConceptNameCodeSequence)[field] = value;

    expect(importLength(file).TrackingUniqueIdentifier).toBeUndefined();
  }
);
