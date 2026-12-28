import { describe, it, expect, jest, beforeEach } from '@jest/globals';

// The contour writer reads its annotations from the tool state, and the
// labelmap writer gets its contours from the tracer, which runs in a worker.
const mockGetAnnotation = jest.fn();
const mockContourSets = jest.fn();
jest.mock('@cornerstonejs/tools', () => {
  const actual = jest.requireActual('@cornerstonejs/tools');
  return {
    ...actual,
    annotation: {
      ...actual.annotation,
      state: { ...actual.annotation.state, getAnnotation: mockGetAnnotation },
    },
    utilities: {
      ...actual.utilities,
      contours: {
        ...actual.utilities.contours,
        generateContourSetsFromLabelmap: mockContourSets,
      },
    },
  };
});

const { metaData, Enums, utilities } = require('@cornerstonejs/core');
const { DicomMetaDictionary } = require('@dcmjs-org/core');
const { DicomMessage } = require('@dcmjs-org/legacy');
const { registerDefaultProviders } = require('@cornerstonejs/metadata');
const {
  setCacheData,
  clearCacheData,
} = require('../../metadata/src/utilities/metadataProvider/cacheData');
// Registers PlanarFreehandContourSegmentationTool with AnnotationToPointData.
require('@cornerstonejs/tools');
const { datasetToPart10Buffer } = require('./helpers/segRoundTrip');
const {
  generateRTSSFromLabelmap,
  generateRTSSFromRepresentation,
} = require('../src/adapters/Cornerstone3D/RTStruct/RTSS');

const { MetadataModules } = Enums;

const CT_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2';
const ENHANCED_CT_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2.1';

const CT_BASE = 'wadors:https://example.com/studies/1/series/2/instances/3';
const CT_SOP_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.3';
const MF_WADORS_BASE =
  'wadors:https://example.com/studies/1/series/2/instances/4';
const MF_WADOURI_BASE = 'wadouri:https://example.com/enhanced-ct.dcm';
const MF_SOP_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.4';

function addInstance(baseImageId, instance) {
  setCacheData(MetadataModules.NATURALIZED, baseImageId, {
    StudyInstanceUID: '1.2.826.0.1.3680043.8.498.1',
    SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.2',
    FrameOfReferenceUID: '1.2.826.0.1.3680043.8.498.5',
    Modality: 'CT',
    Rows: 4,
    Columns: 4,
    ...instance,
  });
}

beforeEach(() => {
  clearCacheData();
  // Only the default @cornerstonejs/metadata providers: none answers
  // 'frameModule'.
  registerDefaultProviders();
  addInstance(CT_BASE, {
    SOPClassUID: CT_SOP_CLASS_UID,
    SOPInstanceUID: CT_SOP_INSTANCE_UID,
  });
  const multiframe = {
    SOPClassUID: ENHANCED_CT_SOP_CLASS_UID,
    SOPInstanceUID: MF_SOP_INSTANCE_UID,
    NumberOfFrames: 3,
  };
  addInstance(MF_WADORS_BASE, multiframe);
  addInstance(MF_WADOURI_BASE, multiframe);
  addInstance(`${MF_WADOURI_BASE}?requestType=WADO`, multiframe);
});

describe('ImageSopInstanceReference with the default metadata providers', () => {
  it('references a single-frame image from its SOP Common module', () => {
    const reference = metaData.get(
      MetadataModules.IMAGE_SOP_INSTANCE_REFERENCE,
      `${CT_BASE}/frames/1`
    );

    expect(reference).toEqual({
      ReferencedSOPClassUID: CT_SOP_CLASS_UID,
      ReferencedSOPInstanceUID: CT_SOP_INSTANCE_UID,
    });
  });

  it.each([
    ['wadors', `${MF_WADORS_BASE}/frames/2`],
    ['wadouri', `${MF_WADOURI_BASE}?frame=2`],
  ])('references the frame of a multi-frame %s image', (_scheme, imageId) => {
    const reference = metaData.get(
      MetadataModules.IMAGE_SOP_INSTANCE_REFERENCE,
      imageId
    );

    expect(reference).toEqual({
      ReferencedSOPClassUID: ENHANCED_CT_SOP_CLASS_UID,
      ReferencedSOPInstanceUID: MF_SOP_INSTANCE_UID,
      ReferencedFrameNumber: 2,
    });
  });

  it('warns for a multi-frame image id without a frame, and gives no frame number', () => {
    const warn = jest
      .spyOn(
        utilities.logger.adaptersLog.getLogger(
          'utilities.referencedMetadataProvider'
        ),
        'warn'
      )
      .mockImplementation(() => {});
    try {
      const reference = metaData.get(
        MetadataModules.IMAGE_SOP_INSTANCE_REFERENCE,
        MF_WADOURI_BASE
      );

      expect(reference).toEqual({
        ReferencedSOPClassUID: ENHANCED_CT_SOP_CLASS_UID,
        ReferencedSOPInstanceUID: MF_SOP_INSTANCE_UID,
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain(MF_WADOURI_BASE);

      // The single-frame image and a named frame are not ambiguous
      for (const id of [CT_BASE, `${MF_WADOURI_BASE}?frame=2`]) {
        metaData.get(MetadataModules.IMAGE_SOP_INSTANCE_REFERENCE, id);
      }
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('gives no reference for an image that no provider knows', () => {
    expect(
      metaData.get(
        MetadataModules.IMAGE_SOP_INSTANCE_REFERENCE,
        'wadors:https://example.com/studies/1/series/2/instances/9/frames/1'
      )
    ).toBeUndefined();
  });

  it('writes the contour image of a contour segmentation to the RTSTRUCT', () => {
    const imageId = `${CT_BASE}/frames/1`;
    mockGetAnnotation.mockReturnValue({
      annotationUID: 'contour-1',
      metadata: {
        toolName: 'PlanarFreehandContourSegmentationTool',
        referencedImageId: imageId,
        FrameOfReferenceUID: '1.2.826.0.1.3680043.8.498.5',
      },
      data: {
        contour: {
          polyline: [
            [-120.5, 30.25, -88],
            [-110.5, 30.25, -88],
            [-110.5, 40.25, -88],
          ],
        },
        segmentation: { segmentationId: 'seg', segmentIndex: 1 },
      },
    });

    const dataset = generateRTSSFromRepresentation({
      segmentationId: 'seg',
      label: 'Contours',
      segments: { 1: { segmentIndex: 1, label: 'Lesion', color: [255, 0, 0] } },
      representationData: {
        Contour: {
          annotationUIDsMap: new Map([[1, new Set(['contour-1'])]]),
        },
      },
    });

    const [contour] = dataset.ROIContourSequence[0].ContourSequence;
    expect(contour.ContourImageSequence).toEqual({
      ReferencedSOPClassUID: CT_SOP_CLASS_UID,
      ReferencedSOPInstanceUID: CT_SOP_INSTANCE_UID,
    });
    expect(contour.ContourData.map(Number)).toEqual([
      -120.5, 30.25, -88, -110.5, 30.25, -88, -110.5, 40.25, -88,
    ]);
  });
});

describe('RTSTRUCT file with the default metadata providers', () => {
  const triangle = [
    [-120.5, 30.25, -88],
    [-110.5, 30.25, -88],
    [-110.5, 40.25, -88],
  ];
  const segments = {
    1: { segmentIndex: 1, label: 'Lesion', color: [255, 0, 0] },
  };
  const FrameOfReferenceUID = '1.2.826.0.1.3680043.8.498.5';

  const fromContour = (referencedImageId) => {
    mockGetAnnotation.mockReturnValue({
      annotationUID: 'contour-1',
      metadata: {
        toolName: 'PlanarFreehandContourSegmentationTool',
        referencedImageId,
        FrameOfReferenceUID,
      },
      data: {
        contour: { polyline: triangle, closed: true },
        segmentation: { segmentationId: 'seg', segmentIndex: 1 },
      },
    });
    return generateRTSSFromRepresentation({
      segmentationId: 'seg',
      label: 'Contours',
      segments,
      representationData: {
        Contour: {
          annotationUIDsMap: new Map([[1, new Set(['contour-1'])]]),
        },
      },
    });
  };
  const fromLabelmap = (referencedImageId) => {
    mockContourSets.mockResolvedValue([
      {
        segmentIndex: 1,
        label: 'Lesion',
        color: [255, 0, 0],
        metadata: { referencedImageId, FrameOfReferenceUID },
        sliceContours: [
          {
            sliceIndex: 0,
            referencedImageId,
            contours: [{ type: 'CLOSED_PLANAR', contourPoints: [0, 1, 2] }],
            polyData: { points: triangle },
          },
        ],
      },
    ]);
    return generateRTSSFromLabelmap({
      segmentationId: 'seg',
      label: 'Labelmap',
      segments,
      representationData: { Labelmap: {} },
    });
  };

  describe.each([
    ['contours', fromContour],
    ['a labelmap', fromLabelmap],
  ])('from %s', (_name, generate) => {
    it.each([
      [`${CT_BASE}/frames/1`, CT_SOP_INSTANCE_UID, undefined],
      [`${MF_WADORS_BASE}/frames/3`, MF_SOP_INSTANCE_UID, 3],
      [`${MF_WADOURI_BASE}?frame=3`, MF_SOP_INSTANCE_UID, 3],
      [`${MF_WADOURI_BASE}?requestType=WADO&frame=3`, MF_SOP_INSTANCE_UID, 3],
    ])('references %s', async (imageId, sopInstanceUID, frameNumber) => {
      const file = DicomMetaDictionary.naturalizeDataset(
        DicomMessage.readFile(datasetToPart10Buffer(await generate(imageId)))
          .dict
      );

      const [roi] = [file.ROIContourSequence].flat();
      const [contour] = [roi.ContourSequence].flat();
      const [image] = [contour.ContourImageSequence].flat();
      expect(image.ReferencedSOPInstanceUID).toBe(sopInstanceUID);
      const [written] = [image.ReferencedFrameNumber ?? []].flat();
      expect(written === undefined ? undefined : Number(written)).toBe(
        frameNumber
      );
    });
  });
});

describe('ImageSopInstanceReference with a frame module provider', () => {
  it('keeps the frame module answer', () => {
    const imageId = `${MF_WADORS_BASE}/frames/2`;
    const frameModuleProvider = (type, query) =>
      type === MetadataModules.FRAME_MODULE && query === imageId
        ? {
            sopClassUID: '1.2.3.4',
            sopInstanceUID: '5.6.7.8',
            frameNumber: 3,
            numberOfFrames: 4,
          }
        : undefined;
    metaData.addProvider(frameModuleProvider, 100000);
    try {
      expect(
        metaData.get(MetadataModules.IMAGE_SOP_INSTANCE_REFERENCE, imageId)
      ).toEqual({
        ReferencedSOPClassUID: '1.2.3.4',
        ReferencedSOPInstanceUID: '5.6.7.8',
        ReferencedFrameNumber: 3,
      });
    } finally {
      metaData.removeProvider(frameModuleProvider);
    }
  });
});
