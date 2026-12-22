import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../types';
import {
  displayChanged,
  isCurrent,
  type Entry,
} from '../stateManagement/records';
import type { LabelmapDraft } from './draft';

export type Prompts = {
  /** Set when the markers came along with a move to the next slice. Their
   * result belongs to the step of that move. */
  carry?: object;
  key: string;
  annotations: Annotation[];
  restore: (annotations: Annotation[], needsMask: boolean) => void;
};

export type Source = {
  /** An empty draft that names the segment and its storage. */
  draft: LabelmapDraft;
  segmentationImageData: {
    worldToIndex: (point: Types.Point3) => ArrayLike<number>;
  };
};

/** One set of markers. It has no step before its result is published. */
export type Prompt = Prompts & { source: Source; result?: LabelmapDraft };

/** Requests in the order of the markers, for an Undo that comes first. */
const waiting = new Set<Prompt>();

/** All pending strokes of one live segmentation and dimension group. The
 * object is also the lifetime token of a handle. It ends with the last stroke,
 * even if Undo later restores the same pixels. */
export class Proposal {
  readonly strokes = new Set<LabelmapDraft>();
  /** Markers whose result is still being calculated. */
  pending?: Prompt;

  constructor(
    readonly owner: Entry,
    readonly group?: number
  ) {}

  get open() {
    return this.strokes.size > 0 || !!this.pending;
  }

  /** The markers on display. */
  get prompt(): Prompt | undefined {
    if (this.pending) return this.pending;
    for (const { prompt } of this.strokes) if (prompt) return prompt;
  }
}
const proposals = new WeakMap<Entry, Map<number | undefined, Proposal>>();

export const proposalsOf = (owner: Entry) =>
  proposals.get(owner)?.values() ?? [];

export function proposalOf(owner: Entry, group?: number) {
  return proposals.get(owner)?.get(group);
}

export function openProposal(owner: Entry, group?: number): Proposal {
  let groups = proposals.get(owner);
  if (!groups) proposals.set(owner, (groups = new Map()));
  let proposal = groups.get(group);
  if (!proposal) groups.set(group, (proposal = new Proposal(owner, group)));
  return proposal;
}

export function closeIfEmpty(proposal: Proposal) {
  const groups = proposals.get(proposal.owner);
  if (!proposal.open && groups?.get(proposal.group) === proposal)
    groups.delete(proposal.group);
}

/** Outstanding handles describe the proposal before this change. */
export function renewProposal(owner: Entry, group?: number) {
  const proposal = proposalOf(owner, group);
  if (!proposal) return;
  const next = new Proposal(owner, group);
  for (const stroke of proposal.strokes) next.strokes.add(stroke);
  next.pending = proposal.pending;
  proposals.get(owner).set(group, next);
}

/** Markers start to wait for a result, in place of earlier ones. */
export function waitFor(proposal: Proposal, prompt: Prompt) {
  waiting.delete(proposal.pending);
  proposal.pending = prompt;
  waiting.add(prompt);
}

export function dropPending(proposal: Proposal) {
  waiting.delete(proposal.pending);
  proposal.pending = undefined;
  closeIfEmpty(proposal);
}

/** Take markers back that still wait for their result. The published ones
 * return, and history does not change. */
export function cancelPending(proposal: Proposal) {
  const { pending } = proposal;
  if (!pending) return false;
  dropPending(proposal);
  const { restore } = pending;
  restore(structuredClone(proposal.prompt?.annotations ?? []), false);
  displayChanged(undefined, pending.source.draft.entry.target);
  utilities.HistoryMemo.DefaultHistoryMemo.notify();
  return true;
}

function pendingProposals(viewport?: Types.IViewport): Proposal[] {
  return [...waiting].flatMap((prompt) => {
    const { draft } = prompt.source;
    if (!isCurrent(draft.entry) || draft.proposal?.pending !== prompt) {
      waiting.delete(prompt);
      return [];
    }
    return !viewport || draft.options.viewport === viewport
      ? draft.proposal
      : [];
  });
}

export const hasPending = () => pendingProposals().length > 0;
export const cancelLastPending = () => {
  const last = pendingProposals().at(-1);
  return !!last && cancelPending(last);
};
/** A closed pane cannot publish, so its requests must not stay open. */
export function leavePending(viewport?: Types.IViewport) {
  for (const proposal of pendingProposals(viewport)) cancelPending(proposal);
}
