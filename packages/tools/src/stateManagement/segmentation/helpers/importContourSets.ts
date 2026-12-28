import {
  cache,
  CONSTANTS,
  Enums,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { imagePlaneNormal } from '@cornerstonejs/core/utilities/getImageDataMetadata';
import { vec3 } from 'gl-matrix';
import type { Annotation } from '../../../types/AnnotationTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import getNormal3 from '../../../utilities/math/polyline/getNormal3';
import {
  meanDistance,
  PLANE_TOLERANCE_MM,
} from '../../../utilities/contourSegmentation/contourPlanes';
import { combineCoplanarContours } from './combineCoplanarContours';
import { registerAnnotation } from '../../annotationStore';
import { getEntry } from '../../records';

const { CLOSED_PLANAR, CLOSEDPLANAR_XOR, OPEN_NONPLANAR, OPEN_PLANAR, POINT } =
  Enums.ContourType;

const log = utilities.logger.toolsLog.getLogger('importContourSets');

// Report positions in the original input. Image IDs can contain private
// URLs. Collapse adjacent positions to keep large imports readable.
function contourPositions(numbers: number[]) {
  const ranges: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i];
    while (numbers[i + 1] === numbers[i] + 1) i++;
    ranges.push(
      first === numbers[i]
        ? `contour ${first}`
        : `contour ${first} through ${numbers[i]}`
    );
  }
  return ranges.join(', ');
}

/** Prepare the complete import while it can still fail without side effects.
 * Each contour gets its own reference, independently of the first viewport. */
export function prepareContourSets(mask: Segmentation): Annotation[] {
  const data = mask.representationData.Contour;
  if (!data || data.annotationUIDsMap?.size) return [];

  const planes = new Map<string, Types.ImagePlaneModule>();
  function getPlane(id: string) {
    if (!id) return;
    if (!planes.has(id)) planes.set(id, metaData.get('imagePlaneModule', id));
    return planes.get(id);
  }
  const sets = (data.geometryIds ?? []).map((id) => {
    const geometry = cache.getGeometry(id);
    if (!geometry?.data || geometry.type !== Enums.GeometryType.CONTOUR) {
      throw new Error('Unknown contour geometry ' + id);
    }
    return geometry.data as Types.IContourSet;
  });

  let frame = mask.source?.FrameOfReferenceUID;
  function includeFrame(next?: string) {
    if (!next) return;
    if (frame && frame !== next)
      throw new Error('Contours must share one frame of reference');
    frame = next;
  }
  includeFrame(data.FrameOfReferenceUID);
  includeFrame(getPlane(mask.source?.referencedImageId)?.frameOfReferenceUID);
  for (const imageId of data.referencedImageIds ?? []) {
    includeFrame(getPlane(imageId)?.frameOfReferenceUID);
  }
  for (const set of sets) {
    includeFrame(set.frameOfReferenceUID);
    for (const item of set.contours)
      includeFrame(getPlane(item.referencedImageId)?.frameOfReferenceUID);
  }
  if (!frame && !sets.length) return [];
  if (!frame)
    throw new Error(
      'A contour set or its referenced images must identify a frame of reference'
    );
  data.FrameOfReferenceUID = frame;
  mask.source = { ...mask.source, FrameOfReferenceUID: frame };

  if (!sets.length) return [];
  const groupOf = (id?: string) =>
    utilities.getImageDimensionGroup(data.referencedImageIds, id);
  const requestedGroup =
    mask.source.dimensionGroupNumber ?? groupOf(mask.source.referencedImageId);
  function slicePlane(id: string): SlicePlane | undefined {
    const plane = getPlane(id);
    const normal = imagePlaneNormal(plane);
    if (!normal || !plane?.imagePositionPatient) return;
    return { normal, offset: vec3.dot(normal, plane.imagePositionPatient) };
  }
  const candidates = new Map<string, SlicePlane & { group?: number }>();
  for (const id of data.referencedImageIds ?? []) {
    const plane = slicePlane(id);
    if (plane) candidates.set(id, { ...plane, group: groupOf(id) });
  }

  const gaps = new Map<string, number>();
  /** The distance from an image to the next slice, if known. */
  function sliceGap(id: string) {
    if (gaps.has(id)) return gaps.get(id);
    const named = candidates.get(id);
    let gap = Infinity;
    for (const { normal, offset } of named ? candidates.values() : []) {
      if (Math.abs(vec3.dot(normal, named.normal)) < 1 - CONSTANTS.EPSILON)
        continue;
      const distance = Math.abs(offset - named.offset);
      if (distance > PLANE_TOLERANCE_MM) gap = Math.min(gap, distance);
    }
    gaps.set(id, gap);
    return gap;
  }
  /** Whether a contour lies on an image, up to the rounding of its numbers.
   * Whole tenths of a millimetre can be 0.09 mm off a tilted slice. Accept that
   * only while it is too little to be mistaken for the next slice. */
  function isOnImage(id: string, points: Types.Point3[]) {
    const plane = candidates.get(id) ?? slicePlane(id);
    if (!plane) return false;
    if (contains(plane, points)) return true;
    const reach = reachOfTenths(plane.normal);
    return (
      contains(plane, points, reach) &&
      inWholeTenths(points) &&
      2 * reach < sliceGap(id)
    );
  }
  /** The only image of a phase, if any, that a contour can lie on. */
  function onlyImage(points: Types.Point3[], group?: number) {
    let imageId: string;
    for (const [id, candidate] of candidates) {
      if (candidate.group !== group || !isOnImage(id, points)) continue;
      if (imageId) return;
      imageId = id;
    }
    return imageId;
  }

  // Two images from different phases can occupy the very same plane.
  // Ties are unresolved regardless of the order of the reference list.
  function closest(point: Types.Point3, normal: Types.Point3) {
    if (!normal) return;
    let imageId: string;
    let best = Infinity;
    for (const [id, candidate] of candidates) {
      if (
        requestedGroup !== undefined &&
        candidate.group !== undefined &&
        candidate.group !== requestedGroup
      )
        continue;
      if (Math.abs(vec3.dot(normal, candidate.normal)) < 1 - CONSTANTS.EPSILON)
        continue;
      const distance = Math.abs(
        vec3.dot(point, candidate.normal) - candidate.offset
      );
      if (distance < best - CONSTANTS.EPSILON) {
        imageId = id;
        best = distance;
      } else if (Math.abs(distance - best) <= CONSTANTS.EPSILON) {
        imageId = undefined;
      }
    }
    return imageId;
  }

  const corrected: number[] = [];
  const unresolved: number[] = [];
  let contourNumber = 0;
  function verifyReference(id: string, points: Types.Point3[]) {
    const named = candidates.get(id);
    if (!named || points.length < 3) return id;
    if (isOnImage(id, points)) return id;
    // A nearest neighbour is not evidence against an explicit reference.
    // Correct it only if *all* vertices fit exactly one same-phase plane.
    const replacement = onlyImage(points, named.group);
    (replacement ? corrected : unresolved).push(contourNumber);
    return replacement ?? id;
  }

  /** The plane of the image of a contour, if the contour lies on it. */
  function imageOf(record: Annotation) {
    const id = record.metadata.referencedImageId;
    return id && isOnImage(id, verticesOf(record)) ? slicePlane(id) : undefined;
  }

  const records: Annotation[] = [];
  const encodings = new Map<number, boolean>();
  const xor = new Map<number, Annotation[]>();
  for (const set of sets) {
    const { segmentIndex } = set;
    const segment = mask.segments[segmentIndex];
    if (!segment || !segmentIndex)
      throw new Error('Unknown contour segment ' + segmentIndex);
    // ContourSet supplies a synthetic color even when the file has none.
    // Preserve only explicit segment colors supplied by the importer.
    for (const item of set.contours) {
      contourNumber++;
      const points = item.points.map((p) => [...p] as Types.Point3);
      if (!points.length) continue;
      const viewPlaneNormal = contourNormal(points);
      const parity = item.type === CLOSEDPLANAR_XOR;
      const open = [POINT, OPEN_PLANAR, OPEN_NONPLANAR].includes(item.type);
      let { referencedImageId } = item;
      let fitting: string;
      // A non-planar line crosses slices, so no image contains all of it.
      if (item.type !== OPEN_NONPLANAR) {
        if (referencedImageId)
          referencedImageId = verifyReference(referencedImageId, points);
        // The normal of a small ring in whole tenths does not tell its slice.
        // Its vertices do, if they fit a single one.
        else if (!open && inWholeTenths(points))
          fitting = onlyImage(points, requestedGroup);
        // The explicit reference on a coplanar outer ring is more reliable
        // than a nearest-image guess for a small (possibly rounded) hole.
        if (!referencedImageId && !parity)
          referencedImageId = fitting ?? closest(points[0], viewPlaneNormal);
      }
      const dimensionGroupNumber = requestedGroup ?? groupOf(referencedImageId);
      if (encodings.has(segmentIndex) && encodings.get(segmentIndex) !== parity)
        throw new Error(
          'Cannot mix CLOSEDPLANAR_XOR with other contour types in the same ROI'
        );
      encodings.set(segmentIndex, parity);
      if (parity && !xor.has(segmentIndex)) xor.set(segmentIndex, []);
      const record: Annotation = {
        annotationUID: utilities.uuidv4(),
        collectionId: mask.collectionId,
        data: {
          contour: {
            closed: !open,
            ...(open && { geometricType: item.type }),
            polyline: points,
          },
          segmentation: { segmentationId: mask.segmentationId, segmentIndex },
          // An open contour draws the end that is active.
          handles: open ? { activeHandleIndex: null } : {},
        },
        highlighted: false,
        invalidated: false,
        isLocked: false,
        isVisible: true,
        metadata: {
          ...mask.source,
          toolName: 'PlanarFreehandContourSegmentationTool',
          referencedImageId,
          viewPlaneNormal,
          dimensionGroupNumber,
        },
      };
      if (parity) {
        // Rings on their own slice combine exactly. The plane of the others is
        // that of their largest ring.
        settle(record, imageOf(record) ?? slicePlane(fitting));
        xor.get(segmentIndex).push(record);
        continue;
      }
      // Every other geometric type keeps the coordinates of the file.
      if (item.type === CLOSED_PLANAR)
        settle(record, imageOf(record) ?? measuredPlane(record));
      records.push(record);
    }
  }
  const settled = records.length;
  for (const rings of xor.values()) {
    // The usual fully referenced import needs no geometric search across
    // slices or phases. Still check plane membership within each image.
    if (rings.every((ring) => ring.metadata.referencedImageId)) {
      for (const frame of byReference(rings).values()) {
        for (const plane of xorPlanes(frame)) {
          records.push(...combineCoplanarContours(plane, 'xor'));
        }
      }
      continue;
    }
    for (const plane of xorPlanes(rings)) {
      const byImage = byReference(plane);
      const unnamed = byImage.get(undefined);
      if (unnamed && byImage.size <= 2) {
        // Only infer a common source if there is at most one explicit
        // reference. Coincident phases can have identical world geometry.
        byImage.delete(undefined);
        const first = plane[0];
        const id =
          byImage.keys().next().value ??
          closest(
            first.data.contour.polyline[0],
            first.metadata.viewPlaneNormal
          );
        const group = requestedGroup ?? groupOf(id);
        for (const item of unnamed) {
          item.metadata.referencedImageId = id;
          item.metadata.dimensionGroupNumber = group;
        }
        // Preserve largest-first order for the plane used in clipping.
        byImage.set(id, plane);
      }
      for (const group of byImage.values()) {
        records.push(...combineCoplanarContours(group, 'xor'));
      }
    }
  }
  for (const record of records.slice(settled))
    settle(record, imageOf(record) ?? measuredPlane(record));
  if (corrected.length || unresolved.length) {
    const messages = ['Contours outside their referenced images.'];
    if (corrected.length)
      messages.push(
        `Corrected ${corrected.length} using a unique coplanar image in the same phase (${contourPositions(corrected)}).`
      );
    if (unresolved.length)
      messages.push(
        `Kept ${unresolved.length} unresolved references without a unique same-phase match (${contourPositions(unresolved)}).`
      );
    log.warn(messages.join(' '));
  }
  return records;
}

function byReference(rings: Annotation[]) {
  const groups = new Map<string | undefined, Annotation[]>();
  for (const ring of rings) {
    const id = ring.metadata.referencedImageId;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(ring);
  }
  return groups;
}

type SlicePlane = { normal: Types.Point3; offset: number };

function contains(
  { normal, offset }: SlicePlane,
  points: Types.Point3[],
  tolerance = PLANE_TOLERANCE_MM
) {
  return points.every(
    (p) => Math.abs(vec3.dot(normal, p) - offset) <= tolerance
  );
}

/** How far rounding to tenths can take a vertex off a slice: half a step along
 * each axis, and 0.002 mm for the rounded position and direction of the image. */
const reachOfTenths = ([x, y, z]: Types.Point3) =>
  0.05 * (Math.abs(x) + Math.abs(y) + Math.abs(z)) + 0.002;

const inWholeTenths = (points: Types.Point3[]) =>
  points.every((p) =>
    p.every((v) => Math.abs(10 * v - Math.round(10 * v)) < 1e-3)
  );

const verticesOf = ({ data: { contour } }: Annotation) =>
  [contour.polyline, ...(contour.holes ?? []).map((h) => h.polyline)].flat();

/** The plane of a contour itself. A ring that does not fit it is not rounded
 * but bent, or belongs elsewhere. */
function measuredPlane(record: Annotation): SlicePlane | undefined {
  const { polyline } = record.data.contour;
  const normal = record.metadata.viewPlaneNormal;
  if (!normal) return;
  const plane = { normal, offset: meanDistance(polyline, normal) };
  if (contains(plane, verticesOf(record))) return plane;
}

/** Put the rounded vertices of a closed contour exactly on their slice, along
 * its normal, so that its shape on the slice stays. These are the copies that
 * the import made. Without a plane the contour keeps its coordinates. */
function settle(record: Annotation, plane?: SlicePlane) {
  const { data, metadata } = record;
  if (!plane || data.contour.polyline.length < 3) return;
  for (const p of verticesOf(record))
    vec3.scaleAndAdd(
      p,
      p,
      plane.normal,
      plane.offset - vec3.dot(plane.normal, p)
    );
  metadata.viewPlaneNormal = displayNormal(plane.normal);
}

// RT coordinates rounded to hundredths of a millimetre give a small ring a
// noisier normal than its enclosing contour. Test all vertices against one
// measured plane.
function xorPlanes(rings: Annotation[]) {
  const result: Annotation[][] = [];
  const planes: {
    normal: Types.Point3;
    offset: number;
    rings: Annotation[];
  }[] = [];
  const ordered = rings
    .map((ring) => {
      const points = ring.data.contour.polyline;
      const extent = points.reduce(
        (max, p) => Math.max(max, vec3.squaredDistance(points[0], p)),
        0
      );
      return { ring, points, extent };
    })
    .sort((a, b) => b.extent - a.extent);
  for (const { ring, points } of ordered) {
    const normal = ring.metadata.viewPlaneNormal;
    if (!normal) throw new Error('Expected coplanar contour points');
    const match = planes.find(
      (plane) =>
        Math.abs(vec3.dot(normal, plane.normal)) > 0.9999 &&
        contains(plane, points)
    );
    if (match) {
      match.rings.push(ring);
      continue;
    }
    // A rounded vertex can be off the true plane in all three axes.
    // Average the projections to anchor the plane at the ring centroid
    // without widening the tolerance between distinct slices.
    const offset = meanDistance(points, normal);
    if (!contains({ normal, offset }, points))
      throw new Error('Expected coplanar contour points');
    const group = [ring];
    planes.push({ normal, offset, rings: group });
    result.push(group);
  }
  return result;
}

/** Part of initial registration, including when the supplied mask is read-only. */
export function registerContourSets(records: Annotation[]) {
  for (const item of records) {
    const owner = getEntry(
      item.data.segmentation as { segmentationId: string; segmentIndex: number }
    );
    registerAnnotation(item, owner);
  }
}

function contourNormal(points: Types.Point3[]): Types.Point3 | undefined {
  if (points.length < 3) return;
  const [x, y, z] = getNormal3(points);
  const normal: Types.Point3 = [x, y, z];
  if (!vec3.length(normal)) return;
  return displayNormal(normal);
}

/** Choose a consistent sign for rendering, but keep the measured plane. A
 * small angular error can put distant vertices outside the region tolerance. */
function displayNormal(normal: Types.Point3): Types.Point3 {
  const nearest = ['axial', 'sagittal', 'coronal']
    .map(
      (key): Types.Point3 => CONSTANTS.MPR_CAMERA_VALUES[key].viewPlaneNormal
    )
    .reduce((a, b) =>
      Math.abs(vec3.dot(a, normal)) > Math.abs(vec3.dot(b, normal)) ? a : b
    );
  if (vec3.dot(nearest, normal) >= 0) return normal;
  const [x, y, z] = normal;
  return [-x, -y, -z];
}
