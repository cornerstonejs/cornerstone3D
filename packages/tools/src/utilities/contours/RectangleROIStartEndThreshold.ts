import type { Types, metaData } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { Annotation, VolumeStats } from '../../types/AnnotationTypes';

type MetadataProvider = Pick<typeof metaData, 'get'>;

/** The three threshold tools describe one closed region on each source plane.
 * The projections are world points, so export needs no open viewport. */
export default class RectangleROIStartEndThreshold {
  static toolName = 'RectangleROIStartEndThreshold';

  static getContourSequence(record: Annotation, provider: MetadataProvider) {
    const { data, metadata } = record;
    const single = metadata.toolName === 'RectangleROIThreshold';
    const circle = metadata.toolName === 'CircleROIStartEndThreshold';
    const cached = data.cachedStats as VolumeStats;
    const planes = single
      ? [data.handles.points]
      : (cached?.projectionPoints as Types.Point3[][]);
    const imageIds = single
      ? [metadata.referencedImageId]
      : cached?.projectionPointsImageIds;
    if (!planes?.length) throw new Error('Missing threshold ROI projections');

    return planes.map((points, i) => {
      // Rectangle handles are stored by row. Walk around the perimeter.
      const ring = circle
        ? circlePoints(points, metadata.viewPlaneNormal)
        : [points[0], points[1], points[3], points[2]];
      const reference = imageReference(imageIds?.[i], provider);
      return {
        NumberOfContourPoints: ring.length,
        ...(reference && { ContourImageSequence: reference }),
        ContourGeometricType: 'CLOSED_PLANAR',
        ContourData: ring.flatMap((point) =>
          Array.from(point, (value) => value.toFixed(2))
        ),
      };
    });
  }
}

function imageReference(
  imageId: string | undefined,
  provider: MetadataProvider
) {
  if (!imageId) return;
  const reference = provider.get('ImageSopInstanceReference', imageId);
  if (reference) return reference;
  const sop = provider.get('sopCommonModule', imageId);
  if (!sop) return;
  return {
    ReferencedSOPClassUID: sop.sopClassUID,
    ReferencedSOPInstanceUID: sop.sopInstanceUID,
  };
}

/** Use the centre and the first radial handle, as the tool does when drawing. */
function circlePoints([center, edge]: Types.Point3[], normal: Types.Point3) {
  const u = vec3.subtract(vec3.create(), edge, center);
  const n = vec3.normalize(vec3.create(), normal);
  const v = vec3.cross(vec3.create(), n, u);
  if (!vec3.length(v))
    throw new Error('A threshold circle needs a positive radius');
  vec3.cross(u, v, n);
  const count = 64;
  return Array.from({ length: count }, (_, i) => {
    const angle = (i * Math.PI * 2) / count;
    return center.map(
      (value, j) => value + u[j] * Math.cos(angle) + v[j] * Math.sin(angle)
    );
  });
}
