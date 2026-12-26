import { EPSILON } from '../constants';
import type { Point3 } from '../types';

/**
 * @internal The slice on display of a planar viewport as a part of the
 * world, for the library itself: the plane of the slice, through `point`
 * and across `normal` (the view plane normal, of unit length), and how far
 * the slice reaches from that plane along the normal, `below` towards
 * `-normal` and `above` towards `normal`, in millimetres.
 *
 * Each side reaches half the distance to the next slice on that side: to the
 * neighbouring image in the plane of the images, half the scroll step in a
 * plane across them. So the slices of a view share no point and leave none
 * out, as in 3D Slicer. A point at signed distance `d` from the plane belongs
 * to the slice when `-below <= d < above` (`isDepthInSliceBand`): a point
 * halfway between two slices belongs to the slice beyond it along the normal.
 *
 * `byImage` is true when the slice cannot be told from the other images of
 * the viewport by its place: its image has no position of its own, or a
 * neighbouring image lies at the same position, as the frames of a cine do.
 */
export type SliceBand = {
  FrameOfReferenceUID?: string;
  point: Point3;
  normal: Point3;
  below: number;
  above: number;
  byImage?: boolean;
};

/**
 * @internal The name of the member of a planar viewport that gives the
 * slice band of the slice on display. It is a `string`, not a literal type,
 * so that TypeScript leaves the member out of the declarations: at run time
 * it is `getSliceBand`, which the tools package reads with `readSliceBand`.
 */
export const SLICE_BAND_MEMBER: string = 'getSliceBand';

type SliceBandReader = () => SliceBand | undefined;

/**
 * @internal The slice band of the slice on display of a viewport, or
 * undefined for a viewport that has none: one that is not planar, or that
 * shows nothing yet.
 *
 * @param viewport - The viewport.
 * @returns The slice band.
 */
export function readSliceBand(viewport: unknown): SliceBand | undefined {
  const reader = (viewport as Record<string, unknown> | undefined)?.[
    SLICE_BAND_MEMBER
  ];

  return typeof reader === 'function'
    ? (reader as SliceBandReader).call(viewport)
    : undefined;
}

/**
 * @internal The signed distance of a point from the plane of a slice band,
 * along its normal.
 */
export function getSliceBandDepth(
  band: Pick<SliceBand, 'point' | 'normal'>,
  point: Point3 | number[]
): number {
  const { point: origin, normal } = band;

  return (
    (point[0] - origin[0]) * normal[0] +
    (point[1] - origin[1]) * normal[1] +
    (point[2] - origin[2]) * normal[2]
  );
}

/**
 * Each edge of a band moves towards `-normal` by this part of its distance
 * from the plane, so that rounding cannot place a point that lies halfway
 * between two slices on both of them or on neither. The two slices meet at
 * the same distance, half the distance between them, so their edges move
 * together. The slice grid of a volume counts by the same edges
 * (`getNearestGridSlice`), so the slice that a view is on is the one whose
 * band holds its focal point.
 */
export const EDGE_TOLERANCE = EPSILON;

/** The lower edge of a band, a distance from its plane along its normal. */
function getLowerEdge(band: Pick<SliceBand, 'below'>): number {
  return -band.below * (1 + EDGE_TOLERANCE);
}

/** The upper edge of a band, which the band does not hold. */
function getUpperEdge(band: Pick<SliceBand, 'above'>): number {
  return band.above * (1 - EDGE_TOLERANCE);
}

/**
 * @internal Whether a signed distance from the plane of a band lies within
 * the band: `-below <= depth < above`.
 */
export function isDepthInSliceBand(
  band: Pick<SliceBand, 'below' | 'above'>,
  depth: number
): boolean {
  return depth >= getLowerEdge(band) && depth < getUpperEdge(band);
}

/**
 * @internal Whether a range of signed distances from the plane of a band,
 * from `min` to `max`, has a part within the band.
 */
export function isDepthRangeInSliceBand(
  band: Pick<SliceBand, 'below' | 'above'>,
  min: number,
  max: number
): boolean {
  return min < getUpperEdge(band) && max >= getLowerEdge(band);
}

/**
 * @internal Whether a point lies within a slice band.
 */
export function isPointInSliceBand(
  band: SliceBand,
  point: Point3 | number[]
): boolean {
  return isDepthInSliceBand(band, getSliceBandDepth(band, point));
}
