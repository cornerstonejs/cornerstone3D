/**
 * Records what went wrong on the page while each check ran: `console.error`
 * and `console.warn` calls, uncaught errors and rejections, and WebGL
 * contexts lost without being asked or refused (see `contextSpy.ts`). A
 * repeat counts up instead of adding a line. This module installs itself
 * when it loads, before the library's loggers take their copy of the
 * console methods, so it must be the page's first import.
 *
 * In a frame of the page (a scenario of the rendering check), what it sees
 * goes to the page that holds the frame.
 */
import type { PageError } from './types';

/** Kept per run: enough to read, small enough for the stored record. */
const MAX_ENTRIES = 120;
const MAX_TEXT = 300;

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

/** Text of console arguments or an error, one line, without long numbers. */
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
    .replace(/%[sdifoOc]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

/** Adds one error to the check that runs now. */
export function recordPageError(kind: PageError['kind'], text: string): void {
  if (inFrame) {
    window.parent.postMessage(
      { cs3dDebugError: { kind, text } },
      location.origin
    );
    return;
  }

  // A number that changes between repeats (an id, a time) would split them.
  const key = `${check}|${kind}|${text.replace(/\d+/g, '#')}`;
  const known = entries.get(key);

  if (known) {
    known.count++;
  } else if (entries.size < MAX_ENTRIES) {
    entries.set(key, { check, kind, text: text.slice(0, MAX_TEXT), count: 1 });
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
    entries.set(
      `${entry.check}|${entry.kind}|${entry.text.replace(/\d+/g, '#')}`,
      { ...entry }
    );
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
        recordPageError(level, textOf(values));
      } catch {
        // A record that fails must not stop the log.
      }

      return original.apply(console, values);
    };
  }

  addEventListener('error', (event) => {
    const where = event.filename
      ? ` (${event.filename.split('/').pop()}:${event.lineno})`
      : '';

    recordPageError(
      'uncaught',
      `${textOf([event.error ?? event.message])}${where}`.slice(0, MAX_TEXT)
    );
  });
  addEventListener('unhandledrejection', (event) =>
    recordPageError('rejection', textOf([event.reason]))
  );

  if (!inFrame) {
    addEventListener('message', (event) => {
      const sent = (event.data as { cs3dDebugError?: PageError })
        ?.cs3dDebugError;

      if (event.origin === location.origin && sent?.kind && sent.text) {
        recordPageError(sent.kind, String(sent.text).slice(0, MAX_TEXT));
      }
    });
  }
}

// When the module loads, before any module that it precedes in the page.
installPageErrors();
