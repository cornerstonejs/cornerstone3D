import { vec3 } from 'gl-matrix';
import { utilities } from '@cornerstonejs/core';
import type { PointsArray3 } from './interpolate';

const { PointsManager } = utilities;

export interface SelectHandlesOptions {
  handleCount?: number;
  isOpenUShapeContour?: boolean;
}

/**
 * Selects handles by looking for local maximums in the angle that the local
 * vector makes
 *
 * @param polyline - an array of points, usually the polyline for the contour to
 *        select handles from.
 * @param options - optional configuration object
 * @param options.handleCount - a guideline for how many handles to create (default: 12)
 * @param options.isOpenUShapeContour - whether the contour is an open U-shaped contour
 */
export default function selectHandles(
  polyline: PointsArray3,
  options: SelectHandlesOptions = {}
): PointsArray3 {
  const { length, sources: sourcePoints = [] } = polyline;
  const handleCount = Math.max(
    0,
    Math.min(length, Math.floor(options.handleCount ?? 12))
  );
  const distance = 5;
  const handles = PointsManager.create3(handleCount) as PointsArray3;
  const destPoints = sourcePoints.map(() => PointsManager.create3(handleCount));
  handles.sources = destPoints;
  if (!handleCount) return handles;

  const indices: number[] = [];
  const corners =
    !options.isOpenUShapeContour && length >= distance * 3
      ? findCorners(createDotValues(polyline, distance), handleCount)
      : [];
  if (corners.length > 2) {
    // Interpolate each gap between corners once, including the closing gap.
    // Start with its interior handles when it needs subdivision. Otherwise
    // finish on the first corner, without duplicating the start point.
    const interval = Math.ceil(length / handleCount);
    const gap = length + corners[0] - corners[corners.length - 1];
    const start = gap > interval ? corners.length - 1 : 0;
    for (let i = start; i < start + corners.length; ++i) {
      addInterval(
        indices,
        corners[i % corners.length],
        corners[(i + 1) % corners.length],
        interval,
        length
      );
    }
  } else if (options.isOpenUShapeContour || length < distance * 3) {
    for (let i = 0; i < handleCount; i++) {
      indices.push(Math.floor((i * length) / handleCount));
    }
    if (options.isOpenUShapeContour && handleCount < length) {
      indices.push(length - 1);
    }
  } else {
    // Keep the existing sampling positions for smooth closed contours.
    const interval = Math.floor(length / handleCount);
    addInterval(indices, -1, length - interval, interval, length);
  }

  indices.forEach((index) => {
    const point = polyline.getPointArray(index);
    handles.push(point);
    sourcePoints.forEach((source, destSourceIndex) =>
      destPoints[destSourceIndex].push(source.getPoint(index))
    );
  });
  return handles;
}

/**
 * Creates an array of the dot products between each point in the points array
 * and a point +/- distance from that point, unitized to vector length 1.
 * That is, this is a measure of the angle at the given point, where 1 is a
 * straight line, and -1 is a 180 degree angle change.
 *
 * @param polyline - the array of Point3 values
 * @param distance - previous/next distance to use for the vectors for the dot product
 * @returns - Float32Array of dot products, one per point in the source array.
 */
export function createDotValues(
  polyline: PointsArray3,
  distance = 6
): Float32Array {
  const { length } = polyline;
  const prevVec3 = vec3.create();
  const nextVec3 = vec3.create();
  const dotValues = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    const point = polyline.getPoint(i);
    const prevPoint = polyline.getPoint(i - distance);
    const nextPoint = polyline.getPoint((i + distance) % length);
    vec3.sub(prevVec3, point, prevPoint);
    vec3.sub(nextVec3, nextPoint, point);
    const product = vec3.len(prevVec3) * vec3.len(nextVec3);
    dotValues[i] = product ? vec3.dot(prevVec3, nextVec3) / product : 1;
  }

  return dotValues;
}

// A corner can straddle index zero. Start on a straight section so the
// sharpest turn in each contiguous region is considered exactly once.
function findCorners(dots: Float32Array, count: number): number[] {
  const { max, deviation } = getStats(dots);
  const { length } = dots;
  if (deviation < 0.01 || length < count * 3) return [];
  const threshold = max - deviation;
  const start = dots.findIndex((dot) => dot >= threshold);
  const spacing = (2 * length) / (3 * count);
  const corners: number[] = [];
  let sharpest = -1;
  for (let i = 1; i <= length; ++i) {
    const index = (start + i) % length;
    if (dots[index] < threshold) {
      if (sharpest < 0 || dots[index] < dots[sharpest]) sharpest = index;
    } else if (sharpest >= 0) {
      const last = corners.length - 1;
      if (last < 0 || indexValue(sharpest - corners[last], length) >= spacing) {
        corners.push(sharpest);
      } else if (dots[sharpest] < dots[corners[last]]) {
        corners[last] = sharpest;
      }
      sharpest = -1;
    }
  }
  if (corners.length > 1) {
    const first = corners[0];
    const last = corners[corners.length - 1];
    if (indexValue(first - last, length) < spacing) {
      if (dots[last] < dots[first]) corners.shift();
      else corners.pop();
    }
  }
  // Only the final turn can precede the straight section where we began.
  if (corners.length > 1 && corners[corners.length - 1] < start) {
    corners.unshift(corners.pop());
  }
  return corners;
}

/**
 * Adds points in between the start and finish.
 * This is currently just the center point for short values and the start/center/end
 * for ranges where the distance between these is at least the increment.
 */
export function addInterval(indices, start, finish, interval, length) {
  if (finish < start) {
    // Always want a positive distance even if the long way round
    finish += length;
  }
  const distance = finish - start;
  const count = Math.ceil(distance / interval);
  if (count <= 0) {
    if (indices[indices.length - 1] !== finish) {
      indices.push(indexValue(finish, length));
    }
    return finish;
  }
  // Don't add the start index, and always add the end index
  for (let i = 1; i <= count; i++) {
    const index = indexValue(start + (i * distance) / count, length);
    indices.push(index);
  }
  return indices[indices.length - 1];
}

/**
 * Gets the index value of a closed polyline, rounding the value and
 * doing the module operation as required.
 */
function indexValue(v, length) {
  return (Math.round(v) + length) % length;
}

/**
 * Gets statistics on the provided array numbers.
 */
function getStats(dotValues) {
  const { length } = dotValues;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  let sumSq = 0;
  for (let i = 0; i < length; i++) {
    const dot = dotValues[i];
    sum += dot;
    min = Math.min(min, dot);
    max = Math.max(max, dot);
  }
  const mean = sum / length;
  for (let i = 0; i < length; i++) {
    const valueDiff = dotValues[i] - mean;
    sumSq += valueDiff * valueDiff;
  }
  return {
    mean,
    max,
    min,
    sumSq,
    deviation: Math.sqrt(sumSq / length),
  };
}
