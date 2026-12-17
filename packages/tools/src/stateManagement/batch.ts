import type { Types } from '@cornerstonejs/core';
import { rejectChange } from './records';
import { collect, enqueue, type Prepare, type BatchResult } from './batchScope';

export { outsideBatch, type BatchResult, type Prepared } from './batchScope';

function execute<T>(
  prepare: Prepare<T>,
  commands: readonly T[],
  viewport?: Types.IViewport
): BatchResult {
  const plan = prepare(commands, viewport);
  if (plan.ok === false) {
    // A presentation batch can span panes. Identify the failed pane in the
    // event without retaining the viewport in the caller's result.
    const { viewport: failedPane, ...refusal } = plan;
    rejectChange(refusal.reason, refusal.target, failedPane ?? viewport);
    return refusal;
  }
  return { ok: true, changed: publish(plan.commit) };
}

/** Use the same preflight and commit for one operation and a whole selection. */
export function stage<T>(prepare: Prepare<T>, command: T): boolean {
  if (enqueue(prepare, command)) return true;
  const result = execute(prepare, [command]);
  return result.ok && result.changed;
}

/**
 * Apply one synchronous selection of locks or presentation changes atomically.
 * The callback sees the starting state. Notifications see the complete result.
 * Await data before calling batch. Direct mutations cannot be staged.
 */
export function batch(
  callback: () => void | boolean,
  options: { viewport?: Types.IViewport } = {}
): BatchResult {
  const context = collect(callback);
  return publish(() => {
    const result: BatchResult = context.prepare
      ? execute(context.prepare, context.commands, options.viewport)
      : { ok: true, changed: false };
    if (result.ok) context.registrations?.forEach((register) => register());
    return result;
  });
}

// Keep the original domain events, but refresh a given panel or renderer
// only once after an atomic action has produced all its events.
let pending: Map<object, () => void> | undefined;
export function publish<T>(callback: () => T): T {
  if (pending) return callback();
  const queue = new Map<object, () => void>();
  pending = queue;
  try {
    return callback();
  } finally {
    pending = undefined;
    for (const notify of queue.values()) notifySafely(notify);
  }
}

/** A consumer error after commit cannot roll back data or starve other views. */
function notifySafely(callback: () => void) {
  try {
    callback();
  } catch (error) {
    console.error('Cornerstone change listener failed', error);
  }
}

export function refreshOnce(owner: object, callback: () => void) {
  if (pending) pending.set(owner, callback);
  else notifySafely(callback);
}
