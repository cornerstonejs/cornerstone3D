import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types';

type RtContour =
  Types.RtssModule['ROIContourSequence'][number]['ContourSequence'][number];

/** DICOM DS is limited to 16 bytes. A fixed two-decimal rounding can close
 * a narrow keyhole, so preserve every significant digit that fits. */
export function decimalString(value: number): string {
  if (!Number.isFinite(value)) throw new Error('Invalid contour coordinate');
  let text = String(value);
  for (let digits = 15; text.length > 16; digits--)
    text = String(Number(value.toPrecision(digits)));
  return text;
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
  const type =
    closed === false
      ? 'OPEN_PLANAR'
      : holes?.length
        ? 'CLOSEDPLANAR_XOR'
        : 'CLOSED_PLANAR';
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
