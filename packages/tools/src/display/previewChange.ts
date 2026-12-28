import type { EditPart } from '../stateManagement/editHistory';
import { displayChanged } from '../stateManagement/records';
import type { LabelmapDraft } from './draft';
import {
  dropPending,
  keepProposal,
  proposalOf,
  renewProposal,
  showPrompt,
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
  /** Another part of the step can fail before the announcement. The opposite
   * replay then only brings back what was there. It is no Undo or Redo, so what
   * an application stored stays out of the preview, and a request goes on. */
  let takeBack: (() => void) | undefined;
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
      if (takeBack) return takeBack();
      const [enter, leave] = undo ? [closed, opened] : [opened, closed];
      const shown = [...enter, ...leave].filter((draft) => draft.active);
      const last = returned;
      const reinstate = keepProposal(owner, group);
      takeBack = () => {
        takeBack = undefined;
        for (const draft of enter) if (!shown.includes(draft)) draft.conceal();
        reinstate();
        for (const draft of shown) draft.open();
        returned = last;
      };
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
      takeBack = undefined;
      for (const target of targets) displayChanged(undefined, target);
      if (before !== after) showPrompt(after, before);
      before = after = undefined;
    },
  };
}
