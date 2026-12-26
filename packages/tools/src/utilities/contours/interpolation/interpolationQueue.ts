import { utilities } from '@cornerstonejs/core';
import type { Annotation } from '../../../types';

type Job = { annotation: Annotation; cause?: object; run(): void };

const log = utilities.logger.toolsLog.getLogger(
  'utilities.contours.interpolation'
);
let waiting: Job[] = [];

/** Interpolate after the event that asks for it, when every listener is done
 * with the contour. A later edit, Undo or Redo completes it first. */
export function interpolateLater(job: Job) {
  const { annotation, cause } = job;
  // A drag can send several events in one turn.
  waiting = waiting.filter(
    (other) => other.annotation !== annotation || other.cause !== cause
  );
  waiting.push(job);
  if (waiting.length === 1) queueMicrotask(finishInterpolation);
}

export function finishInterpolation() {
  for (const job of waiting.splice(0)) {
    try {
      job.run();
    } catch (error) {
      log.error('Failed to interpolate contours', error);
    }
  }
}

/** The action has used up this stroke, so nothing follows from it. */
export function forgetInterpolation(annotation: Annotation) {
  waiting = waiting.filter((job) => job.annotation !== annotation);
}
