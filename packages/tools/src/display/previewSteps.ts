import { timelineOf } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { DisplayDecision, DisplayTarget } from './types';
import { rejectChange } from '../stateManagement/records';

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const steps = new Set<PreviewStep>();

/** The preview owns the pixels and the lifetime of every step. Only its
 * chronological position is shared with committed history. */
export class PreviewStep {
  order = 0;
  applied = true;

  constructor(
    private readonly action: {
      viewport: () => Types.IViewport;
      target: DisplayTarget;
      check(undo: boolean): DisplayDecision;
      move(undo: boolean): void;
      cancel(): void;
    }
  ) {}

  record(edit = true) {
    if (!history.size) return;
    this.order = timelineOf(history).mark(edit);
    steps.add(this);
    history.notify();
  }

  // A decision takes the steps off the timeline together. Keep their
  // original positions relative to ordinary brush strokes and other edits.
  suspend() {
    steps.delete(this);
  }

  resume() {
    if (this.order && history.size) steps.add(this);
  }

  forget() {
    this.order = 0;
    if (steps.delete(this)) history.notify();
  }

  cancel() {
    this.forget();
    this.action.cancel();
  }

  choose(undo: boolean) {
    const { viewport, target, check, move } = this.action;
    const decision = check(undo);
    return {
      allowed: decision.allowed,
      move: () => {
        if ('reason' in decision)
          return rejectChange(decision.reason, target, viewport());
        this.order = timelineOf(history).mark();
        this.applied = !undo;
        move(undo);
        return true;
      },
    };
  }
}

export function choosePreviewStep(undo: boolean, order: number) {
  let candidate: PreviewStep;
  for (const step of steps) {
    if (step.applied === undo && step.order > order) {
      candidate = step;
      order = step.order;
    }
  }
  return candidate?.choose(undo);
}

export function clearPreviewSteps(redoOnly = false) {
  for (const step of [...steps]) {
    if (!step.applied) step.cancel();
    // Clearing history must leave the currently displayed mask editable.
    else if (!redoOnly) step.forget();
  }
}
