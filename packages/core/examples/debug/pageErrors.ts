/**
 * Records the errors the page sees while each check runs, each as a fixed
 * code: `console.error` and `console.warn` calls, uncaught errors and
 * rejections, and WebGL contexts lost without being asked or refused (see
 * `contextSpy.ts`). The text of an error is read only to find its code and is
 * never kept: it can name files, addresses or what another script did. An
 * error of another script, such as a browser extension, and an error of no
 * known kind are dropped before they are recorded. A repeat counts up.
 *
 * This module installs itself when it loads, before the library's loggers
 * take their copy of the console methods, so it must be the page's first
 * import. In a frame of the page (a scenario of the rendering check), what it
 * records goes to the page that holds the frame, as a code.
 */
import {
  ERROR_CODES,
  ERROR_KINDS,
  ERROR_NAMES,
  errorCode,
  fromOtherScript as isOtherScript,
  stackFrames,
} from './shared/reportFormat';
import type { ErrorCode, ErrorKind } from './shared/reportFormat';
import type { PageError } from './types';

/** Kept per run: enough to read, small enough for the stored record. */
const MAX_ENTRIES = 120;
const CODES: readonly string[] = [...ERROR_CODES, ...ERROR_NAMES];

const entries = new Map<string, PageError>();
let check = 'page';
let installed = false;
/** A scenario frame of the page, which reports to the page that holds it. */
const inFrame = (() => {
  try {
    return (
      window.parent !== window &&
      new URLSearchParams(location.search).has('scenario') &&
      window.parent.location.origin === location.origin
    );
  } catch {
    return false;
  }
})();

/**
 * True when a stack or a file name shows a script that is not the page's
 * own: a browser extension, or a script of another site.
 */
export const fromOtherScript = (...where: unknown[]) =>
  isOtherScript(location.origin, ...where);

/** Text of console arguments or an error, read only to find its code. */
function textOf(values: unknown[]): string {
  return values
    .map((value) => {
      if (value instanceof Error) {
        return `${value.name}: ${value.message}`;
      }

      if (typeof value === 'string') {
        return value;
      }

      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
    })
    .join(' ')
    .slice(0, 2000);
}

/** Adds one error, by its code, to the check that runs now. */
function recordCode(kind: ErrorKind, code: ErrorCode): void {
  if (inFrame) {
    window.parent.postMessage(
      { cs3dDebugError: { kind, code } },
      location.origin
    );
    return;
  }

  const key = `${check}|${kind}|${code}`;
  const known = entries.get(key);

  if (known) {
    known.count++;
  } else if (entries.size < MAX_ENTRIES) {
    entries.set(key, { check, kind, code, count: 1 });
  }
}

/**
 * Adds one error to the check that runs now, when it is of a kind the page
 * records. `text` is read for the code and dropped.
 */
export function recordPageError(
  kind: ErrorKind,
  text: string,
  name?: string
): void {
  const code = errorCode(kind, text, check, name);

  if (code) {
    recordCode(kind, code);
  }
}

/** The check that errors belong to from now on. */
export function setErrorCheck(id: string): void {
  check = id;
}

/** Every error so far, in the order first seen. */
export function pageErrors(): PageError[] {
  return [...entries.values()].map((entry) => ({ ...entry }));
}

/** Takes up the errors of a run that a reload interrupted. */
export function restorePageErrors(saved: PageError[] = []): void {
  entries.clear();

  for (const entry of saved) {
    if (CODES.includes(entry.code)) {
      entries.set(`${entry.check}|${entry.kind}|${entry.code}`, { ...entry });
    }
  }
}

/** Hooks the console and the page's error events, once. */
export function installPageErrors(): void {
  if (installed || typeof window === 'undefined') {
    return;
  }

  installed = true;

  for (const level of ['error', 'warn'] as const) {
    const original = console[level];

    console[level] = function (...values: unknown[]) {
      try {
        if (!fromOtherScript(new Error().stack)) {
          const error = values.find((value) => value instanceof Error) as
            | Error
            | undefined;

          recordPageError(level, textOf(values), error?.name);
        }
      } catch {
        // A record that fails must not stop the log.
      }

      return original.apply(console, values);
    };
  }

  addEventListener('error', (event) => {
    if (!fromOtherScript(event.filename, stackFrames(event.error))) {
      recordPageError(
        'uncaught',
        textOf([event.error ?? event.message]),
        event.error?.name
      );
    }
  });
  addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as { stack?: string; name?: string };

    if (!fromOtherScript(stackFrames(reason))) {
      recordPageError('rejection', textOf([reason]), reason?.name);
    }
  });

  if (!inFrame) {
    addEventListener('message', (event) => {
      const sent = (
        event.data as { cs3dDebugError?: { kind?: unknown; code?: unknown } }
      )?.cs3dDebugError;

      if (
        event.origin === location.origin &&
        ERROR_KINDS.includes(sent?.kind as ErrorKind) &&
        CODES.includes(sent?.code as string)
      ) {
        recordCode(sent.kind as ErrorKind, sent.code as ErrorCode);
      }
    });
  }
}

// When the module loads, before any module that it precedes in the page.
installPageErrors();
