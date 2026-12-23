import { utilities, getEnabledElements, type Types } from '@cornerstonejs/core';
import { replaceContours } from '../../utilities/contourSegmentation/replaceContours';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import { check } from '../../display/evaluation';
import {
  contourPlane,
  sameSliceAs,
} from '../../utilities/contourSegmentation/contourPlanes';
import { drawingViewport, queryRecords } from './annotationIndex';
import { detachRecords, removeRecords } from './removeRecords';
import {
  validRegion,
  holeFromAnnotation,
} from '../../utilities/contours/region';
import { fillRegions } from '../segmentation/utilities/contourHoles';
import type {
  Annotation,
  ContourHole,
  ContourSegmentationAnnotation,
} from '../../types';
import { annotationEntry, guard, isCurrent, type Entry } from '../records';
import { outsideBatch } from '../batch';
import { editAnnotation } from './annotationEdit';

export interface LiveContour {
  readonly closed: boolean;
  /** Returns an owner-local ID, or false when the cut would be invalid. */
  addHole(points: Types.Point3[]): string | false;
  fillHole(holeId: string): boolean;
}

export function liveContour(entry: Entry): LiveContour {
  const record = entry.data() as Annotation;
  const shape = () => record.data?.contour;
  if (!shape()) return;
  function change(holes: ContourHole[], addedHole?: ContourHole) {
    outsideBatch();
    if (
      !isCurrent(entry) ||
      !shape()?.closed ||
      !guard(entry) ||
      !validRegion(record, { ...shape(), holes }, addedHole)
    )
      return false;
    if (record.data.segmentation) {
      const annotation = record as ContourSegmentationAnnotation;
      return !!replaceContours(annotation.data.segmentation, [], [], {}, [
        { annotation, contour: { ...annotation.data.contour, holes } },
      ]);
    }
    const repaint = () =>
      triggerAnnotationRender(
        getEnabledElements()
          .filter(
            ({ FrameOfReferenceUID }) =>
              !record.metadata.FrameOfReferenceUID ||
              FrameOfReferenceUID === record.metadata.FrameOfReferenceUID
          )
          .map(({ viewport }) => viewport)
      );
    editAnnotation(entry, {
      apply() {
        if (holes.length) shape().holes = holes;
        else delete shape().holes;
      },
      announce: repaint,
    });
    return true;
  }
  return Object.freeze({
    get closed() {
      return isCurrent(entry) && !!shape()?.closed;
    },
    addHole(points: Types.Point3[]) {
      const holeId = utilities.uuidv4();
      const hole = { polyline: utilities.deepClone(points), holeId };
      return change([...(shape()?.holes ?? []), hole], hole) ? holeId : false;
    },
    fillHole(holeId: string) {
      const holes = shape()?.holes;
      if (!holeId || !holes?.some((h) => h.holeId === holeId)) return false;
      if (!isCurrent(entry)) return false;
      if (record.data.segmentation) {
        const annotation = record as ContourSegmentationAnnotation;
        return !!fillRegions(annotation.data.segmentation, {}, undefined, {
          annotation,
          holeId,
        });
      }
      return change(holes.filter((h) => h.holeId !== holeId));
    },
  });
}

/** A modifier-drawn ROI boundary is temporary. A regular drawing inside an
 * existing ROI remains independent. Do not guess between overlapping ROIs. */
export function consumeRoiCut(source: Annotation) {
  const viewport = drawingViewport.get(source)?.deref();
  const hole = holeFromAnnotation(source);
  if (
    !viewport ||
    !contourPlane(source) ||
    annotationEntry(source.annotationUID)?.data() !== source
  )
    return false;
  const onSlice = sameSliceAs(source);
  const candidates = queryRecords({
    collectionId: source.collectionId,
    toolName: source.metadata.toolName,
  }).filter(
    (item) =>
      item !== source &&
      !item.data.segmentation &&
      item.data.contour?.closed &&
      onSlice(item) &&
      check(viewport, 'edit', { annotationUID: item.annotationUID }).allowed &&
      validRegion(
        item,
        {
          ...item.data.contour,
          holes: [...(item.data.contour.holes ?? []), hole],
        },
        hole
      )
  );
  const [owner] = candidates;
  if (candidates.length !== 1) {
    removeRecords([source]);
    return true;
  }
  const entry = annotationEntry(owner.annotationUID);
  hole.holeId = utilities.uuidv4();
  // The outline was never a step of its own, so it goes with the first event.
  let tellRemoved: ReturnType<typeof detachRecords>;
  editAnnotation(entry, {
    viewport,
    apply() {
      (owner.data.contour.holes ??= []).push(hole);
      tellRemoved = detachRecords([source]);
    },
    announce() {
      tellRemoved?.();
      tellRemoved = undefined;
    },
  });
  return true;
}
