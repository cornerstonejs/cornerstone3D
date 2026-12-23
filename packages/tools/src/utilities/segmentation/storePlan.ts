import { utilities } from '@cornerstonejs/core';
import { coverProposal, type DirectMarks } from '../../display/proposals';
import { performEdit, type EditStep } from '../../stateManagement/editHistory';
import type { Entry } from '../../stateManagement/records';
import type { LabelmapFrame } from './labelmapFrame';
import { createPatch, type PatchOptions } from './labelmapPatch';
import type { LabelmapPlan } from './planLabelmapWrite';

/** What else belongs to the action, such as the outline that it uses up. */
export type AlongWithPlan = Pick<EditStep, 'parts' | 'owned'>;

type StoreOptions = PatchOptions & {
  along?: AlongWithPlan;
  id?: string;
  operationType?: string;
};

/**
 * Store the plan of a direct edit as one history step, and announce it once.
 * An open proposal gives up the voxels that this newer edit decides, in the
 * same step. `direct` holds the marks of each frame while there is a proposal.
 * Returns false when nothing changes. Then `along` does not run either.
 */
export function storePlan(
  plan: LabelmapPlan,
  targets: readonly Entry[],
  direct: Iterable<readonly [LabelmapFrame, readonly DirectMarks[]]>,
  { along, id, operationType, ...options }: StoreOptions = {}
): boolean {
  const [{ parent: owner }] = targets;
  const patch = plan.empty
    ? undefined
    : createPatch(owner, plan, targets, options);
  const covers = [...direct].flatMap(
    ([frame, marks]) => coverProposal(owner, frame, marks) ?? []
  );
  if (!patch && !covers.length) return false;
  performEdit({
    id: patch && (id ?? utilities.uuidv4()),
    operationType: patch ? (operationType ?? 'labelmap') : 'preview',
    affected: patch?.affected ?? targets,
    items: patch?.items,
    owned: along?.owned,
    parts: [...(patch ? [patch] : []), ...covers, ...(along?.parts ?? [])],
  });
  return true;
}
