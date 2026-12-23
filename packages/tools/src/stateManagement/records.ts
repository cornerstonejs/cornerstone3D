import { outsideBatch } from './batchScope';
import {
  timelineOf,
  type ReplayStatus,
} from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { eventTarget, triggerEvent, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { Events } from '../enums';
import type { Annotation } from '../types/AnnotationTypes';
import type { Segmentation, Segment } from '../types/SegmentationStateTypes';
import type {
  DisplayDecision,
  DisplayReason,
  DisplayTarget,
} from '../display/types';

export const DEFAULT_COLLECTION = 'default';
export const allowed = { allowed: true } as const;
export const refused = (reason: DisplayReason) =>
  ({ allowed: false, reason }) as const;

export function assertId(id: string) {
  if (
    typeof id !== 'string' ||
    !id ||
    id === '*' ||
    id === '__proto__' ||
    id === 'constructor' ||
    id === 'prototype'
  ) {
    throw new Error('Expected a nonempty, unambiguous display identifier');
  }
  return id;
}

/** Segment indices precede arbitrary IDs so delimiters in a UID are harmless. */
export function targetKey(target: DisplayTarget): string {
  const { annotationUID, segmentationId, segmentIndex, collectionId } = target;
  const count =
    Number(annotationUID !== undefined) +
    Number(segmentationId !== undefined) +
    Number(collectionId !== undefined);
  if (
    count !== 1 ||
    (segmentIndex !== undefined &&
      (!segmentationId ||
        !Number.isSafeInteger(segmentIndex) ||
        segmentIndex < 1))
  ) {
    throw new Error(
      'Expected one annotation, segmentation, segment or collection reference'
    );
  }
  if (annotationUID !== undefined) return 'a:' + assertId(annotationUID);
  if (collectionId !== undefined) return 'c:' + assertId(collectionId);
  const id = assertId(segmentationId);
  return segmentIndex === undefined
    ? 's:' + id
    : 'i:' + segmentIndex + ':' + id;
}

/**
 * A state record is the lifetime of one stored item. It owns its data,
 * revisions and direct restrictions. A segmentation can replace its data
 * snapshot while a handle or undo step keeps the identity. Re-importing
 * the same UID creates a new lifetime, even for the same JS object.
 */
export type Entry = {
  readonly key: string;
  readonly target: DisplayTarget;
  readonly collectionId: string;
  parent?: Entry;
  readonly children: Set<Entry>;
  value?: Annotation | Segmentation;
  data(): Annotation | Segmentation | Segment | undefined;
  locked: boolean;
  readOnly: boolean;
  revision: number;
};

// The canonical UID index. The tool and segmentation iterators are secondary
// indexes over the same records and have no independent state.
const entries = new Map<string, Entry>();
// A selected, as-yet-unpainted index is a possible destination. A draft
// or job can refer to it without publishing a segment, binding or panel row.
const selections = new WeakMap<Entry, Entry>();

export function editEntry(target: DisplayTarget) {
  const entry = getEntry(target);
  if (entry || !target.segmentIndex) return entry;
  const parent = segmentationEntry(target.segmentationId);
  if (
    !parent ||
    (parent.data() as Segmentation).activeSegmentIndex !== target.segmentIndex
  )
    return;
  const selected = selections.get(parent);
  if (selected?.target.segmentIndex === target.segmentIndex) return selected;
  clearSelection(parent);
  const candidate = createEntry(target, parent);
  selections.set(parent, candidate);
  return candidate;
}

export function clearSelection(parent: Entry) {
  const selected = selections.get(parent);
  if (!selected) return;
  selections.delete(parent);
  selected.revision++;
  for (const cleanup of cleanups) cleanup(selected, false);
}

export function pendingSegment(entry: Entry) {
  return !!entry?.parent && selections.get(entry.parent) === entry;
}
const masks = new Set<Entry>();
export function segmentationEntries() {
  return masks.values();
}
const attaches = new Set<(entry: Entry) => void>();
export function onAttach(callback: (entry: Entry) => void) {
  attaches.add(callback);
}
/** The place that a recorded removal leaves free. Every removed item that a
 * step can still bring back to this place shares it, so a new occupant that
 * is itself a step does not end the older ones. */
type Place = { readonly key: string };
const places = new Map<string, WeakRef<Place>>();
const removedFrom = new WeakMap<Entry, Place>();
const taken = new WeakMap<Entry, Place>();
// Only history retains removed items, and an item retains its place. A UID
// must not stay in the map for the rest of the session.
const unused = new FinalizationRegistry<string>((key) => {
  if (!places.get(key)?.deref()) places.delete(key);
});

/** A new item took a place that steps want back. When adding it is a step too,
 * Undo frees the place again before it reaches the older steps. Any other
 * reuse ends them, even after the new item is gone. */
export function keepPlace(entry: Entry) {
  const place = taken.get(entry);
  if (place && entries.get(entry.key) === entry)
    places.set(entry.key, new WeakRef(place));
}

export function getEntry(target: DisplayTarget): Entry | undefined {
  return entries.get(targetKey(target));
}

export function annotationEntry(uid: string): Entry | undefined {
  return uid ? entries.get('a:' + uid) : undefined;
}

export function segmentationEntry(id: string): Entry | undefined {
  return id ? entries.get('s:' + id) : undefined;
}

export function allEntries() {
  return entries.values();
}

export function isCurrent(entry: Entry): boolean {
  return (
    !!entry &&
    (entries.get(entry.key) === entry ||
      (pendingSegment(entry) &&
        (entry.parent.data() as Segmentation).activeSegmentIndex ===
          entry.target.segmentIndex))
  );
}

export function canReattach(
  entry: Entry,
  returning?: Entry | ReadonlySet<Entry>,
  presence?: ReadonlyMap<object, boolean>
): boolean {
  const place = removedFrom.get(entry);
  const occupant = entries.get(entry.key);
  return (
    !!place &&
    places.get(entry.key)?.deref() === place &&
    (!occupant || presence?.get(occupant) === false) &&
    (!entry.parent ||
      (presence?.get(entry.parent) ?? isCurrent(entry.parent)) ||
      entry.parent === returning ||
      (returning instanceof Set && returning.has(entry.parent)))
  );
}

function createEntry(
  target: DisplayTarget,
  parent?: Entry,
  value?: Entry['value'],
  locked = false,
  readOnly = false
): Entry {
  const key = targetKey(target);
  if (entries.has(key)) throw new Error('Duplicate display target ' + key);
  const entry: Entry = {
    key,
    target: Object.freeze({ ...target }),
    get collectionId() {
      return this.parent?.collectionId ?? this.target.collectionId;
    },
    parent,
    children: new Set(),
    value,
    data() {
      const index = this.target.segmentIndex;
      return index
        ? (this.parent.value as Segmentation).segments[index]
        : this.value;
    },
    locked,
    readOnly,
    revision: 0,
  };
  return entry;
}

export function register(...args: Parameters<typeof createEntry>) {
  const entry = createEntry(...args);
  attach(entry);
  return entry;
}

export function collection(collectionId: string = DEFAULT_COLLECTION): Entry {
  return entries.get('c:' + collectionId) ?? register({ collectionId });
}

collection();

// Direct choices are serialized. Inherited protection is resolved on read.
const boundSegments = new WeakMap<Segment, Entry>();
export function bindSegmentLock(entry: Entry) {
  const row = entry.data() as Segment;
  if (row && boundSegments.get(row) !== entry) {
    boundSegments.set(row, entry);
    Object.defineProperty(row, 'locked', {
      enumerable: true,
      configurable: true,
      get: () => entry.locked,
    });
  }
}

export function attach(entry: Entry) {
  if (entries.has(entry.key))
    throw new Error('Duplicate display target ' + entry.key);
  if (pendingSegment(entry)) selections.delete(entry.parent);
  else if (
    entry.target.segmentIndex &&
    selections.get(entry.parent)?.key === entry.key
  )
    clearSelection(entry.parent);
  const place = places.get(entry.key)?.deref();
  if (place && removedFrom.get(entry) !== place) {
    places.delete(entry.key);
    taken.set(entry, place);
  }
  entries.set(entry.key, entry);
  if (entry.target.segmentationId && entry.target.segmentIndex === undefined)
    masks.add(entry);
  entry.parent?.children.add(entry);
  if (entry.target.segmentIndex) bindSegmentLock(entry);
  for (const fn of attaches) fn(entry);
}

export function detach(entry: Entry, remember = false) {
  if (!isCurrent(entry)) return;
  clearSelection(entry);
  for (const child of entry.children) detach(child, remember);
  entries.delete(entry.key);
  masks.delete(entry);
  entry.parent?.children.delete(entry);
  if (remember) {
    let place = places.get(entry.key)?.deref();
    if (!place) {
      place = { key: entry.key };
      places.set(entry.key, new WeakRef(place));
      unused.register(place, entry.key);
    }
    removedFrom.set(entry, place);
  }
  entry.revision++;
  for (const cleanup of cleanups) cleanup(entry, remember);
}

/** Undo of the edit that created a segment. While its index stays selected it
 * is a destination without a row again, as it was before that edit. */
export function withdraw(entry: Entry) {
  detach(entry, true);
  const { parent, target } = entry;
  const { activeSegmentIndex } = parent.data() as Segmentation;
  if (activeSegmentIndex === target.segmentIndex) selections.set(parent, entry);
}

const cleanups = new Set<(entry: Entry, remember: boolean) => void>();
export function onDetach(cleanup: (entry: Entry, remember: boolean) => void) {
  cleanups.add(cleanup);
}

// Only active gestures need to respond synchronously to lost edit access.
const accessListeners = new Set<() => void>();
export function onAccessChange(callback: () => void) {
  accessListeners.add(callback);
  return () => {
    accessListeners.delete(callback);
  };
}
export function accessChanged() {
  for (const callback of accessListeners) callback();
}

export function resetTargets() {
  for (const entry of entries.values()) detach(entry);
  places.clear();
  collection();
}

export function lineage(entry: Entry): Entry[] {
  const result: Entry[] = [];
  for (let item = entry; item; item = item.parent) result.push(item);
  return result;
}

export function protectedBy(entry: Entry, field: 'locked' | 'readOnly') {
  for (let current = entry; current; current = current.parent) {
    if (current[field]) return true;
  }
  return false;
}

/** A write to the entire segmentation must also protect each segment. */
export function checkWrite(
  entry: Entry,
  includeChildren = false
): DisplayDecision {
  if (!entry) return refused('noTarget');
  if (protectedBy(entry, 'readOnly')) return refused('readOnly');
  if (protectedBy(entry, 'locked')) return refused('locked');
  if (includeChildren) {
    for (const child of entry.children) {
      const result = checkWrite(child, true);
      if (!result.allowed) return result;
    }
  }
  return allowed;
}

export function rejectChange(
  reason: DisplayReason,
  target?: DisplayTarget,
  viewport?: Types.IViewport
) {
  triggerEvent(eventTarget, Events.CHANGE_REFUSED, {
    reason,
    target,
    viewportId: viewport?.id,
    renderingEngineId: viewport?.renderingEngineId,
    collectionId: target && getEntry(target)?.collectionId,
  });
  return false as const;
}

export function guard(entry: Entry, includeChildren = false) {
  outsideBatch();
  const answer = checkWrite(entry, includeChildren);
  return 'reason' in answer ? rejectChange(answer.reason, entry?.target) : true;
}

export function displayChanged(
  viewport?: Types.IViewport,
  target?: DisplayTarget
) {
  triggerEvent(eventTarget, Events.DISPLAY_MODIFIED, {
    target,
    viewportId: viewport?.id,
    renderingEngineId: viewport?.renderingEngineId,
  });
}

/** Drafts and jobs recheck both identity and revision immediately before writing. */
export function captureRevision(entry: Entry): () => boolean {
  const chain = lineage(entry).map((item) => ({
    item,
    revision: item.revision,
  }));
  return () =>
    chain.every(
      ({ item, revision }) => isCurrent(item) && item.revision === revision
    );
}

// Memo ownership uses the lifetime, not an ID. A deletion retains its
// original owner even after the row is no longer among the live children.
const owners = new WeakMap<object, ReadonlySet<Entry>>();
export function dependOn<T extends object>(
  value: T,
  entries: Iterable<Entry>
): T {
  const lifetimes = new Set<Entry>();
  for (const entry of entries) {
    for (let parent = entry; parent; parent = parent.parent)
      lifetimes.add(parent);
  }
  owners.set(value, lifetimes);
  return value;
}

/** A callback in an application history group can name live handles too. */
export function retireActions(
  entries: Iterable<Entry>,
  bulk?: 'annotations' | 'segmentations'
) {
  const retiring = new Set(entries);
  if (!retiring.size && !bulk) return;
  const affected = (value: object) => {
    const lifetimes = owners.get(value);
    if (!lifetimes) return false;
    for (const item of lifetimes) {
      if (
        retiring.has(item) ||
        (bulk === 'annotations' && !!item.target.annotationUID) ||
        (bulk === 'segmentations' && !!item.target.segmentationId)
      )
        return true;
    }
    return false;
  };
  timelineOf(utilities.HistoryMemo.DefaultHistoryMemo).retire(
    (memo) => affected(memo) || !!memo.dependencies?.some(affected)
  );
}

/** Only application restrictions block chronological history. */
export function replayStatus(
  affected: readonly Entry[],
  presence?: ReadonlyMap<object, boolean>
): ReplayStatus {
  if (affected.some((entry) => !(presence?.get(entry) ?? isCurrent(entry))))
    return 'retired';
  return !affected.some((entry) => protectedBy(entry, 'readOnly'));
}

export function guardMemo<T extends Types.Memo>(
  memo: T,
  affected: readonly Entry[]
): T {
  if (!affected.length) return memo;
  dependOn(memo, affected);
  const original = memo.canRestore;
  memo.canRestore = (undo, presence) => {
    const access = replayStatus(affected, presence);
    if (access === 'retired') return access;
    const status = original?.(undo, presence) ?? true;
    // A lock holds only a step that still has something to restore.
    return status === true ? access : status;
  };
  memo.onBlocked = () =>
    rejectChange(
      'readOnly',
      affected.find((entry) => protectedBy(entry, 'readOnly'))?.target
    );
  return memo;
}

export function setReadOnly(target: DisplayTarget, readOnly: boolean): boolean {
  if (typeof readOnly !== 'boolean')
    throw new Error('Expected a read-only value');
  outsideBatch();
  const entry = getEntry(target);
  if (!entry) return rejectChange('noTarget', target);
  if (entry.readOnly === readOnly) return false;
  entry.readOnly = readOnly;
  entry.revision++;
  if (readOnly) accessChanged();
  displayChanged(undefined, entry.target);
  utilities.HistoryMemo.DefaultHistoryMemo.notify();
  return true;
}
