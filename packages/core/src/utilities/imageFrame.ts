import { vec3 } from 'gl-matrix';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import type { ImagePlaneModule, Point3 } from '../types';
import { coreLog } from './logger';

const log = coreLog.getLogger('utilities', 'imageFrame');

/**
 * How far the directions of an image may be from perpendicular unit vectors
 * and still count as such: rounding in a file, which moves a pixel at the far
 * edge of 512 by half a pixel at most.
 */
const DIRECTION_TOLERANCE = 1e-3;

/** The least sine of the angle between two directions that make a plane. */
const MIN_PLANE_SINE = 0.05;

/**
 * What became of the directions or the position of an image:
 * - `stated`: used as the metadata gives them
 * - `missing`: the metadata has none, so the default counts
 * - `corrected`: directions that are not perpendicular unit vectors, made so
 * - `unusable`: not finite, or directions that make no plane (zero or
 *   parallel), so the default counts
 */
type FrameValueState = 'stated' | 'missing' | 'corrected' | 'unusable';

/** @internal The directions of the rows and the columns of an image. */
export interface ImageAxes {
  rowCosines: Point3;
  columnCosines: Point3;
  directionState: FrameValueState;
}

/** @internal Where an image lies: its directions and its first pixel. */
export interface ImageFrame extends ImageAxes {
  origin: Point3;
  originState: FrameValueState;
}

const toNumbers = (values: ArrayLike<number>): Point3 => [
  Number(values[0]),
  Number(values[1]),
  Number(values[2]),
];

/**
 * The directions that an image is drawn with, for the metadata of an image
 * and for the first three and the last three values of its image orientation.
 *
 * DICOM asks for perpendicular unit vectors. Directions that are not, but
 * still make a plane, are corrected: the row keeps its direction and the
 * column is turned perpendicular to it in the same plane, so that a pixel has
 * the size that the pixel spacing states. Directions that make no plane give
 * the axes [1, 0, 0] and [0, 1, 0], the plane of the pixels themselves.
 *
 * @internal
 */
export function getImageAxes(
  rowCosines?: ArrayLike<number> | null,
  columnCosines?: ArrayLike<number> | null
): ImageAxes {
  const fallback = (directionState: FrameValueState): ImageAxes => ({
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    directionState,
  });

  if (rowCosines == null || columnCosines == null) {
    return fallback('missing');
  }

  const row = toNumbers(rowCosines);
  const column = toNumbers(columnCosines);
  const rowLength = Math.hypot(...row);
  const columnLength = Math.hypot(...column);
  const dot = vec3.dot(row, column);

  if (
    Math.abs(rowLength - 1) <= DIRECTION_TOLERANCE &&
    Math.abs(columnLength - 1) <= DIRECTION_TOLERANCE &&
    Math.abs(dot) <= DIRECTION_TOLERANCE
  ) {
    return {
      rowCosines: rowCosines as Point3,
      columnCosines: columnCosines as Point3,
      directionState: 'stated',
    };
  }

  vec3.normalize(row, row);
  vec3.normalize(column, column);
  vec3.scaleAndAdd(column, column, row, -vec3.dot(row, column));

  // Zero and NaN fail this as well: a zero vector has no direction left.
  if (
    !Number.isFinite(rowLength) ||
    !Number.isFinite(columnLength) ||
    !(rowLength > DIRECTION_TOLERANCE) ||
    !(vec3.length(column) >= MIN_PLANE_SINE)
  ) {
    return fallback('unusable');
  }

  vec3.normalize(column, column);

  return {
    rowCosines: row,
    columnCosines: column,
    directionState: 'corrected',
  };
}

/** @internal The directions of an image orientation of six or more values. */
export function getOrientationAxes(
  imageOrientationPatient?: ArrayLike<number> | null
): ImageAxes {
  const values = imageOrientationPatient && Array.from(imageOrientationPatient);

  return getImageAxes(values?.slice(0, 3), values?.slice(3, 6));
}

/**
 * Where an image is drawn. Everything that places an image, or converts
 * between its pixels and the world, reads its plane through this, so that a
 * point stays on the pixel it was put on when the metadata is not valid.
 *
 * @internal
 */
export function getImageFrame(plane?: Partial<ImagePlaneModule>): ImageFrame {
  const position = plane?.imagePositionPatient;
  const originState: FrameValueState =
    position == null
      ? 'missing'
      : toNumbers(position).every(Number.isFinite)
        ? 'stated'
        : 'unusable';

  return {
    ...getImageAxes(plane?.rowCosines, plane?.columnCosines),
    origin: originState === 'stated' ? position : [0, 0, 0],
    originState,
  };
}

/**
 * Whether the metadata of an image places it wrongly, with directions or a
 * position that cannot be used. The image shows in its own pixel plane then,
 * and nothing about its place in the patient may be concluded from it.
 *
 * @internal
 */
export function hasUnusableFrame(plane?: Partial<ImagePlaneModule>): boolean {
  const { directionState, originState } = getImageFrame(plane);

  return directionState === 'unusable' || originState === 'unusable';
}

/** The problems that were told, one entry for each series. */
const toldProblems = new Set<string>();

/**
 * Tells once for each series that its images are not drawn with the
 * directions or the position of their metadata.
 *
 * @internal
 */
export function warnOfInvalidFrame(
  imageId: string | undefined,
  plane: Partial<ImagePlaneModule>,
  { directionState, originState }: ImageFrame
): void {
  const problems: string[] = [];

  if (directionState === 'unusable') {
    problems.push(
      `its row and column directions (Image Orientation (Patient), 0020,0037) make no plane: [${[plane.rowCosines, plane.columnCosines].map((cosines) => Array.from(cosines)).join('], [')}]. It is drawn in its own pixel plane and is not linked to other series`
    );
  } else if (directionState === 'corrected') {
    problems.push(
      `its row and column directions (Image Orientation (Patient), 0020,0037) are not perpendicular unit vectors: [${[plane.rowCosines, plane.columnCosines].map((cosines) => Array.from(cosines)).join('], [')}]. It is drawn with the column direction turned perpendicular to the row`
    );
  }

  if (originState === 'unusable') {
    problems.push(
      `its position (Image Position (Patient), 0020,0032) is not a finite point: [${Array.from(plane.imagePositionPatient)}]. It is drawn at the origin and is not linked to other series`
    );
  }

  if (!problems.length) {
    return;
  }

  const series =
    (imageId &&
      metaData.get(MetadataModules.GENERAL_SERIES, imageId)
        ?.seriesInstanceUID) ||
    imageId;

  for (const problem of problems) {
    const key = `${series} ${problem.slice(0, problem.indexOf(':'))}`;

    if (!toldProblems.has(key)) {
      toldProblems.add(key);
      log.warn(`Image ${imageId}: ${problem}.`);
    }
  }
}
