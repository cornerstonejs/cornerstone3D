import { pass } from '../../../utils/test/clock';

/**
 * Waits this long on the clock of the page, and at least for the frames that a
 * display shows in this time while the page has something to draw. On a busy
 * machine the frames come late, and with them the pictures, labels and values
 * that a test waits for. Time in which nothing happens is left out: see
 * `utils/test/clock.ts`.
 */
export function wait(ms: number): Promise<void> {
  return pass(ms);
}
