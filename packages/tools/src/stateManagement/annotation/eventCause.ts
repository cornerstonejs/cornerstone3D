import type { Entry } from '../records';
import type { DerivedContours } from './derivedContours';

/**
 * What a contour event is about. Interpolation follows these events, and what
 * it derives belongs to the action that sent them.
 * - An action: put the results in its step.
 * - 'settled': the derived contours are in place already, as after Undo, or
 *   the contour is a stroke that the action has used up. Derive nothing.
 * - undefined: a change that is no step, such as one of the application.
 */
export type Cause = DerivedContours | 'settled' | undefined;

const causes = new WeakMap<object, Cause>();
const gestures = new WeakMap<Entry, DerivedContours>();

/** Bind the cause to one event, so that what a listener does meanwhile is
 * never taken for a part of the action. */
export function causedBy<T extends object>(detail: T, cause: Cause): T {
  if (cause) causes.set(detail, cause);
  return detail;
}

/** The tools send their own events while a gesture runs. */
export function beginGesture(entry: Entry, derived: DerivedContours) {
  gestures.set(entry, derived);
}
export function endGesture(entry: Entry, derived: DerivedContours) {
  if (gestures.get(entry) === derived) gestures.delete(entry);
}

export function causeOf(detail: object, entry?: Entry): Cause {
  return causes.get(detail) ?? (entry && gestures.get(entry));
}
