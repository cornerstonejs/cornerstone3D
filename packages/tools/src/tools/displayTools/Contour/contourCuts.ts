import type { Types } from '@cornerstonejs/core';
import {
  cache,
  CONSTANTS,
  Enums,
  eventTarget,
  getEnabledElementByViewportId,
  triggerEvent,
  utilities,
} from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';

import {
  getAddOns,
  getPolySeg,
  type SurfaceClipResult,
  type SurfacesInfo,
} from '../../../config';
import { getAnnotation } from '../../../stateManagement/annotation/annotationState';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import {
  drawAsOutline,
  setProjectedContours,
} from '../../../display/projectedContours';
import { matchAnnotation, scopeContext } from '../../../display/scope';
import {
  annotationEntry,
  segmentationEntry,
} from '../../../stateManagement/records';
import { shownContours } from '../../../stateManagement/segmentation/contourSource';
import { contourPhaseReader } from '../../../utilities/contourSegmentation/contourPhases';
import { eyesOpen } from '../../../display/settings';
import type { Annotation } from '../../../types/AnnotationTypes';
import type { ContourSegmentationAnnotation } from '../../../types/ContourSegmentationAnnotation';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { SegmentationContourCutsCompletedEventDetail } from '../../../types/EventTypes';
import { Events } from '../../../enums';
import { triggerAnnotationRender } from '../../../utilities/triggerAnnotationRender';
import { getViewportDrawing } from '../../../internal/viewportDrawing';

const cs3dLogger = utilities.logger.toolsLog.getLogger(
  'tools',
  'displayTools',
  'Contour',
  'contourCuts'
);

/**
 * Two normals give one plane when their dot product is above this, the rule
 * by which a viewport in volume mode shows an annotation of its plane.
 */
const PARALLEL_THRESHOLD = 1 - CONSTANTS.EPSILON;

/**
 * How long the plane of a viewport stays the same before the contours are cut
 * again, after a rotation or a change of orientation: a drag of the rotation
 * cuts the last plane, not each plane on the way.
 */
const PLANE_SETTLE_DELAY = 150;

/**
 * The contour annotations of one slice of a cut, and the viewports that show
 * that slice.
 */
type ShownSlice = {
  annotations: Annotation[];
  viewports: Set<Types.IViewport>;
};

/**
 * The cut of the surfaces of a segmentation by the slices of one plane
 * orientation of one volume or stack: the contours of each slice by segment,
 * which grow as the surfaces of the segments are made and cut, the surfaces
 * that wait for the cut that is running, and the contour annotations of the
 * slices that the viewports of that plane show. The viewports of one plane
 * share it. It is finished when every segment that needs a cut in the plane
 * is cut (`cutSegmentIndices`) or has failed (`failedSegmentIndices`), and
 * each viewport of the plane is told so once (`announcedViewports`).
 */
type PlaneCut = {
  key: string;
  plane: string;
  inputs: Map<number, Set<string>>;
  completeSegments: Set<number>;
  segmentationId: string;
  viewports: Set<Types.IViewport>;
  slices?: Map<number, Map<number, SurfaceClipResult[]>>;
  shownSlices: Map<number, ShownSlice>;
  sliceOfViewport: Map<Types.IViewport, number>;
  waitingSurfaces: SurfacesInfo[];
  cutting: Promise<void>;
  released: boolean;
  done: Promise<void>;
  finished: boolean;
  cutSegmentIndices: Set<number>;
  failedSegmentIndices: Set<number>;
  announcedViewports: Set<Types.IViewport>;
};

/**
 * What the cuts keep of one segmentation: the surface of each segment, made
 * once per version of its contours, the failures already reported for that
 * version, and the cuts by plane. The segmentation itself is read from the
 * segmentation state at each use: the state gives a new object for every
 * segmentation at each change of any of them.
 */
type SegmentationCuts = {
  segmentationId: string;
  version: number;
  removed: boolean;
  surfaces: Map<string, Promise<SurfacesInfo | undefined>>;
  reported: Set<string>;
  planeCuts: Map<string, PlaneCut>;
};

/**
 * The cut that a viewport shows of each segmentation, the listener that
 * follows its slice and its plane, and the timer of a pending change of plane
 * with the plane that it waits for.
 */
type ViewportCuts = {
  element: HTMLDivElement;
  planeCuts: Map<string, PlaneCut>;
  onViewChanged: () => void;
  timer?: ReturnType<typeof setTimeout>;
  settlingPlane?: string;
};

/** The events after which a viewport may show another slice or plane. */
const VIEW_EVENTS = [
  Enums.Events.CAMERA_MODIFIED,
  Enums.Events.IMAGE_RENDERED,
] as const;

const cutsBySegmentation = new Map<string, SegmentationCuts>();
const cutsByViewport = new Map<Types.IViewport, ViewportCuts>();

function resolvePane(pane: string | Types.IViewport) {
  if (typeof pane !== 'string') return pane;
  const matches = [...cutsByViewport.keys()].filter((v) => v.id === pane);
  if (!matches.length) return getEnabledElementByViewportId(pane)?.viewport;
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Draws the contours of a contour segmentation on a viewport whose plane is
 * not the plane of the contours, as the cut of the surface of each segment
 * by the slices of the viewport.
 *
 * A segment whose contours lie in the plane of the viewport is drawn by its
 * own contours and is not cut. The plane of a contour is the one of its
 * points, as the view plane normal of its annotation says. For the others the
 * PolySeg add-on makes a surface from the contours (once per segment and per
 * version of the contours; a Surface representation of the segmentation is
 * used as it is) and cuts it with every slice of the viewport in one pass of
 * its worker. The cut of the slice on display is a set of contour annotations
 * with the view reference of that slice; a scroll replaces them by the ones of
 * the next slice from the kept cut, with no new cut, so the annotations of a
 * cut are only those of the slices on display. The viewport cuts again when
 * its plane changes (a rotation, another orientation, another volume) or
 * when the contours change; the cuts of the plane it left go.
 *
 * Nothing is cut on a viewport without slices (a 3D viewport). A segment that
 * cannot be converted is reported once per version of its contours: a warning
 * that names the segmentation, the segment and the reason.
 *
 * @param viewport - The viewport that shows the contour representation.
 * @param segmentationId - The id of the contour segmentation.
 * @returns A promise that resolves when the cut of the current plane is drawn.
 */
function updateContourCuts(
  viewport: Types.IViewport,
  segmentationId: string
): Promise<void> {
  if (viewport.type === Enums.ViewportType.VOLUME_3D) {
    return Promise.resolve();
  }

  if (!getSegmentationCuts(segmentationId)) {
    return Promise.resolve();
  }

  const viewportCuts = getViewportCuts(viewport);
  if (!viewportCuts.planeCuts.has(segmentationId)) {
    viewportCuts.planeCuts.set(segmentationId, undefined);
  }

  return updateViewportCut(viewport, segmentationId);
}

/**
 * Takes the cuts of a segmentation off a viewport: the viewport stops
 * sharing them, and they go when no other viewport shows them. The viewport
 * stops following its plane when it shows no cut any more.
 *
 * @param viewport - The viewport.
 * @param segmentationId - The id of the segmentation.
 */
function removeContourCuts(
  pane: string | Types.IViewport,
  segmentationId: string
): void {
  const viewport = resolvePane(pane);
  const viewportCuts = cutsByViewport.get(viewport);

  if (!viewportCuts?.planeCuts.has(segmentationId)) {
    return;
  }

  releasePlaneCut(
    segmentationId,
    viewportCuts.planeCuts.get(segmentationId),
    viewport
  );
  viewportCuts.planeCuts.delete(segmentationId);

  if (!viewportCuts.planeCuts.size) {
    releaseViewportCuts(viewport, viewportCuts);
  }
}

/**
 * Takes every cut off a viewport whose element is disabled. The tools call it
 * on ELEMENT_DISABLED, so a viewport made again under the same id cuts again
 * and finds no cut of the one before it.
 *
 * @param viewport - The viewport.
 */
function removeContourCutsOfViewport(viewport: Types.IViewport): void {
  const viewportCuts = cutsByViewport.get(viewport);

  if (!viewportCuts) {
    return;
  }

  [...viewportCuts.planeCuts.keys()].forEach((segmentationId) =>
    removeContourCuts(viewport, segmentationId)
  );
  releaseViewportCuts(viewport, viewportCuts);
}

/**
 * The cuts of a viewport, made at the first call with the listener that
 * follows the plane of the viewport at each render.
 */
function getViewportCuts(viewport: Types.IViewport): ViewportCuts {
  const existing = cutsByViewport.get(viewport);

  if (existing?.element === viewport.element) {
    return existing;
  }

  if (existing) {
    removeContourCutsOfViewport(viewport);
  }

  const viewportCuts: ViewportCuts = {
    element: viewport.element,
    planeCuts: new Map(),
    onViewChanged: () => onViewChanged(viewport),
  };

  cutsByViewport.set(viewport, viewportCuts);
  VIEW_EVENTS.forEach((eventName) =>
    viewport.element.addEventListener(eventName, viewportCuts.onViewChanged)
  );

  return viewportCuts;
}

function releaseViewportCuts(
  viewport: Types.IViewport,
  viewportCuts: ViewportCuts
): void {
  clearTimeout(viewportCuts.timer);
  VIEW_EVENTS.forEach((eventName) =>
    viewportCuts.element.removeEventListener(
      eventName,
      viewportCuts.onViewChanged
    )
  );

  if (cutsByViewport.get(viewport) === viewportCuts) {
    cutsByViewport.delete(viewport);
  }
}

/**
 * After a change of the camera or a render of a viewport. On the plane of its
 * cuts (a scroll, a pan, a zoom) it shows the cut of the slice on display,
 * from the kept cut. On another plane it cuts again once the plane stays the
 * same for `PLANE_SETTLE_DELAY`. More renders of that plane do not restart the
 * wait: while a volume loads, each frame that arrives renders the viewport.
 */
function onViewChanged(viewport: Types.IViewport): void {
  const viewportCuts = cutsByViewport.get(viewport);
  if (!viewportCuts || !viewport) {
    return;
  }

  const planeKey = getPlaneKey(viewport);
  let outdated = false;

  viewportCuts.planeCuts.forEach((planeCut, segmentationId) => {
    if (!planeKey || !getSegmentation(segmentationId)) {
      return;
    }

    if (planeCut?.plane === getPlaneCutKey(segmentationId, planeKey)) {
      showSliceOfViewport(planeCut, viewport);
    } else {
      outdated = true;
    }
  });

  if (!outdated) {
    return;
  }

  if (
    viewportCuts.timer !== undefined &&
    viewportCuts.settlingPlane === planeKey
  ) {
    return;
  }

  clearTimeout(viewportCuts.timer);
  viewportCuts.settlingPlane = planeKey;
  viewportCuts.timer = setTimeout(() => {
    viewportCuts.timer = undefined;
    [...viewportCuts.planeCuts.keys()].forEach((segmentationId) =>
      updateViewportCut(viewport, segmentationId)
    );
  }, PLANE_SETTLE_DELAY);
}

/**
 * Gives the viewport the cut of the segmentation for its current plane: the
 * one that a viewport of the same plane made, or a new one. The viewport
 * leaves the cut of its former plane.
 */
function updateViewportCut(
  viewport: Types.IViewport,
  segmentationId: string
): Promise<void> {
  const viewportCuts = cutsByViewport.get(viewport);
  const planeKey = getPlaneKey(viewport);
  const segmentationCuts = getSegmentationCuts(segmentationId);

  if (!viewportCuts || !planeKey || !segmentationCuts) {
    return Promise.resolve();
  }

  const plane = getPlaneCutKey(segmentationId, planeKey);
  const { inputs, completeSegments } = contourInputs(viewport, segmentationId);
  const key = JSON.stringify([
    plane,
    ...Array.from(inputs, ([index, ids]) => [index, ...ids]),
  ]);
  const current = viewportCuts.planeCuts.get(segmentationId);

  if (current?.key === key) {
    showSliceOfViewport(current, viewport);
    return current.done;
  }

  let planeCut = segmentationCuts.planeCuts.get(key);

  if (!planeCut) {
    const newPlaneCut: PlaneCut = {
      key,
      plane,
      inputs,
      completeSegments,
      segmentationId,
      viewports: new Set(),
      shownSlices: new Map(),
      sliceOfViewport: new Map(),
      waitingSurfaces: [],
      cutting: Promise.resolve(),
      released: false,
      done: undefined,
      finished: false,
      cutSegmentIndices: new Set(),
      failedSegmentIndices: new Set(),
      announcedViewports: new Set(),
    };

    planeCut = newPlaneCut;
    segmentationCuts.planeCuts.set(key, planeCut);
    planeCut.done = cutPlane(
      segmentationId,
      segmentationCuts,
      planeCut,
      viewport
    )
      .catch((error) =>
        report(segmentationCuts, 'all', `the cut failed: ${describe(error)}`)
      )
      .then(() => {
        newPlaneCut.finished = true;
      });
  }

  const shownPlaneCut = planeCut;

  planeCut.viewports.add(viewport);
  viewportCuts.planeCuts.set(segmentationId, planeCut);
  releasePlaneCut(segmentationId, current, viewport);
  showSliceOfViewport(planeCut, viewport);
  planeCut.done.then(() => announceContourCuts(viewport, shownPlaneCut));

  return planeCut.done;
}

/**
 * Whether the cuts of a segmentation on a viewport are all drawn for the
 * plane on display, by what the cuts keep: `'pending'` while the viewport
 * has not cut its plane for the current contours yet (no render of the
 * representation since it was added or since the contours changed, or a
 * change of plane that waits for the plane to settle) or while a conversion
 * or a cut of that plane runs; `'complete'` otherwise, also for a viewport
 * that cannot show a cut (a 3D viewport, one that shows nothing) and for a
 * segmentation without contours. A scroll keeps the plane, so it keeps the
 * state. Only the contour sets of a segmentation (`geometryIds`, as an
 * RTSTRUCT gives them) are cut, so a segmentation without them is complete.
 * Whether the viewport shows the representation at all is
 * `segmentation.getContourCutsState`.
 *
 * @param viewport - The viewport.
 * @param segmentationId - The id of the segmentation.
 */
function getViewportContourCutsState(
  pane: string | Types.IViewport,
  segmentationId: string
): 'pending' | 'complete' {
  const viewport = resolvePane(pane);

  if (
    !viewport ||
    viewport.type === Enums.ViewportType.VOLUME_3D ||
    !canCut(getSegmentation(segmentationId))
  ) {
    return 'complete';
  }

  const planeKey = getPlaneKey(viewport);

  if (!planeKey) {
    return 'complete';
  }

  const planeCut = cutsByViewport.get(viewport)?.planeCuts.get(segmentationId);

  return planeCut?.finished &&
    !planeCut.released &&
    planeCut.plane === getPlaneCutKey(segmentationId, planeKey)
    ? 'complete'
    : 'pending';
}

/**
 * Fires `SEGMENTATION_CONTOUR_CUTS_COMPLETED` for a viewport whose cut of its
 * plane is finished, once per cut and viewport, at the next animation frame:
 * the annotation render that the last cut asked for draws in that frame
 * before it, so the contours of the slice on display are drawn when the
 * event fires. Nothing fires when the viewport left the cut or its cut is
 * pending again by then (a change of plane or of the contours): the next cut
 * fires.
 */
function announceContourCuts(
  viewport: Types.IViewport,
  planeCut: PlaneCut
): void {
  window.requestAnimationFrame(() => {
    const { segmentationId } = planeCut;

    if (
      planeCut.announcedViewports.has(viewport) ||
      cutsByViewport.get(viewport)?.planeCuts.get(segmentationId) !==
        planeCut ||
      getViewportContourCutsState(viewport, segmentationId) !== 'complete'
    ) {
      return;
    }

    planeCut.announcedViewports.add(viewport);

    const sorted = (indices: Set<number>) => [...indices].sort((a, b) => a - b);
    const detail: SegmentationContourCutsCompletedEventDetail = {
      viewportId: viewport.id,
      renderingEngineId: viewport.renderingEngineId,
      segmentationId,
      segmentIndices: sorted(planeCut.cutSegmentIndices),
      failedSegmentIndices: sorted(planeCut.failedSegmentIndices),
    };

    triggerEvent(
      eventTarget,
      Events.SEGMENTATION_CONTOUR_CUTS_COMPLETED,
      detail
    );
  });
}

/**
 * Shows on a viewport the cut of the slice on display: the contour
 * annotations of that slice, made from the contours cut so far when no other
 * viewport of the plane shows it, in place of the ones of the slice that it
 * showed before. Nothing before the cut of the plane starts.
 */
function showSliceOfViewport(planeCut: PlaneCut, viewport: Types.IViewport) {
  const sliceIndex = (
    viewport as Types.IViewport & { getSliceIndex?: () => number }
  ).getSliceIndex?.();

  if (
    !planeCut.slices ||
    planeCut.released ||
    planeCut.sliceOfViewport.get(viewport) === sliceIndex
  ) {
    return;
  }

  hideSliceOfViewport(planeCut, viewport);

  if (sliceIndex === undefined) {
    return;
  }

  let shownSlice = planeCut.shownSlices.get(sliceIndex);

  if (!shownSlice) {
    shownSlice = {
      annotations: sliceAnnotations(
        planeCut,
        planeCut.slices.get(sliceIndex),
        viewport
      ),
      viewports: new Set(),
    };
    planeCut.shownSlices.set(sliceIndex, shownSlice);
  }

  setProjectedContours(
    viewport,
    planeCut.segmentationId,
    shownSlice.annotations
  );
  shownSlice.viewports.add(viewport);
  planeCut.sliceOfViewport.set(viewport, sliceIndex);
  triggerAnnotationRender([viewport]);
}

/**
 * Lets a viewport leave the slice that it shows; the annotations of the slice
 * go when no viewport of the plane shows it any more.
 */
function hideSliceOfViewport(
  planeCut: PlaneCut,
  viewport: Types.IViewport
): void {
  const sliceIndex = planeCut.sliceOfViewport.get(viewport);

  if (sliceIndex === undefined) {
    return;
  }

  planeCut.sliceOfViewport.delete(viewport);
  setProjectedContours(viewport, planeCut.segmentationId);

  const shownSlice = planeCut.shownSlices.get(sliceIndex);
  shownSlice?.viewports.delete(viewport);

  if (shownSlice && !shownSlice.viewports.size) {
    planeCut.shownSlices.delete(sliceIndex);
  }
}

/**
 * The contour annotations of the cut of one slice: the regions of each
 * segment, with their holes. A segment whose contours do not form regions
 * (building them throws) shows the lines of its cut instead
 * (`cutLinesOfSegment`), and the other segments of the slice keep their
 * regions; it is reported once for the plane. Nothing of it throws, so a
 * scroll draws every slice.
 */
function sliceAnnotations(
  planeCut: PlaneCut,
  contours: Map<number, SurfaceClipResult[]> | undefined,
  viewport: Types.IViewport
): Annotation[] {
  if (!contours?.size) return [];
  const polySeg = getPolySeg();
  const options = { viewport, segmentationId: planeCut.segmentationId };
  let cuts: Annotation[];
  try {
    cuts = polySeg.createContourAnnotations(contours, options);
  } catch {
    cuts = [];
    contours.forEach((segmentContours, segmentIndex) => {
      try {
        cuts.push(
          ...polySeg.createContourAnnotations(
            new Map([[segmentIndex, segmentContours]]),
            options
          )
        );
      } catch (error) {
        cuts.push(
          ...cutLinesOfSegment(polySeg, segmentIndex, segmentContours, options)
        );
        reportCutLines(planeCut, segmentIndex, segmentContours, error);
      }
    });
  }
  for (const cut of cuts) cut.isLocked = true;
  return cuts;
}

/**
 * The contours of one segment on one slice as the lines of the cut, without
 * regions: each closed loop is a closed contour of its own and each open line
 * stays open, all drawn as their lines without a fill (`drawAsOutline`), so
 * nothing is filled across a loop that would have been a hole. The PolySeg
 * add-on makes the annotations: a loop goes to it as an open line, so it
 * builds no region from it, and comes back closed.
 */
function cutLinesOfSegment(
  polySeg: ReturnType<typeof getPolySeg>,
  segmentIndex: number,
  contours: SurfaceClipResult[],
  options: { viewport: Types.IViewport; segmentationId: string }
): Annotation[] {
  const loops: SurfaceClipResult[] = [];
  const lines: SurfaceClipResult[] = [];

  for (const { points, lines: cells, numberOfCells, sliceIndex } of contours) {
    const loopCells: number[] = [];
    const lineCells: number[] = [];
    let loopCount = 0;
    let lineCount = 0;

    for (
      let i = 0, offset = 0;
      i < numberOfCells && offset < cells.length;
      i++
    ) {
      const start = offset + 1;
      const count = Math.min(cells[offset], cells.length - start);
      let open = count;

      offset = start + cells[offset];

      while (
        open > 1 &&
        isSamePoint(points, cells[start], cells[start + open - 1])
      ) {
        open--;
      }

      // A loop goes without the points that repeat its first point.
      const target = open < count ? loopCells : lineCells;

      if (open < count && open < 3) {
        continue;
      }

      target.push(open);
      for (let k = 0; k < open; k++) {
        target.push(cells[start + k]);
      }
      if (open < count) {
        loopCount++;
      } else {
        lineCount++;
      }
    }

    loops.push({
      points,
      lines: loopCells,
      numberOfCells: loopCount,
      sliceIndex,
    });
    lines.push({
      points,
      lines: lineCells,
      numberOfCells: lineCount,
      sliceIndex,
    });
  }

  const annotations: Annotation[] = [];

  try {
    for (const loop of polySeg.createContourAnnotations(
      new Map([[segmentIndex, loops]]),
      options
    )) {
      if (loop.data.contour.polyline.length < 3) continue;
      loop.data.contour.closed = true;
      annotations.push(loop);
    }
    annotations.push(
      ...polySeg.createContourAnnotations(
        new Map([[segmentIndex, lines]]),
        options
      )
    );
  } catch {
    // Cut data that gives no line at all shows nothing.
  }

  annotations.forEach(drawAsOutline);

  return annotations;
}

function isSamePoint(points: ArrayLike<number>, a: number, b: number) {
  return (
    a === b ||
    (points[a * 3] === points[b * 3] &&
      points[a * 3 + 1] === points[b * 3 + 1] &&
      points[a * 3 + 2] === points[b * 3 + 2])
  );
}

/**
 * Reports, once for the plane of a cut, a segment whose contours on a slice do
 * not form regions and show as the lines of the cut.
 */
function reportCutLines(
  planeCut: PlaneCut,
  segmentIndex: number,
  contours: SurfaceClipResult[],
  error: unknown
): void {
  const segmentationCuts = cutsBySegmentation.get(planeCut.segmentationId);
  const key = `regions|${planeCut.plane}`;

  if (!segmentationCuts || segmentationCuts.reported.has(key)) {
    return;
  }

  segmentationCuts.reported.add(key);
  cs3dLogger.warn(
    `The cut of segmentation ${planeCut.segmentationId}, segment ${segmentIndex}, on slice ${contours[0]?.sliceIndex} does not form regions: ${describe(error)}. The slices of this plane where that happens show the lines of the cut without a fill.`
  );
}

/**
 * Lets a viewport leave a cut; the annotations of the cut go when no viewport
 * shows it any more, and a cut that is still running adds none.
 */
function releasePlaneCut(
  segmentationId: string,
  planeCut: PlaneCut | undefined,
  viewport: Types.IViewport
): void {
  if (!planeCut) {
    return;
  }

  hideSliceOfViewport(planeCut, viewport);
  planeCut.viewports.delete(viewport);
  planeCut.announcedViewports.delete(viewport);

  if (planeCut.viewports.size) {
    return;
  }

  planeCut.released = true;
  planeCut.shownSlices.clear();
  planeCut.sliceOfViewport.clear();

  const segmentationCuts = cutsBySegmentation.get(segmentationId);
  if (segmentationCuts?.planeCuts.get(planeCut.key) === planeCut) {
    segmentationCuts.planeCuts.delete(planeCut.key);
  }
}

/**
 * Cuts the surfaces of the segments that do not lie in the plane of the
 * viewport with every slice of the viewport, and shows the cut of the slice on
 * display of each viewport of the plane as it grows: each surface is cut as
 * soon as it is made, with the others made while the cut before it ran, and
 * the contours of those segments are added to the slices on display. The
 * segments are converted in the order of `getConversionOrder`. The cut of a
 * plane that no viewport shows any more adds nothing.
 */
async function cutPlane(
  segmentationId: string,
  segmentationCuts: SegmentationCuts,
  planeCut: PlaneCut,
  viewport: Types.IViewport
): Promise<void> {
  const mask = getSegmentation(segmentationId);
  if (mask.sourceRepresentation && mask.sourceRepresentation !== 'Contour') {
    const indices = Object.keys(mask.segments)
      .map(Number)
      .filter((i) => i > 0);
    const polySeg = getAvailablePolySeg(segmentationCuts, indices);
    if (!polySeg) {
      indices.forEach((i) => planeCut.failedSegmentIndices.add(i));
      return;
    }
    const version = segmentationCuts.version;
    const raw = await polySeg.computeContourCuts(segmentationId, {
      viewport,
      segmentIndices: indices,
    });
    if (
      planeCut.released ||
      version !== segmentationCuts.version ||
      segmentationCuts.removed
    )
      return;
    planeCut.slices = groupBySlice(raw);
    raw.forEach((_, i) => planeCut.cutSegmentIndices.add(i));
    planeCut.viewports.forEach((v) => showSliceOfViewport(planeCut, v));
    return;
  }
  const viewPlaneNormal = viewport.getViewReference().viewPlaneNormal;
  const segmentIndices = getSegmentsToCut(
    segmentationCuts,
    viewPlaneNormal,
    planeCut
  );

  if (!segmentIndices.length) {
    return;
  }

  const polySeg = getAvailablePolySeg(segmentationCuts, segmentIndices);
  if (!polySeg) {
    segmentIndices.forEach((segmentIndex) =>
      planeCut.failedSegmentIndices.add(segmentIndex)
    );
    return;
  }

  planeCut.slices = new Map();

  await Promise.all(
    getConversionOrder(planeCut.inputs, segmentIndices, viewport).map(
      (segmentIndex) =>
        getSegmentSurface(segmentationCuts, segmentIndex, planeCut)
          .then((surface) => {
            if (!surface) {
              planeCut.failedSegmentIndices.add(segmentIndex);
              return;
            }

            return queueCut(planeCut, surface, polySeg).then(() => {
              planeCut.cutSegmentIndices.add(segmentIndex);
            });
          })
          .catch((error) => {
            planeCut.failedSegmentIndices.add(segmentIndex);
            report(
              segmentationCuts,
              'all',
              `the cut failed: ${describe(error)}`
            );
          })
    )
  );
}

/**
 * Puts a surface in the queue of the cut of a plane. A cut takes every
 * surface that waits when it starts, so the surfaces made while one cut runs
 * go into the next one together.
 */
function queueCut(
  planeCut: PlaneCut,
  surface: SurfacesInfo,
  polySeg: ReturnType<typeof getPolySeg>
): Promise<void> {
  planeCut.waitingSurfaces.push(surface);
  // All surfaces taken by the same cut must see the same result or error.
  if (planeCut.waitingSurfaces.length > 1) return planeCut.cutting;
  planeCut.cutting = planeCut.cutting
    .catch(() => undefined)
    .then(() => cutWaitingSurfaces(planeCut, polySeg));

  return planeCut.cutting;
}

/**
 * Cuts the surfaces that wait with every slice of the plane, in one task of
 * the worker, keeps their contours by slice, and adds the contours of each
 * slice on display to the annotations of that slice.
 */
async function cutWaitingSurfaces(
  planeCut: PlaneCut,
  polySeg: ReturnType<typeof getPolySeg>
): Promise<void> {
  const surfaces = planeCut.waitingSurfaces.splice(0);
  const viewport = [...planeCut.viewports][0];

  if (!surfaces.length || planeCut.released || !viewport) {
    return;
  }

  const clipped = await polySeg.clipAndCacheSurfacesForViewport(
    surfaces,
    viewport
  );

  if (planeCut.released) {
    return;
  }

  const cutSlices = groupBySlice(polySeg.extractContourData(clipped));

  cutSlices.forEach((contours, sliceIndex) => {
    const slice = planeCut.slices.get(sliceIndex) ?? new Map();

    contours.forEach((segmentContours, segmentIndex) =>
      slice.set(segmentIndex, segmentContours)
    );
    planeCut.slices.set(sliceIndex, slice);
  });

  planeCut.shownSlices.forEach((shownSlice, sliceIndex) => {
    const shownViewport = [...shownSlice.viewports][0];

    const additions =
      shownViewport &&
      sliceAnnotations(planeCut, cutSlices.get(sliceIndex), shownViewport);
    if (additions?.length) {
      shownSlice.annotations.push(...additions);
      triggerAnnotationRender([...shownSlice.viewports]);
    }
  });

  // A cut that only touches other slices cannot change the current SVG.
  planeCut.viewports.forEach((viewport) =>
    showSliceOfViewport(planeCut, viewport)
  );
}

/** The contours of a cut by slice, and in each slice by segment. */
function groupBySlice(
  contoursBySegment: Map<number, SurfaceClipResult[]>
): Map<number, Map<number, SurfaceClipResult[]>> {
  const slices = new Map<number, Map<number, SurfaceClipResult[]>>();

  contoursBySegment.forEach((contours, segmentIndex) =>
    contours.forEach((contour) => {
      if (!slices.has(contour.sliceIndex)) {
        slices.set(contour.sliceIndex, new Map());
      }

      const slice = slices.get(contour.sliceIndex);
      if (!slice.has(segmentIndex)) {
        slice.set(segmentIndex, []);
      }
      slice.get(segmentIndex).push(contour);
    })
  );

  return slices;
}

/**
 * The segments of a segmentation that a viewport of this normal shows as a
 * cut: those whose contours do not lie in its plane. A segment with contours
 * on planes that are not parallel cannot be made into a surface; it is
 * reported, counted as failed in the cut of the plane, and not cut, and its
 * contours of the plane of the viewport show.
 */
function getSegmentsToCut(
  segmentationCuts: SegmentationCuts,
  viewPlaneNormal: Types.Point3,
  planeCut: PlaneCut
): number[] {
  const annotationUIDsMap = planeCut.inputs;
  const segmentIndices: number[] = [];

  annotationUIDsMap?.forEach((annotationUIDs, segmentIndex) => {
    const normals = [...annotationUIDs]
      .map(
        (annotationUID) =>
          (getAnnotation(annotationUID) as ContourSegmentationAnnotation)
            ?.metadata?.viewPlaneNormal
      )
      .filter(Boolean);

    if (!normals.length) {
      return;
    }

    if (normals.some((normal) => !isParallel(normal, normals[0]))) {
      planeCut.failedSegmentIndices.add(segmentIndex);
      report(
        segmentationCuts,
        segmentIndex,
        'its contours lie on planes that are not parallel, which the conversion to a surface does not support'
      );
      return;
    }

    if (!isParallel(normals[0], viewPlaneNormal)) {
      segmentIndices.push(segmentIndex);
    }
  });

  return segmentIndices;
}

/**
 * The order in which the segments of a plane are converted: first the ones
 * whose contours reach the slice that the viewport shows, then the others,
 * and in each group the ones with fewer contour points first, as a
 * conversion takes longer for more points. The worker converts in the order
 * asked, so the first cuts come soon and where the viewport looks.
 */
function getConversionOrder(
  annotationUIDsMap: Map<number, Set<string>>,
  segmentIndices: number[],
  viewport: Types.IViewport
): number[] {
  const { viewPlaneNormal, cameraFocalPoint } = viewport.getViewReference();
  const depthOfSlice = cameraFocalPoint
    ? vec3.dot(cameraFocalPoint, viewPlaneNormal)
    : undefined;
  const segments = segmentIndices.map((segmentIndex) => {
    let points = 0;
    let nearest = Infinity;
    let farthest = -Infinity;

    annotationUIDsMap?.get(segmentIndex)?.forEach((annotationUID) => {
      const polyline =
        (getAnnotation(annotationUID) as ContourSegmentationAnnotation)?.data
          ?.contour?.polyline ?? [];

      points += polyline.length;
      polyline.forEach((point) => {
        const depth = vec3.dot(point, viewPlaneNormal);

        nearest = Math.min(nearest, depth);
        farthest = Math.max(farthest, depth);
      });
    });

    return {
      segmentIndex,
      points,
      onSlice:
        depthOfSlice !== undefined &&
        nearest <= depthOfSlice &&
        depthOfSlice <= farthest,
    };
  });

  return segments
    .sort(
      (a, b) => Number(b.onSlice) - Number(a.onSlice) || a.points - b.points
    )
    .map(({ segmentIndex }) => segmentIndex);
}

/**
 * The PolySeg add-on, or undefined after one report for each segment that
 * would need it.
 */
function getAvailablePolySeg(
  segmentationCuts: SegmentationCuts,
  segmentIndices: number[]
): ReturnType<typeof getPolySeg> | undefined {
  if (!getAddOns()?.polySeg) {
    segmentIndices.forEach((segmentIndex) =>
      report(
        segmentationCuts,
        segmentIndex,
        'the PolySeg add-on is not registered; register it with cornerstoneTools.init({ addons: { polySeg } }) to draw contours on planes other than their own'
      )
    );
    return;
  }

  return getPolySeg();
}

/**
 * The surface of a segment: the one of the Surface representation of the
 * segmentation when it has one, else the one that the PolySeg add-on makes
 * from the contours, once per version of the contours. A conversion that
 * fails or gives no surface is reported and gives undefined.
 */
function getSegmentSurface(
  segmentationCuts: SegmentationCuts,
  segmentIndex: number,
  { inputs, completeSegments }: PlaneCut
): Promise<SurfacesInfo | undefined> {
  const uids = inputs.get(segmentIndex);
  // A surface of all phases cannot stand in for a subset of the contours.
  if (completeSegments.has(segmentIndex)) {
    const mask = getSegmentation(segmentationCuts.segmentationId);
    const represented = getRepresentedSurface(mask, segmentIndex);
    if (represented) return Promise.resolve(represented);
  }
  const key = JSON.stringify([segmentIndex, ...uids]);
  let surface = segmentationCuts.surfaces.get(key);
  if (!surface) {
    surface = convertSegment(segmentationCuts, segmentIndex, inputs);
    segmentationCuts.surfaces.set(key, surface);
  }
  return surface;
}

function getRepresentedSurface(
  segmentation: Segmentation | undefined,
  segmentIndex: number
): SurfacesInfo | undefined {
  const geometryId =
    segmentation?.representationData.Surface?.geometryIds?.get(segmentIndex);
  const surface = geometryId
    ? (cache.getGeometry(geometryId)?.data as Types.ISurface)
    : undefined;

  if (!surface?.points?.length) {
    return;
  }

  return {
    id: geometryId,
    points: surface.points,
    polys: surface.polys,
    segmentIndex,
  };
}

/** Cut surfaces are private to the matching contour set. No partially
 * converted representation or geometry is published to the segmentation. */
async function convertSegment(
  cuts: SegmentationCuts,
  segmentIndex: number,
  annotationUIDsMap: Map<number, Set<string>>
): Promise<SurfacesInfo | undefined> {
  const { version } = cuts;
  try {
    const surface = await getPolySeg().convertContourToSurface(
      { annotationUIDsMap },
      segmentIndex,
      { isCurrent: () => !cuts.removed && cuts.version === version }
    );
    if (cuts.removed || cuts.version !== version) return;
    if (!surface?.points?.length) {
      report(cuts, segmentIndex, 'the conversion gave no surface');
      return;
    }
    return {
      id: utilities.uuidv4(),
      segmentIndex,
      points: surface.points,
      polys: surface.polys,
    };
  } catch (error) {
    if (!cuts.removed && cuts.version === version)
      report(cuts, segmentIndex, describe(error));
  }
}

/** Compute membership before conversion. A plane may legitimately contain
 * contours at different positions. The slice is applied after the cut. The
 * contours of a 4D series are those of one phase: a scope that shows every
 * phase must not join them into one surface. */
function contourInputs(viewport: Types.IViewport, segmentationId: string) {
  const context = scopeContext(viewport);
  const owner = segmentationEntry(segmentationId);
  const phase = owner && shownContours(owner, viewport).phase;
  const phaseOf = contourPhaseReader();
  const inPhase = ({ metadata }: Annotation) =>
    phase === undefined || [undefined, phase].includes(phaseOf(metadata));
  const inputs = new Map<number, Set<string>>();
  const completeSegments = new Set<number>();
  const all =
    getSegmentation(segmentationId)?.representationData.Contour
      ?.annotationUIDsMap;
  all?.forEach((ids, index) => {
    const included = new Set<string>();
    for (const id of ids) {
      const annotation = getAnnotation(id);
      const entry = annotationEntry(id);
      if (
        annotation &&
        inPhase(annotation) &&
        (!entry || eyesOpen(viewport, entry)) &&
        matchAnnotation(context, annotation).allowed
      )
        included.add(id);
    }
    if (!included.size) return;
    inputs.set(index, included);
    if (included.size === ids.size) completeSegments.add(index);
  });
  return { inputs, completeSegments };
}

function canCut(mask?: Segmentation) {
  return (
    mask &&
    (mask.sourceRepresentation === 'Labelmap' ||
      mask.sourceRepresentation === 'Surface' ||
      !!mask.representationData.Contour?.geometryIds?.length)
  );
}

function getSegmentationCuts(
  segmentationId: string
): SegmentationCuts | undefined {
  if (!canCut(getSegmentation(segmentationId))) {
    return;
  }

  const existing = cutsBySegmentation.get(segmentationId);
  if (existing) {
    return existing;
  }

  const segmentationCuts: SegmentationCuts = {
    segmentationId,
    version: 0,
    removed: false,
    surfaces: new Map(),
    reported: new Set(),
    planeCuts: new Map(),
  };
  cutsBySegmentation.set(segmentationId, segmentationCuts);

  return segmentationCuts;
}

/**
 * The key of the cut of a segmentation for a plane: the plane and the
 * version of the contours, so a change of either makes a new cut.
 */
function getPlaneCutKey(segmentationId: string, planeKey: string): string {
  return `${planeKey}|${cutsBySegmentation.get(segmentationId)?.version ?? 0}`;
}

/**
 * The plane of a viewport as its cuts depend on it: the content (the volume,
 * or the images of the stack) and the view plane normal. A scroll, a pan and
 * a zoom keep it. Undefined while the viewport shows nothing that has slices.
 */
function getPlaneKey(viewport: Types.IViewport): string | undefined {
  const mode = getViewportDrawing(viewport);
  const sliceViewport = viewport as Types.IViewport & {
    getVolumeId?: () => string | undefined;
    getImageIds?: () => string[];
  };
  const imageIds = mode === 'stack' ? sliceViewport.getImageIds?.() : [];
  const content =
    mode === 'volume'
      ? sliceViewport.getVolumeId?.()
      : imageIds?.length
        ? `${imageIds.length}|${imageIds[0]}|${imageIds[imageIds.length - 1]}`
        : undefined;
  const reference = content && viewport.getViewReference();
  const viewPlaneNormal = reference?.viewPlaneNormal;

  if (!viewPlaneNormal) {
    return;
  }

  return `${mode}|${content}|${reference.dimensionGroupNumber ?? ''}|${viewPlaneNormal
    .map((value) => Math.round(value * 1e4) / 1e4 + 0)
    .join(',')}`;
}

function isParallel(a: Types.Point3, b: Types.Point3): boolean {
  return Math.abs(vec3.dot(a, b)) > PARALLEL_THRESHOLD;
}

/**
 * Reports a segment that gets no cut, once per reason and per version of the
 * contours of the segmentation.
 */
function report(
  segmentationCuts: SegmentationCuts,
  segmentIndex: number | 'all',
  reason: string
): void {
  const key = `${segmentIndex}|${reason}`;

  if (segmentationCuts.reported.has(key)) {
    return;
  }

  segmentationCuts.reported.add(key);
  cs3dLogger.warn(
    `The contours of segmentation ${segmentationCuts.segmentationId}${
      segmentIndex === 'all' ? '' : `, segment ${segmentIndex},`
    } are not drawn on planes other than their own: ${reason}.`
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A new version of the contours of a segmentation: its surfaces are made
 * again and its failures reported again. The viewports cut again at the
 * next render of the representation, and leave the cuts of the old version.
 * The tools call it on SEGMENTATION_DATA_MODIFIED.
 *
 * @param segmentationId - The id of the segmentation.
 */
function updateContourCutsOfModifiedSegmentation(segmentationId: string): void {
  const segmentationCuts = cutsBySegmentation.get(segmentationId);

  if (!segmentationCuts) {
    return;
  }

  segmentationCuts.version++;
  segmentationCuts.surfaces.clear();
  segmentationCuts.reported.clear();
}

/**
 * Forgets a segmentation: its cuts leave every viewport and the surfaces that
 * were made for them leave the cache. The tools call it on
 * SEGMENTATION_REMOVED.
 *
 * @param segmentationId - The id of the segmentation.
 */
function removeContourCutsOfSegmentation(segmentationId: string): void {
  const segmentationCuts = cutsBySegmentation.get(segmentationId);

  cutsByViewport.forEach((viewportCuts, viewport) => {
    if (viewportCuts.planeCuts.has(segmentationId)) {
      removeContourCuts(viewport, segmentationId);
    }
  });

  if (!segmentationCuts) {
    return;
  }

  segmentationCuts.removed = true;
  segmentationCuts.planeCuts.forEach((planeCut) => {
    planeCut.viewports.clear();
    releasePlaneCut(segmentationId, planeCut, undefined);
  });
  cutsBySegmentation.delete(segmentationId);
}

export {
  updateContourCuts,
  getViewportContourCutsState,
  removeContourCuts,
  removeContourCutsOfViewport,
  removeContourCutsOfSegmentation,
  updateContourCutsOfModifiedSegmentation,
};
