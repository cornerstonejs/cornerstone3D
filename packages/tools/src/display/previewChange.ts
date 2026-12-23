import type { EditPart } from '../stateManagement/editHistory';
import { displayChanged } from '../stateManagement/records';
import type { LabelmapDraft } from './draft';
import {
  dropPending,
  proposalOf,
  renewProposal,
  type Prompt,
} from './proposals';

/**
 * The strokes that one action opens and closes. A drag opens one. A prediction
 * can close the one that it replaces, and a decision closes them all. History
 * holds the closed strokes, so Undo shows the same marks again without asking
 * a model, and dropping the step frees them.
 *
 * @param omitted - Voxels where the application stored something else after
 *   Accept. They stay out of the reopened preview.
 */
export function previewChange(
  opened: readonly LabelmapDraft[],
  closed: readonly LabelmapDraft[] = [],
  omitted?: ReadonlyMap<LabelmapDraft, ReadonlySet<number>>
): EditPart {
  const [{ entry, group }] = [...opened, ...closed];
  const owner = entry.parent;
  const targets = new Set(
    [...opened, ...closed].map((draft) => draft.entry.target)
  );
  let before: Prompt | undefined;
  let after: Prompt | undefined;
  /** What the last Undo opened again. */
  let returned: LabelmapDraft[] = [];
  // A stroke without a mark left never reopens. Markers do.
  const returns = (draft: LabelmapDraft) =>
    draft.reopens && (!!draft.prompt || draft.hasMarks(omitted?.get(draft)));

  return {
    check(undo, presence) {
      if (presence) return true;
      // An application cancelled the proposal that Redo would decide about.
      if (!undo && !returned.every((draft) => draft.active)) return 'retired';
      const [enter, leave] = undo ? [closed, opened] : [opened, closed];
      return leave.some((draft) => draft.active) || enter.some(returns)
        ? true
        : 'superseded';
    },
    replay(undo) {
      const [enter, leave] = undo ? [closed, opened] : [opened, closed];
      const proposal = proposalOf(owner, group);
      before = proposal?.prompt;
      if (proposal) dropPending(proposal);
      returned = [];
      for (const draft of leave) draft.conceal();
      for (const draft of enter) {
        if (!undo) draft.restart();
        else if (!returns(draft)) continue;
        else draft.omit(omitted?.get(draft) ?? []);
        if (draft.open() && undo) returned.push(draft);
      }
      // A handle belongs to the prediction that was on display.
      if (enter.length && leave.length) renewProposal(owner, group);
      after = proposalOf(owner, group)?.prompt;
    },
    announce() {
      for (const target of targets) displayChanged(undefined, target);
      if (before !== after) {
        const { restore } = after ?? before;
        restore(structuredClone(after?.annotations ?? []), false);
      }
      before = after = undefined;
    },
  };
}
