/**
 * The report of the device check at /debug, as the page builds it and as the
 * docs site's function (packages/docs/netlify/functions/debug-submit.mts)
 * accepts it: the list of checks, the fields a report may hold, the fixed
 * codes of the errors the page records, and the Markdown of a report. It has
 * no imports and touches no DOM, so both run this file: the page cleans its
 * report with `cleanReport(…, 'repair')` before it shows, copies or sends it,
 * and the function checks a submitted report with `cleanReport(…, 'strict')`
 * and builds the stored Markdown from the values it accepted.
 *
 * Version 2 of the report holds no user agent, address, run ID or clock time,
 * and no text of an error: only the fields below.
 */

export const REPORT_KIND = 'cornerstone-device-check';
export const REPORT_VERSION = 2;
/** What the function answers to a report of another version. */
export const REFRESH_MESSAGE = 'Refresh the page and run the check again.';
/** The address of the page in a report: never the address the browser had. */
export const PAGE_LABEL = '/debug';
/** What a cleaned text says where the page's text could not be kept. */
export const LEFT_OUT = '(left out)';
/** GitHub refuses an issue body or comment longer than this. */
export const GITHUB_LIMIT = 65536;

// ---------------------------------------------------------------------------
// The checks

export const GROUPS = [
  'Device and browser',
  'JavaScript and WebAssembly',
  'WebGL',
  'Texture formats',
  'Driver quirks',
  'WebGPU',
  'Cornerstone',
  'Decoding',
  'Benchmarks',
  'Memory',
] as const;

export type Group = (typeof GROUPS)[number];

/** A check as the report names it; the page adds how to run it. */
export type CatalogEntry = {
  id: string;
  group: Group;
  title: string;
  /** Runs only when the heavy tests are ticked. */
  heavy?: boolean;
  /** Neither run nor listed on a phone. */
  notOnPhones?: boolean;
  /**
   * Holds a large series: a stop of the tab during it is reported as a limit
   * of the device, not as a failure.
   */
  deviceLimitOnStop?: boolean;
  /** Runs even when the time is up, as the last word of the report. */
  always?: boolean;
};

const [DEVICE, JS, WEBGL, TEXTURES, QUIRKS, WEBGPU] = GROUPS;
const [, , , , , , CORNERSTONE, DECODING, BENCHMARKS, MEMORY] = GROUPS;

/** Every check, in the order it runs. */
export const CATALOG: CatalogEntry[] = [
  { id: 'device.browser', group: DEVICE, title: 'Browser and OS' },
  { id: 'device.screen', group: DEVICE, title: 'Screen' },
  {
    id: 'device.isolation',
    group: DEVICE,
    title: 'Isolation, shared memory, page state',
  },
  { id: 'js.wasm', group: JS, title: 'WebAssembly features' },
  { id: 'js.workers', group: JS, title: 'Workers and OffscreenCanvas' },
  { id: 'js.apis', group: JS, title: 'Browser APIs' },
  { id: 'webgl.contexts', group: WEBGL, title: 'WebGL and GPU' },
  { id: 'webgl.limits', group: WEBGL, title: 'WebGL2 limits' },
  { id: 'webgl.precision', group: WEBGL, title: 'Shader precision' },
  { id: 'webgl.extensions', group: WEBGL, title: 'WebGL extensions' },
  { id: 'textures.2d', group: TEXTURES, title: '2D texture formats' },
  { id: 'textures.3d', group: TEXTURES, title: '3D texture formats' },
  { id: 'textures.targets', group: TEXTURES, title: 'Render targets' },
  {
    id: 'quirks.lastVertex',
    group: QUIRKS,
    title: 'Last vertex fetch (Galaxy S24 bug)',
  },
  { id: 'quirks.shaderMath', group: QUIRKS, title: 'Shader float precision' },
  { id: 'quirks.nanInf', group: QUIRKS, title: 'NaN, infinity, tiny floats' },
  { id: 'quirks.fragCoord', group: QUIRKS, title: 'gl_FragCoord precision' },
  { id: 'quirks.discard', group: QUIRKS, title: 'Derivatives after discard' },
  { id: 'quirks.unpack', group: QUIRKS, title: 'Odd-width row uploads' },
  {
    id: 'quirks.floatTextures',
    group: QUIRKS,
    title: 'Float range and linear filtering',
  },
  { id: 'webgpu', group: WEBGPU, title: 'WebGPU' },
  { id: 'cs.init', group: CORNERSTONE, title: 'Cornerstone init' },
  { id: 'cs.selfTest', group: CORNERSTONE, title: 'Draw self-test' },
  { id: 'cs.planar', group: CORNERSTONE, title: 'Planar viewport' },
  { id: 'cs.reformat', group: CORNERSTONE, title: 'Oblique reformat' },
  { id: 'cs.mip', group: CORNERSTONE, title: 'Slab and MIP' },
  { id: 'cs.labelmap', group: CORNERSTONE, title: 'Labelmap' },
  { id: 'cs.fusion', group: CORNERSTONE, title: 'Fusion' },
  { id: 'cs.volume3d', group: CORNERSTONE, title: '3D viewport' },
  { id: 'bench.draw', group: BENCHMARKS, title: 'Scroll and MIP speed' },
  { id: 'bench.reslice', group: BENCHMARKS, title: 'Volume reslicer speed' },
  { id: 'bench.upload', group: BENCHMARKS, title: 'Texture upload speed' },
  {
    id: 'decode.reference',
    group: DECODING,
    title: 'Uncompressed reference',
  },
  {
    id: 'decode.jpeg',
    group: DECODING,
    title: 'JPEG: baseline, extended, lossless',
  },
  { id: 'decode.jpegls', group: DECODING, title: 'JPEG-LS' },
  { id: 'decode.j2k', group: DECODING, title: 'JPEG 2000' },
  { id: 'decode.htj2k', group: DECODING, title: 'HTJ2K' },
  { id: 'decode.rle', group: DECODING, title: 'RLE' },
  { id: 'decode.deflate', group: DECODING, title: 'Deflate' },
  { id: 'decode.jpegxl', group: DECODING, title: 'JPEG XL' },
  { id: 'bench.decode', group: BENCHMARKS, title: 'Decode speed' },
  {
    id: 'decode.others',
    group: DECODING,
    title: 'Uncompressed variants and retired JPEG',
  },
  { id: 'textures.size3d', group: TEXTURES, title: '3D texture size limit' },
  { id: 'quirks.contextLoss', group: QUIRKS, title: 'WebGL context loss' },
  {
    id: 'cs.contextLoss',
    group: CORNERSTONE,
    title: 'Cornerstone context loss',
  },
  {
    id: 'cs.scenario.wholeBodyCtMpr',
    group: CORNERSTONE,
    title: 'Whole-body CT MPR (49 MB)',
  },
  {
    id: 'cs.scenario.wholeBodyPetMpr',
    group: CORNERSTONE,
    title: 'Whole-body PET MPR (3.6 MB)',
  },
  {
    id: 'cs.scenario.wholeBodyPetMip',
    group: CORNERSTONE,
    title: 'Whole-body PET MPR + MIP (3.6 MB)',
  },
  {
    id: 'cs.scenario.wholeBodyFusionMpr',
    group: CORNERSTONE,
    title: 'Whole-body PET/CT fusion (53 MB)',
  },
  {
    id: 'cs.scenario.tmtv',
    group: CORNERSTONE,
    title: 'Whole-body TMTV, 10 panes (53 MB)',
    notOnPhones: true,
    deviceLimitOnStop: true,
  },
  { id: 'cs.surface', group: CORNERSTONE, title: 'PolySeg 3D surface' },
  {
    id: 'cs.scenario.thinCtMpr',
    group: CORNERSTONE,
    title: 'Full-body CT MPR, 1,232 slices (~650 MB, heavy)',
    heavy: true,
    deviceLimitOnStop: true,
  },
  {
    id: 'memory',
    group: MEMORY,
    title: 'Memory and GPU ledger',
    always: true,
  },
];

const CATALOG_IDS = new Set(CATALOG.map((entry) => entry.id));
/** The prefix of the checks that run a scene of the rendering check. */
export const SCENE_PREFIX = 'cs.scenario.';

/** The checks of a run, in order: a phone leaves out those not for phones. */
export function catalogOf(options: { phone: boolean }): CatalogEntry[] {
  return CATALOG.filter((entry) => !(options.phone && entry.notOnPhones));
}

/** The title of a check, or of where an error was seen. */
export function titleOf(id: string): string {
  if (id === 'page') {
    return 'before the run';
  }

  return CATALOG.find((entry) => entry.id === id)?.title ?? id;
}

// ---------------------------------------------------------------------------
// The report

export type CheckStatus = 'passed' | 'warning' | 'failed' | 'skipped' | 'limit';

const STATUSES: CheckStatus[] = [
  'passed',
  'warning',
  'failed',
  'skipped',
  'limit',
];

/** A line of a table: a flag, whether it holds, and its value. */
export type ReportRow = {
  name: string;
  ok?: boolean;
  warn?: boolean;
  value?: string | number | boolean;
};

export type ReportTable = {
  title: string;
  header?: string[];
  rows: ReportRow[] | Array<Array<string | number>>;
  fold?: boolean;
};

/** A value the report keeps of a check for its summary at the top. */
export type FactValue = string | number | boolean;

export type ReportResult = {
  status: CheckStatus;
  /** The time of the check, in whole ms. */
  ms: number;
  summary: string;
  rows?: ReportRow[];
  tables?: ReportTable[];
  warnings?: string[];
  evidence?: string[];
  notes?: string[];
  /** The tab was hidden during the check: its times do not count. */
  wasHidden?: boolean;
  facts?: Record<string, FactValue>;
};

export const ERROR_KINDS = [
  'error',
  'warn',
  'uncaught',
  'rejection',
  'context',
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];

/**
 * The errors the page records, each a fixed code: the text of an error is
 * never kept, as it can name files, addresses or what another script did.
 */
export const ERROR_CODES = [
  'WebGL context lost',
  'context lost during context-loss test',
  'WebGL context refused',
  'out of memory',
  'shader did not compile or link',
  'framebuffer incomplete',
  'WebGL error',
  'texture error',
  'render path error',
  'image did not load or decode',
  'worker error',
  'WebAssembly error',
  'Cornerstone message',
  'vtk.js message',
] as const;

/** The names of errors of the page's own code, which the page may record. */
export const ERROR_NAMES = [
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'EvalError',
  'URIError',
  'AggregateError',
  'AbortError',
  'DataCloneError',
  'DataError',
  'EncodingError',
  'InvalidStateError',
  'NetworkError',
  'NotAllowedError',
  'NotFoundError',
  'NotReadableError',
  'NotSupportedError',
  'OperationError',
  'QuotaExceededError',
  'SecurityError',
  'TimeoutError',
  'UnknownError',
] as const;

export type ErrorCode =
  | (typeof ERROR_CODES)[number]
  | (typeof ERROR_NAMES)[number];

const ALL_ERROR_CODES: readonly string[] = [...ERROR_CODES, ...ERROR_NAMES];

/** An error the page saw during a check, counted. */
export type ReportError = {
  /** The check that ran, `page` before the run, or `between checks`. */
  check: string;
  kind: ErrorKind;
  code: ErrorCode;
  count: number;
};

/** Idle animation callbacks per second, as the report gives them. */
export const FRAME_BANDS = [
  'under 45',
  '45 to under 75',
  '75+',
  'unknown',
] as const;

export type FrameBand = (typeof FRAME_BANDS)[number];

export type ReportOptions = {
  heavy: boolean;
  phone: boolean;
  /** Cornerstone was asked to draw with the CPU (`?cpu=1`). */
  cpu: boolean;
  /** A run shortened with `?budget=<seconds>`. */
  budgetSeconds?: number;
};

export type DebugReport = {
  kind: typeof REPORT_KIND;
  version: typeof REPORT_VERSION;
  /** The version of Cornerstone3D that ran the checks. */
  cornerstone: string;
  options: ReportOptions;
  /** The time spent in checks, in whole ms. */
  durationMs: number;
  finished: boolean;
  /** Reloads of the page during the run. */
  reloads: number;
  /** The checks that stopped because the page reloaded. */
  interrupted: string[];
  /** The browser's answer to keeping the screen on, for each page load. */
  wakeLock: string[];
  /** The results could not be saved in this browser. */
  saveFailed?: boolean;
  /**
   * Idle animation callbacks per second before the checks and after them;
   * not for a run the page reloaded in.
   */
  frameRate?: { start: FrameBand; end: FrameBand };
  results: Record<string, ReportResult>;
  errors: ReportError[];
};

// ---------------------------------------------------------------------------
// Errors

/**
 * The words of an error's text that make it a recorded error, by code: each
 * names the operation that failed, so a message that only mentions a
 * worker, a texture or WebGL in passing is not one of them.
 */
const ERROR_PATTERNS: Array<[RegExp, ErrorCode]> = [
  [/context (?:was )?lost|lost context|contextlost/i, 'WebGL context lost'],
  [
    /out of memory|allocation failed|array buffer allocation|\boom\b/i,
    'out of memory',
  ],
  // Before the shader's: a WebAssembly module compiles and links too.
  [
    /(?:wasm|webassembly)\b.{0,40}\b(?:error|fail|abort|trap)|(?:error|fail|abort)\w*\b.{0,40}\b(?:wasm|webassembly)/i,
    'WebAssembly error',
  ],
  [
    /shader\b.{0,40}\b(?:error|fail|compil|link)|(?:compil|link)\w*\b.{0,40}\b(?:error|fail)|(?:error|fail)\w*\b.{0,40}\b(?:compil|link)/i,
    'shader did not compile or link',
  ],
  [
    /framebuffer\b.{0,40}\b(?:incomplete|unsupported|error|fail)/i,
    'framebuffer incomplete',
  ],
  [/render path\b.{0,40}\b(?:error|fail)/i, 'render path error'],
  [
    /gl_invalid|invalid_(?:enum|value|operation|framebuffer_operation)|webgl\b.{0,40}\b(?:error|fail)/i,
    'WebGL error',
  ],
  [
    /texture\b.{0,40}\b(?:error|fail|invalid|incomplete|too large|exceed)|(?:error|fail)\w*\b.{0,40}\btexture/i,
    'texture error',
  ],
  [
    // The image, its load or decode and the failure, in any order.
    new RegExp(
      [
        'IMAGE.{0,40}LOAD.{0,40}FAIL',
        'IMAGE.{0,40}FAIL.{0,40}LOAD',
        'FAIL.{0,40}LOAD.{0,40}IMAGE',
        'LOAD.{0,40}FAIL.{0,40}IMAGE',
      ]
        .join('|')
        .replace(/IMAGE/g, '(?:image|frame|pixel data)\\b')
        .replace(/LOAD/g, '\\b(?:load|decod)\\w*\\b')
        .replace(/FAIL/g, '\\b(?:fail|error)\\w*'),
      'i'
    ),
    'image did not load or decode',
  ],
  [
    /worker\b.{0,40}\b(?:error|fail|terminat|crash)|(?:error|fail)\w*\b.{0,40}\bworker/i,
    'worker error',
  ],
  // Messages of the libraries the page draws with.
  [/cornerstone/i, 'Cornerstone message'],
  [/\bvtk/i, 'vtk.js message'],
];

/** The checks that lose a context on purpose. */
const CONTEXT_LOSS_CHECKS = ['quirks.contextLoss', 'cs.contextLoss'];

/** The most of an error's text the page reads to find its code. */
export const ERROR_TEXT_MAX = 600;

/**
 * The code of an error the page saw, from its text and the name of its
 * error, or undefined for an error the page does not record. Only the code
 * is kept, and only the first `ERROR_TEXT_MAX` characters are read. The
 * caller records only errors of the page's own scripts (`errorSource`); a
 * console message that names no failure is dropped, and the name of an
 * error stands in for its code only for an uncaught error or a rejection.
 */
export function errorCode(
  kind: ErrorKind,
  text: string,
  check: string,
  name?: string
): ErrorCode | undefined {
  const lost: ErrorCode = CONTEXT_LOSS_CHECKS.includes(check)
    ? 'context lost during context-loss test'
    : 'WebGL context lost';
  const read = String(text).slice(0, ERROR_TEXT_MAX);

  if (kind === 'context') {
    return /refused/i.test(read) ? 'WebGL context refused' : lost;
  }

  const matched = ERROR_PATTERNS.find(([pattern]) => pattern.test(read))?.[1];

  if (matched) {
    return matched === 'WebGL context lost' ? lost : matched;
  }

  return (kind === 'uncaught' || kind === 'rejection') &&
    (ERROR_NAMES as readonly string[]).includes(name ?? '')
    ? (name as ErrorCode)
    : undefined;
}

/** An address in a stack or a file name. */
const ADDRESS = /\b[a-z][a-z\d+.-]{0,30}:\/\/[^\s)'"]{1,2000}/gi;
/** The most of a stack the page reads, and the most addresses it weighs. */
const STACK_MAX = 4000;
const ADDRESSES_MAX = 40;

/**
 * The frames of an error's stack, without its message: an address in the
 * message (a download that failed) says nothing of the script that threw.
 * Only a stack that is text counts, and only its start is read.
 */
export function stackFrames(error: unknown): string {
  const { stack, message } = (
    typeof error === 'object' && error !== null ? error : {}
  ) as { stack?: unknown; message?: unknown };

  if (typeof stack !== 'string') {
    return '';
  }

  const frames = stack.slice(0, STACK_MAX);

  return typeof message === 'string' && message
    ? frames.replace(message, '')
    : frames;
}

/** The addresses of scripts that texts name, in order, at most 40. */
function addressesIn(where: unknown[]): string[] {
  const addresses: string[] = [];

  for (const text of where) {
    if (typeof text !== 'string') {
      continue;
    }

    for (const [address] of text.slice(0, STACK_MAX).matchAll(ADDRESS)) {
      addresses.push(address);

      if (addresses.length >= ADDRESSES_MAX) {
        return addresses;
      }
    }
  }

  return addresses;
}

/**
 * The text of console arguments or of an error, read only to find its code:
 * strings, and the name and message of errors, each cut short. No other
 * value is turned into text, so no object's own `toString` runs.
 */
export function errorTextOf(values: unknown[]): string {
  const part = (text: unknown, max: number) =>
    typeof text === 'string' ? text.slice(0, max) : '';

  return values
    .slice(0, 8)
    .map((value) =>
      value instanceof Error
        ? `${part(value.name, 40)}: ${part(value.message, 300)}`
        : part(value, 300)
    )
    .filter(Boolean)
    .join(' ')
    .slice(0, ERROR_TEXT_MAX);
}

/** Whose script an address is: the page's own (`origin`), or another's. */
function ownAddress(origin: string, address: string): boolean {
  // The WebAssembly frames of the codecs are the page's own.
  if (address.startsWith('wasm://')) {
    return true;
  }

  try {
    return new URL(address).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Where an error comes from, by the addresses of the scripts in its stack or
 * file name: `page` when at least one is the page's own (`origin`) and none
 * is another's, `other` when one is a browser extension's or another site's,
 * and `unknown` when none is named. The page records an error only when it
 * comes from the page: an error that names no script is not read further.
 * `skip` leaves out the first addresses, those of the page's own hook that
 * made the stack, so a call is the page's only when a frame of the page's
 * own calls it.
 */
export function errorSource(
  origin: string,
  where: unknown[],
  skip = 0
): 'page' | 'other' | 'unknown' {
  const addresses = addressesIn(where).slice(skip);

  if (addresses.some((address) => !ownAddress(origin, address))) {
    return 'other';
  }

  return addresses.length ? 'page' : 'unknown';
}

/**
 * The words an error of the page's own checks (`CheckError`) may have: a
 * step that did not answer in time, a part of a probe that was refused or
 * read wrong, by GL status, error name and numbers. Nothing else of an
 * error is kept: a driver's log, an image's ID or another error's message
 * are replaced by the error's name.
 */
const CHECK_ERROR_WORDS: RegExp[] = (() => {
  const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const waits = [
    'the call',
    'the wake lock',
    'the download and decode',
    'the HEAD request',
    'the worker',
    'the channel',
    'IndexedDB',
    'requestAdapter',
    'requestDevice',
    'webglcontextlost',
    'webglcontextrestored',
    'CORNERSTONE_WEBGL_CONTEXT_LOST',
    'CORNERSTONE_WEBGL_CONTEXT_RESTORED',
    ...CATALOG.map((entry) => entry.title),
  ]
    .map(escape)
    .join('|');
  const status =
    'complete|INCOMPLETE_ATTACHMENT|INCOMPLETE_MISSING_ATTACHMENT|INCOMPLETE_DIMENSIONS|UNSUPPORTED|INCOMPLETE_MULTISAMPLE|0x[\\da-f]{1,8}';
  const glError =
    'none|INVALID_ENUM|INVALID_VALUE|INVALID_OPERATION|INVALID_FRAMEBUFFER_OPERATION|OUT_OF_MEMORY|CONTEXT_LOST|0x[\\da-f]{1,8}';

  return [
    `(?:${waits}) did not answer within \\d{1,7} ms`,
    'the worker did not start',
    'the worker answered wrong',
    'the worker wrote 7, the page read -?\\d{1,10}',
    'missing',
    'buffer did not transfer',
    'read rgba\\(\\d{1,3}, \\d{1,3}, \\d{1,3}, \\d{1,3}\\)',
    'round-trip mismatch',
    'readback mismatch',
    'the (?:vertex|fragment) shader did not compile',
    'the program did not link',
    'the RGBA32UI target is not complete',
    `the target is not complete: (?:${status})`,
    `GL error (?:${glError}) at the draw`,
    'the synthetic volumes did not finish loading',
    'not a synthetic image',
    'The SEG answer holds no multipart header\\.',
    'The SEG did not download \\(HTTP \\d{1,3}\\)\\.',
  ].map((source) => new RegExp(`^(?:${source})$`));
})();

/** True for the words of a `CheckError` that a report may keep. */
export function isCheckErrorWords(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    text.length <= 120 &&
    CHECK_ERROR_WORDS.some((pattern) => pattern.test(text))
  );
}

/** The name of an error, where it is one the report may name; else `Error`. */
export function errorNameOf(name: unknown): string {
  return (ERROR_NAMES as readonly unknown[]).includes(name)
    ? (name as string)
    : 'Error';
}

/**
 * An error a check of the page throws with words of its own, such as
 * "readback mismatch": the report keeps them when they are words a check may
 * have (`isCheckErrorWords`). It is told by its class, not by its name,
 * which any error can set.
 */
export class CheckError extends Error {
  constructor(words: string) {
    super(words);
    this.name = 'CheckError';
  }
}

/**
 * What a check says of an error it caught: the words of its own
 * `CheckError`, else only the name of the error (`TypeError`, `Error`). The
 * message of any other error is never read: it can hold addresses, file
 * names, a driver's log or what another script did.
 */
export function errorWords(error: unknown): string {
  if (error instanceof CheckError && isCheckErrorWords(error.message)) {
    return error.message;
  }

  return errorNameOf(
    typeof error === 'object' && error !== null
      ? (error as { name?: unknown }).name
      : undefined
  );
}

// ---------------------------------------------------------------------------
// Values a report may hold

/** A control or format character, or a line break. */
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const CONTROLS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/**
 * Text a report never holds: addresses and links, e-mail addresses, tokens of
 * a user agent, UUIDs and paths of files. Each pattern starts at a fixed
 * character or word and reads a bounded stretch from there, so a check takes
 * one pass over the text: none restarts a long search at every position.
 */
const UNSAFE: RegExp[] = [
  // `://` alone: the scheme before it need not be read.
  /:\/\//,
  /\b(?:blob|javascript|file):\S/i,
  /\bdata:[a-z]{1,40}\//i,
  /\bwww\./i,
  // A character before `@` and a dotted name after it.
  /[\w.+-]@[\w-]{1,63}\.[\w-]/,
  /\b(?:mozilla|applewebkit|gecko|khtml|chrome|chromium|crios|fxios|edgios|edga?|opr|safari|version|mobile|samsungbrowser|firefox|fban|fbav|fbdv|fbsv|instagram|line|micromessenger|gsa|region|build|webview)\/\S/i,
  /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/i,
  // The last label of a domain name, with the character before its dot.
  /[a-z\d-]\.(?:com|org|net|io|app|dev|ai|co|edu|gov|info|cloud|page|site|xyz|me|us|uk|de)\b/i,
  /(?:^|[\s("'])(?:\/(?:users|home|private|var|tmp|library)\/|[a-z]:\\)/i,
];

/** True for text that a report must not hold. */
export function unsafeText(text: string): boolean {
  return UNSAFE.some((pattern) => pattern.test(text));
}

/** Row names of what the page no longer records: a report never has them. */
const REMOVED_ROWS =
  /^(?:user agent|language|locale|time ?zone|ip address|location|battery|storage quota|storage used|persistent storage|connection type|effective type|downlink|round trip|save-data|online|network information|screen|available screen|window|physical pixels|orientation|touch points|primary pointer|any pointer|hover|reduced motion|more contrast|forced colors|automated browser|cpu cores|brands|full version list|architecture|bitness|wow64|form factors|legacy platform string|vendor|unmasked vendor|unmasked renderer|context attributes|high-performance context|adapter device|description|subgroup sizes|wgsl features)$/i;

/** A browser family and its major version, as the page names it. */
const BROWSER =
  /^(?:(?:Chrome|Chromium|Edge|Opera|Firefox|Safari|Samsung Internet|Chrome on iOS|Firefox on iOS|Edge on iOS) \d{1,4}|an unknown browser)$/;
/** A system family and the version the browser gives reliably, if any. */
const SYSTEM =
  /^(?:Android|iOS|macOS|Windows|Linux|ChromeOS)(?: \d{1,2}(?:\.\d{1,2})?)?$/;
/** The model codes a browser reports that the page keeps; others it omits. */
const MODEL_CODES: RegExp[] = [
  /^CPH\d{4}$/,
  /^RMX\d{4}$/,
  /^SM-[A-Z]\d{3,4}[A-Z\d]{0,3}$/,
  /^XQ-[A-Z]{2}\d{2}$/,
  /^Pixel (?:\d{1,2}a?(?: Pro)?(?: XL| Fold)?|Fold|Tablet)$/,
  /^(?:iPhone|iPad)\d{1,2},\d{1,2}$/,
];

/** True for a model code of a known format, such as `CPH2747`. */
export function isModelCode(value: string): boolean {
  return MODEL_CODES.some((pattern) => pattern.test(value));
}

/** True for a browser family and major, as the page words it. */
export const isBrowserWords = (value: string) => BROWSER.test(value);
/** True for a system family and reliable version, as the page words it. */
export const isSystemWords = (value: string) => SYSTEM.test(value);

/** The buckets of logical processors the report gives. */
const PROCESSOR_WORDS = [
  '1–2',
  '3–4',
  '5–7',
  '8 or more',
  '4 (browser bucket)',
  '8 or more (browser bucket)',
  'unknown',
];

/**
 * The logical processors a browser reports, as a bucket: the value says
 * nothing sure of the physical CPU, and browsers may cap it. Safari reports
 * only 4 or 8 (`browserBucket`), which the words say.
 */
export function logicalProcessorWords(
  count: number | undefined,
  browserBucket = false
): string {
  if (!count || !Number.isFinite(count) || count < 1) {
    return 'unknown';
  }

  if (browserBucket && (count === 4 || count === 8)) {
    return count === 4 ? '4 (browser bucket)' : '8 or more (browser bucket)';
  }

  return count <= 2
    ? '1–2'
    : count <= 4
      ? '3–4'
      : count <= 7
        ? '5–7'
        : '8 or more';
}

/** A numeric device ID in a renderer's name, as `(0x00002206)`. */
const DEVICE_ID = /\s*\(0x[\da-f]+\)/i;
const DEVICE_IDS = new RegExp(DEVICE_ID.source, 'gi');

/** A renderer's name without the numeric device IDs some browsers add. */
export const withoutDeviceIds = (renderer: string) =>
  renderer.replace(DEVICE_IDS, '');

/** The graphics APIs ANGLE draws with, as its renderer string names them. */
const ANGLE_BACKENDS: Array<[RegExp, string]> = [
  [/vulkan/i, 'Vulkan'],
  [/metal/i, 'Metal'],
  [/direct3d ?11|d3d11/i, 'Direct3D 11'],
  [/direct3d ?9|d3d9/i, 'Direct3D 9'],
  [/opengl es/i, 'OpenGL ES'],
  [/opengl/i, 'OpenGL'],
];

/** The parts of `ANGLE (vendor, device, backend)`: commas in brackets stay. */
function angleParts(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = '';

  for (const char of inner) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;

    if (char === ',' && depth === 0) {
      parts.push(part.trim());
      part = '';
    } else {
      part += char;
    }
  }

  parts.push(part.trim());

  return parts;
}

/** The device of an ANGLE renderer, without the words around its name. */
const deviceName = (device: string) =>
  device
    .replace(/^ANGLE \w+ Renderer: /, '')
    .replace(/^Vulkan [\d.]+ \((.*)\)$/, '$1')
    .replace(/\s+Direct3D ?\d+.*$/i, '')
    .replace(/\((?:TM|R)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The GPU that draws, in one line, from the renderer the browser names: the
 * device and the graphics API it draws with, as `Apple M4 Max · Metal
 * (ANGLE)` or `Adreno 840 · OpenGL ES (ANGLE)`. A generic name stays as the
 * browser gives it; "or similar" and the software flag stay; nothing is
 * guessed. Without a device, the vendor and the API, or "unknown".
 */
export function gpuLine(
  renderer: string | undefined,
  software = false
): string {
  const text = withoutDeviceIds(renderer ?? '').trim();
  const similar = /,? or similar\.?$/i.test(text);
  const bare = text.replace(/,? or similar\.?$/i, '').trim();
  const angle = /^ANGLE \((.*)\)$/.exec(bare);
  let line = bare || 'unknown';

  if (angle) {
    const parts = angleParts(angle[1] ?? '');
    const backend = ANGLE_BACKENDS.find(([pattern]) => pattern.test(bare))?.[1];
    const device = deviceName(parts[1] ?? '') || parts[0] || 'unknown';

    line = `${device}${backend ? ` · ${backend}` : ''} (ANGLE)`;
  }

  return `${line}${similar ? ', or similar' : ''}${software ? ' · software' : ''}`;
}

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/;
/** The browser's answer to keeping the screen on, as the page words it. */
const WAKE_LOCK =
  /^(?:yes|not asked|no \(not supported\)|no \(refused(?:: [A-Za-z]{1,40})?\))(?: \((?:from tap|no tap)\))?$/;

type FactRule =
  | 'boolean'
  | 'integer'
  | 'number'
  /** A number rounded to the nearest 0.25, as a pixel ratio. */
  | { quarter: true }
  | { text: number; test?: (value: string) => boolean };

/** The values of each check the report keeps for its summary at the top. */
const FACTS: Record<string, Record<string, FactRule>> = {
  'device.browser': {
    browser: { text: 40, test: isBrowserWords },
    system: { text: 40, test: isSystemWords },
    model: { text: 40, test: isModelCode },
    logicalProcessors: {
      text: 30,
      test: (value) => PROCESSOR_WORDS.includes(value),
    },
    deviceMemoryGB: 'number',
    heapLimitBytes: 'integer',
    embedded: 'boolean',
  },
  'device.screen': {
    pixelRatio: { quarter: true },
    gamut: { text: 10, test: (value) => /^(?:srgb|p3|rec2020)$/.test(value) },
    hdr: { text: 10, test: (value) => /^(?:yes|no|unknown)$/.test(value) },
    hdrVideo: { text: 10, test: (value) => /^(?:yes|no|unknown)$/.test(value) },
    colorDepth: 'integer',
  },
  'webgl.contexts': {
    webgl2: 'boolean',
    renderer: { text: 200, test: (value) => !DEVICE_ID.test(value) },
    software: 'boolean',
    version: { text: 80 },
    glsl: { text: 80 },
  },
  'webgl.limits': { maxTextureSize: 'integer', max3DTextureSize: 'integer' },
  'webgl.precision': { fragmentHighPrecision: 'integer' },
  'quirks.shaderMath': { highBits: 'integer' },
  'textures.2d': { integerOutputWithoutHighp: { text: 80 } },
  webgpu: {
    available: 'boolean',
    device: { text: 60, test: (value) => !unsafeText(value) },
  },
};

/** The facts a check keeps in a report, for the page that builds one. */
export function reportFacts(id: string): string[] {
  return Object.hasOwn(FACTS, id) ? Object.keys(FACTS[id]) : [];
}

/** The bounds of a report, so a stored one stays small. */
const LIMITS = {
  summary: 300,
  rowName: 120,
  rowValue: 400,
  rows: 160,
  tables: 8,
  tableTitle: 160,
  tableColumns: 8,
  tableRows: 240,
  cell: 240,
  messages: 60,
  message: 600,
  notes: 12,
  note: 300,
  errors: 240,
  wakeLock: 40,
  wakeLockAnswer: 80,
};

/** Why a report was refused; the words are fixed, so they can be logged. */
export class ReportRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ReportRefused';
  }
}

export type CleanMode = 'strict' | 'repair';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * In `strict` mode, refuses the report: the function stores nothing. In
 * `repair` mode, the page's own report loses the value instead.
 */
function refuse(mode: CleanMode, reason: string): undefined {
  if (mode === 'strict') {
    throw new ReportRefused(reason);
  }

  return undefined;
}

/**
 * A text of at most `max` characters that a report may hold. Its type and
 * length are checked first, so no pattern ever reads a text longer than its
 * field allows: `strict` refuses a longer one and `repair` leaves it out
 * whole, keeping no part of it.
 */
function cleanText(
  value: unknown,
  max: number,
  mode: CleanMode,
  what: string
): string | undefined {
  if (typeof value !== 'string') {
    return refuse(mode, `${what} is not text`);
  }

  if (value.length > max) {
    return mode === 'strict' ? refuse(mode, `${what} is too long`) : LEFT_OUT;
  }

  let text = value;

  if (CONTROL.test(text)) {
    if (mode === 'strict') {
      return refuse(mode, `${what} holds a control character`);
    }

    text = text.replace(/\s+/g, ' ').replace(CONTROLS, '').trim();
  }

  if (unsafeText(text)) {
    return mode === 'strict'
      ? refuse(mode, `${what} holds text a report does not take`)
      : LEFT_OUT;
  }

  return text;
}

function cleanNumber(
  value: unknown,
  mode: CleanMode,
  what: string,
  { integer = false, min = -Infinity, max = Infinity } = {}
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return refuse(mode, `${what} is not a number`);
  }

  const number = integer && mode === 'repair' ? Math.round(value) : value;

  if ((integer && !Number.isInteger(number)) || number < min || number > max) {
    return refuse(mode, `${what} is out of range`);
  }

  return number;
}

function cleanBoolean(
  value: unknown,
  mode: CleanMode,
  what: string
): boolean | undefined {
  return typeof value === 'boolean'
    ? value
    : refuse(mode, `${what} is not true or false`);
}

/** Only these keys; another key is refused, or dropped in repair mode. */
function onlyKeys(
  value: Record<string, unknown>,
  keys: string[],
  mode: CleanMode,
  what: string
): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      refuse(mode, `${what} has a field it may not have`);
    }
  }
}

function cleanList<T>(
  value: unknown,
  max: number,
  mode: CleanMode,
  what: string,
  item: (entry: unknown) => T | undefined
): T[] | undefined {
  if (!Array.isArray(value)) {
    return refuse(mode, `${what} is not a list`);
  }

  if (value.length > max) {
    refuse(mode, `${what} is too long`);
  }

  return value
    .slice(0, max)
    .map(item)
    .filter((entry): entry is T => entry !== undefined);
}

function cleanRow(value: unknown, mode: CleanMode): ReportRow | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'a row is not an object');
  }

  onlyKeys(value, ['name', 'ok', 'warn', 'value'], mode, 'a row');

  const name = cleanText(value.name, LIMITS.rowName, mode, 'a row name');

  if (name === undefined || REMOVED_ROWS.test(name)) {
    return refuse(mode, 'a row of what the page does not record');
  }

  const row: ReportRow = { name };

  for (const flag of ['ok', 'warn'] as const) {
    if (value[flag] !== undefined) {
      const kept = cleanBoolean(value[flag], mode, 'a row flag');

      if (kept !== undefined) {
        row[flag] = kept;
      }
    }
  }

  if (value.value !== undefined) {
    const kept =
      typeof value.value === 'string'
        ? cleanText(value.value, LIMITS.rowValue, mode, 'a row value')
        : typeof value.value === 'number'
          ? cleanNumber(value.value, mode, 'a row value')
          : cleanBoolean(value.value, mode, 'a row value');

    if (kept !== undefined) {
      row.value = kept;
    }
  }

  return row;
}

function cleanCell(value: unknown, mode: CleanMode): string | number {
  return typeof value === 'number'
    ? (cleanNumber(value, mode, 'a cell') ?? '')
    : (cleanText(value, LIMITS.cell, mode, 'a cell') ?? '');
}

function cleanTable(value: unknown, mode: CleanMode): ReportTable | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'a table is not an object');
  }

  onlyKeys(value, ['title', 'header', 'rows', 'fold'], mode, 'a table');

  const title = cleanText(value.title, LIMITS.tableTitle, mode, 'a title');

  if (title === undefined) {
    return undefined;
  }

  const table: ReportTable = { title, rows: [] };

  if (value.header !== undefined) {
    table.header = cleanList(
      value.header,
      LIMITS.tableColumns,
      mode,
      'a header',
      (entry) => cleanText(entry, LIMITS.cell, mode, 'a header')
    );
  }

  const rows = Array.isArray(value.rows) ? value.rows : [];

  table.rows = (
    rows.length && Array.isArray(rows[0])
      ? cleanList(value.rows, LIMITS.tableRows, mode, 'a table', (entry) =>
          Array.isArray(entry) && entry.length <= LIMITS.tableColumns
            ? entry.map((item) => cleanCell(item, mode))
            : refuse(mode, 'a table row is not a short list')
        )
      : cleanList(value.rows, LIMITS.tableRows, mode, 'a table', (entry) =>
          cleanRow(entry, mode)
        )
  ) as ReportTable['rows'];

  if (value.fold !== undefined) {
    const fold = cleanBoolean(value.fold, mode, 'a fold');

    if (fold !== undefined) {
      table.fold = fold;
    }
  }

  return table;
}

function cleanFacts(
  value: unknown,
  id: string,
  mode: CleanMode
): Record<string, FactValue> | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'facts are not an object');
  }

  // Own keys only: a key such as `constructor` names no rule.
  const rules = Object.hasOwn(FACTS, id) ? FACTS[id] : {};
  const facts: Record<string, FactValue> = {};

  for (const [key, fact] of Object.entries(value)) {
    const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;

    if (!rule) {
      refuse(mode, 'a check has a fact the report does not take');
      continue;
    }

    const kept =
      rule === 'boolean'
        ? cleanBoolean(fact, mode, 'a fact')
        : rule === 'integer' || rule === 'number'
          ? cleanNumber(fact, mode, 'a fact', {
              integer: rule === 'integer',
              min: 0,
            })
          : 'quarter' in rule
            ? cleanNumber(fact, mode, 'a fact', { min: 0, max: 16 })
            : cleanText(fact, rule.text, mode, 'a fact');

    if (
      typeof kept === 'number' &&
      typeof rule === 'object' &&
      'quarter' in rule &&
      kept * 4 !== Math.round(kept * 4)
    ) {
      refuse(mode, 'a fact is finer than the report takes');
      continue;
    }

    if (
      typeof kept === 'string' &&
      typeof rule === 'object' &&
      'test' in rule &&
      rule.test &&
      !rule.test(kept)
    ) {
      refuse(mode, 'a fact is not in the form the report takes');
      continue;
    }

    if (kept !== undefined) {
      facts[key] = kept;
    }
  }

  return facts;
}

const RESULT_KEYS = [
  'status',
  'ms',
  'summary',
  'rows',
  'tables',
  'warnings',
  'evidence',
  'notes',
  'wasHidden',
  'facts',
];

function cleanResult(
  value: unknown,
  id: string,
  mode: CleanMode
): ReportResult | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'a result is not an object');
  }

  onlyKeys(value, RESULT_KEYS, mode, 'a result');

  if (!STATUSES.includes(value.status as CheckStatus)) {
    return refuse(mode, 'a result has no known status');
  }

  const result: ReportResult = {
    status: value.status as CheckStatus,
    ms:
      cleanNumber(value.ms, mode, 'a time', {
        integer: true,
        min: 0,
        max: 3_600_000,
      }) ?? 0,
    summary: cleanText(value.summary, LIMITS.summary, mode, 'a summary') ?? '',
  };

  if (value.rows !== undefined) {
    result.rows = cleanList(value.rows, LIMITS.rows, mode, 'rows', (entry) =>
      cleanRow(entry, mode)
    );
  }

  if (value.tables !== undefined) {
    result.tables = cleanList(
      value.tables,
      LIMITS.tables,
      mode,
      'tables',
      (entry) => cleanTable(entry, mode)
    );
  }

  for (const [key, max, length] of [
    ['warnings', LIMITS.messages, LIMITS.message],
    ['evidence', LIMITS.messages, LIMITS.message],
    ['notes', LIMITS.notes, LIMITS.note],
  ] as const) {
    if (value[key] !== undefined) {
      result[key] = cleanList(value[key], max, mode, key, (entry) =>
        cleanText(entry, length, mode, key)
      );
    }
  }

  if (value.wasHidden !== undefined) {
    if (cleanBoolean(value.wasHidden, mode, 'wasHidden')) {
      result.wasHidden = true;
    }
  }

  if (value.facts !== undefined) {
    const facts = cleanFacts(value.facts, id, mode);

    if (facts && Object.keys(facts).length) {
      result.facts = facts;
    }
  }

  return result;
}

function cleanError(value: unknown, mode: CleanMode): ReportError | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'an error is not an object');
  }

  onlyKeys(value, ['check', 'kind', 'code', 'count'], mode, 'an error');

  const { check } = value;
  const known =
    check === 'page' ||
    check === 'between checks' ||
    (typeof check === 'string' && CATALOG_IDS.has(check));

  if (
    !known ||
    !ERROR_KINDS.includes(value.kind as ErrorKind) ||
    !ALL_ERROR_CODES.includes(value.code as string)
  ) {
    return refuse(mode, 'an error is not one the page records');
  }

  const count = cleanNumber(value.count, mode, 'a count', {
    integer: true,
    min: 1,
    max: 1_000_000,
  });

  return count === undefined
    ? undefined
    : {
        check: check as string,
        kind: value.kind as ErrorKind,
        code: value.code as ErrorCode,
        count,
      };
}

const REPORT_KEYS = [
  'kind',
  'version',
  'cornerstone',
  'options',
  'durationMs',
  'finished',
  'reloads',
  'interrupted',
  'wakeLock',
  'saveFailed',
  'frameRate',
  'results',
  'errors',
];

/**
 * A report with only the fields and values it may hold. `strict` throws
 * `ReportRefused` at the first value it would not keep; `repair` keeps the
 * rest, so the page's own report always passes `strict` afterwards. A report
 * of another kind or version is refused in both.
 */
export function cleanReport(value: unknown, mode: CleanMode): DebugReport {
  if (
    !isObject(value) ||
    value.kind !== REPORT_KIND ||
    value.version !== REPORT_VERSION
  ) {
    throw new ReportRefused(REFRESH_MESSAGE);
  }

  onlyKeys(value, REPORT_KEYS, mode, 'the report');

  const cornerstone = cleanText(value.cornerstone, 60, mode, 'the version');
  const options = isObject(value.options) ? value.options : {};

  if (cornerstone === undefined || !VERSION.test(cornerstone)) {
    refuse(mode, 'the version is not a version');
  }

  onlyKeys(
    options,
    ['heavy', 'phone', 'cpu', 'budgetSeconds'],
    mode,
    'the options'
  );

  const report: DebugReport = {
    kind: REPORT_KIND,
    version: REPORT_VERSION,
    cornerstone: cornerstone && VERSION.test(cornerstone) ? cornerstone : '',
    options: {
      heavy: cleanBoolean(options.heavy, mode, 'an option') ?? false,
      phone: cleanBoolean(options.phone, mode, 'an option') ?? false,
      cpu: cleanBoolean(options.cpu, mode, 'an option') ?? false,
    },
    durationMs:
      cleanNumber(value.durationMs, mode, 'the duration', {
        integer: true,
        min: 0,
        max: 86_400_000,
      }) ?? 0,
    finished: cleanBoolean(value.finished, mode, 'finished') ?? false,
    reloads:
      cleanNumber(value.reloads, mode, 'the reloads', {
        integer: true,
        min: 0,
        max: 1000,
      }) ?? 0,
    interrupted:
      cleanList(value.interrupted, CATALOG.length, mode, 'interrupted', (id) =>
        typeof id === 'string' && CATALOG_IDS.has(id)
          ? id
          : refuse(mode, 'an interrupted check is not a check')
      ) ?? [],
    wakeLock:
      cleanList(
        value.wakeLock,
        LIMITS.wakeLock,
        mode,
        'the wake lock',
        (entry) =>
          typeof entry === 'string' &&
          entry.length <= LIMITS.wakeLockAnswer &&
          WAKE_LOCK.test(entry)
            ? entry
            : refuse(mode, 'a wake lock answer is not one the page gives')
      ) ?? [],
    results: {},
    errors:
      cleanList(value.errors, LIMITS.errors, mode, 'errors', (entry) =>
        cleanError(entry, mode)
      ) ?? [],
  };

  if (options.budgetSeconds !== undefined) {
    const budget = cleanNumber(options.budgetSeconds, mode, 'the budget', {
      integer: true,
      min: 1,
      max: 3600,
    });

    if (budget !== undefined) {
      report.options.budgetSeconds = budget;
    }
  }

  if (
    value.saveFailed !== undefined &&
    cleanBoolean(value.saveFailed, mode, 'saveFailed')
  ) {
    report.saveFailed = true;
  }

  if (value.frameRate !== undefined) {
    const rate = isObject(value.frameRate) ? value.frameRate : {};
    const band = (entry: unknown) =>
      FRAME_BANDS.includes(entry as FrameBand)
        ? (entry as FrameBand)
        : refuse(mode, 'a frame rate is not a band the page gives');

    onlyKeys(rate, ['start', 'end'], mode, 'the frame rate');

    const start = band(rate.start);
    const end = band(rate.end);

    if (start && end) {
      report.frameRate = { start, end };
    }
  }

  if (!isObject(value.results)) {
    refuse(mode, 'the results are not an object');
  } else {
    for (const [id, result] of Object.entries(value.results)) {
      if (!CATALOG_IDS.has(id)) {
        refuse(mode, 'a result is not of a check');
        continue;
      }

      const kept = cleanResult(result, id, mode);

      if (kept) {
        report.results[id] = kept;
      }
    }
  }

  return report;
}

/** The counts of results by status. */
export function counts(results: Array<{ status: CheckStatus }>) {
  const of = (status: CheckStatus) =>
    results.filter((result) => result.status === status).length;

  return {
    passed: of('passed'),
    warning: of('warning'),
    failed: of('failed'),
    skipped: of('skipped'),
    limit: of('limit'),
  };
}

// ---------------------------------------------------------------------------
// The pictures of a submission

/** The most pictures a submission holds: 64 in a full run on a computer. */
export const MAX_PICTURES = 160;
/** The largest picture a submission holds; a pane's PNG is about 20 KB. */
export const MAX_PICTURE_BYTES = 1_500_000;
/** The first bytes of a PNG file. */
export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** `pictures/7-wholeBodyCtMpr/wb_ct_axial-oblique-drawn.png` */
const PICTURE_PATH =
  /^pictures\/\d{1,2}-([A-Za-z\d]{1,40})\/[a-z\d_]{1,40}(?:-oblique)?-(?:drawn|expected)\.png$/;

/**
 * True for the path of a picture of one of these scenes in the zip of a
 * submission: the only entries the stored zip keeps.
 */
export function isPicturePath(name: string, scenes: string[]): boolean {
  const match = PICTURE_PATH.exec(name);

  return !!match && scenes.includes(match[1] ?? '');
}

/** The scenes of a report that ran, whose pictures a submission may hold. */
export function scenesThatRan(report: DebugReport): string[] {
  return Object.entries(report.results)
    .filter(
      ([id, result]) =>
        id.startsWith(SCENE_PREFIX) && result.status !== 'skipped'
    )
    .map(([id]) => id.slice(SCENE_PREFIX.length));
}

/**
 * Which pictures a submission holds, in the words of its record: every scene
 * that ran, only those that did not pass (all of them were too large to
 * send), or none.
 */
export const PICTURE_SETS = {
  all: 'all scenes',
  'not-passed': 'only the scenes that did not pass: all of them were too large',
  'none:too-large': 'left out: too large',
  'none:no-scenes': 'none: no scene ran',
  'none:zip-failed': 'left out: the page could not build them',
} as const;

export type PictureSet = keyof typeof PICTURE_SETS;

// ---------------------------------------------------------------------------
// The Markdown of a report

/** The top of a report fits in this many characters, for a paste cut at 8,000. */
export const TOP_BUDGET = 7600;

const MARK = { true: '✓', false: '✗' } as const;

/**
 * What GitHub or a chat app may turn into a link or a mention: dotted
 * versions, `@name`, `#123`, hashes; and lists of numbers in brackets.
 */
const RISKY = new RegExp(
  [
    String.raw`@[\w.-]+`,
    String.raw`#\d+`,
    String.raw`\b\d+(?:\.\d+){2,}[\w.+-]*`,
    String.raw`\[[^\]\n]*\]`,
    // A hash GitHub could take for a commit and link.
    String.raw`(?<![.\w])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}(?![\w.+-])`,
  ].join('|'),
  'gi'
);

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

/** Plain text of a report line: backslashes and tags escaped. */
const escapePlain = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/</g, '&lt;');

/** Plain text of a table cell: backslashes, tags and pipes escaped. */
const escapeCell = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/</g, '&lt;').replace(/\|/g, '\\|');

/**
 * Text with every value that could turn into a link put in a code span. In a
 * table cell, pipes are escaped; a value with a pipe stays plain text there,
 * since a code span keeps its backslashes as written.
 */
export function safe(value: unknown, inTable = false): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const plain = inTable ? escapeCell : escapePlain;
  const span = (inner: string, asCode: string) =>
    inTable && inner.includes('|') ? plain(inner) : asCode;

  // Code spans already in the text stay as they are.
  return text
    .split(/(`+[^`]*`+)/)
    .map((part, index) => {
      if (index % 2) {
        return span(part.replace(/^`+ ?| ?`+$/g, ''), part);
      }

      let out = '';
      let last = 0;

      for (const match of part.matchAll(RISKY)) {
        out +=
          plain(part.slice(last, match.index)) + span(match[0], code(match[0]));
        last = (match.index ?? 0) + match[0].length;
      }

      return out + plain(part.slice(last));
    })
    .join('');
}

/** A cell of a table: one line, safe, pipes escaped. */
const cell = (value: unknown) => safe(value, true);

/** Text cut to a length, before it is made safe, so no code span is cut. */
function clip(text: string, length: number): string {
  return text.length <= length
    ? text
    : `${text.slice(0, length - 1).trimEnd()}…`;
}

function mark(row: ReportRow): string {
  if (row.warn) {
    return '⚠';
  }

  return row.ok === undefined ? '' : MARK[String(row.ok) as 'true' | 'false'];
}

export function duration(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }

  const seconds = Math.round(ms / 1000);

  return seconds < 60
    ? `${(ms / 1000).toFixed(1)} s`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export const megabytes = (bytes?: number) =>
  bytes === undefined || Number.isNaN(bytes)
    ? 'unknown'
    : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

function rowsTable(rows: ReportRow[]): string[] {
  return [
    '| Flag | | Value |',
    '|---|:-:|---|',
    ...rows.map(
      (row) => `| ${cell(row.name)} | ${mark(row)} | ${cell(row.value)} |`
    ),
  ];
}

function table(entry: ReportTable): string[] {
  const rows = entry.rows as Array<ReportRow | Array<string | number>>;
  const header = entry.header ?? ['Name', 'Value'];
  const lines =
    rows.length && !Array.isArray(rows[0])
      ? rowsTable(rows as ReportRow[])
      : [
          `| ${header.map(cell).join(' | ')} |`,
          `|${header.map(() => '---').join('|')}|`,
          ...(rows as Array<Array<string | number>>).map(
            (values) => `| ${values.map(cell).join(' | ')} |`
          ),
        ];

  if (!rows.length) {
    lines.splice(0, lines.length, '_None._');
  }

  return entry.fold
    ? [
        '<details>',
        `<summary>${cell(entry.title)}</summary>`,
        '',
        ...lines,
        '',
        '</details>',
      ]
    : [`**${cell(entry.title)}**`, '', ...lines];
}

const STATUS_MARK: Record<CheckStatus, string> = {
  passed: '✓ ',
  warning: '⚠ ',
  failed: '✗ ',
  skipped: '',
  limit: '⚠ ',
};

const STATUS_WORD: Record<CheckStatus, string> = {
  passed: 'passed',
  warning: 'warning',
  failed: 'failed',
  skipped: 'skipped',
  limit: 'device limit',
};

/** Results by check, as the page's record or a report holds them. */
type FactsByCheck = Record<
  string,
  { facts?: Record<string, unknown>; summary?: string } | undefined
>;

const factsOf = (results: FactsByCheck, id: string) =>
  (results[id]?.facts ?? {}) as Record<string, unknown>;

/** Parts that are known, joined; the unknown ones are left out. */
const known = (...parts: unknown[]) =>
  parts
    .filter((part) => part !== undefined && part !== null && part !== '')
    .join('; ');

/** The device in one line, from the facts the checks kept. */
export function deviceLine(results: FactsByCheck): string {
  const browser = factsOf(results, 'device.browser');
  const screen = factsOf(results, 'device.screen');
  const webgl = factsOf(results, 'webgl.contexts');

  return [
    browser.model,
    browser.system,
    browser.browser,
    webgl.webgl2 === false
      ? 'no WebGL2'
      : gpuLine(webgl.renderer as string | undefined, !!webgl.software),
    screen.pixelRatio && `pixel ratio ${screen.pixelRatio}`,
  ]
    .filter(Boolean)
    .join('; ');
}

/**
 * The host in a few rows, from the facts the checks kept: what a reader needs
 * to know which device, browser and GPU the report is about. Every fact is
 * in full in its check's section further down.
 */
function hostRows(report: DebugReport): Array<[string, string]> {
  const { results } = report;
  const browser = factsOf(results, 'device.browser');
  const screen = factsOf(results, 'device.screen');
  const webgl = factsOf(results, 'webgl.contexts');
  const limits = factsOf(results, 'webgl.limits');
  const precision = factsOf(results, 'webgl.precision');
  const math = factsOf(results, 'quirks.shaderMath');
  const formats = factsOf(results, 'textures.2d');
  const gpu = factsOf(results, 'webgpu');
  const rows: Array<[string, string]> = [
    [
      'Device',
      known(
        browser.model ? `model reported by browser ${code(browser.model)}` : '',
        browser.logicalProcessors
          ? `logical processors reported ${browser.logicalProcessors}`
          : '',
        browser.deviceMemoryGB ? `${browser.deviceMemoryGB} GB memory` : '',
        browser.heapLimitBytes
          ? `JS heap limit ${megabytes(browser.heapLimitBytes as number)}`
          : ''
      ),
    ],
    ['System', String(browser.system ?? '')],
    [
      'Browser',
      known(browser.browser, browser.embedded ? 'Embedded browser' : ''),
    ],
    [
      'GPU',
      webgl.webgl2 === false
        ? 'no WebGL2'
        : webgl.webgl2
          ? gpuLine(webgl.renderer as string | undefined, !!webgl.software)
          : '',
    ],
    [
      'WebGL',
      known(
        webgl.version ? code(webgl.version) : '',
        webgl.glsl ? code(webgl.glsl) : '',
        limits.maxTextureSize
          ? `texture ${limits.maxTextureSize}, 3D ${limits.max3DTextureSize}`
          : '',
        precision.fragmentHighPrecision !== undefined
          ? `fragment highp ${precision.fragmentHighPrecision} bits reported${math.highBits ? `, ${math.highBits} measured` : ''}`
          : '',
        formats.integerOutputWithoutHighp
          ? `an integer output without highp ${formats.integerOutputWithoutHighp}`
          : ''
      ),
    ],
    [
      'WebGPU',
      gpu.available === undefined
        ? ''
        : gpu.available
          ? `available; device ${gpu.device ?? 'not tried'}`
          : 'not supported',
    ],
    [
      'Screen',
      known(
        screen.pixelRatio !== undefined
          ? `pixel ratio ${screen.pixelRatio}`
          : '',
        screen.gamut,
        screen.colorDepth ? `${screen.colorDepth}-bit colour` : '',
        screen.hdr ? `HDR ${screen.hdr}` : '',
        screen.hdrVideo ? `HDR video ${screen.hdrVideo}` : ''
      ),
    ],
  ];

  return rows.filter(([, value]) => value);
}

/**
 * Whether the screen was kept on, as the browser answered each page load: a
 * reload is a new page, which asks again.
 */
function wakeLockWords(report: DebugReport): string {
  const [first = 'not asked', ...after] = report.wakeLock;

  if (after.length === 1) {
    return `before reload: ${first}; after reload: ${after[0]}`;
  }

  return [
    after.length ? `before reload 1: ${first}` : first,
    ...after.map((answer, index) => `after reload ${index + 1}: ${answer}`),
  ].join('; ');
}

const ERROR_KIND_WORDS: Record<ErrorKind, string> = {
  error: '`console.error`',
  warn: '`console.warn`',
  uncaught: 'uncaught error',
  rejection: 'unhandled rejection',
  context: 'WebGL context',
};

/** Which errors come first near the top: the gravest kinds. */
const ERROR_ORDER: ErrorKind[] = [
  'context',
  'uncaught',
  'rejection',
  'error',
  'warn',
];

/** How long the parts of what went wrong may be, at one level of detail. */
type Detail = { message: number; line: number; errors: number };

/** From the most detail to the least; the first that fits the budget wins. */
const DETAILS: Detail[] = [
  { message: 320, line: 260, errors: 6 },
  { message: 220, line: 200, errors: 5 },
  { message: 160, line: 160, errors: 4 },
  { message: 120, line: 130, errors: 3 },
  { message: 90, line: 110, errors: 3 },
  { message: 70, line: 90, errors: 2 },
];

/** Evidence lines a check shows at most, room allowing. */
const MAX_EVIDENCE = 4;

/**
 * What went wrong in a check: the lines its probe wrote, or else the rows
 * that failed with their values.
 */
function evidenceOf(result: ReportResult): string[] {
  if (result.evidence?.length) {
    return result.evidence;
  }

  return (result.rows ?? [])
    .filter((row) => row.ok === false || row.warn)
    .map((row) => `${row.name}: ${row.value}`);
}

/** What only the stored copy of a submission adds to the Markdown: its ID. */
export type MarkdownOptions = { submissionId?: string };

/**
 * The report in Markdown, for a GitHub issue. A paste can be cut short (a
 * chat app cut one at about 11,000 characters), so the top holds what
 * matters most: the host in short; every check that failed, warned or met a
 * device limit, with the evidence of what went wrong; and the first errors
 * the page saw. One section per group with every row follows, then every
 * error.
 */
export function reportMarkdown(
  report: DebugReport,
  { submissionId }: MarkdownOptions = {}
): string {
  // The checks of this run: a phone leaves some out, and they are not listed.
  const checks = catalogOf(report.options);
  const leftOut = CATALOG.filter((entry) => !checks.includes(entry));
  const ran = checks
    .map((entry) => ({ id: entry.id, result: report.results[entry.id] }))
    .filter(
      (item): item is { id: string; result: ReportResult } => !!item.result
    );
  const results = ran.map((item) => item.result);
  const total = counts(results);
  const errors = report.errors;
  const errorCount = errors.reduce((sum, entry) => sum + entry.count, 0);
  const options = [
    `heavy test ${report.options.heavy ? 'on' : 'off'}`,
    leftOut.length
      ? `omitted on phone: ${cell(leftOut.map((entry) => entry.title).join(', '))}`
      : '',
    report.options.cpu ? 'CPU forced (?cpu=1)' : '',
    report.options.budgetSeconds
      ? `run shortened to ${report.options.budgetSeconds} s`
      : '',
    `screen kept on: ${cell(wakeLockWords(report))}`,
  ].filter(Boolean);
  const lines: string[] = [
    '# Cornerstone3D device check',
    '',
    '| | |',
    '|---|---|',
    `| Page | ${cell(code(PAGE_LABEL))} |`,
    // Only in the stored copy, to match a file found alone with its pictures.
    ...(submissionId
      ? [`| Submission ID | ${cell(code(submissionId))} |`]
      : []),
    `| Cornerstone3D | ${cell(code(report.cornerstone))} |`,
    ...hostRows(report).map(([name, value]) => `| ${name} | ${cell(value)} |`),
    ...(report.frameRate
      ? [
          `| Idle animation callbacks | per second at the start: ${report.frameRate.start}; at the end: ${report.frameRate.end} |`,
        ]
      : []),
    `| Run | ${duration(report.durationMs)}${report.finished ? '' : '; incomplete'}${report.reloads ? `; ${report.reloads} reload${report.reloads === 1 ? '' : 's'}` : ''}${report.saveFailed ? '; results could not be saved in this browser' : ''} |`,
    `| Result | ${total.passed} passed, ${total.warning} warnings, ${total.failed} failed, ${total.skipped} skipped${total.limit ? `, ${total.limit} at a device limit` : ''} (${checks.length} total); ${errorCount ? `${errorCount} errors or warnings seen (${errors.length} different)` : 'no errors or warnings seen'} |`,
    `| Options | ${options.join('; ')} |`,
    '',
    'This report contains device details and results from public rendering tests.',
    '',
    '## Summary',
    '',
  ];
  const byStatus = (status: CheckStatus) =>
    ran.filter((item) => item.result.status === status);
  const failed = byStatus('failed');
  const warned = byStatus('warning');
  const limited = byStatus('limit');
  // The first errors, the gravest kinds first, each code once.
  const firstErrors = [...errors]
    .sort((a, b) => ERROR_ORDER.indexOf(a.kind) - ERROR_ORDER.indexOf(b.kind))
    .filter(
      (entry, index, sorted) =>
        sorted.findIndex(
          (other) => other.kind === entry.kind && other.code === entry.code
        ) === index
    );
  const entries = (
    [
      ['Failed', '✗', failed],
      ['Warnings', '⚠', warned],
      // A stop during the heavy test: what the device allows, not a failure.
      ['Device limits', '⚠', limited],
    ] as Array<[string, string, typeof ran]>
  ).flatMap(([heading, symbol, list]) =>
    list.map((item) => ({
      heading,
      symbol,
      ...item,
      evidence: evidenceOf(item.result),
    }))
  );
  // What went wrong, with `shown` evidence lines for each check.
  const render = (detail: Detail, shown: number[]) => {
    const block: string[] = [];

    entries.forEach((entry, index) => {
      if (index === 0 || entries[index - 1]?.heading !== entry.heading) {
        if (index) {
          block.push('');
        }

        block.push(`**${entry.heading}**`, '');
      }

      const { result } = entry;
      const message = result.warnings?.length
        ? result.warnings.join(' ')
        : result.summary;

      block.push(
        `- ${entry.symbol} **${cell(titleOf(entry.id))}**: ${safe(clip(message, detail.message))}`,
        ...entry.evidence
          .slice(0, shown[index])
          .map((line) => `  - ${safe(clip(line, detail.line))}`)
      );
    });

    if (entries.length) {
      block.push('');
    }

    if (firstErrors.length) {
      const listed = firstErrors.slice(0, detail.errors);

      block.push(
        `**Errors the page saw** (${listed.length} of ${errors.length}${errors.length > listed.length ? '; all at the end' : ''})`,
        '',
        ...listed.map(
          (entry) =>
            `- ${ERROR_KIND_WORDS[entry.kind]} in ${safe(titleOf(entry.check))}${entry.count > 1 ? `, ${entry.count} times` : ''}: ${safe(entry.code)}`
        ),
        ''
      );
    }

    return block;
  };
  const size = (block: string[]) => block.join('\n').length + 1;
  /**
   * The most that fits in `room`: every check with its first evidence line,
   * then a second line for each check, a third, and so on while they fit.
   */
  const whatWentWrong = (detail: Detail, room: number) => {
    const shown = entries.map((entry) => Math.min(1, entry.evidence.length));
    let block = render(detail, shown);

    if (size(block) > room) {
      return undefined;
    }

    for (let line = 2; line <= MAX_EVIDENCE; line++) {
      for (const [index, entry] of entries.entries()) {
        if (entry.evidence.length < line) {
          continue;
        }

        shown[index] = line;
        const more = render(detail, shown);

        if (size(more) > room) {
          shown[index] = line - 1;

          return {
            block,
            lines: shown.reduce((sum, count) => sum + count, 0),
          };
        }

        block = more;
      }
    }

    return { block, lines: shown.reduce((sum, count) => sum + count, 0) };
  };

  if (!failed.length && !warned.length && !limited.length) {
    lines.push('All checks that ran passed.', '');
  }

  // As much detail as fits: the top must survive a paste cut at 8,000.
  // The level that shows the most evidence lines; of those, the most detail.
  const room = TOP_BUDGET - lines.join('\n').length;
  const fits = DETAILS.map((detail) => whatWentWrong(detail, room)).filter(
    (fit): fit is NonNullable<typeof fit> => !!fit
  );
  const top = fits.length
    ? fits.reduce((best, next) => (next.lines > best.lines ? next : best))
    : whatWentWrong(DETAILS[DETAILS.length - 1] as Detail, Infinity);

  lines.push(...(top?.block ?? []));

  // The column of device limits only in a report that has one.
  const limitColumn = limited.length > 0;

  lines.push(
    `| Group | Passed | Warnings | Failed | Skipped |${limitColumn ? ' Device limits |' : ''} Time |`,
    `|---|---:|---:|---:|---:|${limitColumn ? '---:|' : ''}---:|`
  );

  for (const group of GROUPS) {
    const inGroup = checks
      .filter((entry) => entry.group === group)
      .map((entry) => report.results[entry.id])
      .filter((result): result is ReportResult => !!result);
    const groupCounts = counts(inGroup);

    lines.push(
      `| ${group} | ${groupCounts.passed} | ${groupCounts.warning} | ${groupCounts.failed} | ${groupCounts.skipped} |${limitColumn ? ` ${groupCounts.limit} |` : ''} ${duration(inGroup.reduce((sum, result) => sum + result.ms, 0))} |`
    );
  }

  const skipped = byStatus('skipped');

  if (skipped.length) {
    lines.push(
      '',
      '**Skipped**',
      '',
      ...skipped.map(
        (item) => `- ${safe(titleOf(item.id))}: ${safe(item.result.summary)}`
      )
    );
  }

  for (const group of GROUPS) {
    lines.push('', `## ${group}`);

    for (const entry of checks.filter((item) => item.group === group)) {
      const result = report.results[entry.id];

      lines.push('', `### ${entry.title}`, '');

      if (!result) {
        lines.push('_Not run._');
        continue;
      }

      lines.push(
        `${STATUS_MARK[result.status]}${STATUS_WORD[result.status]}, ${duration(result.ms)}: ${safe(result.summary)}${result.wasHidden ? ' (tab was hidden; timings unreliable)' : ''}`
      );

      if (result.rows?.length) {
        lines.push('', ...rowsTable(result.rows));
      }

      for (const item of result.tables ?? []) {
        lines.push('', ...table(item));
      }

      for (const note of result.notes ?? []) {
        lines.push('', `_${safe(note)}_`);
      }
    }
  }

  lines.push('', '## Errors the page saw', '');

  if (errors.length) {
    lines.push(
      '| Check | Kind | Error | Times |',
      '|---|---|---|---:|',
      ...errors.map(
        (entry) =>
          `| ${cell(titleOf(entry.check))} | ${cell(ERROR_KIND_WORDS[entry.kind])} | ${cell(entry.code)} | ${entry.count} |`
      )
    );
  } else {
    lines.push(
      'None: no recorded console error or warning, uncaught error, rejection or unasked loss of a WebGL context.'
    );
  }

  lines.push(
    '',
    '---',
    `Generated by ${code(PAGE_LABEL)} from browser data and measurements.`,
    ''
  );

  return lines.join('\n');
}
