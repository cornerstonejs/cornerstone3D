import { released } from './lifetime';
import { utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../types';
import { inputHeld, afterRelease } from '../eventListeners/pointerState';
import { checkWrite, refused, rejectChange } from '../stateManagement/records';
import { PreviewStep } from './previewSteps';
import { clearHover, visibleIn, type LabelmapDraft } from './draft';
import { acceptPreviews } from './interactions';

export type Carry = { mask?: ReadonlySet<number> };
export type Prompts = {
  carry?: Carry;
  key: string;
  annotations: Annotation[];
  restore: (annotations: Annotation[], needsMask: boolean) => void;
};

type Source = {
  draft: LabelmapDraft;
  segmentationImageData: {
    worldToIndex: (point: Types.Point3) => ArrayLike<number>;
  };
};

type Frame = {
  carry?: Carry;
  key: string;
  step: PreviewStep;
  annotations: Annotation[];
  mask?: ReadonlySet<number>;
};

/** Marker changes share a single sparse background. Only the latest
 * applicable mask is projected. Each change retains its own decoder result
 * so a replay of a completed change costs no inference. */
export class PromptSteps {
  private frames: Frame[] = [];
  private restore: Prompts['restore'];

  constructor(readonly source: Source) {}

  get pending() {
    return !!this.current && !this.current.mask;
  }
  get published() {
    return this.frames.some((frame) => frame.step.applied && !!frame.mask);
  }
  get carried() {
    return !!this.current?.carry;
  }

  private get current() {
    return this.frames.find((frame) => frame.step.applied);
  }

  private show(restore: boolean) {
    const current = this.current;
    const { draft } = this.source;
    const mask = this.frames.find(
      (frame) => frame.step.applied && frame.mask
    )?.mask;
    if (current) draft.showMask(mask ?? new Set());
    else draft.hideMask();
    if (restore)
      this.restore(
        structuredClone(current?.annotations ?? []),
        !!current && !current.mask
      );
  }

  capture(prompts: Prompts) {
    const { draft } = this.source;
    const { target } = draft.options;
    this.restore = prompts.restore;
    if (this.current?.key === prompts.key) return this.current;
    const step = new PreviewStep({
      viewport: () => draft.options.viewport,
      target,
      check: () =>
        draft.sameStorage()
          ? checkWrite(draft.entry)
          : refused('changedWhileRunning'),
      move: () => this.show(true),
      cancel: () => {
        this.frames = this.frames.filter((frame) => frame.step !== step);
        if (step.applied || !this.frames.length) draft.cancel();
      },
    });
    const frame: Frame = {
      step,
      key: prompts.key,
      carry: prompts.carry,
      annotations: structuredClone(prompts.annotations),
      mask: prompts.annotations.length ? prompts.carry?.mask : new Set(),
    };
    this.frames.unshift(frame);
    if (!frame.carry) step.record();
    this.show(false);
    return frame;
  }

  publish(frame: Frame, mask: ReadonlySet<number>) {
    if (this.current !== frame || !this.source.draft.active) return false;
    frame.mask = mask;
    if (frame.carry) frame.carry.mask = mask;
    this.show(false);
    return true;
  }

  suspend(decision: boolean) {
    for (const frame of this.frames) frame.step.suspend();
    // A newer prompt may still be running when the visible result is
    // rejected. Reopen only completed inputs and their actual predictions.
    this.frames = this.frames.filter(
      (frame) => frame.step.applied && (!decision || frame.mask)
    );
    if (this.source.draft.active) this.restore([], false);
  }

  resume() {
    for (const frame of this.frames) frame.step.resume();
    this.show(true);
  }
}

/** Capture the input before encoding begins. Publication is tied to this
 * exact step, not just to a viewport or the currently active segment. */
export function prepareMask(
  viewport: Types.IViewport,
  resolve: () => Source | undefined,
  prompts?: Prompts,
  retry?: () => void
) {
  if (released(viewport)) return;
  if (inputHeld()) {
    if (prompts && retry) afterRelease(retry);
    return;
  }
  const here = visibleIn(viewport);
  const prior = here.find((d) => d.prompts)?.prompts;
  if (
    !prompts &&
    here.some((d) => d.prompts || (!d.automatic && !d.options.hover))
  )
    return;
  if (prompts && !prompts.annotations.length && !prior) return;
  const source = prior?.source ?? resolve();
  if (!source?.draft) return;
  const { draft, segmentationImageData } = source;
  let frame: Frame;
  if (prompts) {
    clearHover(viewport);
    for (const d of here) if (d.automatic && !d.prompts) d.cancel();
    draft.prompts ??= new PromptSteps(source);
    frame = draft.prompts.capture(prompts);
  }
  // The first prompt opens its session synchronously.
  const currentRequest = draft.captureRequest();
  return {
    target: draft.options.target,
    dimensions: draft.pixels.dimensions,
    worldToIndex: (point: Types.Point3) =>
      segmentationImageData.worldToIndex(point),
    needsMask: !frame?.mask,
    publish(indices: ReadonlySet<number>) {
      if (
        released(viewport) ||
        !currentRequest() ||
        !draft.sameStorage() ||
        !checkWrite(draft.entry).allowed
      )
        return false;
      if (inputHeld()) {
        if (prompts && retry) afterRelease(retry);
        return false;
      }
      if (frame) return draft.prompts.publish(frame, indices);
      if (!indices.size) return false;
      const current = visibleIn(viewport);
      if (current.some((d) => d.prompts || (!d.automatic && !d.options.hover)))
        return false;
      for (const d of current) d.cancel();
      return draft.showMask(indices, true);
    },
  };
}

/** N commits just the current place. Navigation and any views moved by its
 * synchronizers belong to the same history entry as the accepted mask. */
export function advanceMask(
  viewport: Types.IViewport,
  next?: Types.ViewReference,
  carry?: (show: boolean) => void
) {
  if (inputHeld() || released(viewport)) return false;
  clearHover(viewport);
  const work = visibleIn(viewport);
  if (!work.length) {
    if (carry) return rejectChange('maskPending', undefined, viewport);
    if (next) viewport.setViewReference(next);
    return !!next;
  }
  const previous = viewport.getViewReference();
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  history.startGroupRecording();
  try {
    if (!acceptPreviews(viewport, work)) return false;
    if (!next) return true;
    const move = (undo: boolean) => {
      if (released(viewport)) return;
      if (undo) {
        for (const draft of visibleIn(viewport))
          if (draft.prompts?.carried) draft.cancel();
        carry?.(false);
      }
      viewport.setViewReference(undo ? previous : next);
      if (!undo) carry?.(true);
    };
    move(false);
    history.push({ restoreMemo: move });
    return true;
  } finally {
    history.endGroupRecording();
  }
}
