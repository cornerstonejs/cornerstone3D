import type { vec3 } from 'gl-matrix';
import type { vtkImageData } from '@kitware/vtk.js/Common/DataModel/ImageData';
import type BoundsIJK from '../types/BoundsIJK';
import type { CPUImageData, IVoxelManager, Point3 } from '../types';
import { createPositionCallback } from './createPositionCallback';
import { createSliceReader } from './volumeSliceReader';

export type PointInShape = {
  value: number;
  index: number;
  pointIJK: vec3;
  pointLPS: vec3 | number[];
};

export type PointInShapeCallback = ({
  value,
  index,
  pointIJK,
  pointLPS,
}: {
  value: number;
  index: number;
  pointIJK: Point3;
  pointLPS: Point3;
}) => void;

export type ShapeFnCriteria = (pointLPS: vec3, pointIJK: vec3) => boolean;

/**
 * Options for the pointInShapeCallback function.
 */
export interface PointInShapeOptions {
  /** Function to determine if a point is inside the shape */
  pointInShapeFn: ShapeFnCriteria;
  /** Callback function for each point in the shape */
  callback?: PointInShapeCallback;
  /** Bounds of the volume in IJK coordinates */
  boundsIJK?: BoundsIJK;
  /** Whether to return the set of points in the shape */
  returnPoints?: boolean;
  // Add other options here for future optimizations
  // For example:
  // orthogonalVector?: vec3;
  // basisPoints?: { min: Point3, max: Point3 };
  // minMaxGenerator?: (row: number) => { min: number, max: number };
}

/**
 * The voxels of a volume between the bounds, as they are now, because the
 * callback of a shape can change the volume. `getCompleteScalarDataArray`
 * copies every slice of it, and a shape can lie on a few of them.
 *
 * @returns nothing for voxels of several values, for bounds that are not whole
 * voxels of the volume, and when no slice between them has an image
 */
function copyVoxelsInBounds(
  voxelManager: IVoxelManager<number>,
  bounds: BoundsIJK
): Pick<IVoxelManager<number>, 'toIndex' | 'getAtIndex'> | undefined {
  if (voxelManager.numberOfComponents !== 1) {
    return;
  }

  const { dimensions, frameSize } = voxelManager;
  const isInVolume = bounds.every(
    ([min, max], axis) =>
      Number.isInteger(min) &&
      Number.isInteger(max) &&
      min >= 0 &&
      max < dimensions[axis]
  );

  if (!isInVolume) {
    return;
  }

  const [first, last] = bounds[2];
  const readSlice = createSliceReader(voxelManager);
  const slices = [];

  for (let k = first; k <= last; k++) {
    slices.push(readSlice(k)?.slice());
  }

  if (!slices.some(Boolean)) {
    return;
  }

  return {
    toIndex: (pointIJK) => voxelManager.toIndex(pointIJK),
    getAtIndex: (index) => {
      const k = Math.floor(index / frameSize);
      // A volume has 0 where an image has not arrived.
      return slices[k - first]?.[index - k * frameSize] ?? 0;
    },
  };
}

/**
 * For each point in the image (If boundsIJK is not provided, otherwise, for each
 * point in the provided bounding box), It runs the provided callback IF the point
 * passes the provided criteria to be inside the shape (which is defined by the
 * provided pointInShapeFn)
 *
 * You must record points in the callback function if you wish to have an array
 * of the called points.
 *
 * @param imageData - The image data object.
 * @param dimensions - The dimensions of the image.
 * @param pointInShapeFn - A function that takes a point in LPS space and returns
 * true if the point is in the shape and false if it is not.
 * @param callback - A function that will be called for
 * every point in the shape.
 * @param boundsIJK - The bounds of the volume in IJK coordinates.
 */
export function pointInShapeCallback(
  imageData: vtkImageData | CPUImageData,
  options: PointInShapeOptions
): Array<PointInShape> | undefined {
  const { pointInShapeFn, callback, boundsIJK, returnPoints = false } = options;

  const dimensions = imageData.getDimensions();

  // The iteration bounds are inclusive, so the last voxel is dimension - 1
  const defaultBoundsIJK: BoundsIJK = [
    [0, dimensions[0] - 1],
    [0, dimensions[1] - 1],
    [0, dimensions[2] - 1],
  ];
  const bounds = boundsIJK || defaultBoundsIJK;

  let scalarData;

  // if getScalarData is a method on imageData
  if ((imageData as CPUImageData).getScalarData) {
    scalarData = (imageData as CPUImageData).getScalarData();
  } else {
    const scalars = (imageData as vtkImageData).getPointData().getScalars();

    if (scalars) {
      scalarData = scalars.getData();
    } else {
      // @ts-ignore
      const { voxelManager } = imageData.get('voxelManager') || {};
      if (voxelManager) {
        const voxelsInBounds = copyVoxelsInBounds(voxelManager, bounds);

        if (voxelsInBounds) {
          const points = iterateOverPointsInShapeVoxelManager({
            voxelManager: voxelsInBounds,
            imageData,
            bounds,
            pointInShapeFn,
            callback,
            returnPoints,
          });

          return returnPoints ? points : undefined;
        }

        scalarData = voxelManager.getCompleteScalarDataArray();
      }
    }
  }

  const pointsInShape = iterateOverPointsInShape({
    imageData,
    bounds,
    scalarData,
    pointInShapeFn,
    callback,
  });

  return returnPoints ? pointsInShape : undefined;
}

export function iterateOverPointsInShape({
  imageData,
  bounds,
  scalarData,
  pointInShapeFn,
  callback,
}) {
  const [[iMin, iMax], [jMin, jMax], [kMin, kMax]] = bounds;
  const { numComps } = imageData as { numComps: number };
  const dimensions = imageData.getDimensions();

  const indexToWorld = createPositionCallback(imageData);
  const pointIJK = [0, 0, 0] as Point3;

  const xMultiple =
    numComps ||
    scalarData.length / dimensions[2] / dimensions[1] / dimensions[0];
  const yMultiple = dimensions[0] * xMultiple;
  const zMultiple = dimensions[1] * yMultiple;
  const pointsInShape: Array<PointInShape> = [];

  for (let k = kMin; k <= kMax; k++) {
    pointIJK[2] = k;
    const indexK = k * zMultiple;

    for (let j = jMin; j <= jMax; j++) {
      pointIJK[1] = j;
      const indexJK = indexK + j * yMultiple;

      for (let i = iMin; i <= iMax; i++) {
        pointIJK[0] = i;
        const pointLPS = indexToWorld(pointIJK);

        // The current world position (pointLPS) is now in currentPos
        if (pointInShapeFn(pointLPS, pointIJK)) {
          const index = indexJK + i * xMultiple;
          let value;
          if (xMultiple > 2) {
            value = [
              scalarData[index],
              scalarData[index + 1],
              scalarData[index + 2],
            ];
          } else {
            value = scalarData[index];
          }

          pointsInShape.push({
            value,
            index,
            pointIJK: [...pointIJK],
            pointLPS: pointLPS.slice(),
          });

          callback?.({ value, index, pointIJK, pointLPS });
        }
      }
    }
  }

  return pointsInShape;
}

export function iterateOverPointsInShapeVoxelManager({
  voxelManager,
  bounds,
  imageData,
  pointInShapeFn,
  callback,
  returnPoints,
}) {
  const [[iMin, iMax], [jMin, jMax], [kMin, kMax]] = bounds;
  const indexToWorld = createPositionCallback(imageData);
  const pointIJK = [0, 0, 0] as Point3;
  const pointsInShape: Array<PointInShape> = [];

  for (let k = kMin; k <= kMax; k++) {
    pointIJK[2] = k;

    for (let j = jMin; j <= jMax; j++) {
      pointIJK[1] = j;

      for (let i = iMin; i <= iMax; i++) {
        pointIJK[0] = i;
        const pointLPS = indexToWorld(pointIJK);

        if (pointInShapeFn(pointLPS, pointIJK)) {
          const index = voxelManager.toIndex(pointIJK);
          const value = voxelManager.getAtIndex(index);

          if (returnPoints) {
            pointsInShape.push({
              value,
              index,
              pointIJK: [...pointIJK],
              pointLPS: pointLPS.slice(),
            });
          }

          callback?.({ value, index, pointIJK, pointLPS });
        }
      }
    }
  }

  return pointsInShape;
}
