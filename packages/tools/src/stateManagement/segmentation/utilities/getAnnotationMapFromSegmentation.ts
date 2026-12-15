import type { Types } from '@cornerstonejs/core';
import { getAnnotation } from '../../annotation/annotationState';
import type * as ToolsTypes from '../../../types';

export type MapOptions = {
  segmentIndices?: number[];
  segmentationId?: string;
  viewport?: Types.IViewport;
};

export type AnnotationInfo = {
  polyline: Types.Point3[];
  isClosed: boolean;
  annotationUID: string;
  referencedImageId: string;
  holesPolyline: Types.Point3[][];
  holeIds: string[];
};

export function getAnnotationMapFromSegmentation(
  contourRepresentationData: ToolsTypes.ContourSegmentationData,
  options: MapOptions = {}
) {
  const annotationMap = contourRepresentationData.annotationUIDsMap;

  const segmentIndices = options.segmentIndices?.length
    ? options.segmentIndices
    : Array.from(annotationMap.keys());

  const annotationUIDsInSegmentMap = new Map<number, AnnotationInfo[]>();
  segmentIndices.forEach((index) => {
    const annotationUIDsInSegment = annotationMap.get(index);

    const annotations: AnnotationInfo[] = [];
    for (const uid of annotationUIDsInSegment ?? []) {
      const annotation = getAnnotation(uid);
      const contour = annotation?.data.contour;
      if (!contour) continue;
      const holes = contour.holes ?? [];
      annotations.push({
        polyline: contour.polyline,
        isClosed: contour.closed,
        annotationUID: uid,
        referencedImageId: annotation.metadata.referencedImageId,
        holesPolyline: holes.map((h) => h.polyline),
        holeIds: holes.map((h) => h.holeId),
      });
    }
    annotationUIDsInSegmentMap.set(index, annotations);
  });

  return { segmentIndices, annotationUIDsInSegmentMap };
}
