import { eventTarget, triggerEvent, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { Events } from '../enums';
import type { Annotation } from '../types/AnnotationTypes';
import type { Segmentation, Segment } from '../types/SegmentationStateTypes';
import type { DisplayDecision, DisplayReason, DisplayTarget } from './types';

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
 * One entry per stored finding, independent of the segmentation manager's
 * immutable snapshots. A memo holds the entry it saw when it was created.
 * New data with the same public reference receives a different entry.
 */
export type Entry = {
  readonly key: string;
  readonly target: DisplayTarget;
  readonly collectionId: string;
  parent?: Entry;
  readonly children: Set<Entry>;
  readonly data?: () => Annotation | Segmentation | Segment;
  locked: boolean;
  readOnly: boolean;
  revision: number;
};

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
  const index = target.segmentIndex;
  const candidate = createEntry(
    target,
    parent,
    () => (parent.data() as Segmentation).segments[index]
  );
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
// Only history retains removed objects. A replacement also invalidates an
// earlier delete step even if the replacement is itself removed later.
const detached = new Map<string, WeakRef<Entry>>();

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
  return (
    detached.get(entry.key)?.deref() === entry &&
    !entries.has(entry.key) &&
    (!entry.parent ||
      (presence?.get(entry.parent) ?? isCurrent(entry.parent)) ||
      entry.parent === returning ||
      (returning instanceof Set && returning.has(entry.parent)))
  );
}

function createEntry(
  target: DisplayTarget,
  parent?: Entry,
  data?: Entry['data'],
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
    data,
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

export function attach(entry: Entry) {
  if (entries.has(entry.key))
    throw new Error('Duplicate display target ' + entry.key);
  if (pendingSegment(entry)) selections.delete(entry.parent);
  else if (
    entry.target.segmentIndex &&
    selections.get(entry.parent)?.key === entry.key
  )
    clearSelection(entry.parent);
  detached.delete(entry.key);
  entries.set(entry.key, entry);
  if (entry.target.segmentationId && entry.target.segmentIndex === undefined)
    masks.add(entry);
  entry.parent?.children.add(entry);
  for (const fn of attaches) fn(entry);
}

export function detach(entry: Entry, remember = false) {
  if (!isCurrent(entry)) return;
  clearSelection(entry);
  for (const child of entry.children) detach(child, remember);
  entries.delete(entry.key);
  masks.delete(entry);
  entry.parent?.children.delete(entry);
  if (remember) detached.set(entry.key, new WeakRef(entry));
  entry.revision++;
  for (const cleanup of cleanups) cleanup(entry, remember);
}

const cleanups = new Set<(entry: Entry, remember: boolean) => void>();
export function onDetach(cleanup: (entry: Entry, remember: boolean) => void) {
  cleanups.add(cleanup);
}

// Only active gestures need to respond synchronously to lost edit access.
const accessListeners = new Set<() => void>();
export function onAccessChange(callback: () => void) {
  accessListeners.add(callback);
}
export function accessChanged() {
  for (const callback of accessListeners) callback();
}

export function resetTargets() {
  for (const entry of entries.values()) detach(entry);
  detached.clear();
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

/** Only application restrictions block chronological history. */
export function replayStatus(
  affected: readonly Entry[],
  presence?: ReadonlyMap<object, boolean>
): boolean | 'retired' {
  if (affected.some((entry) => !(presence?.get(entry) ?? isCurrent(entry))))
    return 'retired';
  return !affected.some((entry) => protectedBy(entry, 'readOnly'));
}

export function guardMemo<T extends Types.Memo>(
  memo: T,
  affected: readonly Entry[]
): T {
  if (!affected.length) return memo;
  const original = memo.canRestore;
  memo.canRestore = (undo, presence) => {
    const status = replayStatus(affected, presence);
    return status === true ? (original?.(undo, presence) ?? true) : status;
  };
  memo.onBlocked = () =>
    rejectChange(
      'readOnly',
      affected.find((entry) => protectedBy(entry, 'readOnly'))?.target
    );
  return memo;
}

/** Change all affected objects before publishing. One action, one history step. */
function applyLocks(changed: Entry[], locked: boolean) {
  const annotations: string[] = [];
  const masks = new Set<string>();
  for (const entry of changed) {
    entry.locked = locked;
    entry.revision++;
    const { annotationUID, segmentationId, segmentIndex } = entry.target;
    if (annotationUID) {
      (entry.data() as Annotation).isLocked = locked;
      annotations.push(annotationUID);
    } else if (segmentIndex !== undefined) {
      (entry.data() as Segment).locked = locked;
      masks.add(segmentationId);
    }
  }
  if (locked) accessChanged();
  if (annotations.length) {
    triggerEvent(eventTarget, Events.ANNOTATION_LOCK_CHANGE, {
      added: locked ? annotations : [],
      removed: locked ? [] : annotations,
      locked: [...entries.values()]
        .filter((e) => e.locked && e.target.annotationUID)
        .map((e) => e.target.annotationUID),
    });
  }
  for (const segmentationId of masks)
    triggerEvent(eventTarget, Events.SEGMENTATION_MODIFIED, { segmentationId });
  if (annotations.length !== changed.length)
    displayChanged(
      undefined,
      changed.length === 1 ? changed[0].target : undefined
    );
}

export function setLocks(items: Entry[], locked: boolean): boolean {
  if (typeof locked !== 'boolean') throw new Error('Expected a lock value');
  const changed = items.filter((entry) => entry.locked !== locked);
  if (!changed.length) return false;
  const blocked = changed.find((entry) => protectedBy(entry, 'readOnly'));
  if (blocked) return rejectChange('readOnly', blocked.target);
  const memo = guardMemo(
    {
      id: changed[0].key,
      operationType: 'lock',
      restoreMemo: (undo = true) =>
        applyLocks(changed, undo ? !locked : locked),
    },
    changed
  );
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.startGroupRecording();
  try {
    history.push(memo);
    applyLocks(changed, locked);
  } finally {
    history.endGroupRecording();
  }
  return true;
}

function protectionTarget(target: DisplayTarget) {
  const entry = getEntry(target);
  return (
    entry ??
    (target.collectionId === undefined
      ? undefined
      : collection(target.collectionId))
  );
}

/** A selection is one history step. Resolve the whole selection before
 * changing any lock. The caller can pass the same item through several lists. */
export function setLocked(
  targets: DisplayTarget | readonly DisplayTarget[],
  locked: boolean
): boolean {
  const list: readonly DisplayTarget[] = Array.isArray(targets)
    ? targets
    : [targets];
  const entries = new Set<Entry>();
  for (const target of list) {
    const entry = protectionTarget(target);
    if (!entry) return rejectChange('noTarget', target);
    entries.add(entry);
  }
  return setLocks([...entries], locked);
}

export function setReadOnly(target: DisplayTarget, readOnly: boolean): boolean {
  if (typeof readOnly !== 'boolean')
    throw new Error('Expected a read-only value');
  const entry = protectionTarget(target);
  if (!entry) return rejectChange('noTarget', target);
  if (entry.readOnly === readOnly) return false;
  entry.readOnly = readOnly;
  entry.revision++;
  if (readOnly) accessChanged();
  displayChanged(undefined, entry.target);
  utilities.HistoryMemo.DefaultHistoryMemo.notify();
  return true;
}
