import { utilities } from '@cornerstonejs/core';
import { matchHoles } from '../contours/interpolation/matchHoles';
import { contourPlane } from './contourPlanes';
import { replaceContours } from './replaceContours';
import { removeRecords } from '../../stateManagement/annotation/removeRecords';
import { scopeContext, atContourSource } from '../../display/scope';
import { check } from '../../display/evaluation';
import { rejectChange } from '../../stateManagement/records';
import {
  getAnnotation,
  isToolState,
} from '../../stateManagement/annotation/annotationIndex';
/**
 * Cursor add/remove entry points per SEMANTICS.md §3.1 and §3.2.
 *
 * Polarity is explicit:
 *   - addContourStroke    → §3.2 (always union)
 *   - removeContourStroke → §3.1 (always subtract)
 *
 * Inclusion criterion per §5.0 is plane (view reference), not overlap:
 * every same-segment annotation on the same plane participates in the op.
 * Spatial overlap is not pre-filtered; Clipper decides the geometry.
 */

import type { Types } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation } from '../../types';
import {
  applyBoolean,
  BooleanOp,
  splitSelfIntersections,
  type PolygonWithHoles,
} from './clipperBooleanOps';
import { unifyWeaklyConnectedPolygons } from './bridgeWeaklyConnected';
import {
  convertContourPolylineToCanvasSpace,
  annotationsFromPolygons,
  getContourHolesData,
  updateViewportsForAnnotations,
} from './sharedOperations';
import { getAllAnnotations } from '../../stateManagement/annotation/annotationState';
import { removeAnnotation } from '../../stateManagement/annotation/annotationState';
import { triggerAnnotationModified } from '../../stateManagement/annotation/helpers/state';
import areSameSegment from './areSameSegment';
import isContourSegmentationAnnotation from './isContourSegmentationAnnotation';
import { hasToolByName } from '../../store/addTool';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'utilities.contourSegmentation.applyContourStroke'
);

const DEFAULT_CONTOUR_SEG_TOOL_NAME = 'PlanarFreehandContourSegmentationTool';

/** Add the stroke to the segment (§3.2). Always additive, never removes area. */
export function addContourStroke(
  viewport: Types.IViewport,
  sourceAnnotation: ContourSegmentationAnnotation
): void {
  applyStroke(viewport, sourceAnnotation, BooleanOp.Union);
}

/** Subtract the stroke from the segment (§3.1). Always subtractive, never adds area. */
export function removeContourStroke(
  viewport: Types.IViewport,
  sourceAnnotation: ContourSegmentationAnnotation
): void {
  applyStroke(viewport, sourceAnnotation, BooleanOp.Difference);
}

function applyStroke(
  viewport: Types.IViewport,
  sourceAnnotation: ContourSegmentationAnnotation,
  op: BooleanOp
): void {
  if (
    isToolState(sourceAnnotation.metadata.toolName) ||
    getAnnotation(sourceAnnotation.annotationUID) !== sourceAnnotation
  )
    return;
  if (!hasToolByName(DEFAULT_CONTOUR_SEG_TOOL_NAME)) {
    cs3dLogger.warn(
      `${DEFAULT_CONTOUR_SEG_TOOL_NAME} is not registered. Cannot apply stroke.`
    );
    // The source stroke is meant to be consumed by the operation; discard it
    // so we don't leave an orphaned, never-applied annotation in state.
    removeAnnotationCompletely(sourceAnnotation);
    return;
  }

  const { segmentationId, segmentIndex } = sourceAnnotation.data.segmentation;
  const target = { segmentationId, segmentIndex };
  const decision = check(viewport, 'addContour', target);
  if ('reason' in decision) {
    rejectChange(decision.reason, target, viewport);
    removeRecords([sourceAnnotation]);
    return;
  }
  const sourcePolyline = convertContourPolylineToCanvasSpace(
    sourceAnnotation.data.contour.polyline,
    viewport
  );
  if (sourcePolyline.length < 3) {
    // Degenerate stroke; remove it and bail.
    removeAnnotationCompletely(sourceAnnotation);
    return;
  }

  // §5.0: every same-segment annotation on the same plane participates,
  // overlap-free or not. Pull them without an intersection pre-filter.
  const targets = collectSamePlaneSegmentTargets(viewport, sourceAnnotation);
  const subjects: PolygonWithHoles[] = targets.map((t) => {
    const outer = convertContourPolylineToCanvasSpace(
      t.data.contour.polyline,
      viewport
    );
    const holes = getContourHolesData(viewport, t).map((h) => h.polyline);
    return { outer, holes: holes.length ? holes : undefined };
  });

  // A self-intersecting stroke (e.g. a figure-eight) is decomposed up front
  // into simple rings so it is handled consistently whether or not there are
  // existing same-segment targets to boolean against.
  const clips: PolygonWithHoles[] = splitSelfIntersections(sourcePolyline);
  if (clips.length === 0) {
    removeAnnotationCompletely(sourceAnnotation);
    return;
  }

  const booleanResult = applyBoolean(subjects, clips, op);

  // For ADD (§3.4), rings that touch only at a point are the two lobes of a
  // single drawn shape that Clipper was forced to split. Re-stitch them into
  // one weakly-simple contour so the figure-eight stays a single annotation.
  // SUBTRACT keeps the split — a pinch from erasing genuinely makes two pieces.
  const resultPolygons =
    op === BooleanOp.Union
      ? unifyWeaklyConnectedPolygons(booleanResult)
      : booleanResult;

  // A disjoint stroke or an erase on empty space leaves existing rings
  // intact, including their eyes, locks, handles and interpolation links.
  const changed = changedContours(targets, subjects, resultPolygons);
  const added = annotationsFromPolygons(
    viewport,
    changed[0] ?? sourceAnnotation,
    resultPolygons
  );
  // The stroke is temporary. A cut that leaves one connected region
  // edits the original record, including its eye and surviving controls.
  removeRecords([sourceAnnotation]);
  const options = { viewport, recordHistory: true };
  if (changed.length === 1 && added.length === 1) {
    const annotation = changed[0];
    const contour = editingResult(viewport, annotation, added[0]);
    replaceContours(target, [], [], options, [{ annotation, contour }]);
  } else if (replaceContours(target, changed, added, options)) {
    for (const record of added)
      triggerAnnotationModified(record, viewport.element);
  }
  updateViewportsForAnnotations(viewport, [sourceAnnotation, ...changed]);
}

/** Compare only polygons with matching bounds before asking Clipper to
 * compare their area. A ring may start at a new vertex after a boolean op. */
function changedContours(
  targets: ContourSegmentationAnnotation[],
  subjects: PolygonWithHoles[],
  result: PolygonWithHoles[]
) {
  function bounds({ outer }: PolygonWithHoles) {
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const [x, y] of outer) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return [left, top, right, bottom]
      .map((v) => Math.round(v * 10000))
      .join(',');
  }
  const byBounds = new Map<string, Set<PolygonWithHoles>>();
  for (const polygon of result) {
    const key = bounds(polygon);
    if (!byBounds.has(key)) byBounds.set(key, new Set());
    byBounds.get(key).add(polygon);
  }
  const unchanged = new Set<PolygonWithHoles>();
  const changes = targets.filter((_, i) => {
    const subject = subjects[i];
    const candidates = byBounds.get(bounds(subject));
    for (const next of candidates ?? []) {
      if (!applyBoolean([subject], [next], BooleanOp.Xor).length) {
        candidates.delete(next);
        unchanged.add(next);
        return false;
      }
    }
    return true;
  });
  if (unchanged.size)
    result.splice(
      0,
      result.length,
      ...result.filter((item) => !unchanged.has(item))
    );
  return changes;
}

function collectSamePlaneSegmentTargets(
  viewport: Types.IViewport,
  sourceAnnotation: ContourSegmentationAnnotation
): ContourSegmentationAnnotation[] {
  const sourceUID = sourceAnnotation.annotationUID;
  const context = scopeContext(viewport);
  const plane = contourPlane(sourceAnnotation);
  return getAllAnnotations().filter((candidate) => {
    if (!candidate.annotationUID || candidate.annotationUID === sourceUID) {
      return false;
    }
    if (!isContourSegmentationAnnotation(candidate)) {
      return false;
    }
    if (
      !areSameSegment(
        candidate as ContourSegmentationAnnotation,
        sourceAnnotation
      )
    ) {
      return false;
    }
    if (
      !plane ||
      contourPlane(candidate)?.key !== plane.key ||
      !candidate.data.contour.closed ||
      !atContourSource(context, candidate, sourceAnnotation) ||
      !viewport.isReferenceViewable(candidate.metadata)
    ) {
      return false;
    }
    return true;
  }) as ContourSegmentationAnnotation[];
}

function removeAnnotationCompletely(
  annotation: ContourSegmentationAnnotation
): void {
  removeAnnotation(annotation.annotationUID);
}

function editingResult(
  viewport: Types.IViewport,
  owner: ContourSegmentationAnnotation,
  result: ContourSegmentationAnnotation
) {
  const before = owner.data.contour;
  const after = result.data.contour;
  const project = (polyline: Types.Point3[]) => ({
    outer: convertContourPolylineToCanvasSpace(polyline, viewport),
  });
  const same = (a: Types.Point3[], b: Types.Point3[]) =>
    !applyBoolean([project(a)], [project(b)], BooleanOp.Xor).length;
  // Clipper can rotate or reverse a loop or discard a collinear vertex.
  // Keep original world coordinates and controls for unchanged boundaries.
  if (same(before.polyline, after.polyline)) {
    after.polyline = before.polyline;
    after.windingDirection = before.windingDirection;
  }
  const previous = matchHoles(owner, after.holes, false);
  for (const hole of after.holes ?? []) {
    const old = previous.get(hole);
    if (old && same(old.polyline, hole.polyline)) Object.assign(hole, old);
    else {
      hole.holeId = old?.holeId ?? utilities.uuidv4();
      if (old?.interpolationKey) hole.interpolationKey = old.interpolationKey;
    }
  }
  return after;
}
