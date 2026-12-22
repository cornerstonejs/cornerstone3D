import { Enums, type Types } from '@cornerstonejs/core';
import type { Annotation, Contour } from '../../types';

type RtContour =
  Types.RtssModule['ROIContourSequence'][number]['ContourSequence'][number];

/** Two decimals can close a narrow keyhole. Four keep it, and also keep the
 * outline of an oblique series below 64 KB, where writers must switch from DS
 * to UN and common readers no longer return numbers. DS allows 16 bytes. */
export function decimalString(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Invalid contour coordinate');
  let text = String(Number(value.toFixed(4)));
  for (let digits = 15; text.length > 16; digits--)
    text = String(Number(value.toPrecision(digits)));
  return text;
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
      if (!points.length) throw new Error('Empty contour');
      // Closed planar data has an implicit final edge.
      const repeated =
        closed !== false &&
        points.length > 1 &&
        points[0].every((x, i) => x === points.at(-1)[i]);
      const count = points.length - Number(repeated);
      const data: string[] = [];
      for (let i = 0; i < count; i++)
        for (const value of points[i]) data.push(decimalString(value));
      return {
        NumberOfContourPoints: count,
        ...(image && { ContourImageSequence: image }),
        ContourGeometricType: type,
        ContourData: data,
      };
    }
  );
  return sequence.length === 1 ? sequence[0] : sequence;
}
