/**
 * Thin wrapper around clipper2-ts that operates on cornerstone3D Point2 polygons
 * with optional holes, returning hole-aware results via Clipper's PolyTreeD.
 *
 * All input/output polygons are in canvas space. View references and segmentation
 * metadata are NOT handled here — callers must group by view reference before
 * invoking these functions.
 */

import type { Types } from '@cornerstonejs/core';
import {
  Clipper,
  ClipType,
  FillRule,
  PolyTreeD,
  type PathD,
  type PathsD,
  type PolyPathD,
} from 'clipper2-ts';

/** Decimal places preserved by Clipper. Canvas pixel coords don't need more. */
const PRECISION = 4;

export type PolygonWithHoles = {
  outer: Types.Point2[];
  holes?: Types.Point2[][];
};

export enum BooleanOp {
  Union,
  Difference,
  Intersection,
  Xor,
}

const opToClipType: Record<BooleanOp, ClipType> = {
  [BooleanOp.Union]: ClipType.Union,
  [BooleanOp.Difference]: ClipType.Difference,
  [BooleanOp.Intersection]: ClipType.Intersection,
  [BooleanOp.Xor]: ClipType.Xor,
};

function point2ToPathD(polyline: Types.Point2[], precision: number): PathD {
  const len = polyline.length;
  const out: PathD = new Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = { x: polyline[i][0], y: polyline[i][1] };
  }
  return withoutSpikes(out, precision);
}

/**
 * Take out every point where the path turns back on the line it came along.
 * Clipper can loop without end on such a path. The spike has no area, so the
 * region stays the same. Clipper works on a grid of `precision` decimals, and
 * so does this check.
 */
function withoutSpikes(path: PathD, precision: number): PathD {
  const scale = 10 ** precision;
  const grid = (value: number) => Math.round(value * scale);
  const turnsBack = (a: PathD[number], b: PathD[number], c: PathD[number]) => {
    const x = grid(b.x) - grid(a.x);
    const y = grid(b.y) - grid(a.y);
    const u = grid(c.x) - grid(b.x);
    const v = grid(c.y) - grid(b.y);
    return x * v === y * u && x * u + y * v <= 0;
  };
  const kept: PathD = [];
  for (const point of path) {
    while (kept.length > 1 && turnsBack(kept.at(-2), kept.at(-1), point))
      kept.pop();
    kept.push(point);
  }
  // The path is closed, so a spike can also lie across its first point.
  let start = 0;
  let end = kept.length;
  while (end - start > 2) {
    if (turnsBack(kept[end - 2], kept[end - 1], kept[start])) end--;
    else if (turnsBack(kept[end - 1], kept[start], kept[start + 1])) start++;
    else break;
  }
  return end - start > 2 ? kept.slice(start, end) : [];
}

function pathDToPoint2(path: PathD): Types.Point2[] {
  const len = path.length;
  const out: Types.Point2[] = new Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = [path[i].x, path[i].y];
  }
  return out;
}

function polygonsToPathsD(
  polygons: PolygonWithHoles[],
  precision: number
): PathsD {
  return polygons
    .flatMap(({ outer, holes = [] }) => [outer, ...holes])
    .map((ring) => point2ToPathD(ring, precision))
    .filter((path) => path.length >= 3);
}

/**
 * Walk a PolyTreeD into a flat list of PolygonWithHoles.
 *
 * In Clipper's PolyTree, the root's direct children are outer rings (isHole=false).
 * Each outer ring's children are holes (isHole=true). A hole can in turn contain
 * nested outer rings (separate polygons sitting inside that hole) — those become
 * top-level entries in our flat output too.
 */
function polyTreeToPolygons(tree: PolyTreeD): PolygonWithHoles[] {
  const out: PolygonWithHoles[] = [];
  collectOuters(tree, out);
  return out;
}

function collectOuters(node: PolyPathD, out: PolygonWithHoles[]): void {
  for (let i = 0; i < node.count; i++) {
    const child = node.child(i);
    if (child.isHole) {
      // Outer-rings nested inside this hole become their own top-level polygons.
      collectOuters(child, out);
      continue;
    }
    const outerPoly = child.poly;
    if (!outerPoly || outerPoly.length < 3) {
      continue;
    }
    const polygon: PolygonWithHoles = { outer: pathDToPoint2(outerPoly) };
    const holes: Types.Point2[][] = [];
    for (let j = 0; j < child.count; j++) {
      const grand = child.child(j);
      if (grand.isHole) {
        const holePoly = grand.poly;
        if (holePoly && holePoly.length >= 3) {
          holes.push(pathDToPoint2(holePoly));
        }
        // Descend further: outer rings nested inside this hole are separate polygons.
        collectOuters(grand, out);
      }
    }
    if (holes.length > 0) {
      polygon.holes = holes;
    }
    out.push(polygon);
  }
}

/** Defensive clone so the caller can mutate the result without aliasing inputs. */
function clonePolygons(polygons: PolygonWithHoles[]): PolygonWithHoles[] {
  return polygons.map((p) => ({
    outer: p.outer.map((pt) => [pt[0], pt[1]] as Types.Point2),
    holes: p.holes?.map((h) => h.map((pt) => [pt[0], pt[1]] as Types.Point2)),
  }));
}

/**
 * Apply a boolean operation between two sets of polygons-with-holes, returning
 * the resulting polygons with hole topology preserved.
 *
 * Empty-input shortcuts avoid invoking Clipper for trivial cases.
 */
export function applyBoolean(
  subjects: PolygonWithHoles[],
  clips: PolygonWithHoles[],
  op: BooleanOp,
  precision = PRECISION
): PolygonWithHoles[] {
  if (subjects.length === 0) {
    if (op === BooleanOp.Union || op === BooleanOp.Xor) {
      return clonePolygons(clips);
    }
    return [];
  }
  if (clips.length === 0) {
    if (op === BooleanOp.Intersection) {
      return [];
    }
    // Union, Difference, Xor with no clip all return the subject unchanged.
    return clonePolygons(subjects);
  }

  const subjectPaths = polygonsToPathsD(subjects, precision);
  const clipPaths = polygonsToPathsD(clips, precision);

  if (subjectPaths.length === 0) {
    if (op === BooleanOp.Union || op === BooleanOp.Xor) {
      return clonePolygons(clips);
    }
    return [];
  }
  if (clipPaths.length === 0) {
    if (op === BooleanOp.Intersection) {
      return [];
    }
    return clonePolygons(subjects);
  }

  const tree = new PolyTreeD();
  // EvenOdd treats overlapping rings as creating holes regardless of winding,
  // which lets us hand Clipper the outer-and-hole paths in any order.
  Clipper.booleanOpDWithPolyTree(
    opToClipType[op],
    subjectPaths,
    clipPaths,
    tree,
    FillRule.EvenOdd,
    precision
  );

  return polyTreeToPolygons(tree);
}

/**
 * Decompose a single, possibly self-intersecting, polyline into simple
 * (non-self-intersecting) rings.
 *
 * A figure-eight comes back as two rings that touch at the crossing point;
 * a simple polygon comes back unchanged (as a single ring). This is the
 * EvenOdd self-union Clipper performs when given a subject and no clip — it
 * resolves the self-intersection into the smallest set of simple rings whose
 * even-odd fill equals the original.
 *
 * Holes (rings Clipper marks as interior under even-odd) are returned flat
 * alongside outers; the caller decides how to re-associate them.
 */
export function splitSelfIntersections(
  polyline: Types.Point2[]
): PolygonWithHoles[] {
  if (polyline.length < 3) {
    return [];
  }

  const path = point2ToPathD(polyline, PRECISION);
  if (path.length < 3) {
    return [];
  }

  const tree = new PolyTreeD();
  Clipper.booleanOpDWithPolyTree(
    ClipType.Union,
    [path],
    null,
    tree,
    FillRule.EvenOdd,
    PRECISION
  );

  return polyTreeToPolygons(tree);
}
