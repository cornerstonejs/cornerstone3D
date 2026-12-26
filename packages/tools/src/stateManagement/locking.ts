import { eventTarget, triggerEvent, type Types } from '@cornerstonejs/core';
import { liveContour, type LiveContour } from './annotation/liveContour';
import { getMeasurements, viewportOption } from './annotation/getMeasurements';
import { finite, text } from './annotation/measurementValues';
import getStatistics from '../utilities/segmentation/getStatistics';
import { check, checkData } from '../display/evaluation';
import { released } from '../display/lifetime';
import { itemDisplay } from '../display/itemDisplay';
import type {
  ItemDisplay,
  AnnotationTarget,
  SegmentationTarget,
  SegmentTarget,
  CollectionTarget,
} from '../display/types';
import type { Annotation } from '../types/AnnotationTypes';
import type { NamedStatistics } from '../types/CalculatorTypes';
import type { MeasurementResult } from '../types/MeasurementResultTypes';
import type { Segment, Segmentation } from '../types/SegmentationStateTypes';
import { Events } from '../enums';
import { stage, publish, type Prepared } from './batch';
import { performEdit, type EditPart } from './editHistory';
import {
  accessChanged,
  assertId,
  onAttach,
  onDetach,
  annotationEntry,
  dependOn,
  displayChanged,
  getEntry,
  isCurrent,
  protectedBy,
  segmentationEntry,
  type Entry,
} from './records';

export interface Lockable {
  /** Effective user lock, including ancestor locks. */
  readonly isLocked: boolean;
  /** Effective application protection. */
  readonly isReadOnly: boolean;
  lock(): boolean;
  unlock(): boolean;
}
export interface LiveCollection extends Lockable {
  readonly display: ItemDisplay<CollectionTarget>;
}
/** Identity fields remain after removal. The other fields then read
 * undefined. Change the data with the state and segmentation functions. */
export interface LiveAnnotation extends Lockable {
  readonly annotationUID: string;
  readonly toolName: string | undefined;
  /** The stored label. It can be empty. */
  readonly label: string | undefined;
  readonly display: ItemDisplay<AnnotationTarget>;
  readonly contour?: LiveContour;
  /**
   * The current results, one per measured target, as frozen copies. With a
   * viewport, only the targets that viewport measures with the tool's
   * filters. Empty when nothing is measured. A read never calculates.
   */
  getMeasurements(options?: {
    viewport: Types.IViewport;
  }): readonly MeasurementResult[];
}
export interface LiveSegment extends Lockable {
  readonly segmentationId: string;
  readonly segmentIndex: number;
  /** Stays the same when the index or the label changes. */
  readonly segmentUID: string | undefined;
  readonly label: string | undefined;
  readonly display: ItemDisplay<SegmentTarget>;
  /**
   * The statistics of this segment from `utilities.segmentation.getStatistics`.
   * A viewport selects the dimension group or video frame it shows. Undefined
   * when there is no data, or when the segment is removed or replaced.
   */
  computeStatistics(options?: {
    viewport: Types.IViewport;
  }): Promise<NamedStatistics | undefined>;
}
export interface LiveSegmentation extends Lockable {
  readonly segmentationId: string;
  readonly label: string | undefined;
  /** The selected index. It can name a segment that a first stroke will create. */
  readonly activeSegmentIndex: number | undefined;
  readonly display: ItemDisplay<SegmentationTarget>;
  segment(index: number): LiveSegment | undefined;
}

type Change = { entry: Entry; locked: boolean };

// This secondary index exists for the legacy aggregate event only.
const lockedIds = new Set<string>();
onAttach((entry) => {
  if (entry.target.annotationUID && entry.locked)
    lockedIds.add(entry.target.annotationUID);
});
onDetach((entry) => {
  if (entry.target.annotationUID) lockedIds.delete(entry.target.annotationUID);
});

/** The lock on this side of the step. */
const lockAfter = ({ locked }: Change, undo: boolean) =>
  undo ? !locked : locked;

/** Set every lock before anybody hears of one. A lock that changed outside
 * history since stays as it is. */
function locksPart(changes: readonly Change[]): EditPart {
  let open = changes;
  const remaining = (undo: boolean) =>
    changes.filter(
      (change) => change.entry.locked === lockAfter(change, !undo)
    );
  return {
    check: (undo) => remaining(undo).length > 0 || 'superseded',
    replay(undo, first) {
      if (!first) open = remaining(undo);
      for (const change of open) {
        const { entry } = change;
        entry.locked = lockAfter(change, undo);
        entry.revision++;
        const { annotationUID } = entry.target;
        if (!annotationUID) continue;
        if (entry.locked) lockedIds.add(annotationUID);
        else lockedIds.delete(annotationUID);
      }
    },
    announce: () => publish(() => tellLocks(open)),
  };
}

function tellLocks(changes: readonly Change[]) {
  if (!changes.length) return;
  const added: string[] = [];
  const removed: string[] = [];
  const masks = new Set<string>();
  for (const { entry } of changes) {
    const { annotationUID, segmentationId } = entry.target;
    if (annotationUID) (entry.locked ? added : removed).push(annotationUID);
    if (segmentationId) masks.add(segmentationId);
  }
  // A cancelled stroke must observe the entire new policy.
  accessChanged();
  if (added.length || removed.length) {
    const locked = [...lockedIds];
    triggerEvent(eventTarget, Events.ANNOTATION_LOCK_CHANGE, {
      added,
      removed,
      locked,
    });
  }
  for (const segmentationId of masks) {
    triggerEvent(eventTarget, Events.SEGMENTATION_MODIFIED, { segmentationId });
  }
  if (added.length + removed.length !== changes.length) {
    displayChanged(
      undefined,
      changes.length === 1 ? changes[0].entry.target : undefined
    );
  }
}

function prepareLocks(
  commands: readonly Change[],
  viewport?: Types.IViewport
): Prepared {
  const choices = new Map<Entry, boolean>();
  for (const { entry, locked } of commands) {
    if (!isCurrent(entry))
      return { ok: false, reason: 'noTarget', target: entry.target };
    if (choices.has(entry) && choices.get(entry) !== locked) {
      throw new Error('Conflicting locks on the same item');
    }
    choices.set(entry, locked);
  }
  if (viewport && released(viewport)) return { ok: false, reason: 'view' };
  const changes: Change[] = [];
  for (const [entry, locked] of choices) {
    for (let parent = entry.parent; parent; parent = parent.parent) {
      if (!choices.has(parent)) continue;
      if (choices.get(parent) !== locked)
        throw new Error('Conflicting locks on parent and child');
    }
    // Every named target keeps its own lock after a parent is unlocked.
    const { target } = entry;
    const result = viewport
      ? check(viewport, 'lock', target, choices)
      : checkData('lock', target, choices);
    if ('reason' in result) return { ok: false, reason: result.reason, target };
    if (entry.locked !== locked) changes.push({ entry, locked });
  }
  return {
    ok: true,
    commit() {
      if (!changes.length) return false;
      performEdit({
        id: changes[0].entry.key,
        operationType: 'lock',
        affected: changes.map((item) => item.entry),
        parts: [locksPart(changes)],
      });
      return true;
    },
  };
}

/** Delegates to getStatistics. Nothing starts for a removed segment, and a
 * result that arrives after its removal or replacement is dropped. */
async function computeStatistics(
  entry: Entry,
  options?: { viewport: Types.IViewport }
): Promise<NamedStatistics | undefined> {
  const viewport = viewportOption(options);
  if (!isCurrent(entry) || (viewport && released(viewport))) return;
  const { segmentationId, segmentIndex } = entry.target;
  const stats = await getStatistics({
    segmentationId,
    segmentIndices: segmentIndex,
    viewport,
  });
  if (!isCurrent(entry) || !Array.isArray((stats as NamedStatistics)?.array))
    return;
  return stats as NamedStatistics;
}

const handles = new WeakMap<Entry, Lockable>();
const owners = new WeakMap<object, Entry>();
/** The lifetime behind a live object. It never follows a reused ID. */
export function entryOf(handle: object): Entry | undefined {
  return owners.get(handle);
}
function live(entry?: Entry): Lockable | undefined {
  if (!entry) return;
  const existing = handles.get(entry);
  if (existing) return existing;
  const handle: Lockable = {
    get isLocked() {
      return isCurrent(entry) && protectedBy(entry, 'locked');
    },
    get isReadOnly() {
      return isCurrent(entry) && protectedBy(entry, 'readOnly');
    },
    lock: () => stage(prepareLocks, { entry, locked: true }),
    unlock: () => stage(prepareLocks, { entry, locked: false }),
  };
  // Most callers only ask for locks. Do not allocate a display until first use.
  let display: ReturnType<typeof itemDisplay>;
  Object.defineProperty(handle, 'display', {
    get: () => (display ??= itemDisplay(entry)),
  });
  // Read the current data of this lifetime. A replaced snapshot is visible,
  // a new item with the same ID is not.
  const field = <T>(read: (data: T) => unknown) => ({
    enumerable: true,
    get: () => (isCurrent(entry) ? read(entry.data() as T) : undefined),
  });
  const { annotationUID, segmentationId, segmentIndex } = entry.target;
  if (annotationUID) {
    Object.defineProperty(handle, 'contour', {
      get: () => (isCurrent(entry) ? liveContour(entry) : undefined),
    });
    Object.defineProperties(handle, {
      annotationUID: { value: annotationUID, enumerable: true },
      toolName: field((record: Annotation) => text(record?.metadata?.toolName)),
      label: field((record: Annotation) => text(record?.data?.label)),
      getMeasurements: {
        value: (options?: { viewport: Types.IViewport }) =>
          getMeasurements(entry, options),
      },
    });
  }
  if (segmentIndex) {
    Object.defineProperties(handle, {
      segmentationId: { value: segmentationId, enumerable: true },
      segmentIndex: { value: segmentIndex, enumerable: true },
      segmentUID: field((segment: Segment) => text(segment?.segmentUID)),
      label: field((segment: Segment) => text(segment?.label)),
      computeStatistics: {
        value: (options?: { viewport: Types.IViewport }) =>
          computeStatistics(entry, options),
      },
    });
  }
  if (segmentationId && !segmentIndex) {
    Object.defineProperties(handle, {
      segmentationId: { value: segmentationId, enumerable: true },
      label: field((mask: Segmentation) => text(mask?.label)),
      activeSegmentIndex: field((mask: Segmentation) =>
        finite(mask?.activeSegmentIndex)
      ),
    });
    (handle as LiveSegmentation).segment = (index) => {
      if (!Number.isSafeInteger(index) || index < 1)
        throw new RangeError('Segment index must be a positive integer');
      return isCurrent(entry)
        ? (live(getEntry({ segmentationId, segmentIndex: index })) as
            | LiveSegment
            | undefined)
        : undefined;
    };
  }
  handles.set(entry, dependOn(Object.freeze(handle), [entry]));
  owners.set(handle, entry);
  return handle;
}

export function liveAnnotation(uid: string): LiveAnnotation | undefined {
  return live(annotationEntry(assertId(uid))) as LiveAnnotation | undefined;
}
export function liveSegmentation(id: string): LiveSegmentation | undefined {
  return live(segmentationEntry(assertId(id))) as LiveSegmentation | undefined;
}
export const collections = {
  get(collectionId: string): LiveCollection | undefined {
    return live(getEntry({ collectionId })) as LiveCollection | undefined;
  },
};
