/**
 * Records the errors the page sees while each check runs, each as a fixed
 * code: `console.error` and `console.warn` calls, uncaught errors and
 * rejections, and WebGL contexts lost without being asked or refused (see
 * `contextSpy.ts`). The text of an error is read only to find its code and is
 * never kept: it can name files, addresses or what another script did.
 *
 * Only errors of the page's own scripts are read at all: a console call that
 * a frame of the page's own makes, an uncaught error or a rejection whose
 * stack frames or file name the page's scripts and no other's, each frame
 * read apart from the error's message. An error of a browser extension or
 * another site, one that names no script (a WebAssembly frame alone names
 * none), one whose stack cannot be read whole (whatever its file name
 * says), one whose fields throw when read, and one of no known kind are
 * dropped before they are read. Every length is checked before a search. A console call keeps a code only for a
 * message that names a failure; the name of an error stands for its code
 * only for an uncaught error or a rejection. A repeat counts up.
 *
 * This module installs itself when it loads, before the library's loggers
 * take their copy of the console methods, so it must be the page's first
 * import. In a frame of the page (a scenario of the rendering check), what it
 * records goes to the page that holds the frame, as a code, and the page
 * takes codes only from the frame it made for the scenario that runs.
 */
import {
  ERROR_CODES,
  ERROR_KINDS,
  ERROR_NAMES,
  errorCode,
  errorSource,
  errorTextOf,
  isErrorOf,
  stackFrames,
  uncaughtMessage,
} from './shared/reportFormat';
import type { ErrorCode, ErrorKind } from './shared/reportFormat';
import type { PageError } from './types';

/** Kept per run: enough to read, small enough for the stored record. */
const MAX_ENTRIES = 120;
const CODES: readonly string[] = [...ERROR_CODES, ...ERROR_NAMES];

const entries = new Map<string, PageError>();
let check = 'page';
let installed = false;
/** The frame of the scenario that runs, the one sender the page listens to. */
let reportingFrame: HTMLIFrameElement | undefined;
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
 * Where an error comes from: `page` only when its stack or file names the
 * page's own scripts and no other's. `skip` leaves out the frames of the
 * hook that made the stack.
 */
export const errorSourceOf = (where: unknown[], skip = 0) =>
  errorSource(location.origin, where, skip);

/**
 * Adds one error, by its code, to the check that runs now: only a kind and
 * code the page records during that check (`isErrorOf`), the rule a report
 * and a saved run are held to, so no error the page keeps can refuse them.
 */
function recordCode(kind: ErrorKind, code: ErrorCode): void {
  if (!inFrame && !isErrorOf(check, kind, code)) {
    return;
  }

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
 * records. `text` is read for the code and dropped. The caller has made sure
 * the error is the page's own.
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

/**
 * The frame of the scenario that runs, whose codes the page records; none
 * when it is gone. A message from any other window is not read.
 */
export function setReportingFrame(frame: HTMLIFrameElement | undefined): void {
  reportingFrame = frame;
}

/** Every error so far, in the order first seen. */
export function pageErrors(): PageError[] {
  return [...entries.values()].map((entry) => ({ ...entry }));
}

/** Takes up the errors of a run that a reload interrupted. */
export function restorePageErrors(saved: PageError[] = []): void {
  entries.clear();

  for (const entry of saved) {
    if (
      CODES.includes(entry.code) &&
      isErrorOf(entry.check, entry.kind, entry.code)
    ) {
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
    const hook = function (...values: unknown[]) {
      try {
        // The hook's own frame first, then the frames that called it.
        // A console call keeps a code only for a message that names a
        // failure: the name of an error it logs stands for nothing.
        if (errorSourceOf([stackFrames(new Error())], 1) === 'page') {
          recordPageError(level, errorTextOf(values));
        }
      } catch {
        // A record that fails must not stop the log.
      }

      return original.apply(console, values);
    };

    // The browser's own method, for a later wrapper (the scenario runner's)
    // that logs a call it does not record without this hook reading it.
    console[level] = Object.assign(hook, { native: original });
  }

  addEventListener('error', (event) => {
    try {
      if (
        errorSourceOf([event.filename, stackFrames(event.error)]) === 'page'
      ) {
        const name: unknown = event.error?.name;

        recordPageError(
          'uncaught',
          errorTextOf([event.error ?? uncaughtMessage(event.message)]),
          typeof name === 'string' ? name : undefined
        );
      }
    } catch {
      // An error whose fields throw when read is not read.
    }
  });
  addEventListener('unhandledrejection', (event) => {
    try {
      const reason = event.reason as { name?: unknown } | undefined;

      // A rejection that names no script of the page's is not read.
      if (errorSourceOf([stackFrames(reason)]) === 'page') {
        const name = reason?.name;

        recordPageError(
          'rejection',
          errorTextOf([reason]),
          typeof name === 'string' ? name : undefined
        );
      }
    } catch {
      // A reason whose fields throw when read is not read.
    }
  });

  if (!inFrame) {
    addEventListener('message', (event) => {
      const frame = reportingFrame?.contentWindow;

      if (
        !frame ||
        event.source !== frame ||
        event.origin !== location.origin
      ) {
        return;
      }

      const sent = (
        event.data as { cs3dDebugError?: { kind?: unknown; code?: unknown } }
      )?.cs3dDebugError;

      if (
        ERROR_KINDS.includes(sent?.kind as ErrorKind) &&
        CODES.includes(sent?.code as string)
      ) {
        // Checked against the check that runs now, in `recordCode`.
        recordCode(sent.kind as ErrorKind, sent.code as ErrorCode);
      }
    });
  }
}

// When the module loads, before any module that it precedes in the page.
installPageErrors();
