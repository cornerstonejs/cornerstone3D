import type { Types } from '@cornerstonejs/core';
import { check } from './evaluation';
import { inputHeld } from '../eventListeners/pointerState';
import type { LabelmapDraft } from './draft';
import { modeFor } from './settings';
import { displayChanged, isCurrent, onDetach, rejectChange } from './targets';
import type { Entry } from './targets';

type Viewport = Types.IViewport;
type Interaction = {
  viewport: Viewport;
  entry: Entry;
  draft?: LabelmapDraft;
  cancel: () => void;
};

const interactions = new Set<Interaction>();
const disposed = new WeakSet<Viewport>();
export const released = (viewport: Viewport) =>
  disposed.has(viewport) || !!viewport.isDestroyed;

function finish(work: Interaction, cancel: boolean) {
  if (!interactions.delete(work)) return;
  if (cancel) work.cancel();
  displayChanged(undefined, work.entry.target);
}

/** The disposer is also the completion signal for an async job. */
export function trackInteraction(work: Interaction): () => void {
  interactions.add(work);
  displayChanged(undefined, work.entry.target);
  return () => finish(work, false);
}

function reachable(viewport: Viewport, draftsOnly = false) {
  if (released(viewport)) return [];
  return [...interactions]
    .reverse()
    .filter(
      (work) =>
        (!draftsOnly || work.draft) &&
        isCurrent(work.entry) &&
        modeFor(viewport, work.entry.collectionId) === 'edit'
    );
}

export function acceptPreviews(viewport: Viewport, drafts: LabelmapDraft[]) {
  if (inputHeld() || released(viewport) || !drafts.length) return false;
  for (const {
    options: { viewport: owner },
    entry,
  } of drafts) {
    const decision = check(owner, 'paint', entry.target);
    if ('reason' in decision)
      return rejectChange(decision.reason, entry.target, viewport);
  }
  return drafts[0].accept(drafts);
}

export function previewFor(viewport: Viewport) {
  return {
    get pending() {
      return reachable(viewport, true).length > 0;
    },
    accept() {
      return acceptPreviews(
        viewport,
        reachable(viewport, true).map((work) => work.draft)
      );
    },
    reject() {
      if (inputHeld() || released(viewport)) return false;
      const work = reachable(viewport, true)[0];
      return work?.draft.rejectFrom(viewport) ?? false;
    },
  };
}

export function cancelInteractions(viewport: Viewport, all = false) {
  const work = reachable(viewport);
  if (all) {
    for (const item of work) finish(item, true);
    return !!work.length;
  }
  // A drawing is cancelled by cancelActiveManipulations before we get here.
  // Next stop one background operation, even if a stroke started after it.
  const job = work.find((item) => !item.draft);
  if (job) {
    finish(job, true);
    return true;
  }
  return !inputHeld() && !!work[0]?.draft.rejectFrom(viewport);
}

/** Removal of a read must reach every draft or worker owned by it, even
 * after its original viewport changed the collections it can edit. */
export function cancelCollection(collectionId: string) {
  let changed = false;
  for (const work of [...interactions]) {
    if (work.entry.collectionId !== collectionId) continue;
    finish(work, true);
    changed = true;
  }
  return changed;
}

export function releaseInteractions(viewport?: Viewport) {
  if (viewport) disposed.add(viewport);
  for (const work of [...interactions]) {
    if (!viewport || work.viewport === viewport) finish(work, true);
  }
}

onDetach((entry) => {
  for (const work of [...interactions]) {
    if (!work.draft && work.entry === entry) finish(work, true);
  }
});
