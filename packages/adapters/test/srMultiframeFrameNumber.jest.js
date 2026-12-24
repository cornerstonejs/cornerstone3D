import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict, DicomMessage } from '@dcmjs-org/legacy';
import { metaData } from '@cornerstonejs/core';
import { registerDefaultProviders } from '@cornerstonejs/metadata';
import { Cornerstone3DSR } from '../src/adapters/Cornerstone3D';
import { CornerstoneSR } from '../src/adapters/Cornerstone';

const { Length, Probe, MeasurementReport } = Cornerstone3DSR;

/**
 * A measurement on a frame of a multi-frame instance must reference that frame
 * in the SR, with the metadata providers that the image loaders register
 * (`registerDefaultProviders`). These providers do not answer a `frameNumber`
 * query; the frame is in the imageId.
 */
const BASE_IMAGE_ID =
  'wadors:https://example.com/studies/1/series/2/instances/3';
const WADOURI_BASE_IMAGE_ID = 'wadouri:https://example.com/enhanced-ct.dcm';
const SOP_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.3';
const SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2.1'; // Enhanced CT
const FRAME_OF_REFERENCE_UID = '1.2.826.0.1.3680043.8.498.4';
const NUMBER_OF_FRAMES = 5;

// Real patient position, non-unit spacing and a slice step along z, so each
// frame has its own plane.
function imagePlaneModule(frameNumber) {
  return {
    frameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    rows: 256,
    columns: 256,
    imagePositionPatient: [-125.3, -98.7, 42.5 + 2.5 * (frameNumber - 1)],
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    rowPixelSpacing: 0.7,
    columnPixelSpacing: 0.7,
  };
}

// Read here and not through metaData, which would call the provider below.
function frameOf(imageId) {
  const match = imageId.match(/(?:\/frames\/|[?&]frame=)(\d+)$/);
  return match ? Number(match[1]) : undefined;
}

// Answers like an image loader for the frames of one multi-frame instance.
// It does not answer `frameNumber`.
const provider = (type, imageId) => {
  if (
    !imageId?.startsWith(BASE_IMAGE_ID) &&
    !imageId?.startsWith(WADOURI_BASE_IMAGE_ID)
  ) {
    return;
  }
  const frameNumber = frameOf(imageId) ?? 1;
  if (type === 'imagePlaneModule') {
    return imagePlaneModule(frameNumber);
  }
  if (type === 'sopCommonModule') {
    return { sopInstanceUID: SOP_INSTANCE_UID, sopClassUID: SOP_CLASS_UID };
  }
  if (type === 'instance') {
    return {
      StudyInstanceUID: '1.2.826.0.1.3680043.8.498.1',
      SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.2',
      SOPInstanceUID: SOP_INSTANCE_UID,
      SOPClassUID: SOP_CLASS_UID,
      NumberOfFrames: NUMBER_OF_FRAMES,
    };
  }
};

const frameImageIds = {};
for (let frame = 1; frame <= NUMBER_OF_FRAMES; frame++) {
  frameImageIds[`${SOP_INSTANCE_UID}:${frame}`] =
    `${BASE_IMAGE_ID}/frames/${frame}`;
}

function worldPoint(imageId, i, j) {
  const {
    imagePositionPatient: [x, y, z],
  } = imagePlaneModule(frameOf(imageId));
  return [x + i * 0.7, y + j * 0.7, z];
}

function lengthAnnotation(imageId) {
  return {
    annotationUID: `length-${imageId}`,
    metadata: {
      toolName: Length.toolType,
      referencedImageId: imageId,
      FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    },
    data: {
      handles: {
        points: [worldPoint(imageId, 10, 20), worldPoint(imageId, 30, 40)],
      },
      cachedStats: { [`imageId:${imageId}`]: { length: 19.8, unit: 'mm' } },
    },
  };
}

function writeAndRead(toolState, metadata = metaData) {
  const report = MeasurementReport.generateReport(toolState, metadata, {});
  const { dataset } = report;
  const meta = {
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3.4',
  };
  const dicomDict = new DicomDict(
    DicomMetaDictionary.denaturalizeDataset(meta)
  );
  dicomDict.dict = DicomMetaDictionary.denaturalizeDataset(dataset);
  const read = DicomMessage.readFile(dicomDict.write());
  return DicomMetaDictionary.naturalizeDataset(read.dict);
}

function readToolState(dataset) {
  return MeasurementReport.generateToolState(dataset, frameImageIds, metaData);
}

/** The ReferencedSOPSequence items of the image references in the SR. */
function imageReferences(item, found = []) {
  for (const child of [item.ContentSequence ?? []].flat()) {
    if (child.ValueType === 'IMAGE') {
      found.push(...[child.ReferencedSOPSequence].flat());
    }
    imageReferences(child, found);
  }
  return found;
}

describe('SR measurement on a frame of a multi-frame image', () => {
  beforeAll(() => {
    registerDefaultProviders();
    metaData.addProvider(provider, 10000);
  });

  afterAll(() => {
    metaData.removeProvider(provider);
  });

  it('writes the referenced frame number of the measurement', () => {
    const imageId = `${BASE_IMAGE_ID}/frames/3`;
    const dataset = writeAndRead({
      [imageId]: { [Length.toolType]: { data: [lengthAnnotation(imageId)] } },
    });

    const references = imageReferences(dataset);
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      expect(reference.ReferencedSOPInstanceUID).toBe(SOP_INSTANCE_UID);
      expect(Number([reference.ReferencedFrameNumber].flat()[0])).toBe(3);
    }
  });

  it('restores each measurement on the frame it was made on', () => {
    const imageIds = [2, 4, 5].map(
      (frame) => `${BASE_IMAGE_ID}/frames/${frame}`
    );
    const toolState = {};
    for (const imageId of imageIds) {
      toolState[imageId] = {
        [Length.toolType]: { data: [lengthAnnotation(imageId)] },
      };
    }

    const { Length: restored } = readToolState(writeAndRead(toolState));

    expect(
      restored.map((it) => it.annotation.metadata.referencedImageId)
    ).toEqual(imageIds);
    restored.forEach((measurement, index) => {
      const imageId = imageIds[index];
      const { data } = measurement.annotation;
      expect(data.frameNumber).toBe(frameOf(imageId));
      expect(data.cachedStats[`imageId:${imageId}`].length).toBe(19.8);
      const expected = lengthAnnotation(imageId).data.handles.points;
      data.handles.points.forEach((point, p) =>
        point.forEach((v, axis) => expect(v).toBeCloseTo(expected[p][axis], 3))
      );
    });
  });

  describe.each([
    ['the default providers', metaData],
    // Such as the provider of an application, which answers no uriModule
    ['a provider that answers no frame at all', { get: provider }],
  ])('with %s', (_name, metadata) => {
    it.each([
      `${BASE_IMAGE_ID}/frames/4`,
      `${WADOURI_BASE_IMAGE_ID}?frame=4`,
      `${WADOURI_BASE_IMAGE_ID}?requestType=WADO&frame=4`,
    ])('writes the frame of %s', (imageId) => {
      const dataset = writeAndRead(
        {
          [imageId]: {
            [Length.toolType]: { data: [lengthAnnotation(imageId)] },
          },
        },
        metadata
      );

      const [reference] = imageReferences(dataset);
      expect(Number([reference.ReferencedFrameNumber].flat()[0])).toBe(4);
    });
  });

  it('writes the frame in the report of the Cornerstone tools', () => {
    const imageId = `${BASE_IMAGE_ID}/frames/4`;
    const generalSeries = (type) =>
      type === 'generalSeriesModule'
        ? { studyInstanceUID: '1.2.3', seriesInstanceUID: '1.2.4' }
        : undefined;
    const report = (metadata) => {
      const { dataset } = CornerstoneSR.MeasurementReport.generateReport(
        {
          [imageId]: {
            Length: {
              data: [
                {
                  handles: { start: { x: 1, y: 2 }, end: { x: 3, y: 4 } },
                  length: 5,
                },
              ],
            },
          },
        },
        metadata,
        {}
      );
      return imageReferences(dataset);
    };
    const get = (type, id) => provider(type, id) ?? generalSeries(type);

    const references = report({ get });
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      expect(reference.ReferencedFrameNumber).toBe(4);
    }
    // The answer of the application still wins
    const [reference] = report({
      get: (type, id) => (type === 'frameNumber' ? 2 : get(type, id)),
    });
    expect(reference.ReferencedFrameNumber).toBe(2);
  });

  it('uses the frame number of a provider that answers frameNumber', () => {
    // A provider such as OHIF's answers `frameNumber` itself; its answer wins.
    const imageId = `${BASE_IMAGE_ID}/frames/3`;
    const frameNumberProvider = (type, id) =>
      type === 'frameNumber' && id === imageId ? 4 : undefined;
    metaData.addProvider(frameNumberProvider, 20000);
    try {
      const dataset = writeAndRead({
        [imageId]: { [Length.toolType]: { data: [lengthAnnotation(imageId)] } },
      });
      const [reference] = imageReferences(dataset);
      expect(Number([reference.ReferencedFrameNumber].flat()[0])).toBe(4);
    } finally {
      metaData.removeProvider(frameNumberProvider);
    }
  });

  it('writes no frame number for a single-frame image', () => {
    const imageId = 'wadors:https://example.com/studies/1/series/2/instances/9';
    const singleFrameProvider = (type, id) => {
      if (id !== imageId) {
        return;
      }
      if (type === 'imagePlaneModule') {
        return imagePlaneModule(1);
      }
      if (type === 'sopCommonModule') {
        return {
          sopInstanceUID: '1.2.9',
          sopClassUID: '1.2.840.10008.5.1.4.1.1.2',
        };
      }
      if (type === 'instance') {
        return {
          StudyInstanceUID: '1.2.826.0.1.3680043.8.498.1',
          SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.2',
          SOPInstanceUID: '1.2.9',
        };
      }
    };
    metaData.addProvider(singleFrameProvider, 20000);
    try {
      const annotation = lengthAnnotation(`${BASE_IMAGE_ID}/frames/1`);
      annotation.metadata.referencedImageId = imageId;
      const dataset = writeAndRead({
        [imageId]: { [Length.toolType]: { data: [annotation] } },
      });
      const [reference] = imageReferences(dataset);
      expect(reference.ReferencedSOPInstanceUID).toBe('1.2.9');
      expect([reference.ReferencedFrameNumber].flat()[0] ?? undefined).toBe(
        undefined
      );
    } finally {
      metaData.removeProvider(singleFrameProvider);
    }
  });

  it('writes the frame of a probe on a multi-frame image', () => {
    const imageId = `${BASE_IMAGE_ID}/frames/5`;
    const probe = {
      annotationUID: 'probe',
      metadata: {
        toolName: Probe.toolType,
        referencedImageId: imageId,
        FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
      },
      data: { handles: { points: [worldPoint(imageId, 10, 20)] } },
    };

    const { Probe: restored } = readToolState(
      writeAndRead({ [imageId]: { [Probe.toolType]: { data: [probe] } } })
    );

    expect(restored).toHaveLength(1);
    expect(restored[0].annotation.metadata.referencedImageId).toBe(imageId);
  });
});
