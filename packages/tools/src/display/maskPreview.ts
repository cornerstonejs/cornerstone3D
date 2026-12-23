import { released } from './lifetime';
import { getEnabledElement, utilities, type Types } from '@cornerstonejs/core';
import { inputHeld, afterRelease } from '../eventListeners/pointerState';
import {
  performEdit,
  type StorageChange,
} from '../stateManagement/editHistory';
import {
  annotationEntry,
  checkWrite,
  displayChanged,
  rejectChange,
} from '../stateManagement/records';
import { getToolCandidates } from '../stateManagement/annotation/toolAnnotations';
import { GridMismatch } from '../utilities/segmentation/labelmapFrame';
import {
  capturePreviewSession,
  clearHover,
  markersElsewhere,
  refreshDrafts,
  sessionFor,
  type LabelmapDraft,
} from './draft';
import { isDrawing } from './drawing';
import { check } from './evaluation';
import { acceptPreviews } from './interactions';
import { previewChange } from './previewChange';
import {
  cancelPending,
  dropPending,
  openProposal,
  proposalOf,
  waitFor,
  type Prompt,
  type Prompts,
  type Proposal,
  type Source,
} from './proposals';

export type { Prompts };

/** The markers of these tools in one pane, on any of its slices. They are tool
 * state, so no query for findings lists them. One that is still being drawn is
 * no input yet, and one of another open mask is no input for this one. */
export function promptsIn(
  viewport: Types.IViewport,
  toolNames: readonly string[]
) {
  if (
    released(viewport) ||
    getEnabledElement(viewport.element)?.viewport !== viewport
  )
    return [];
  const elsewhere = markersElsewhere(viewport);
  return toolNames
    .flatMap((name) => getToolCandidates(name, viewport.element))
    .filter(
      (record) =>
        !isDrawing(record) &&
        // A finding of a reader belongs to no mask.
        (annotationEntry(record.annotationUID) ||
          !elsewhere.has(record.annotationUID))
    );
}

/** The markers in this pane that its open mask was asked with. */
export function askedIn(viewport: Types.IViewport) {
  const prompt = sessionFor(viewport)?.prompt;
  return prompt?.viewport === viewport ? prompt.annotations : [];
}

/** The markers of this session, or new ones that wait for a result. */
function ask(
  viewport: Types.IViewport,
  source: Source,
  prompts: Prompts,
  retry?: () => void
): Prompt {
  const { entry, group } = source.draft;
  const proposal = openProposal(entry.parent, group);
  const { prompt } = proposal;
  if (prompt?.key === prompts.key) return prompt;
  const origin = new WeakRef(viewport);
  const next: Prompt = {
    ...prompts,
    annotations: structuredClone(prompts.annotations),
    get viewport() {
      return origin.deref();
    },
    source,
  };
  waitFor(proposal, next, retry);
  displayChanged(undefined, entry.target);
  return next;
}

/** Every published result is one step, whether or not anybody touches it. */
function publish(
  source: LabelmapDraft,
  indices: ReadonlySet<number>,
  prompt?: Prompt
) {
  let result: LabelmapDraft;
  let storage: StorageChange[];
  try {
    ({ result, storage } = source.predict(indices, !prompt));
  } catch (error) {
    if (!(error instanceof GridMismatch)) throw error;
    const { target, viewport } = source.options;
    return rejectChange('representation', target, viewport);
  }
  if (prompt) {
    prompt.result = result;
    result.prompt = prompt;
  }
  const replaced = [...(source.proposal?.strokes ?? [])].filter(
    (draft) => draft.automatic || draft.prompt
  );
  performEdit(
    {
      affected: [source.entry],
      parts: [previewChange([result], replaced)],
    },
    !prompt?.carry,
    storage
  );
  return true;
}

/** Capture the input before encoding begins. Publication is tied to this
 * exact request, not just to a viewport or the currently active segment. */
export function prepareMask(
  viewport: Types.IViewport,
  /** Finds the storage of the image on display. A session goes on with the
   * segment and the overwrite rule of its first draft. */
  resolve: (session?: LabelmapDraft) => Source | undefined,
  prompts?: Prompts,
  retry?: () => void
) {
  if (released(viewport)) return;
  if (inputHeld()) {
    if (prompts && retry) afterRelease(retry);
    return;
  }
  const here = sessionFor(viewport);
  const prior = here?.prompt;
  const corrected = (proposal?: Proposal) =>
    [...(proposal?.strokes ?? [])].some((draft) => !draft.automatic);
  if (!prompts && (prior || corrected(here))) return;
  if (prompts && !prompts.annotations.length && !prior) return;
  const goesOn =
    prior && (prior.key === prompts.key || !prompts.annotations.length);
  const source = goesOn ? prior.source : resolve(prior?.source.draft);
  if (!source?.draft) return;
  const { draft, segmentationImageData } = source;
  const { entry, group } = draft;
  let prompt: Prompt;
  if (prompts) {
    clearHover(viewport);
    prompt = ask(viewport, source, prompts, retry);
    // Without markers there is nothing to calculate.
    if (!prompt.result && !prompts.annotations.length && draft.follow())
      publish(draft, new Set(), prompt);
  }
  const unchanged = capturePreviewSession(entry.parent, group);
  const waits = () => proposalOf(entry.parent, group)?.pending === prompt;
  return {
    target: draft.options.target,
    dimensions: draft.pixels.dimensions,
    worldToIndex(point: Types.Point3) {
      // The volume can be another one by now, and the first one is empty then.
      const volume = draft.place.imageId ? undefined : draft.volume;
      return (volume?.imageData ?? segmentationImageData).worldToIndex(point);
    },
    needsMask: !prompt?.result,
    /** Whether to calculate again after an edit refused the result. The markers
     * can wait for it still. A lock and a pressed button call `retry` when they
     * go. */
    canRepeat() {
      refreshDrafts(entry.target.segmentationId);
      return (
        !!prompt &&
        waits() &&
        !inputHeld() &&
        check(viewport, 'paint', entry.target).allowed
      );
    },
    /** Take the markers back that wait for this result. */
    cancel() {
      if (prompt && waits()) cancelPending(proposalOf(entry.parent, group));
    },
    publish(indices: ReadonlySet<number>) {
      const current = prompt ? waits() : unchanged();
      if (
        released(viewport) ||
        !current ||
        !draft.follow() ||
        !checkWrite(entry).allowed
      )
        return false;
      if (inputHeld()) {
        if (prompts && retry) afterRelease(retry);
        return false;
      }
      if (prompt) return publish(draft, indices, prompt);
      const open = sessionFor(viewport);
      if (!indices.size || open?.prompt || corrected(open)) return false;
      return publish(draft, indices);
    },
  };
}

/** N commits just the current place. Navigation and any views moved by its
 * synchronizers belong to the same history entry as the accepted mask. So
 * does the preview that the carried markers give on the next slice. */
export function advanceMask(
  viewport: Types.IViewport,
  next?: Types.ViewReference,
  carry?: (show: boolean) => void
) {
  if (inputHeld() || released(viewport)) return false;
  clearHover(viewport);
  const open = sessionFor(viewport);
  const work = [...(open?.strokes ?? [])];
  if (open?.pending || (carry && !work.length))
    return rejectChange('maskPending', undefined, viewport);
  if (!work.length) {
    if (next) viewport.setViewReference(next);
    return !!next;
  }
  const { owner, group } = open;
  const previous = viewport.getViewReference();
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  let carried: LabelmapDraft[] = [];
  history.startGroupRecording();
  try {
    if (!acceptPreviews(viewport, work)) return false;
    if (!next) return true;
    performEdit({
      affected: [],
      parts: [
        {
          check: () => (released(viewport) ? 'superseded' : true),
          replay(undo) {
            if (!undo) {
              for (const draft of carried) draft.open();
              return;
            }
            const proposal = proposalOf(owner, group);
            carried = [...(proposal?.strokes ?? [])].filter(
              (draft) => draft.prompt?.carry
            );
            if (proposal?.pending?.carry) dropPending(proposal);
            for (const draft of carried) draft.conceal();
          },
          announce(undo) {
            if (released(viewport)) return;
            if (undo) carry?.(false);
            viewport.setViewReference(undo ? previous : next);
            if (!undo) carry?.(true);
          },
        },
      ],
    });
    return true;
  } finally {
    history.endGroupRecording();
  }
}
