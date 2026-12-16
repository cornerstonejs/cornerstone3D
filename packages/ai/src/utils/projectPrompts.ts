import { metaData, type Types } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';
import { vec3 } from 'gl-matrix';

/** Project onto the destination plane before navigating. A referenced
 * image can have a different orientation from the current image. */
export function projectPrompts(
  prompts: ToolTypes.Annotation[],
  reference: Types.ViewReference,
  imageId?: string
) {
  const plane = imageId && metaData.get('imagePlaneModule', imageId);
  const origin = plane?.imagePositionPatient ?? reference.cameraFocalPoint;
  const normal =
    plane?.rowCosines && plane?.columnCosines
      ? vec3.cross(vec3.create(), plane.rowCosines, plane.columnCosines)
      : reference.viewPlaneNormal;
  if (!origin || !normal || !vec3.squaredLength(normal)) return [];
  const unit = vec3.normalize(vec3.create(), normal);
  const records = structuredClone(prompts);
  for (const record of records) {
    Object.assign(record.metadata, reference, {
      referencedImageId: reference.referencedImageId,
      referencedImageURI: reference.referencedImageURI,
      displaySetId: reference.displaySetId,
      dimensionGroupNumber: reference.dimensionGroupNumber,
      volumeId: reference.volumeId,
      viewPlaneNormal: Array.from(unit),
      cameraFocalPoint: Array.from(origin),
    });
    if (imageId) {
      record.metadata.referencedImageId = imageId;
      record.metadata.referencedImageURI = undefined;
    }
    for (const point of record.data.handles.points) {
      const distance = vec3.dot(vec3.sub(vec3.create(), point, origin), unit);
      vec3.scaleAndAdd(point, point, unit, -distance);
    }
    if (record.metadata.planeRestriction) {
      record.metadata.planeRestriction.point = [
        ...record.data.handles.points[0],
      ];
    }
    record.invalidated = true;
    record.highlighted = false;
  }
  return records;
}
