import type { Types } from '@cornerstonejs/core';
import { utilities as csUtils } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation } from '../../types/ContourSegmentationAnnotation';
import { ContourWindingDirection } from '../../types/ContourAnnotation';
import * as math from '../math';
import updateContourPolyline from '../contours/updateContourPolyline';
import {
  getChildAnnotations,
  addChildAnnotation,
} from '../../stateManagement/annotation/annotationState';
import { annotationEntry } from '../../display/targets';
import { familyOwner, moveAnnotation } from '../../display/annotationStore';
import { editableContours } from './editableContours';
import { replaceContours } from './replaceContours';
import { notify } from '../../stateManagement/segmentation/utilities/contourEdits';
import triggerAnnotationRender from '../triggerAnnotationRender';
import { getViewportsWithToolToRender } from '../viewportFilters';
import { hasToolByName } from '../../store/addTool';
import {
  applyBoolean,
  BooleanOp,
  type PolygonWithHoles,
} from './clipperBooleanOps';
const TOLERANCE = 1e-10; // Very small tolerance for floating point comparison

/**
 * Default tool name for contour segmentation operations.
 */
const DEFAULT_CONTOUR_SEG_TOOL_NAME = 'PlanarFreehandContourSegmentationTool';

/**
 * Converts a 3D polyline (in world coordinates) to a 2D polyline (in canvas space)
 * for a specific viewport.
 */
export function convertContourPolylineToCanvasSpace(
  polyline: Types.Point3[],
  viewport: Types.IViewport
): Types.Point2[] {
  const numPoints = polyline.length;
  const projectedPolyline = new Array(numPoints);

  for (let i = 0; i < numPoints; i++) {
    projectedPolyline[i] = viewport.worldToCanvas(polyline[i]);
  }

  return projectedPolyline;
}

/**
 * Converts a 2D polyline (in canvas space) to a 3D polyline (in world coordinates)
 * for a specific viewport.
 */
export function convertContourPolylineToWorld(
  polyline: Types.Point2[],
  viewport: Types.IViewport
): Types.Point3[] {
  const numPoints = polyline.length;
  const projectedPolyline = new Array(numPoints);

  for (let i = 0; i < numPoints; i++) {
    projectedPolyline[i] = viewport.canvasToWorld(polyline[i]);
  }

  return projectedPolyline;
}
/**
 * Checks if two polylines intersect and determines the type of intersection
 */
export function checkIntersection(
  sourcePolyline: Types.Point2[],
  targetPolyline: Types.Point2[]
): {
  hasIntersection: boolean;
  isContourHole: boolean;
  isTargetInsideSource: boolean;
} {
  const sourceAABB = math.polyline.getAABB(sourcePolyline);
  const targetAABB = math.polyline.getAABB(targetPolyline);

  const aabbIntersect = math.aabb.intersectAABB(sourceAABB, targetAABB);

  if (!aabbIntersect) {
    return {
      hasIntersection: false,
      isContourHole: false,
      isTargetInsideSource: false,
    };
  }

  const lineSegmentsIntersect = math.polyline.intersectPolyline(
    sourcePolyline,
    targetPolyline
  );

  // A contour hole is when AABBs intersect, polylines don't intersect, and source is inside target
  const isContourHole =
    !lineSegmentsIntersect &&
    math.polyline.containsPoints(targetPolyline, sourcePolyline);

  // Target is fully contained inside source (no edge crossings)
  const isTargetInsideSource =
    !lineSegmentsIntersect &&
    !isContourHole &&
    math.polyline.containsPoints(sourcePolyline, targetPolyline);

  const hasIntersection =
    lineSegmentsIntersect || isContourHole || isTargetInsideSource;

  return { hasIntersection, isContourHole, isTargetInsideSource };
}

/**
 * Retrieves data for all holes (child annotations) of a given contour segmentation.
 */
export function getContourHolesData(
  viewport: Types.IViewport,
  annotation: ContourSegmentationAnnotation
): Array<{
  annotation: ContourSegmentationAnnotation;
  polyline: Types.Point2[];
}> {
  return getChildAnnotations(annotation).map((holeAnnotation) => {
    const contourHoleAnnotation =
      holeAnnotation as ContourSegmentationAnnotation;
    const polyline = convertContourPolylineToCanvasSpace(
      contourHoleAnnotation.data.contour.polyline,
      viewport
    );
    return { annotation: contourHoleAnnotation, polyline };
  });
}

/**
 * Configures `holeAnnotation` to act as a hole within `targetAnnotation`.
 */
export function createPolylineHole(
  viewport: Types.IViewport,
  targetAnnotation: ContourSegmentationAnnotation,
  holeAnnotation: ContourSegmentationAnnotation
): void {
  if (
    holeAnnotation.parentAnnotationUID ||
    targetAnnotation.parentAnnotationUID ||
    !editableContours(viewport, holeAnnotation, [targetAnnotation])
  )
    return;
  const child = annotationEntry(holeAnnotation.annotationUID);
  const segment = familyOwner(annotationEntry(targetAnnotation.annotationUID));
  const source = holeAnnotation.data.segmentation;
  const changedOwner = familyOwner(child) !== segment;
  if (changedOwner) moveAnnotation(child, segment);
  addChildAnnotation(targetAnnotation, holeAnnotation);

  const { contour: holeContour } = holeAnnotation.data;
  const holePolylineCanvas = convertContourPolylineToCanvasSpace(
    holeContour.polyline,
    viewport
  );

  // Update the hole's polyline and winding direction
  updateContourPolyline(
    holeAnnotation,
    {
      points: holePolylineCanvas,
      closed: holeContour.closed,
      targetWindingDirection:
        targetAnnotation.data.contour.windingDirection ===
        ContourWindingDirection.Clockwise
          ? ContourWindingDirection.CounterClockwise
          : ContourWindingDirection.Clockwise,
    },
    viewport
  );

  if (changedOwner) notify(source);
  notify(targetAnnotation.data.segmentation);
  updateViewportsForAnnotations(viewport, [targetAnnotation, holeAnnotation]);
}

/**
 * Combines a source polyline with a target polyline. The source-start-point's
 * relation to the target's outer ring drives merge (union) vs subtract (difference).
 * Existing target holes flow through Clipper, so a source that intersects a hole
 * adjusts the hole geometry correctly instead of being silently preserved.
 */
export function combinePolylines(
  viewport: Types.IViewport,
  targetAnnotation: ContourSegmentationAnnotation,
  targetPolyline: Types.Point2[],
  sourceAnnotation: ContourSegmentationAnnotation,
  sourcePolyline: Types.Point2[]
): void {
  mergeIntersections(viewport, sourceAnnotation, sourcePolyline, [
    { targetAnnotation, targetPolyline },
  ]);
}

/** @internal Common commit for the single-ring and multi-ring entry points. */
export function annotationsFromPolygons(
  viewport: Types.IViewport,
  template: ContourSegmentationAnnotation,
  polygons: PolygonWithHoles[]
) {
  const added: ContourSegmentationAnnotation[] = [];
  for (const polygon of polygons) {
    if (polygon.outer.length < 3) continue;
    const parent = createNewAnnotationFromPolyline(
      viewport,
      template,
      polygon.outer
    );
    added.push(parent);
    for (const points of polygon.holes ?? []) {
      if (points.length < 3) continue;
      const hole = createNewAnnotationFromPolyline(
        viewport,
        template,
        points,
        ContourWindingDirection.CounterClockwise
      );
      hole.parentAnnotationUID = parent.annotationUID;
      (parent.childAnnotationUIDs ??= []).push(hole.annotationUID);
      added.push(hole);
    }
  }
  return added;
}

export function mergeIntersections(
  viewport: Types.IViewport,
  source: ContourSegmentationAnnotation,
  sourcePolyline: Types.Point2[],
  intersections: {
    targetAnnotation: ContourSegmentationAnnotation;
    targetPolyline: Types.Point2[];
  }[]
): void {
  const targets = intersections.map((item) => item.targetAnnotation);
  if (
    !hasToolByName(DEFAULT_CONTOUR_SEG_TOOL_NAME) ||
    !editableContours(viewport, source, targets)
  )
    return;
  const subjects: PolygonWithHoles[] = intersections.map(
    ({ targetAnnotation, targetPolyline }) => ({
      outer: targetPolyline,
      holes: getContourHolesData(viewport, targetAnnotation).map(
        (h) => h.polyline
      ),
    })
  );
  const merge = subjects.some(({ outer }) =>
    math.polyline.containsPoint(outer, sourcePolyline[0])
  );
  const polygons = applyBoolean(
    subjects,
    [
      {
        outer: sourcePolyline,
        holes: getContourHolesData(viewport, source).map((h) => h.polyline),
      },
    ],
    merge ? BooleanOp.Union : BooleanOp.Difference
  );
  const template = targets[0];
  const added = annotationsFromPolygons(viewport, template, polygons);
  const removed = [source, ...targets];
  const target = template.data.segmentation;
  if (!replaceContours(target, removed, added, {})) return;
  const seen = new Set([target.segmentationId]);
  for (const item of removed) {
    const { segmentation } = item.data;
    if (!seen.has(segmentation.segmentationId)) {
      notify(segmentation);
      seen.add(segmentation.segmentationId);
    }
  }
  updateViewportsForAnnotations(viewport, removed);
}

/**
 * Creates a new annotation from a polyline, copying metadata from a template annotation.
 */
export function createNewAnnotationFromPolyline(
  viewport: Types.IViewport,
  templateAnnotation: ContourSegmentationAnnotation,
  polyline: Types.Point2[],
  windingDirection: ContourWindingDirection = ContourWindingDirection.Clockwise
): ContourSegmentationAnnotation {
  const startPointWorld = viewport.canvasToWorld(polyline[0]);
  const endPointWorld = viewport.canvasToWorld(polyline[polyline.length - 1]);

  const newAnnotation: ContourSegmentationAnnotation = {
    metadata: {
      ...templateAnnotation.metadata,
      toolName: DEFAULT_CONTOUR_SEG_TOOL_NAME,
      originalToolName:
        templateAnnotation.metadata.originalToolName ||
        templateAnnotation.metadata.toolName,
    },
    data: {
      cachedStats: {},
      handles: {
        points: [startPointWorld, endPointWorld],
        textBox: templateAnnotation.data.handles.textBox
          ? { ...templateAnnotation.data.handles.textBox }
          : undefined,
      },
      contour: {
        polyline: [],
        closed: true,
      },
      spline: templateAnnotation.data.spline,
      segmentation: {
        ...templateAnnotation.data.segmentation,
      },
    },
    annotationUID: csUtils.uuidv4() as string,
    highlighted: true,
    invalidated: true,
    isLocked: false,
    isVisible: undefined,
    interpolationUID: templateAnnotation.interpolationUID,
    interpolationCompleted: templateAnnotation.interpolationCompleted,
  };

  updateContourPolyline(
    newAnnotation,
    {
      points: polyline,
      closed: true,
      targetWindingDirection: windingDirection,
    },
    viewport
  );

  return newAnnotation;
}

/**
 * Updates viewports for multiple annotations.
 */
export function updateViewportsForAnnotations(
  viewport: Types.IViewport,
  annotations: ContourSegmentationAnnotation[]
): void {
  const { element } = viewport;
  const updatedToolNames = new Set([DEFAULT_CONTOUR_SEG_TOOL_NAME]);

  annotations.forEach((annotation) => {
    updatedToolNames.add(annotation.metadata.toolName);
  });

  for (const toolName of updatedToolNames.values()) {
    if (hasToolByName(toolName)) {
      const viewportsToRender = getViewportsWithToolToRender(element, toolName);
      triggerAnnotationRender(viewportsToRender);
    }
  }
}

/**
 * Remove consecutive duplicate points from a polyline
 * @param polyline - Polyline to clean
 * @returns Cleaned polyline without consecutive duplicates
 */
export function removeDuplicatePoints(
  polyline: Types.Point2[]
): Types.Point2[] {
  if (!polyline || polyline.length < 2) {
    return polyline;
  }

  const cleaned: Types.Point2[] = [polyline[0]]; // Always keep the first point

  for (let i = 1; i < polyline.length; i++) {
    const currentPoint = polyline[i];
    const lastPoint = cleaned[cleaned.length - 1];

    // Check if current point is different from the last added point
    const dx = Math.abs(currentPoint[0] - lastPoint[0]);
    const dy = Math.abs(currentPoint[1] - lastPoint[1]);

    if (dx > TOLERANCE || dy > TOLERANCE) {
      cleaned.push(currentPoint);
    }
  }

  return cleaned;
}

/**
 * Helper function to clean up polylines by removing duplicates and invalid polylines
 * @param polylines - Array of polylines to clean up
 * @returns Cleaned array of polylines
 */
export function cleanupPolylines(
  polylines: Types.Point2[][]
): Types.Point2[][] {
  const validPolylines: Types.Point2[][] = [];
  const seenPolylines = new Set<string>();

  for (let polyline of polylines) {
    // Skip invalid polylines
    if (!polyline || polyline.length < 3) {
      continue;
    }

    // Remove consecutive duplicate points
    polyline = removeDuplicatePoints(polyline);

    // Skip if after cleanup it's too small
    if (polyline.length < 3) {
      continue;
    }

    // Create a string representation for duplicate detection
    // Sort points to handle polylines that are the same but start from different points
    const sortedPoints = [...polyline].sort((a, b) => {
      if (a[0] !== b[0]) {
        return a[0] - b[0];
      }
      return a[1] - b[1];
    });
    const polylineKey = sortedPoints
      .map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`)
      .join('|');

    if (!seenPolylines.has(polylineKey)) {
      seenPolylines.add(polylineKey);
      validPolylines.push(polyline);
    }
  }

  return validPolylines;
}
