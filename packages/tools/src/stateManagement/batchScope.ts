import { utilities } from '@cornerstonejs/core';
import { timelineOf } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import type { Types } from '@cornerstonejs/core';
import type { DisplayReason, DisplayTarget } from '../display/types';
type Refusal = { ok: false; reason: DisplayReason; target?: DisplayTarget };
export type BatchResult = { ok: true; changed: boolean } | Refusal;
export type Prepared =
  | (Refusal & { viewport?: Types.IViewport })
  | { ok: true; commit(): boolean };
export type Prepare<T> = (
  commands: readonly T[],
  viewport?: Types.IViewport
) => Prepared;
type Context = {
  prepare?: Prepare<unknown>;
  commands: unknown[];
  registrations?: Map<object, () => void>;
  error?: Error;
};
let collecting: Context | undefined;
export const inBatch = () => !!collecting;

function invalid(message: string): never {
  const error = new Error(message);
  if (collecting) collecting.error = error;
  throw error;
}

/** A write that has no planning phase must never publish during collection. */
export function outsideBatch() {
  if (collecting)
    invalid('Only locks or display settings can be changed in a batch');
}

/** A first reference to a viewport is allowed in either type of batch.
 * Register it only after the entire batch succeeds. */
export function deferRegistration(owner: object, register: () => void) {
  if (!collecting) return false;
  (collecting.registrations ??= new Map()).set(owner, register);
  return true;
}

/** Commands collected during the callback remain invisible until preflight. */
export function enqueue<T>(prepare: Prepare<T>, command: T): boolean {
  if (!collecting) return false;
  if (collecting.prepare && collecting.prepare !== prepare) {
    invalid('Put lock and presentation changes in separate batches');
  }
  // The identity check above guarantees all arguments belong to this planner.
  collecting.prepare = prepare as Prepare<unknown>;
  collecting.commands.push(command);
  return true;
}

export function collect(callback: () => unknown): Context {
  if (collecting) invalid('Batches cannot be nested');
  if (
    typeof callback !== 'function' ||
    callback.constructor.name === 'AsyncFunction'
  ) {
    invalid('A batch needs a synchronous callback');
  }
  const context: Context = { commands: [] };
  collecting = context;
  try {
    const value = timelineOf(utilities.HistoryMemo.DefaultHistoryMemo).guard(
      outsideBatch,
      callback
    );
    if (typeof (value as PromiseLike<unknown>)?.then === 'function') {
      invalid('A batch callback must be synchronous');
    }
    if (context.error) throw context.error;
  } finally {
    collecting = undefined;
  }
  return context;
}
