import type { Types } from '@cornerstonejs/core';
import { state } from '../../stateManagement/annotation';
import RectangleROIStartEndThresholdTool from '../../tools/segmentation/RectangleROIStartEndThresholdTool';
import RectangleROIThresholdTool from '../../tools/segmentation/RectangleROIThresholdTool';

import { rejectChange } from '../../stateManagement/records';
import thresholdVolumeByRange, {
  type ThresholdRangeOptions,
} from './thresholdVolumeByRange';
import getBoundsIJKFromRectangleAnnotations from '../rectangleROITool/getBoundsIJKFromRectangleAnnotations';
import type { ThresholdInformation } from './utilities';

export type ThresholdOptions = Omit<ThresholdRangeOptions, 'boundsIJK'> & {
  /** Number of slices to include before and after a 2D rectangle. */
  numSlicesToProject?: number;
};

export type AnnotationForThresholding = {
  data: {
    handles: {
      points: Types.Point3[];
    };
    cachedStats?: {
      projectionPoints?: Types.Point3[][];
    };
  };
};

/** Threshold inside the bounding box of all selected rectangles. */
function rectangleROIThresholdVolumeByRange(
  annotationUIDs: string[],
  segmentationVolume: Types.IImageVolume,
  thresholdVolumeInformation: ThresholdInformation[],
  options: ThresholdOptions
): Types.IImageVolume | false {
  const annotations = annotationUIDs.map((uid) => state.getAnnotation(uid));
  if (!annotations.length || annotations.some((item) => !item)) {
    return rejectChange(
      'noTarget',
      { segmentationId: options.segmentationId },
      options.viewport
    );
  }
  _validateAnnotations(annotations);
  const boundsIJK = getBoundsIJKFromRectangleAnnotations(
    annotations,
    segmentationVolume,
    options
  );
  return thresholdVolumeByRange(
    segmentationVolume,
    thresholdVolumeInformation,
    { ...options, boundsIJK }
  );
}

function _validateAnnotations(annotations) {
  const validToolNames = [
    RectangleROIThresholdTool.toolName,
    RectangleROIStartEndThresholdTool.toolName,
  ];

  for (const annotation of annotations) {
    const name = annotation.metadata.toolName;
    if (!validToolNames.includes(name)) {
      throw new Error(
        'rectangleROIThresholdVolumeByRange only supports RectangleROIThreshold and RectangleROIStartEndThreshold annotations'
      );
    }
  }
}

export default rectangleROIThresholdVolumeByRange;
