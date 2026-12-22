import { metaData, Enums } from '@cornerstonejs/core';
import { utilities, annotation as toolsAnnotation } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';

import getReferencedFrameOfReferenceSequence from './utilities/getReferencedFrameOfReferenceSequence';
import getReferencedSeriesSequence from './utilities/getReferencedSeriesSequence';
import getRTROIObservationsSequence from './utilities/getRTROIObservationsSequence';
import getStructureSetModule from './utilities/getStructureSetModule';
import {
  createInstance,
  getWriterHeader,
  type WriterHeader,
} from '../../../utilities';
import '../../../utilities/referencedMetadataProvider';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.adaptersLog.getLogger(
  'Cornerstone3D.RTStruct.RTSS'
);

type Segmentation = ToolTypes.Segmentation;
type RtssModule = Types.RtssModule;

const { generateContourSetsFromLabelmap, AnnotationToPointData } =
  utilities.contours;
const { MetadataModules } = Enums;

type RTSSOptions = Partial<WriterHeader> & {
  /** Choose which phase of a dynamic labelmap to export. */
  viewport?: Types.IViewport;
  metadataProvider?: Pick<typeof metaData, 'get'>;
  predecessorImageId?: string;
  observerName?: string;
  interpretedType?: string;
  StructureSetLabel?: string;
  /** Additional attributes already present in the instance can be replaced. */
  [attribute: string]: unknown;
};

/** @deprecated Use generateRTSSFromLabelmap with a metadataProvider option. */
export function generateRTSSFromSegmentations(
  segmentation: Segmentation,
  metadataProvider,
  _DicomMetadataStore
) {
  return generateRTSSFromLabelmap(segmentation, {
    metadataProvider,
    _DicomMetadataStore,
  });
}

/** Export committed labels on the selected group, preserving each segment's
 * identity across the structure, contour and observation sequences. */
export async function generateRTSSFromLabelmap(
  segmentation: Segmentation,
  options: RTSSOptions = {}
) {
  const { metadataProvider = metaData, viewport } = options;
  const sets = await generateContourSetsFromLabelmap({
    segmentation,
    viewport,
  });
  if (!sets.length)
    throw new Error('No labelled voxels to export in the selected group');
  if (!sets[0].metadata.referencedImageId)
    throw new Error('RTSTRUCT export needs an image from the source series.');
  const dataset = _initializeDataset(segmentation, sets[0].metadata, options);

  for (const set of sets) {
    const { segmentIndex } = set;
    const segment = segmentation.segments[segmentIndex];
    const contourSequence: RtssModule['ROIContourSequence'][number]['ContourSequence'] =
      [];
    for (const slice of set.sliceContours) {
      const { referencedImageId } = slice;
      if (!referencedImageId)
        throw new Error(
          'Missing source image for contour on plane ' + slice.sliceIndex
        );
      const ContourImageSequence = metadataProvider.get(
        'ImageSopInstanceReference',
        referencedImageId
      );
      for (const { type, contourPoints } of slice.contours) {
        contourSequence.push({
          ContourImageSequence,
          ContourGeometricType: type,
          NumberOfContourPoints: contourPoints.length,
          ContourNumber: contourSequence.length + 1,
          ContourData: contourPoints.flatMap((i) =>
            Array.from(
              slice.polyData.points[i],
              AnnotationToPointData.decimalString
            )
          ),
        });
      }
      dataset.ReferencedSeriesSequence = getReferencedSeriesSequence(
        dataset.ReferencedSeriesSequence,
        slice,
        options
      );
    }
    dataset.StructureSetROISequence.push(getStructureSetModule(set, segment));
    dataset.RTROIObservationsSequence.push(
      getRTROIObservationsSequence(
        segment,
        dataset.ROIContourSequence.length,
        options
      )
    );
    dataset.ROIContourSequence.push({
      ROIDisplayColor: set.color.slice(0, 3),
      ContourSequence: contourSequence,
      ReferencedROINumber: segmentIndex,
    });
    dataset.ReferencedFrameOfReferenceSequence =
      getReferencedFrameOfReferenceSequence(
        dataset.ReferencedFrameOfReferenceSequence,
        set.metadata,
        options
      );
  }
  if (dataset.ReferencedFrameOfReferenceSequence?.length === 1) {
    dataset.FrameOfReferenceUID =
      dataset.ReferencedFrameOfReferenceSequence[0].FrameOfReferenceUID;
  }

  normalizeContourTypes(dataset);
  return dataset;
}

/** Export standalone threshold regions, or group contour annotations by
 * segment when their source segmentation is supplied. */
export function generateRTSSFromAnnotations(
  annotations: readonly ToolTypes.Annotation[],
  {
    segmentation,
    ...options
  }: RTSSOptions & { segmentation?: Segmentation } = {}
) {
  if (!Array.isArray(annotations)) {
    throw new TypeError(
      'Pass annotations first, then { segmentation } for stored contours.'
    );
  }
  const frames = new Set(
    annotations.map((a) => a.metadata?.FrameOfReferenceUID).filter(Boolean)
  );
  if (frames.size > 1)
    throw new Error('Export annotations in one frame of reference at a time.');
  const exemplar = annotations.find((item) => item.metadata?.referencedImageId)
    ?.metadata ?? {
    ...annotations[0]?.metadata,
    referencedImageId:
      segmentation?.representationData?.Contour?.referencedImageIds?.[0],
  };
  if (!exemplar.referencedImageId) {
    throw new Error(
      'RTSTRUCT export needs an image from the source series. Supply referencedImageIds when importing contours.'
    );
  }
  const dataset = _initializeDataset(
    segmentation ?? { label: options.StructureSetLabel ?? 'Annotations' },
    exemplar,
    options
  );

  const bySegment = new Map<
    number,
    ReturnType<typeof AnnotationToPointData.convert>
  >();
  const contours = segmentation
    ? AnnotationToPointData.prepareContours(annotations)
    : annotations;
  for (const annotation of contours) {
    const owner = annotation.data.segmentation as ToolTypes.SegmentTarget;
    if (segmentation && !owner) {
      cs3dLogger.warn('Annotation is not a segmentation:', annotation);
      continue;
    }
    if (
      owner &&
      (!segmentation || owner.segmentationId !== segmentation.segmentationId)
    ) {
      throw new Error(
        'Contour belongs to a different segmentation. Supply its source segmentation.'
      );
    }
    const segmentIndex = owner?.segmentIndex ?? bySegment.size + 1;
    const segment = segmentation
      ? segmentation.segments[segmentIndex]
      : {
          segmentIndex,
          label: annotation.data.label || `ROI ${segmentIndex}`,
        };
    if (!segment) throw new Error('Missing source segment ' + segmentIndex);
    const contour = AnnotationToPointData.convert(
      annotation,
      segment,
      options.metadataProvider ?? metaData
    );
    const previous = bySegment.get(segmentIndex);
    if (previous) {
      previous.ContourSequence.push(...contour.ContourSequence);
    } else {
      const { metadata } = annotation;
      dataset.StructureSetROISequence.push(
        getStructureSetModule({ metadata }, segment)
      );
      dataset.RTROIObservationsSequence.push(
        getRTROIObservationsSequence(segment, bySegment.size, options)
      );
      dataset.ROIContourSequence.push(contour);
      bySegment.set(segmentIndex, contour);
    }

    // The series can provide a study reference for contours with no image.
    // A contour without its own image must omit its ContourImageSequence.
    const reference = annotation.metadata.referencedImageId
      ? annotation.metadata
      : exemplar;
    const projected = annotation.data.cachedStats?.projectionPointsImageIds;
    const imageIds =
      Array.isArray(projected) && projected.some(Boolean)
        ? projected.filter(Boolean)
        : [reference.referencedImageId];
    for (const referencedImageId of imageIds) {
      dataset.ReferencedSeriesSequence = getReferencedSeriesSequence(
        dataset.ReferencedSeriesSequence,
        { referencedImageId },
        options
      );
    }

    // ReferencedFrameOfReferenceSequence gets updated for each new sop instance
    dataset.ReferencedFrameOfReferenceSequence =
      getReferencedFrameOfReferenceSequence(
        dataset.ReferencedFrameOfReferenceSequence,
        reference,
        options
      );
  }

  if (dataset.ReferencedFrameOfReferenceSequence?.length === 1) {
    dataset.FrameOfReferenceUID =
      dataset.ReferencedFrameOfReferenceSequence[0].FrameOfReferenceUID;
  }

  normalizeContourTypes(dataset);
  return dataset;
}

function _initializeDataset(
  segmentation: Pick<Segmentation, 'label'>,
  imgMetadata,
  options: RTSSOptions
) {
  // get the first annotation data
  const { referencedImageId: studyExemplarImageId } = imgMetadata;
  // In the base: options, then the adapters default, win over the instance provider
  const writerHeader = getWriterHeader(options);

  return createInstance<RtssModule>(
    MetadataModules.RTSS_INSTANCE_DATA,
    studyExemplarImageId,
    {
      // FrameOfReferenceUID,
      StructureSetLabel: segmentation.label,
      StructureSetName: segmentation.label,
      SeriesDescription: segmentation.label,
      _meta: (options.metadataProvider ?? metaData).get(
        MetadataModules.RTSS_CONTOUR,
        studyExemplarImageId
      ),
      ...writerHeader,
    },
    { ...options, ...writerHeader }
  );
}

/**
 * Generates an RTSS metadata representation of a contour annotation
 * by looking up the annotation UIDS in the annotation state and
 * then converting those to RTSS format.
 */
export function generateRTSSFromContour(
  segmentations: Segmentation,
  options: RTSSOptions = {}
) {
  const { annotationUIDsMap } = segmentations.representationData.Contour;

  const annotations = [];

  for (const annotationSet of annotationUIDsMap.values()) {
    for (const annotationUID of annotationSet.values()) {
      const annotation = toolsAnnotation.state.getAnnotation(annotationUID);
      if (!annotation) {
        cs3dLogger.error('Unable to find an annotation for UID', annotationUID);
        continue;
      }
      annotations.push(annotation);
    }
  }

  return generateRTSSFromAnnotations(annotations, {
    ...options,
    segmentation: segmentations,
  });
}

/**
 * Representation will be either a .Labelmap or a .Contour
 */
export function generateRTSSFromRepresentation(
  segmentations: Segmentation,
  options: RTSSOptions = {}
) {
  if (segmentations.sourceRepresentation === 'Contour') {
    return generateRTSSFromContour(segmentations, options);
  }
  if (segmentations.representationData.Labelmap) {
    return generateRTSSFromLabelmap(segmentations, options);
  }
  if (segmentations.representationData.Contour) {
    return generateRTSSFromContour(segmentations, options);
  }
  throw new Error(
    `No representation available to save to RTSS: ${Object.keys(
      segmentations.representationData
    )}`
  );
}

// PS3.3 C.8.8.6: XOR applies to the entire ROI, including disjoint islands
// and slices without a hole. Markers and open lines cannot take part in it.
function normalizeContourTypes(dataset: RtssModule) {
  for (const { ContourSequence: items } of dataset.ROIContourSequence) {
    if (!items.some((c) => c.ContourGeometricType === 'CLOSEDPLANAR_XOR'))
      continue;
    for (const c of items) {
      if (
        !['CLOSED_PLANAR', 'CLOSEDPLANAR_XOR'].includes(c.ContourGeometricType)
      )
        throw new Error(
          'Cannot export markers or open lines and XOR contours in the same ROI'
        );
      c.ContourGeometricType = 'CLOSEDPLANAR_XOR';
    }
  }
}
