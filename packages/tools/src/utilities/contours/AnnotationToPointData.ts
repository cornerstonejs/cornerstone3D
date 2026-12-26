import type { Annotation, SegmentTarget } from '../../types';
import { createContourRegions } from './createContourRegions';
import type { Types } from '@cornerstonejs/core';

import { contourData, contourSequence, decimalString } from './rtContour';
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
  static contourData = contourData;
  /** For applications that write items of a ContourSequence themselves. */
  static decimalString = decimalString;
  static TOOL_NAMES: Record<string, ContourSequenceProvider> = {};

  constructor() {
    // empty
  }

  /** @internal A single hole makes the entire ROI use XOR. Union the
   * independent filled regions on every affected plane before emitting
   * boundaries, or an overlap would become a second, unintended hole.
   * The export must never modify the original annotations. */
  static prepareContours(
    annotations: readonly Annotation[]
  ): readonly Annotation[] {
    if (!annotations.some((item) => item.data.contour?.holes?.length))
      return annotations;
    const bySegment = new Map<string, Annotation[]>();
    const others: Annotation[] = [];
    for (const item of annotations) {
      const owner = item.data.segmentation as SegmentTarget | undefined;
      if (!owner || !item.data.contour || item.data.contour.closed === false) {
        others.push(item);
        continue;
      }
      const key = JSON.stringify([owner.segmentationId, owner.segmentIndex]);
      if (!bySegment.has(key)) bySegment.set(key, []);
      bySegment.get(key).push(item);
    }
    for (const records of bySegment.values()) {
      const combine =
        records.length > 1 &&
        records.some((item) => item.data.contour.holes?.length);
      others.push(
        ...(combine ? createContourRegions(records, 'union') : records)
      );
    }
    return others;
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
