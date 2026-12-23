import type { Types } from '@cornerstonejs/core';
import { release, released } from './lifetime';
import { activeSegmentationEntry, check, segmentationOf } from './evaluation';
import { scopeContext } from './scope';
import { inputHeld } from '../eventListeners/pointerState';
import { cancelDrafts, sessionFor, type LabelmapDraft } from './draft';
import { cancelPending } from './proposals';
import { acceptDrafts, rejectDrafts } from './commitDrafts';
import { editing, modeFor } from './settings';
import { outsideBatch } from '../stateManagement/batch';
import {
  displayChanged,
  isCurrent,
  keepDestinations,
  onDetach,
  rejectChange,
  type Entry,
} from '../stateManagement/records';

type Viewport = Types.IViewport;
type Interaction = {
  viewport?: Viewport;
  entry: Entry;
  dimensionGroupNumber?: number;
  /** Unfinished gestures belong to the initiating pane. */
  gesture?: boolean;
  cancel: () => void;
};

// Only work in progress belongs to its initiating viewport. Published
// previews survive release and are resolved through the active segmentation.
const interactions = new Set<Interaction>();
keepDestinations((entry) =>
  [...interactions].some((work) => work.entry === entry)
);

function finish(work: Interaction, cancel: boolean) {
  if (!interactions.delete(work)) return;
  if (cancel) {
    try {
      work.cancel();
    } catch (error) {
      console.error('Failed to cancel interaction', error);
    }
  }
  displayChanged(undefined, work.entry.target);
}

/** The disposer is also the completion signal for an async job. */
export function trackInteraction(work: Interaction): () => void {
  if (!isCurrent(work.entry))
    throw new Error('An interaction requires a live edit target');
  interactions.add(work);
  try {
    displayChanged(undefined, work.entry.target);
  } catch (error) {
    interactions.delete(work);
    throw error;
  }
  return () => finish(work, false);
}

export function acceptPreviews(viewport: Viewport, drafts: LabelmapDraft[]) {
  if (inputHeld() || released(viewport) || !drafts.length) return false;
  for (const { entry } of drafts) {
    const decision = check(viewport, 'paint', entry.target);
    if ('reason' in decision)
      return rejectChange(decision.reason, entry.target, viewport);
  }
  return acceptDrafts(drafts, viewport);
}

/** Return the pending work for this pane's selected segmentation and phase.
 * Each call rechecks access to this exact preview. With history enabled,
 * Undo of Accept or Reject reopens a published result. Get a fresh handle
 * after Undo. Cancelling an unfinished request adds no history step. */
export function getPreview(viewport: Viewport):
  | Readonly<{
      accept(): boolean;
      reject(): boolean;
    }>
  | undefined {
  const proposal = sessionFor(viewport);
  if (!proposal) return;
  function current() {
    outsideBatch();
    return !inputHeld() && sessionFor(viewport) === proposal;
  }
  return {
    accept() {
      if (!current()) return false;
      const { pending, strokes } = proposal;
      return pending
        ? rejectChange(
            'maskPending',
            pending.source.draft.options.target,
            viewport
          )
        : acceptPreviews(viewport, [...strokes]);
    },
    reject() {
      if (!current()) return false;
      const { pending, strokes, owner } = proposal;
      const [{ entry } = pending.source.draft] = strokes;
      if (!editing(viewport))
        return rejectChange('editingDisabled', entry.target, viewport);
      if (modeFor(viewport, owner.collectionId) !== 'edit')
        return rejectChange('view', entry.target, viewport);
      // A request without a result has nothing to reject and leaves no step.
      return strokes.size
        ? rejectDrafts([...strokes], viewport)
        : cancelPending(proposal);
    },
  };
}

export function cancelInteractions(viewport: Viewport, all = false) {
  // While the pointer is down only its own gesture can be cancelled.
  const held = inputHeld();
  if (released(viewport) || !editing(viewport) || (held && !all)) return false;
  const active = activeSegmentationEntry(scopeContext(viewport));
  const group = viewport.getViewReference?.()?.dimensionGroupNumber;
  let changed = false;
  for (const work of [...interactions].reverse()) {
    if (
      (work.gesture ? work.viewport !== viewport : held) ||
      !isCurrent(work.entry) ||
      modeFor(viewport, work.entry.collectionId) !== 'edit'
    )
      continue;
    const owner = segmentationOf(work.entry);
    if (owner ? owner !== active : work.viewport !== viewport) continue;
    if (
      work.dimensionGroupNumber !== undefined &&
      work.dimensionGroupNumber !== group
    )
      continue;
    finish(work, true);
    if (!all) return true;
    changed = true;
  }
  return (!held && getPreview(viewport)?.reject()) || changed;
}

/** Explicit removal of a read reaches every draft and job it owns. */
export function cancelCollection(collectionId: string) {
  let changed = cancelDrafts(collectionId);
  for (const work of [...interactions]) {
    if (work.entry.collectionId !== collectionId) continue;
    finish(work, true);
    changed = true;
  }
  return changed;
}

export function releaseInteractions(viewport?: Viewport) {
  if (viewport) release(viewport);
  for (const work of [...interactions]) {
    if (!viewport || work.viewport === viewport) finish(work, true);
  }
}

onDetach((entry) => {
  for (const work of [...interactions]) {
    if (work.entry === entry) finish(work, true);
  }
});
