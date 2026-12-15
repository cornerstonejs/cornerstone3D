import type { Types } from '@cornerstonejs/core';

import { contourSequence, decimalString } from './rtContour';
import { defaultSegmentColor } from '../../display/colors';
import RectangleROIStartEndThreshold from './RectangleROIStartEndThreshold';

function validateAnnotation(annotation) {
  if (!annotation?.data) {
    throw new Error('Tool data is empty');
  }

  if (
    !annotation.metadata ||
    (!annotation.metadata.referencedImageId && !annotation.data.contour)
  ) {
    throw new Error('Tool data is not associated with any imageId');
  }
}

type ContourSequence = {
  NumberOfContourPoints: number;
  ContourImageSequence?: Types.NormalModule[];
  ContourGeometricType: string;
  ContourData: string[];
};

type ContourSequenceProvider = {
  getContourSequence: (
    annotation,
    metadataProvider
  ) => ContourSequence | ContourSequence[];
};

class AnnotationToPointData {
  static decimalString = decimalString;
  static TOOL_NAMES: Record<string, ContourSequenceProvider> = {};

  constructor() {
    // empty
  }

  static convert(annotation, segment, metadataProvider) {
    validateAnnotation(annotation);

    const { toolName } = annotation.metadata;
    const toolClass =
      AnnotationToPointData.TOOL_NAMES[toolName] ??
      (annotation.data.contour && { getContourSequence: contourSequence });

    if (!toolClass) {
      throw new Error(
        `Unknown tool type: ${toolName}, cannot convert to RTSSReport`
      );
    }

    // Each toolData should become a list of contours, ContourSequence
    // contains a list of contours with their pointData, their geometry
    // type and their length.
    const sequence = toolClass.getContourSequence(annotation, metadataProvider);

    const color = (
      segment.color ?? defaultSegmentColor(segment.segmentIndex)
    ).slice(0, 3);

    return {
      ReferencedROINumber: segment.segmentIndex,
      ROIDisplayColor: color,
      ContourSequence: Array.isArray(sequence) ? sequence : [sequence],
    };
  }

  static register(toolClass) {
    AnnotationToPointData.TOOL_NAMES[toolClass.toolName] = toolClass;
  }
}

for (const toolName of [
  'RectangleROIThreshold',
  'RectangleROIStartEndThreshold',
  'CircleROIStartEndThreshold',
]) {
  AnnotationToPointData.register({
    toolName,
    getContourSequence: RectangleROIStartEndThreshold.getContourSequence,
  });
}

export default AnnotationToPointData;
