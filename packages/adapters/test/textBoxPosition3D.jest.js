import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { cache, metaData } from '@cornerstonejs/core';
import dcmjs from '@dcmjs-org/dcmjs';
import { Cornerstone3DSR } from '../src/adapters/Cornerstone3D';
import MeasurementReport from '../src/adapters/Cornerstone3D/MeasurementReport';
import BaseAdapter3D from '../src/adapters/Cornerstone3D/BaseAdapter3D';
import { NO_IMAGE_ID } from '../src/adapters/Cornerstone3D/constants';

const { DicomMetaDictionary } = dcmjs.data;
const { Point: TID300Point } = dcmjs.utilities.TID300;
const { Length } = Cornerstone3DSR;

// Synthetic data only: one axial image at z = 0 with 1 mm pixels.
const imageId = 'test:0';
const sopInstanceUID = '1.2.826.0.1.3680043.8.498.1';
const sopClassUID = '1.2.840.10008.5.1.4.1.1.2';
const frameOfReferenceUID = '1.2.826.0.1.3680043.8.498.2';
const ReferencedSOPSequence = {
  ReferencedSOPClassUID: sopClassUID,
  ReferencedSOPInstanceUID: sopInstanceUID,
};
const modules = {
  imagePlaneModule: {
    frameOfReferenceUID,
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    imagePositionPatient: [0, 0, 0],
    columnPixelSpacing: 1,
    rowPixelSpacing: 1,
  },
  sopCommonModule: { sopInstanceUID, sopClassUID },
  instance: {
    StudyInstanceUID: '1.2.826.0.1.3680043.8.498.3',
    SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.4',
    SOPInstanceUID: sopInstanceUID,
    SOPClassUID: sopClassUID,
  },
};
const metadata = {
  get: (type, id) => (id === imageId ? modules[type] : undefined),
};
const sopInstanceUIDToImageIdMap = { [`${sopInstanceUID}:1`]: imageId };

// A Length with a label and a text box the user moved. By default it has both
// an image and a frame of reference, as the issue describes.
function annotation({ withImage = true, withFrame = true } = {}) {
  return {
    metadata: {
      toolName: 'Length',
      referencedImageId: withImage ? imageId : undefined,
      FrameOfReferenceUID: withFrame ? frameOfReferenceUID : undefined,
      volumeId: 'test-volume',
    },
    data: {
      label: 'lesion',
      handles: {
        points: [
          [10, 10, 0],
          [20, 10, 0],
        ],
        textBox: { hasMoved: true, worldPosition: [40, 40, 0] },
      },
      cachedStats: {
        [`imageId:${imageId}`]: { length: 10, unit: 'mm' },
      },
    },
  };
}

function writeGroup(tool, is3DMeasurement, toolClass = Length) {
  return MeasurementReport.getTID300ContentItem(
    tool,
    ReferencedSOPSequence,
    toolClass,
    is3DMeasurement
  ).contentItem();
}

// The first text position in the items or their content sequences.
function textPosition(entries) {
  for (const item of entries) {
    const code = [].concat(item.ConceptNameCodeSequence)[0]?.CodeValue;
    const found =
      code === 'TextPosition'
        ? item
        : textPosition([].concat(item.ContentSequence ?? []));
    if (found) {
      return found;
    }
  }
}

function readTextBox(entries, map = sopInstanceUIDToImageIdMap) {
  const state = Length.getMeasurementData(
    { ContentSequence: entries },
    map,
    metadata
  );
  return state.annotation.data.handles.textBox;
}

// Replaces the text position of a written group, keeping its other items.
function withTextPosition(entries, change) {
  const index = entries.indexOf(textPosition(entries));
  if (index === -1) {
    throw new Error('No text position at the top level of the group');
  }
  entries[index] = { ...entries[index], ...change };
  return entries;
}

const selectedFromImage = [
  {
    RelationshipType: 'SELECTED FROM',
    ValueType: 'IMAGE',
    ReferencedSOPSequence,
  },
];

describe('SR text box position of a 3D measurement (#3258)', () => {
  beforeEach(() => {
    metaData.addProvider(metadata.get, 10000);
  });

  afterEach(() => {
    metaData.removeProvider(metadata.get);
    jest.restoreAllMocks();
  });

  it('writes a SCOORD3D text position through generateReport under NO_IMAGE_ID', () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue({ imageIds: [imageId] });
    const toolState = {
      [NO_IMAGE_ID]: { Length: { data: [annotation()] } },
    };

    const report = MeasurementReport.generateReport(toolState, metadata, {});
    const position = textPosition([report.dataset]);

    expect(position.ValueType).toBe('SCOORD3D');
    expect(position.GraphicData).toEqual([40, 40, 0]);
    expect(position.ReferencedFrameOfReferenceUID).toBe(frameOfReferenceUID);
    // PS3.3 Table A.35.13-2: a SCOORD3D has no children
    expect(position.ContentSequence).toBeUndefined();
  });

  it('writes and reads a SCOORD text position for a planar measurement', () => {
    const entries = writeGroup(annotation(), false);
    const position = textPosition(entries);

    expect(position.ValueType).toBe('SCOORD');
    expect(position.GraphicData).toHaveLength(2);
    expect(position.ContentSequence).toEqual(selectedFromImage);
    expect(readTextBox(entries)).toEqual({
      hasMoved: true,
      worldPosition: [40, 40, 0],
    });
  });

  it.each([
    ['with an image, a SCOORD position', true, 'SCOORD'],
    ['without an image, the intentional no-image fallback', false, 'SCOORD3D'],
  ])('writes BaseAdapter3D arguments %s', (_, withImage, labelType) => {
    // BaseAdapter3D.getTID300RepresentationArguments never sets
    // use3DSpatialCoordinates, so dcmjs writes a SCOORD shape even for a 3D
    // export. With no referencedImageId the text position stays SCOORD3D.
    const baseAdapter = {
      getTID300RepresentationArguments: (tool, is3D) =>
        BaseAdapter3D.getTID300RepresentationArguments(tool, is3D),
      TID300Representation: TID300Point,
    };
    const tool = annotation({ withImage });
    const entries = writeGroup(tool, true, baseAdapter);
    const shape = entries
      .flatMap((item) => [item, ...[].concat(item.ContentSequence ?? [])])
      .find((item) => item.GraphicData && item !== textPosition(entries));

    expect(shape.ValueType).toBe('SCOORD');
    expect(textPosition(entries).ValueType).toBe(labelType);
  });

  it('writes a SCOORD position for a 3D export with an image and no frame of reference', () => {
    // dcmjs needs a frame of reference for a SCOORD3D, so the old SCOORD
    // position is kept instead of a throw.
    const tool = annotation({ withFrame: false });
    let entries;

    expect(() => (entries = writeGroup(tool, true))).not.toThrow();
    expect(textPosition(entries).ValueType).toBe('SCOORD');
  });

  it('reads a SCOORD3D position in the same frame next to a planar shape', () => {
    const entries = withTextPosition(writeGroup(annotation(), false), {
      ValueType: 'SCOORD3D',
      GraphicData: [40, 40, 5],
      ReferencedFrameOfReferenceUID: frameOfReferenceUID,
      ContentSequence: undefined,
    });

    expect(readTextBox(entries)).toEqual({
      hasMoved: true,
      worldPosition: [40, 40, 5],
    });
  });

  it('loads the text box with all three coordinates and exports it again', () => {
    const entries = writeGroup(annotation(), true);

    expect(readTextBox(entries, {})).toEqual({
      hasMoved: true,
      worldPosition: [40, 40, 0],
    });

    const state = Length.getMeasurementData(
      { ContentSequence: entries },
      {},
      metadata
    );
    const again = writeGroup(state.annotation, true);
    expect(() =>
      DicomMetaDictionary.denaturalizeDataset({ ContentSequence: again })
    ).not.toThrow();
  });

  it('leaves the text box unmoved for a SCOORD position next to a SCOORD3D shape', () => {
    // The layout the writer made before the fix, with its SELECTED FROM image.
    const entries = withTextPosition(writeGroup(annotation(), true), {
      ValueType: 'SCOORD',
      GraphicData: [40, 40],
      ReferencedFrameOfReferenceUID: undefined,
      ContentSequence: selectedFromImage,
    });

    expect(readTextBox(entries)).toEqual({ hasMoved: false });
  });

  it.each([
    ['another', '1.2.826.0.1.3680043.8.498.9'],
    ['a missing', undefined],
    ['an empty', ''],
  ])(
    'leaves the text box unmoved for a SCOORD3D position with %s frame of reference',
    (_, uid) => {
      const entries = withTextPosition(writeGroup(annotation(), true), {
        ReferencedFrameOfReferenceUID: uid,
      });

      expect(readTextBox(entries, {})).toEqual({ hasMoved: false });
    }
  );

  it.each([
    ['a TEXT item', { ValueType: 'TEXT', GraphicData: [40, 40] }],
    ['a short SCOORD', { ValueType: 'SCOORD', GraphicData: [40] }],
    ['a SCOORD with NaN', { ValueType: 'SCOORD', GraphicData: [40, NaN] }],
  ])('ignores %s as the text position of a planar measurement', (_, change) => {
    const entries = withTextPosition(writeGroup(annotation(), false), change);

    expect(readTextBox(entries)).toEqual({ hasMoved: false });
  });

  it('ignores a SCOORD3D text position with two coordinates', () => {
    const entries = withTextPosition(writeGroup(annotation(), true), {
      GraphicData: [40, 40],
    });

    expect(readTextBox(entries, {})).toEqual({ hasMoved: false });
  });
});
