import { metaData, type Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';

/** The voxels of an image, or of the slices of a volume. */
export type VoxelGrid = Pick<
  Types.IImageVolume,
  'dimensions' | 'direction' | 'origin' | 'spacing'
>;

type Outline = {
  polyline: Types.Point3[];
  isClosed?: boolean;
  referencedImageId?: string;
  dimensionGroupNumber?: number;
};

// 5.x wrote two decimals, which moves a point by up to 0.0087 mm.
const ROUNDING_MM = 0.01;

/**
 * The contours of one segment that enclose a region. An open contour, such as
 * the centre line of a vessel, encloses nothing.
 *
 * Files of Cornerstone 5.x are the exception. It wrote a mask that touches the
 * first or last row of the image as OPEN_PLANAR pieces of its outline, and
 * filled every piece on import. Those pieces still count as regions, or the
 * segment would lose voxels.
 *
 * The display and every conversion share this answer, so the fill on the screen
 * and the mask agree.
 *
 * @param contours - All contours of the segment. A piece is recognized by the
 * pieces that it joins, so do not split them by slice before. Pieces of
 * different phases of a 4D series do not join.
 * @param grids - The voxel grids that the contours can come from, besides the
 * images that they name.
 */
export function regionContours<T extends Outline>(
  contours: T[],
  grids: VoxelGrid[] = []
): T[] {
  const open = contours.filter((contour) => contour.isClosed === false);
  if (!open.length) return contours;
  const voxels = [...imageGrids(open), ...grids];
  const phases = new Set(open.map((c) => c.dimensionGroupNumber));
  // A contour without a phase belongs to every phase.
  if (phases.size > 1) phases.delete(undefined);
  const pieces = new Set<T>();
  for (const phase of phases) {
    const ofPhase = open.filter(
      ({ dimensionGroupNumber: own }) => own === undefined || own === phase
    );
    for (const piece of borderPieces(ofPhase, voxels)) pieces.add(piece);
  }
  return contours.filter((c) => c.isClosed !== false || pieces.has(c));
}

type Piece<T> = {
  contour: T;
  start: string;
  end: string;
  startsAtBorder: boolean;
  endsAtBorder: boolean;
};

/**
 * The 5.x tracer went from voxel centre to voxel centre. It broke an outline
 * where the outline left the image, and where it had begun to trace. So its
 * pieces join end to start, and lead from the first or last row of the image
 * to the first or last row. A line that somebody drew does not.
 */
function borderPieces<T extends Outline>(
  open: T[],
  grids: VoxelGrid[]
): Set<T> {
  const pieces = open
    .map((contour) => tracedPiece(contour, grids))
    .filter(Boolean);
  const fromBorder = follow(
    pieces.filter((piece) => piece.startsAtBorder),
    pieces,
    'end',
    'start'
  );
  const toBorder = follow(
    fromBorder.filter((piece) => piece.endsAtBorder),
    fromBorder,
    'start',
    'end'
  );
  return new Set(toBorder.map((piece) => piece.contour));
}

/** The first pieces and all that join them, directly or through others. */
function follow<T>(
  first: Piece<T>[],
  pieces: Piece<T>[],
  from: 'start' | 'end',
  to: 'start' | 'end'
): Piece<T>[] {
  const joining = new Map<string, Piece<T>[]>();
  for (const piece of pieces) {
    if (!joining.has(piece[to])) joining.set(piece[to], []);
    joining.get(piece[to]).push(piece);
  }
  const reached = new Set(first);
  // The loop also visits the pieces that it adds.
  for (const piece of reached)
    for (const next of joining.get(piece[from]) ?? []) reached.add(next);
  return [...reached];
}

function tracedPiece<T extends Outline>(
  contour: T,
  grids: VoxelGrid[]
): Piece<T> | undefined {
  const { polyline } = contour;
  if (!(polyline?.length > 1)) return;
  for (const grid of grids) {
    const rows = tracedRows(polyline, grid);
    if (!rows) continue;
    const atBorder = (row: number) =>
      row === 0 || row === grid.dimensions[1] - 1;
    return {
      contour,
      start: polyline[0].join(),
      end: polyline.at(-1).join(),
      startsAtBorder: atBorder(rows[0]),
      endsAtBorder: atBorder(rows[1]),
    };
  }
}

/** The rows of the first and the last point, if every point is a voxel centre
 * next to the one before. The depth does not matter: 5.x put the slices of an
 * uneven series at even distances, away from their images. */
function tracedRows(
  polyline: Types.Point3[],
  { dimensions, origin, direction, spacing }: VoxelGrid
): [number, number] | undefined {
  let first: number;
  let previous: number[];
  for (const point of polyline) {
    const voxel: number[] = [];
    for (const axis of [0, 1]) {
      let distance = 0;
      for (let i = 0; i < 3; i++)
        distance += (point[i] - origin[i]) * direction[3 * axis + i];
      const index = Math.round(distance / spacing[axis]);
      if (
        !(Math.abs(distance - index * spacing[axis]) <= ROUNDING_MM) ||
        index < 0 ||
        index >= dimensions[axis]
      )
        return;
      voxel.push(index);
    }
    if (previous) {
      const step = Math.max(
        Math.abs(voxel[0] - previous[0]),
        Math.abs(voxel[1] - previous[1])
      );
      if (step !== 1) return;
    }
    first ??= voxel[1];
    previous = voxel;
  }
  return [first, previous[1]];
}

function imageGrids(contours: Outline[]): VoxelGrid[] {
  const imageIds = new Set(contours.map((c) => c.referencedImageId));
  return [...imageIds].map(imageGrid).filter(Boolean);
}

/** The voxels of an image, from its metadata. */
export function imageGrid(imageId?: string): VoxelGrid | undefined {
  const plane: Types.ImagePlaneModule | undefined =
    imageId && metaData.get('imagePlaneModule', imageId);
  if (!plane?.imagePositionPatient || !plane.rowCosines) return;
  const { rowCosines, columnCosines, columns, rows, pixelSpacing } = plane;
  return {
    dimensions: [columns, rows, 1],
    origin: plane.imagePositionPatient,
    direction: [
      ...rowCosines,
      ...columnCosines,
      ...vec3.cross(vec3.create(), rowCosines, columnCosines),
    ] as Types.Mat3,
    spacing: [
      plane.columnPixelSpacing ?? pixelSpacing?.[1] ?? 1,
      plane.rowPixelSpacing ?? pixelSpacing?.[0] ?? 1,
      1,
    ],
  };
}
