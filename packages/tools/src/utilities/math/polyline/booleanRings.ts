import type { Types } from '@cornerstonejs/core';
import {
  applyBoolean,
  type BooleanOp,
  type PolygonWithHoles,
} from '../../contourSegmentation/clipperBooleanOps';
import getSignedArea from './getSignedArea';

/** Decimals that a result keeps. The polylines can be in millimetres. */
const PRECISION = 8;

/** @internal The polygons of a boolean operation on two closed polylines. */
export function booleanPolygons(
  target: Types.Point2[],
  source: Types.Point2[],
  operation: BooleanOp
): PolygonWithHoles[] {
  return applyBoolean(
    [{ outer: target }],
    [{ outer: source }],
    operation,
    PRECISION
  );
}

/** @internal The outer rings, in the direction of the target. */
export function outerRings(
  polygons: PolygonWithHoles[],
  target: Types.Point2[]
): Types.Point2[][] {
  const direction = Math.sign(getSignedArea(target)) || 1;
  return polygons.map(({ outer }) =>
    Math.sign(getSignedArea(outer)) === direction ? outer : outer.reverse()
  );
}
