import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../types';
import type { EditPart } from '../stateManagement/editHistory';
import {
  displayChanged,
  isCurrent,
  onAccessChange,
  type Entry,
} from '../stateManagement/records';
import type { LabelmapFrame } from '../utilities/segmentation/labelmapFrame';
import type { LabelmapEdit } from '../utilities/segmentation/planLabelmapWrite';
import type { LabelmapDraft } from './draft';

export type Prompts = {
  /** Set when the markers came along with a move to the next slice. Their
   * result belongs to the step of that move. */
  carry?: object;
  key: string;
  annotations: Annotation[];
  /** Puts the first markers in the pane and takes the second ones away. The
   * pane can hold markers of other masks and time points, and those stay. */
  restore: (enter: Annotation[], leave: Annotation[]) => void;
};

export type Source = {
  /** An empty draft that names the segment and its storage. */
  draft: LabelmapDraft;
  segmentationImageData: {
    worldToIndex: (point: Types.Point3) => ArrayLike<number>;
  };
};

/** One set of markers. It has no step before its result is published. */
export type Prompt = Prompts & {
  /** The pane with the markers. A step can outlive it. */
  readonly viewport?: Types.IViewport;
  source: Source;
  result?: LabelmapDraft;
};

const place = (
  { restore }: Prompt,
  enter: Annotation[],
  leave: Annotation[] = []
) => restore(structuredClone(enter), leave);

/** Markers are on display for as long as their mask is. */
export function showPrompt(next?: Prompt, last?: Prompt) {
  const samePane = last?.viewport === next?.viewport;
  if (last && !samePane) place(last, [], last.annotations);
  if (next) place(next, next.annotations, samePane ? last?.annotations : []);
}

type Request = {
  /** The call that asks again, which history must not keep. */
  retry?: () => void;
  /** What the calculation gave, while something else holds the mask back. */
  answer?: unknown;
};
/** Requests in the order of the markers, for an Undo that comes first. What
 * belongs to one ends with it: with its mask, a cancellation, a deletion or
 * other markers. */
const waiting = new Map<Prompt, Request>();
export const requestOf = (prompt: Prompt): Request | undefined =>
  waiting.get(prompt);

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

/** The result brings the proposal back as it is now, with its request and for
 * the handles that are out. */
export function keepProposal(owner: Entry, group?: number): () => void {
  const proposal = proposalOf(owner, group);
  if (!proposal) return () => {};
  const { pending } = proposal;
  const strokes = [...proposal.strokes];
  const retry = waiting.get(pending);
  return () => {
    proposals.get(owner).set(group, proposal);
    proposal.strokes.clear();
    for (const stroke of strokes) proposal.strokes.add(stroke);
    proposal.pending = pending;
    if (pending) waiting.set(pending, retry);
  };
}

export function hasSession(owner: Entry, group?: number) {
  return !!proposalOf(owner, group)?.strokes.size;
}

/** Marks of a direct edit, by voxel of its frame. The last one counts. */
export type DirectMarks = Pick<LabelmapEdit, 'target' | 'policy' | 'scope'> & {
  marks: Map<number, boolean>;
};

/** Collect the marks that no lock blocked while an edit is planned. */
export function directMarks(edit: LabelmapEdit): DirectMarks {
  const { target, policy, scope } = edit;
  const marks = new Map<number, boolean>();
  edit.onMark = (index, inside) => marks.set(index, inside);
  return { target, policy, scope, marks };
}

/**
 * A direct edit is newer than an open proposal, so it wins every voxel that
 * both change, wherever the two segments are stored. Accept leaves those
 * voxels out, and Undo of the edit gives them back. Without a stored change
 * this is a correction of the proposal.
 */
export function coverProposal(
  owner: Entry,
  frame: LabelmapFrame,
  edits: readonly DirectMarks[]
): EditPart | undefined {
  const covered: { draft: WeakRef<LabelmapDraft>; indices: number[] }[] = [];
  for (const draft of proposalOf(owner, frame.group)?.strokes ?? []) {
    const link = frame.linkTo(draft.place);
    if (!link) continue;
    const indices = [
      ...new Set(edits.flatMap((edit) => draft.claimsOf(edit, link))),
    ];
    if (indices.length) covered.push({ draft: new WeakRef(draft), indices });
  }
  if (!covered.length) return;
  const live = () =>
    covered.flatMap(({ draft, indices }) => {
      const stroke = draft.deref();
      return stroke && !stroke.removed ? [{ stroke, indices }] : [];
    });
  return {
    check: () => (live().length ? true : 'superseded'),
    replay(undo) {
      for (const { stroke, indices } of live()) stroke.cover(indices, !undo);
    },
  };
}

/** Markers start to wait for a result, in place of earlier ones. Those of
 * another slice or pane leave with the mask that the result replaces. */
export function waitFor(
  proposal: Proposal,
  prompt: Prompt,
  retry?: () => void
) {
  const last = proposal.prompt;
  const kept = new Set(prompt.annotations.map((item) => item.annotationUID));
  const leave =
    last?.annotations.filter((item) => !kept.has(item.annotationUID)) ?? [];
  if (leave.length) place(last, [], leave);
  waiting.delete(proposal.pending);
  proposal.pending = prompt;
  waiting.set(prompt, { retry });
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
  showPrompt(proposal.prompt, pending);
  displayChanged(undefined, pending.source.draft.entry.target);
  utilities.HistoryMemo.DefaultHistoryMemo.notify();
  return true;
}

/** Requests for a segment or a storage that goes away. */
export function cancelPendingOf(
  matches: (entry: Entry, draft: LabelmapDraft) => boolean
) {
  let changed = false;
  for (const prompt of [...waiting.keys()]) {
    const { draft } = prompt.source;
    if (draft.proposal?.pending === prompt && matches(draft.entry, draft))
      changed = cancelPending(draft.proposal) || changed;
  }
  return changed;
}

export function pendingProposals(viewport?: Types.IViewport): Proposal[] {
  return [...waiting.keys()].flatMap((prompt) => {
    const { draft } = prompt.source;
    if (!isCurrent(draft.entry) || draft.proposal?.pending !== prompt) {
      waiting.delete(prompt);
      return [];
    }
    return !viewport || prompt.viewport === viewport ? draft.proposal : [];
  });
}

export const hasPending = () => pendingProposals().length > 0;
export const cancelLastPending = () => {
  const last = pendingProposals().at(-1);
  return !!last && cancelPending(last);
};
/** A lock can have refused a result. The markers ask again when it goes. */
onAccessChange(() => {
  for (const { pending } of pendingProposals()) {
    const { retry } = waiting.get(pending);
    // The change is not complete yet.
    if (retry) queueMicrotask(retry);
  }
});
/** A closed pane cannot publish, so its requests must not stay open. */
export function leavePending(viewport?: Types.IViewport) {
  for (const proposal of pendingProposals(viewport)) cancelPending(proposal);
}
