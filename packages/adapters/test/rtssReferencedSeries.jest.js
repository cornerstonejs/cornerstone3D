import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import { generateRTSSFromAnnotations } from '../src/adapters/Cornerstone3D/RTStruct/RTSS';
import getReferencedSeriesSequence from '../src/adapters/Cornerstone3D/RTStruct/utilities/getReferencedSeriesSequence';
import { metadataProvider as referencedMetadataProvider } from '../src/utilities/referencedMetadataProvider';

const CT_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2';
const FRAME_OF_REFERENCE_UID = '1.2.826.0.1.3680043.8.498.10';
const SERIES_A = '1.2.826.0.1.3680043.8.498.100';
const SERIES_B = '1.2.826.0.1.3680043.8.498.200';

// Two series in one frame of reference: two images in A, one image in B
const IMAGES = {
  'test:a1': { series: SERIES_A, sop: `${SERIES_A}.1` },
  'test:a2': { series: SERIES_A, sop: `${SERIES_A}.2` },
  'test:b1': { series: SERIES_B, sop: `${SERIES_B}.1` },
};

function baseProvider(type, imageId) {
  const image = IMAGES[imageId];
  if (!image) {
    return;
  }
  switch (type) {
    case 'sopCommonModule':
      return { sopClassUID: CT_SOP_CLASS_UID, sopInstanceUID: image.sop };
    case 'generalSeriesModule':
      return { seriesInstanceUID: image.series, modality: 'CT' };
    case 'frameModule':
      return {
        sopClassUID: CT_SOP_CLASS_UID,
        sopInstanceUID: image.sop,
        frameNumber: 1,
        numberOfFrames: 1,
      };
    case 'generalStudyModule':
      return { studyInstanceUID: '1.2.826.0.1.3680043.8.498.1' };
    case 'patientModule':
      return { patientName: 'Test', patientId: 'P1' };
  }
}

function contourAnnotation(imageId, z) {
  return {
    annotationUID: `annotation-${imageId}`,
    metadata: {
      toolName: 'PlanarFreehandContourSegmentationTool',
      referencedImageId: imageId,
      FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    },
    data: {
      segmentation: { segmentationId: 'seg', segmentIndex: 1 },
      contour: {
        closed: true,
        polyline: [
          [0, 0, z],
          [10, 0, z],
          [10, 10, z],
        ],
      },
      handles: { points: [] },
    },
  };
}

const segmentation = {
  segmentationId: 'seg',
  label: 'Contours',
  segments: {
    1: { segmentIndex: 1, label: 'Liver', color: [255, 0, 0, 255] },
  },
  representationData: {},
};

/**
 * The SOP instance UIDs listed for each series, by series UID. Each series
 * must have exactly one item, so a repeated item cannot hide in the lookup.
 */
function instancesBySeries(referencedSeriesSequence) {
  const seriesUIDs = referencedSeriesSequence.map(
    (series) => series.SeriesInstanceUID
  );
  expect(new Set(seriesUIDs).size).toBe(seriesUIDs.length);
  return Object.fromEntries(
    referencedSeriesSequence.map((series) => [
      series.SeriesInstanceUID,
      series.ReferencedInstanceSequence.map(
        (it) => it.ReferencedSOPInstanceUID
      ),
    ])
  );
}

describe('RTSS ReferencedSeriesSequence', () => {
  beforeAll(() => {
    metaData.addProvider(baseProvider, 1);
  });

  afterAll(() => {
    metaData.removeProvider(baseProvider);
  });

  it('lists the instances of one series under that series', () => {
    // Guard: passes before and after the fix
    const dataset = generateRTSSFromAnnotations(
      segmentation,
      [contourAnnotation('test:a1', 0), contourAnnotation('test:a2', 5)],
      {}
    );

    expect(instancesBySeries(dataset.ReferencedSeriesSequence)).toEqual({
      [SERIES_A]: [`${SERIES_A}.1`, `${SERIES_A}.2`],
    });
  });

  it('lists each instance once when two contours are on the same image', () => {
    // Guard: passes before and after the fix
    const dataset = generateRTSSFromAnnotations(
      segmentation,
      [contourAnnotation('test:a1', 0), contourAnnotation('test:a1', 0)],
      {}
    );

    expect(instancesBySeries(dataset.ReferencedSeriesSequence)).toEqual({
      [SERIES_A]: [`${SERIES_A}.1`],
    });
  });

  it('gives contours on two series one ReferencedSeriesSequence item each', () => {
    const dataset = generateRTSSFromAnnotations(
      segmentation,
      [
        contourAnnotation('test:a1', 0),
        contourAnnotation('test:b1', 5),
        contourAnnotation('test:a2', 10),
      ],
      {}
    );

    expect(instancesBySeries(dataset.ReferencedSeriesSequence)).toEqual({
      [SERIES_A]: [`${SERIES_A}.1`, `${SERIES_A}.2`],
      [SERIES_B]: [`${SERIES_B}.1`],
    });
  });

  it('separates the series given by the referenced metadata provider', () => {
    const options = { metadataProvider: referencedMetadataProvider };
    let sequence = getReferencedSeriesSequence(
      undefined,
      { referencedImageId: 'test:a1' },
      options
    );
    sequence = getReferencedSeriesSequence(
      sequence,
      { referencedImageId: 'test:b1' },
      options
    );

    expect(instancesBySeries(sequence)).toEqual({
      [SERIES_A]: [`${SERIES_A}.1`],
      [SERIES_B]: [`${SERIES_B}.1`],
    });
  });
});
