/**
 * How often the page's animation callbacks come while it is idle, as a band:
 * once before the checks and once after them, outside every timed check. It
 * puts the scroll times in context. A slow rate has many causes (a power
 * saver, a busy device, a screen of 30 Hz), so only the band is kept, never
 * the rate or a name for its cause.
 */
import type { FrameBand } from './shared/reportFormat';

/** The sample stops on the interval that brings it to this, in ms. */
const SAMPLE_MS = 1000;
/** A sample that has not reached `SAMPLE_MS` by then is unknown. */
const TIMEOUT_MS = 1500;

/**
 * Counts animation frame intervals for about a second while the page is
 * visible and gives their band per second. A page hidden at the start or
 * during the sample, or a sample that does not reach a second within 1.5 s,
 * gives unknown. The samples are dropped once classified.
 */
export function sampleFrameBand(): Promise<FrameBand> {
  if (document.visibilityState !== 'visible') {
    return Promise.resolve('unknown');
  }

  return new Promise((resolve) => {
    let first: number | undefined;
    let intervals = 0;
    let done = false;
    const finish = (band: FrameBand) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', onHidden);
        resolve(band);
      }
    };
    const onHidden = () => finish('unknown');
    const timer = setTimeout(() => finish('unknown'), TIMEOUT_MS);
    const tick = (now: number) => {
      if (done) {
        return;
      }

      if (first === undefined) {
        first = now;
      } else {
        intervals++;

        const elapsed = now - first;

        if (elapsed >= SAMPLE_MS) {
          const perSecond = (intervals * 1000) / elapsed;

          finish(
            perSecond < 45
              ? 'under 45'
              : perSecond < 75
                ? '45 to under 75'
                : '75+'
          );
          return;
        }
      }

      requestAnimationFrame(tick);
    };

    document.addEventListener('visibilitychange', onHidden);
    requestAnimationFrame(tick);
  });
}
