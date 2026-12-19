import { CONSTANTS, utilities, type Types } from '@cornerstonejs/core';
import {
  PlanarFreehandContourSegmentationTool,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import type { RawContourData } from '../contourComputationStrategies';
import { vec3 } from 'gl-matrix';
import { createContourRegions } from '@cornerstonejs/tools/utilities/contours/createContourRegions';

type SliceClippingPlanes = ReturnType<
  typeof utilities.getSlicesClippingPlanes
>[number];

/**
 * The slice of a viewport whose slab holds a point: the point lies on or
 * between the two clipping planes of the slice, to `CONSTANTS.EPSILON`. The
 * worker cuts a surface midway between the two planes of each slice, so the
 * contour of a slice lies inside its slab.
 *
 * @param slicesClippingPlanes - The planes of each slice of the viewport, by
 * `utilities.getSlicesClippingPlanes`.
 * @param point - A world point of a contour.
 * @returns The slice, or undefined for a point on no slice.
 */
function getSliceOfPoint(
  slicesClippingPlanes: SliceClippingPlanes[],
  point: Types.Point3
): SliceClippingPlanes | undefined {
  const fromOrigin = vec3.create();

  return slicesClippingPlanes.find(({ planes }) =>
    planes.every(
      ({ normal, origin }) =>
        vec3.dot(vec3.sub(fromOrigin, point, origin), normal) >=
        -CONSTANTS.EPSILON
    )
  );
}

/**
 * The points of a contour moved along the normal of its slice onto the plane
 * of the slice, midway between its two clipping planes. The view reference of
 * a slice holds points on that plane, where a stack viewport looks for them.
 * A cut of the worker already lies there, but a contour of other cuts may lie
 * anywhere in the slab.
 *
 * @param slice - The slice of the contour, by `getSliceOfPoint`.
 * @param polyline - The points of the contour.
 * @returns The points on the plane of the slice.
 */
function movePolylineOntoSlice(
  { planes }: SliceClippingPlanes,
  polyline: Types.Point3[]
): Types.Point3[] {
  const [{ normal, origin }, { origin: otherOrigin }] = planes;
  const sliceCenter = vec3.lerp(vec3.create(), origin, otherOrigin, 0.5);
  const offset = vec3.dot(
    vec3.sub(vec3.create(), polyline[0], sliceCenter),
    normal
  );

  return polyline.map(
    (point) =>
      vec3.scaleAndAdd(vec3.create(), point, normal, -offset) as Types.Point3
  );
}

/**
 * Build unsaved annotations for cuts on the viewport's planes. A region
 * owns its holes. Open lines stay open. To store an independent copy, call
 * annotation.state.addAnnotations with the returned records.
 */
export function createContourAnnotations(
  cuts: RawContourData,
  {
    viewport,
    segmentationId,
  }: { viewport: Types.IViewport; segmentationId: string }
): ToolTypes.Annotation[] {
  if (!cuts.size || !viewport?.getViewReference()?.viewPlaneNormal) return [];
  const planes = utilities.getSlicesClippingPlanes(viewport);
  if (!planes?.length) return [];

  const annotations: ToolTypes.Annotation[] = [];
  for (const [segmentIndex, cells] of cuts) {
    const rings: ToolTypes.Annotation[] = [];
    for (const { points, lines, numberOfCells } of cells) {
      let offset = 0;
      for (let i = 0; i < numberOfCells && offset < lines.length; i++) {
        const count = lines[offset++];
        if (
          !Number.isInteger(count) ||
          count < 0 ||
          offset + count > lines.length
        )
          throw new Error('Invalid number of points in contour cut');
        const polyline: Types.Point3[] = [];
        for (let j = 0; j < count; j++) {
          const pos = lines[offset++] * 3;
          if (!Number.isInteger(pos) || pos < 0 || pos + 2 >= points.length)
            throw new Error('Invalid point in contour cut');
          polyline.push([points[pos], points[pos + 1], points[pos + 2]]);
        }
        if (polyline.length < 2) continue;
        // A VTK polyline repeats the first point to close a loop.
        const first = polyline[0];
        const closed = vec3.exactEquals(first, polyline[polyline.length - 1]);
        if (closed) {
          polyline.pop();
          if (polyline.length < 3) continue;
        }
        const slice = getSliceOfPoint(planes, first);
        if (!slice) continue;
        const { normal } = slice.planes[0];
        const depth = vec3.dot(normal, first);
        // The same world coordinates may have come from a different view.
        if (
          polyline.some(
            (point) => Math.abs(vec3.dot(normal, point) - depth) > 0.001
          )
        )
          continue;
        const onSlice = movePolylineOntoSlice(slice, polyline);
        const reference = viewport.getViewReference({
          sliceIndex: slice.sliceIndex,
          points: onSlice,
        });
        if (!reference) continue;
        const record: ToolTypes.Annotation = {
          annotationUID: utilities.uuidv4(),
          data: {
            contour: { closed, polyline: onSlice },
            segmentation: { segmentationId, segmentIndex },
            handles: {},
          },
          highlighted: false,
          autoGenerated: false,
          invalidated: false,
          metadata: {
            toolName: PlanarFreehandContourSegmentationTool.toolName,
            ...reference,
          },
        };
        if (closed) rings.push(record);
        else annotations.push(record);
      }
    }
    annotations.push(...createContourRegions(rings));
  }
  return annotations;
}
