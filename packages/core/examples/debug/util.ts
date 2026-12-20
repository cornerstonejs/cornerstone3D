/** Small helpers shared by the checks of the debug page. */
import { CheckError, errorNameOf, errorWords } from './shared/reportFormat';

export { CheckError };
export { code, megabytes } from './shared/reportFormat';

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Rejects after `ms` with a message that names what did not finish. */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  what = 'the call'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;

  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new CheckError(`${what} did not answer within ${ms} ms`)),
        ms
      );
    }),
  ]);
}

/** Resolves undefined after `ms` or on an error, so a slow API cannot hold. */
export function settle<T>(
  promise: Promise<T> | undefined,
  ms: number
): Promise<T | undefined> {
  if (!promise) {
    return Promise.resolve(undefined);
  }

  return withTimeout(promise, ms).catch(() => undefined);
}

export const yesNo = (value: unknown) =>
  value === undefined || value === null ? 'unknown' : value ? 'yes' : 'no';

export const milliseconds = (ms?: number) =>
  ms === undefined
    ? 'unknown'
    : ms < 10
      ? `${ms.toFixed(1)} ms`
      : `${Math.round(ms)} ms`;

/** The name of an error, where it is one the report may name. */
export const errorName = (error: unknown) =>
  errorNameOf(
    typeof error === 'object' && error !== null
      ? (error as { name?: unknown }).name
      : undefined
  );

/**
 * What a check says of an error: the closed words of its own `CheckError`,
 * or only the name of any other error.
 */
export const errorText = (error: unknown) => errorWords(error);

/** The median and 95th percentile of times, in ms. */
export function timeStats(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (share: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

  return {
    count: times.length,
    median: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
  };
}

/** A media query that the browser answers, or undefined where it cannot. */
export function matches(query: string): boolean | undefined {
  try {
    const list = window.matchMedia(query);

    // A query the browser does not know never matches and parses as "not all".
    return list.media === 'not all' ? undefined : list.matches;
  } catch {
    return undefined;
  }
}

/** The first of the values whose media query matches. */
export function firstMatch(
  feature: string,
  values: string[]
): string | undefined {
  return values.find((value) => matches(`(${feature}: ${value})`));
}

/** A copy that JSON can hold. */
export function plain<T>(value: T): T | undefined {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return undefined;
  }
}

/**
 * Whether the device looks like a phone or a tablet, for the size of the
 * largest 3D texture the page tries. A browser that names its platform macOS
 * (Chromium on a Mac) is a computer, even with a touch screen; a Mac's user
 * agent with touch and no named platform (Safari on an iPad) stays phone-like,
 * to be safe.
 */
export function isPhoneLike(): boolean {
  const nav = navigator as Navigator & {
    userAgentData?: { mobile?: boolean; platform?: string };
  };

  if (
    nav.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
  ) {
    return true;
  }

  if (nav.userAgentData?.platform === 'macOS') {
    return false;
  }

  return navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
}
