import { utilities } from '@cornerstonejs/core';
import {
  combineStatus,
  type ReplayStatus,
} from '@cornerstonejs/core/utilities/historyMemo/bridge';
import type { SegmentTarget } from '../../display/types';
import { ChangeTypes } from '../../enums';
import { invalidateAnnotation } from '../../stateManagement/annotation/annotationIndex';
import {
  presencePart,
  type PresencePart,
} from '../../stateManagement/annotation/annotationPresence';
import {
  captureShape,
  shapePart,
} from '../../stateManagement/annotation/annotationShape';
import { DerivedContours } from '../../stateManagement/annotation/derivedContours';
import type { Cause } from '../../stateManagement/annotation/eventCause';
import { reportModified } from '../../stateManagement/annotation/helpers/state';
import { stageAnnotations } from '../../stateManagement/annotation/stageAnnotations';
import { performEdit, type Presence } from '../../stateManagement/editHistory';
import {
  annotationEntry,
  getEntry,
  guard,
  rejectChange,
  type Entry,
} from '../../stateManagement/records';
import { contourDestination } from '../../stateManagement/segmentation/utilities/contourDestination';
import type { ContourEditOptions } from '../../stateManagement/segmentation/utilities/contourEdits';
import {
  triggerSegmentationDataModified,
  triggerSegmentationModified,
} from '../../stateManagement/segmentation/triggerSegmentationEvents';
import { hasToolByName } from '../../store/addTool';
import type {
  ContourSegmentationAnnotation as Contour,
  Segment,
} from '../../types';
import { validRegion } from '../contours/region';
import { FREEHAND, becomeFreehand } from './freehandContour';

const log = utilities.logger.toolsLog.getLogger(
  'utilities.contourSegmentation.replaceContours'
);

export type RegionChange = {
  annotation: Contour;
  contour: Contour['data']['contour'];
};
type Options = ContourEditOptions &
  Partial<Pick<Segment, 'label' | 'color'>> & {
    /** The user drew this in the viewport, so interpolation follows the new
     * contours too. */
    drawn?: boolean;
    /** The outline by hand that this comes from. Its segment can be new. */
    stroke?: Contour;
  };

/** The controls of a spline or a livewire decide its outline. They cannot
 * describe another one, and a spline would draw the old one again. */
function losesControls({ annotation, contour }: RegionChange) {
  const { data, metadata } = annotation;
  return (
    metadata.toolName !== FREEHAND &&
    (!!data.spline || data.handles?.points?.length > 2) &&
    contour.polyline !== data.contour.polyline &&
    !utilities.deepEqual(contour.polyline, data.contour.polyline)
  );
}

function setRegion(annotation: Contour, next: RegionChange['contour']) {
  const { polyline, closed, windingDirection, holes } =
    utilities.deepClone(next);
  const { contour } = annotation.data;
  Object.assign(contour, { polyline, closed, windingDirection });
  if (holes?.length) contour.holes = holes;
  else delete contour.holes;
}

/**
 * Store a planned change of contours as one step. It removes, adds and changes
 * contours, names the segment and creates it when it is new. What
 * interpolation derives from them goes into the same step.
 */
export function replaceContours(
  target: SegmentTarget,
  removed: Contour[],
  added: Contour[],
  options: Options,
  updated: RegionChange[] = []
) {
  if (!removed.length && !added.length && !updated.length) return false;
  const inputs = [...removed, ...updated.map((item) => item.annotation)];
  const entries = inputs.map((item) => annotationEntry(item.annotationUID));
  if (
    !inputs.every(
      (item, i) => entries[i]?.data() === item && guard(entries[i], true)
    )
  )
    return false;
  if (
    !updated.every(({ annotation, contour }) =>
      validRegion(annotation, contour)
    ) ||
    !added.every((item) => validRegion(item))
  )
    return rejectChange('representation', target, options.viewport);
  const redrawn = new Set(updated.filter(losesControls));
  if (redrawn.size && !hasToolByName(FREEHAND)) {
    log.warn(`${FREEHAND} is not registered. Cannot store the outline.`);
    return false;
  }
  const { viewport } = options;
  const destination = contourDestination(target, viewport, options);
  if (!destination) return false;
  const { entry, created } = destination;
  let insertion: ReturnType<typeof stageAnnotations>;
  if (added.length) {
    try {
      const { collectionId } = entry;
      insertion = stageAnnotations(added, { collectionId, viewport });
    } finally {
      if (!insertion) destination.remove();
    }
    if (!insertion) return false;
  }

  // The contours of other segments that this one takes over.
  const targets = new Map([[entry.key, target]]);
  for (const { data } of inputs)
    targets.set(getEntry(data.segmentation).key, data.segmentation);
  const old = removed.length ? presencePart(removed, false) : undefined;
  let next: PresencePart | undefined;
  const changes = updated.map(({ annotation }) =>
    captureShape(annotationEntry(annotation.annotationUID))
  );
  const shapes = shapePart(changes, {
    apply() {
      for (const change of updated) {
        const { annotation, contour } = change;
        setRegion(annotation, contour);
        if (redrawn.has(change)) becomeFreehand(annotation);
        // An edit by hand makes a generated contour one of the user.
        if (annotation.autoGenerated) annotation.autoGenerated = false;
      }
    },
  });
  // A new segment comes and goes with its name.
  const names = created ? undefined : namesPart(entry, options);
  const derived = new DerivedContours(() => [...inputs, ...added]);
  const forgetStats = () => {
    (entry.data() as Segment).cachedStats = {};
  };

  function announce(undo: boolean, first?: boolean, cause?: Cause) {
    if (first) insertion?.announce(true);
    else next?.announce(undo);
    old?.announce(undo, first, cause);
    if (created || names) triggerSegmentationModified(target.segmentationId);
    if (first)
      for (const { annotation } of updated) {
        invalidateAnnotation(annotation);
        reportModified(annotation, undefined, undefined, cause);
      }
    else shapes.announce(undo);
    for (const { segmentationId, segmentIndex } of targets.values())
      triggerSegmentationDataModified(segmentationId, undefined, segmentIndex);
    if (first && options.drawn)
      for (const record of added)
        reportModified(
          record,
          viewport?.element,
          ChangeTypes.HandlesUpdated,
          cause
        );
  }

  performEdit({
    id: entry.key,
    operationType: 'annotation',
    items: created ? [{ entry, added: true }] : [],
    affected: created ? [] : [entry],
    owned: () => [
      ...(old?.entries ?? []),
      ...(next?.entries ?? []),
      ...changes.map((change) => change.entry),
    ],
    parts: [
      derived.joined({
        check(undo, presence) {
          // Contours that arrived in the new segment outside history.
          if (
            undo &&
            created &&
            [...entry.children].some(
              (child) =>
                !next?.entries.has(child) && presence?.get(child) !== false
            )
          )
            return 'retired';
          const parts = [old, next, changes.length && shapes, names];
          return combineStatus(
            parts.filter(Boolean).map((part) => part.check(undo, presence))
          );
        },
        replay(undo, first) {
          if (undo) {
            shapes.replay(true, first);
            next?.replay(true);
            old?.replay(true);
            names?.replay(true);
            forgetStats();
            destination.remove();
            return;
          }
          if (!first) destination.restore();
          forgetStats();
          names?.replay(false);
          if (first) {
            insertion?.commit();
            if (added.length)
              next = presencePart(added, true, ...(created ? [entry] : []));
          }
          old?.replay(false);
          if (!first) next?.replay(false);
          shapes.replay(false, first);
        },
        announce,
      }),
    ],
  });
  return target.segmentIndex;
}

/** Remove contours of one segment. Check them all before the first one goes. */
export function removeContours(
  target: SegmentTarget,
  records: Contour[],
  options: ContourEditOptions
) {
  return replaceContours(target, records, [], options) !== false;
}

/** The label and color that a command gives to an existing segment. A newer
 * name from the application stays. */
function namesPart(entry: Entry, options: Options) {
  const segment = () => entry.data() as Segment;
  const before = segment();
  const changes = (['label', 'color'] as const)
    .filter((key) => options[key] !== undefined)
    .map((key) => ({ key, from: before[key], to: options[key] }))
    .filter(({ from, to }) => !utilities.deepEqual(from, to));
  if (!changes.length) return;
  const open = (undo: boolean) =>
    changes.filter(({ key, from, to }) =>
      utilities.deepEqual(segment()[key], undo ? to : from)
    );
  return {
    check: (undo: boolean, presence?: Presence): ReplayStatus =>
      !!presence || !!open(undo).length || 'superseded',
    replay(undo: boolean) {
      for (const { key, from, to } of open(undo))
        Object.assign(segment(), { [key]: undo ? from : to });
    },
  };
}
