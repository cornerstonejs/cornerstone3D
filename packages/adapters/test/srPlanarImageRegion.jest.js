import { afterAll, beforeAll, expect, it } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import { Cornerstone3DSR } from '../src/adapters/Cornerstone3D';
import {
  annotationOf,
  first,
  FRAME_OF_REFERENCE_UID,
  IMAGE_ID,
  provider,
  roundTrip,
  SOP_INSTANCE_UID,
  STATS_KEY,
  throughFile,
  world,
} from './helpers/srRoundTrip';

const { MeasurementReport } = Cornerstone3DSR;
const points = [world(15, 10), world(15, 30), world(10, 20), world(20, 20)];
const position = world(50, 60);
const stats = { area: 98.96, areaUnit: 'mm²' };

beforeAll(() => metaData.addProvider(provider, 10000));
afterAll(() => metaData.removeProvider(provider));

it.each([
  ['SCOORD', STATS_KEY],
  ['SCOORD3D', `frameOfReference:${FRAME_OF_REFERENCE_UID}`],
])('reads a TID 1410 %s Image Region alongside the Area', (type, target) => {
  const ellipse = annotationOf(
    'EllipticalROI',
    {
      handles: { points, textBox: { hasMoved: true, worldPosition: position } },
    },
    stats
  );
  const { file, items, nums } = roundTrip(
    'EllipticalROI',
    [ellipse],
    type === 'SCOORD3D'
  );

  // Put the region in the measurement group, after the text box position,
  // instead of nesting it under the Area as the dcmjs writer does.
  const group = items.find(
    (item) => first(item.ConceptNameCodeSequence)?.CodeValue === '125007'
  );
  const region = first(nums[0].ContentSequence);
  expect(region.ValueType).toBe(type);
  delete nums[0].ContentSequence;
  group.ContentSequence.push({
    ...region,
    RelationshipType: 'CONTAINS',
    ConceptNameCodeSequence: {
      CodingSchemeDesignator: 'DCM',
      CodeValue: '111030',
      CodeMeaning: 'Image Region',
    },
  });

  const state = MeasurementReport.generateToolState(
    throughFile(file),
    { [`${SOP_INSTANCE_UID}:1`]: IMAGE_ID },
    { get: provider }
  );
  expect(state.EllipticalROI).toHaveLength(1);
  const { handles, cachedStats } = state.EllipticalROI[0].annotation.data;
  expect(handles.points).toEqual(points.map(closePoint));
  expect(handles.textBox.worldPosition).toEqual(closePoint(position));
  expect(cachedStats[target]).toMatchObject(stats);
});

function closePoint(point) {
  return point.map((value) => expect.closeTo(value, 3));
}

it('keeps the NUM and its control points distinct from the image region', () => {
  const region = {
    ValueType: 'SCOORD3D',
    ReferencedFrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    ConceptNameCodeSequence: {
      CodingSchemeDesignator: 'DCM',
      CodeValue: '111030',
    },
    GraphicType: 'POLYGON',
    GraphicData: [0, 0, 2, 5, 0, 2, 5, 5, 2, 0, 0, 2],
  };
  const controls = {
    ...region,
    ConceptNameCodeSequence: {
      CodingSchemeDesignator: '99CS3D',
      CodeValue: 'ControlPoints',
    },
    GraphicType: 'MULTIPOINT',
    GraphicData: [0, 0, 2, 5, 5, 2],
  };
  const num = { ValueType: 'NUM', ContentSequence: controls };
  const result = MeasurementReport.getSetupMeasurementData(
    { ContentSequence: [region, num] },
    {},
    {},
    'SplineROI'
  );
  expect(result.NUMGroup).toBe(num);
  expect(result.scoord).toBe(region);
  expect(result.state.annotation.data.handles.points).toEqual([
    [0, 0, 2],
    [5, 5, 2],
  ]);
});
