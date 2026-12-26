import { Enums, utilities, type Types } from '@cornerstonejs/core';
import type { Annotation, Contour } from '../../types';

const log = utilities.logger.toolsLog.getLogger('rtContour');

type RtContour =
  Types.RtssModule['ROIContourSequence'][number]['ContourSequence'][number];

/** The longest value in bytes that a file with explicit VRs can store as DS. */
const LONGEST_DS = 0xfffe;
/** The last digit of a written coordinate. */
const LAST_DIGIT_MM = 1e-4;

/** Two decimals can close a narrow keyhole. Four keep it, and also keep most
 * outlines of an oblique series within LONGEST_DS. DS allows 16 bytes. */
export function decimalString(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Invalid contour coordinate');
  let text = String(Number(value.toFixed(4)));
  for (let digits = 15; text.length > 16; digits--)
    text = String(Number(value.toPrecision(digits)));
  return text;
}

/**
 * The written points of a contour. A longer value than LONGEST_DS is fine in a
 * file with implicit VRs. With explicit VRs, which archives often convert to, it
 * must be UN, and common readers then return bytes instead of numbers. So a
 * closed contour of that size leaves out the points inside its straight runs,
 * which do not change its shape. Every other contour keeps all of its points.
 */
export function contourData(points: Types.Point3[], closed = true) {
  if (!points.length) throw new Error('Empty contour');
  // Closed planar data has an implicit final edge.
  const repeated =
    closed &&
    points.length > 1 &&
    points[0].every((x, i) => x === points.at(-1)[i]);
  let written = repeated ? points.slice(0, -1) : points;
  let data = decimalStrings(written);
  if (closed && valueLength(data) > LONGEST_DS) {
    written = withoutStraightRuns(written);
    data = decimalStrings(written);
  }
  if (valueLength(data) > LONGEST_DS)
    log.warn(
      `A contour of ${written.length} points takes ${valueLength(data)} bytes. ` +
        `A file with explicit VRs can store ${LONGEST_DS} bytes as DS. ` +
        'It must store this contour as UN, which some programs do not read.'
    );
  return { NumberOfContourPoints: written.length, ContourData: data };
}

function decimalStrings(points: Types.Point3[]) {
  const data: string[] = [];
  for (const point of points)
    for (const value of point) data.push(decimalString(value));
  return data;
}

const valueLength = (data: string[]) =>
  data.reduce((sum, text) => sum + text.length + 1, -1);

/** Drop the points that lie on the line between the points that stay, to the
 * last written digit and in space: a point beside the slice stays too. */
function withoutStraightRuns(ring: Types.Point3[]) {
  const stays = new Uint8Array(ring.length);
  const runs = [[0, ring.length - 1]];
  while (runs.length) {
    const [start, end] = runs.pop();
    stays[start] = stays[end] = 1;
    let farthest = LAST_DIGIT_MM ** 2;
    let corner: number;
    for (let i = start + 1; i < end; i++) {
      const distance = squaredDistanceToEdge(ring[i], ring[start], ring[end]);
      if (distance <= farthest) continue;
      farthest = distance;
      corner = i;
    }
    if (corner) runs.push([start, corner], [corner, end]);
  }
  return ring.filter((_, i) => stays[i]);
}

function squaredDistanceToEdge(
  [px, py, pz]: Types.Point3,
  [ax, ay, az]: Types.Point3,
  [bx, by, bz]: Types.Point3
) {
  const [ux, uy, uz] = [bx - ax, by - ay, bz - az];
  const [vx, vy, vz] = [px - ax, py - ay, pz - az];
  const along = (ux * vx + uy * vy + uz * vz) / (ux * ux + uy * uy + uz * uz);
  // Both ends can be one point of a ring that touches itself.
  const t = Math.min(1, Math.max(0, along || 0));
  return (vx - t * ux) ** 2 + (vy - t * uy) ** 2 + (vz - t * uz) ** 2;
}

/** An imported marker or open line keeps its type, unless an edit closed it or
 * added points to a marker. */
function contourType(contour: Contour): Enums.ContourType {
  const { polyline, holes, closed, geometricType } = contour;
  const { ContourType } = Enums;
  const marker = polyline.length === 1;
  if (
    closed === false &&
    geometricType &&
    (marker || geometricType !== ContourType.POINT)
  )
    return geometricType;
  if (marker) return ContourType.POINT;
  if (closed === false) return ContourType.OPEN_PLANAR;
  return holes?.length
    ? ContourType.CLOSEDPLANAR_XOR
    : ContourType.CLOSED_PLANAR;
}

/** One item per boundary. Preserve CLOSED_PLANAR keyholes as a single ring. */
export function contourSequence(
  annotation: Annotation,
  metadataProvider
): RtContour | RtContour[] {
  const { referencedImageId } = annotation.metadata;
  const image =
    referencedImageId &&
    metadataProvider.get('ImageSopInstanceReference', referencedImageId);
  const { polyline, holes, closed } = annotation.data.contour;
  const type = contourType(annotation.data.contour);
  const sequence = [polyline, ...(holes ?? []).map((h) => h.polyline)].map(
    (points) => {
      const { NumberOfContourPoints, ContourData } = contourData(
        points,
        closed !== false
      );
      return {
        NumberOfContourPoints,
        ...(image && { ContourImageSequence: image }),
        ContourGeometricType: type,
        ContourData,
      };
    }
  );
  return sequence.length === 1 ? sequence[0] : sequence;
}
