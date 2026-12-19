/** Small helpers shared by the checks of the debug page. */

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
        () => reject(new Error(`${what} did not answer within ${ms} ms`)),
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

export const megabytes = (bytes?: number) =>
  bytes === undefined || Number.isNaN(bytes)
    ? 'unknown'
    : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

export const milliseconds = (ms?: number) =>
  ms === undefined
    ? 'unknown'
    : ms < 10
      ? `${ms.toFixed(1)} ms`
      : `${Math.round(ms)} ms`;

export const errorText = (error: unknown) =>
  String((error as Error)?.message ?? error)
    .replace(/\s+/g, ' ')
    .slice(0, 240);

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

/** Whether the device looks like a phone or a tablet. */
export function isPhoneLike(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };

  return (
    nav.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  );
}

/** A value in a code span: it shows as typed and never turns into a link. */
export function code(value: unknown): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    // A tag would read as HTML in a checker; the sign looks the same.
    .replace(/</g, '‹');

  if (!text) {
    return '';
  }

  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length)
  );
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';

  return `${fence}${pad}${text}${pad}${fence}`;
}
