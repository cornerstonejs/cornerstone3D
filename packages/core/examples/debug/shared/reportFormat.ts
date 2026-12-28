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
export const REPORT_VERSION = 3;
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
};

const [DEVICE, JS, WEBGL, TEXTURES, QUIRKS, WEBGPU] = GROUPS;
const [, , , , , , CORNERSTONE, DECODING, BENCHMARKS, MEMORY] = GROUPS;

/** Every check, in the order it runs. */
export const CATALOG: CatalogEntry[] = [
  {
    id: 'device.browser',
    group: DEVICE,
    title: 'Browser and OS',
  },
  { id: 'device.screen', group: DEVICE, title: 'Screen' },
  {
    id: 'device.isolation',
    group: DEVICE,
    title: 'Isolation, shared memory, page state',
  },
  { id: 'js.wasm', group: JS, title: 'WebAssembly features' },
  {
    id: 'js.workers',
    group: JS,
    title: 'Workers and OffscreenCanvas',
  },
  { id: 'js.apis', group: JS, title: 'Browser APIs' },
  {
    id: 'webgl.contexts',
    group: WEBGL,
    title: 'WebGL and GPU',
  },
  { id: 'webgl.limits', group: WEBGL, title: 'WebGL2 limits' },
  {
    id: 'webgl.precision',
    group: WEBGL,
    title: 'Shader precision',
  },
  {
    id: 'webgl.extensions',
    group: WEBGL,
    title: 'WebGL extensions',
  },
  {
    id: 'textures.2d',
    group: TEXTURES,
    title: '2D texture formats',
  },
  {
    id: 'textures.3d',
    group: TEXTURES,
    title: '3D texture formats',
  },
  {
    id: 'textures.targets',
    group: TEXTURES,
    title: 'Render targets',
  },
  {
    id: 'quirks.lastVertex',
    group: QUIRKS,
    title: 'Last vertex fetch (Galaxy S24 bug)',
  },
  {
    id: 'quirks.shaderMath',
    group: QUIRKS,
    title: 'Shader float precision',
  },
  {
    id: 'quirks.nanInf',
    group: QUIRKS,
    title: 'NaN, infinity, tiny floats',
  },
  {
    id: 'quirks.fragCoord',
    group: QUIRKS,
    title: 'gl_FragCoord precision',
  },
  {
    id: 'quirks.discard',
    group: QUIRKS,
    title: 'Derivatives after discard',
  },
  {
    id: 'quirks.unpack',
    group: QUIRKS,
    title: 'Odd-width row uploads',
  },
  {
    id: 'quirks.floatTextures',
    group: QUIRKS,
    title: 'Float range and linear filtering',
  },
  { id: 'webgpu', group: WEBGPU, title: 'WebGPU' },
  {
    id: 'cs.init',
    group: CORNERSTONE,
    title: 'Cornerstone init',
  },
  {
    id: 'cs.selfTest',
    group: CORNERSTONE,
    title: 'Draw self-test',
  },
  {
    id: 'cs.planar',
    group: CORNERSTONE,
    title: 'Planar viewport',
  },
  {
    id: 'cs.reformat',
    group: CORNERSTONE,
    title: 'Oblique reformat',
  },
  { id: 'cs.mip', group: CORNERSTONE, title: 'Slab and MIP' },
  {
    id: 'cs.labelmap',
    group: CORNERSTONE,
    title: 'Labelmap',
  },
  { id: 'cs.fusion', group: CORNERSTONE, title: 'Fusion' },
  {
    id: 'cs.volume3d',
    group: CORNERSTONE,
    title: '3D viewport',
  },
  {
    id: 'bench.draw',
    group: BENCHMARKS,
    title: 'Scroll and MIP speed',
  },
  {
    id: 'bench.reslice',
    group: BENCHMARKS,
    title: 'Volume reslicer speed',
  },
  {
    id: 'bench.upload',
    group: BENCHMARKS,
    title: 'Texture upload speed',
  },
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
  {
    id: 'bench.decode',
    group: BENCHMARKS,
    title: 'Decode speed',
  },
  {
    id: 'decode.others',
    group: DECODING,
    title: 'Uncompressed variants and retired JPEG',
  },
  {
    id: 'textures.size3d',
    group: TEXTURES,
    title: '3D texture size limit',
  },
  {
    id: 'quirks.contextLoss',
    group: QUIRKS,
    title: 'WebGL context loss',
  },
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
  {
    id: 'cs.surface',
    group: CORNERSTONE,
    title: 'PolySeg 3D surface',
  },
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
  },
];

/**
 * The time limit of a run in pages up to 6.0.0-beta.31, which skipped a check
 * whose estimate was more than the time left. A run has no limit any more:
 * no page skips a check by these values. They stay as those pages had them,
 * only to check the skips for time of a run saved or sent by one of them.
 * They can go with the next `REPORT_VERSION` or change of the checks in
 * `CATALOG`, from which on the reports of those pages are refused.
 */
export const PAST_TIME_LIMIT: {
  runMs: number;
  /** What the heavy test added when it was ticked. */
  heavyMs: number;
  /** The estimate of each check in ms; the memory check always ran. */
  estimatesMs: Record<string, number>;
} = {
  runMs: 120000,
  heavyMs: 120000,
  estimatesMs: {
    'device.browser': 500,
    'device.screen': 100,
    'device.isolation': 50,
    'js.wasm': 100,
    'js.workers': 1500,
    'js.apis': 1000,
    'webgl.contexts': 400,
    'webgl.limits': 150,
    'webgl.precision': 100,
    'webgl.extensions': 300,
    'textures.2d': 1500,
    'textures.3d': 1000,
    'textures.targets': 800,
    'quirks.lastVertex': 300,
    'quirks.shaderMath': 200,
    'quirks.nanInf': 300,
    'quirks.fragCoord': 300,
    'quirks.discard': 200,
    'quirks.unpack': 300,
    'quirks.floatTextures': 300,
    webgpu: 1500,
    'cs.init': 2500,
    'cs.selfTest': 2500,
    'cs.planar': 4000,
    'cs.reformat': 2500,
    'cs.mip': 3000,
    'cs.labelmap': 4000,
    'cs.fusion': 2500,
    'cs.volume3d': 3000,
    'bench.draw': 5000,
    'bench.reslice': 1500,
    'bench.upload': 1500,
    'decode.reference': 2000,
    'decode.jpeg': 3000,
    'decode.jpegls': 2000,
    'decode.j2k': 2500,
    'decode.htj2k': 1500,
    'decode.rle': 1000,
    'decode.deflate': 1500,
    'decode.jpegxl': 1500,
    'bench.decode': 4000,
    'decode.others': 3000,
    'textures.size3d': 5000,
    'quirks.contextLoss': 1500,
    'cs.contextLoss': 4000,
    'cs.scenario.wholeBodyCtMpr': 30000,
    'cs.scenario.wholeBodyPetMpr': 10000,
    'cs.scenario.wholeBodyPetMip': 10000,
    'cs.scenario.wholeBodyFusionMpr': 30000,
    'cs.scenario.tmtv': 45000,
    'cs.surface': 15000,
    'cs.scenario.thinCtMpr': 120000,
  },
};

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

/** The codes of a lost or refused context, which only the context record writes. */
const CONTEXT_CODES: readonly string[] = [
  'WebGL context lost',
  'context lost during context-loss test',
  'WebGL context refused',
];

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
  /**
   * Only of a past run: one that a page up to 6.0.0-beta.31 shortened with
   * `?budget=<seconds>`.
   */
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
 * The words of an error's message that make it a recorded error, by code:
 * each names the operation and its failure, as a word of its own, so a
 * message that only mentions a worker, a texture or a shader, or says that
 * one worked, is not one of them, nor is a message that holds `Error` only
 * as part of a name such as `TypeError`.
 */
const ERROR_PATTERNS: Array<[RegExp, ErrorCode]> = [
  [/context (?:was )?lost|lost context|contextlost/i, 'WebGL context lost'],
  [/out of memory|allocation failed|\boom\b/i, 'out of memory'],
  // Before the shader's: a WebAssembly module compiles and links too.
  [
    /\b(?:wasm|webassembly)\b.{0,40}\b(?:error|fail|abort|trap)|\b(?:error|fail|abort)\w*\b.{0,40}\b(?:wasm|webassembly)|\b(?:compile|link|runtime)error\b/i,
    'WebAssembly error',
  ],
  [
    /\bshader\b.{0,40}\b(?:error|fail)|\b(?:compil|link)\w*\b.{0,40}\b(?:error|fail)|\b(?:error|fail)\w*\b.{0,40}\b(?:compil|link)|(?:\bnot|n't|\bcannot|\bunable to) (?:compile|link)\b/i,
    'shader did not compile or link',
  ],
  [
    /\bframebuffer\b.{0,40}\b(?:incomplete|unsupported|error|fail)/i,
    'framebuffer incomplete',
  ],
  [/\brender path\b.{0,40}\b(?:error|fail)/i, 'render path error'],
  [
    /gl_invalid|invalid_(?:enum|value|operation|framebuffer_operation)|\bwebgl\b.{0,40}\b(?:error|fail)/i,
    'WebGL error',
  ],
  [
    /\btexture\b.{0,40}\b(?:error|fail|invalid|incomplete|too large|exceed)|\b(?:error|fail)\w*\b.{0,40}\btexture/i,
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
    /\bworker\b.{0,40}\b(?:error|fail|terminat|crash)|\b(?:error|fail)\w*\b.{0,40}\bworker/i,
    'worker error',
  ],
  // Messages of the libraries the page draws with.
  [/cornerstone/i, 'Cornerstone message'],
  [/\bvtk/i, 'vtk.js message'],
];

/** The checks that lose a context on purpose. */
const CONTEXT_LOSS_CHECKS = ['quirks.contextLoss', 'cs.contextLoss'];

/**
 * True for a kind and code of an error that the page records during this
 * check (`errorCode`): a lost or refused context from the context record,
 * a code of a failure from a console call, and an error's name only for an
 * uncaught error or a rejection. A context is lost on purpose only in the
 * context loss checks, which name every loss so.
 */
export function isErrorOf(
  check: string,
  kind: unknown,
  code: unknown
): boolean {
  if (typeof code !== 'string') {
    return false;
  }

  const onPurpose = CONTEXT_LOSS_CHECKS.includes(check);

  if (
    (code === 'context lost during context-loss test' && !onPurpose) ||
    (code === 'WebGL context lost' && onPurpose)
  ) {
    return false;
  }

  switch (kind) {
    case 'context':
      return CONTEXT_CODES.includes(code);
    case 'error':
    case 'warn':
      return (
        code !== 'WebGL context refused' &&
        (ERROR_CODES as readonly string[]).includes(code)
      );
    case 'uncaught':
    case 'rejection':
      return (
        code !== 'WebGL context refused' &&
        [...ERROR_CODES, ...ERROR_NAMES].includes(code as ErrorCode)
      );
    default:
      return false;
  }
}

/** The most of an error's text the page reads to find its code. */
export const ERROR_TEXT_MAX = 600;

/**
 * The code of an error the page saw, from its message, or undefined for an
 * error the page does not record. Only the code is kept, and only the first
 * `ERROR_TEXT_MAX` characters are read. The caller records only errors of
 * the page's own scripts (`errorSource`); a message that names no failed
 * operation is dropped, and the name of an error stands in for its code
 * only for an uncaught error or a rejection of the page's own.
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

/**
 * The most of a stack's frames the page reads, and the most frames it
 * weighs: Safari keeps up to 100 frames, V8 10.
 */
const STACK_MAX = 20_000;
const FRAMES_MAX = 120;
/** The longest message the page takes off the start of a stack. */
const MESSAGE_MAX = 2000;
/** The name of an error as V8 starts a stack with it, such as `TypeError`. */
const ERROR_NAME_FORM = /^[A-Za-z_$][\w$.]{0,60}$/;
/** The longest name and `: ` before a message, as `ERROR_NAME_FORM` takes it. */
const HEADER_MAX = 63;

/**
 * What `stackFrames` gives for a stack the page cannot read whole: one
 * longer than a header and the frames it reads, one whose message is too
 * long to take off, one that is there but not text, or one whose reading
 * throws. Unlike '' (no stack), it makes the error's source unknown,
 * whatever else says where it is from.
 */
export const UNREADABLE_STACK: unique symbol = Symbol('unreadable stack');

/**
 * The frames of an error's stack, without the name and message V8 starts it
 * with (JavaScriptCore and Gecko start with the first frame): an address in
 * the message (a download that failed) says nothing of the script that
 * threw. The lengths are checked before any search: a stack longer than a
 * header, its message and the frames the page reads is `UNREADABLE_STACK`
 * unread, as is one whose message is too long to take off or whose frames
 * are longer than the page reads, and a stack that is there but not text.
 * A value with no stack gives '', as does a stack of no frame.
 */
export function stackFrames(error: unknown): string | typeof UNREADABLE_STACK {
  let stack: unknown;
  let message: unknown;

  try {
    ({ stack, message } = (
      typeof error === 'object' && error !== null ? error : {}
    ) as { stack?: unknown; message?: unknown });
  } catch {
    // A getter that throws: nothing of it can be read.
    return UNREADABLE_STACK;
  }

  if (stack === undefined) {
    return '';
  }

  // A stack of another type could hold another's frames.
  if (typeof stack !== 'string') {
    return UNREADABLE_STACK;
  }

  const text = typeof message === 'string' ? message : '';

  if (
    text.length > MESSAGE_MAX ||
    stack.length > HEADER_MAX + text.length + STACK_MAX
  ) {
    return UNREADABLE_STACK;
  }

  let frames = stack;
  const colon = stack.indexOf(': ');
  const end = colon + 2 + text.length;

  if (
    text &&
    colon > 0 &&
    ERROR_NAME_FORM.test(stack.slice(0, colon)) &&
    stack.startsWith(text, colon + 2) &&
    (end === stack.length || stack[end] === '\n')
  ) {
    // `TypeError: message`, then the frames.
    frames = stack.slice(end);
  } else if (!text) {
    // `Error` alone, then the frames.
    const line = stack.indexOf('\n');

    if (ERROR_NAME_FORM.test(line < 0 ? stack : stack.slice(0, line))) {
      frames = line < 0 ? '' : stack.slice(line);
    }
  }

  return frames.length > STACK_MAX ? UNREADABLE_STACK : frames;
}

/**
 * The text of console arguments or of an error, read only to find its code:
 * strings, and the message of errors, each cut short. An error's name is
 * not read: a word of the name, such as the `Error` of `TypeError`, says
 * nothing of what failed. No other value is turned into text, so no
 * object's own `toString` runs.
 */
export function errorTextOf(values: unknown[]): string {
  const part = (text: unknown, max: number) =>
    typeof text === 'string' ? text.slice(0, max) : '';

  return values
    .slice(0, 8)
    .map((value) =>
      value instanceof Error ? part(value.message, 300) : part(value, 300)
    )
    .filter(Boolean)
    .join(' ')
    .slice(0, ERROR_TEXT_MAX);
}

/**
 * The message of an uncaught error event that holds no error, without the
 * `Uncaught TypeError: ` the browser puts before it.
 */
export const uncaughtMessage = (message: unknown) =>
  typeof message === 'string'
    ? message
        .slice(0, ERROR_TEXT_MAX)
        .replace(/^Uncaught (?:[\w$.]{1,60}: )?/, '')
    : '';

/** An address with a scheme, as a file name or a frame of no function gives it. */
const ADDRESS = /^[a-z][a-z\d+.-]{0,30}:\S*$/i;
/** The scheme that starts an address. */
const SCHEME = /^[a-z][a-z\d+.-]{0,30}:/i;
/** An address within a V8 place of evaluated code. */
const EVALUATED_ADDRESS = /(?:^|[\s(])([a-z][a-z\d+.-]{0,30}:[^\s(),]+)/gi;

/**
 * What `frameLocations` gives for a frame whose place cannot be told: the
 * error's source is then unknown.
 */
const AMBIGUOUS: unique symbol = Symbol('ambiguous frame');

/**
 * The places of a V8 place of code: an evaluated one (`eval at f (where),
 * <anonymous>:1:2`, of `eval` or of `new Function`, nested or not) gives
 * every address it names, the script that evaluated the code and any that
 * evaluated that one; with none, its place cannot be told. Any other is one
 * place, as it is.
 */
function placesOfV8(where: string): string[] | typeof AMBIGUOUS {
  if (!where.startsWith('eval at ')) {
    return [where];
  }

  const addresses = [...where.matchAll(EVALUATED_ADDRESS)].map(
    (match) => match[1]
  );

  return addresses.length ? addresses : AMBIGUOUS;
}

/**
 * The places of the code of a line of a stack, as the line itself says
 * them: V8's `at name (where)` or `at where`, a bare address, or
 * JavaScriptCore's and Gecko's `name@where`. A name may hold an `@` too:
 * the place follows the one `@` before an address, or else the last; with
 * an address after more than one, name and place cannot be told apart
 * (`AMBIGUOUS`). So it is with a place of evaluated code that names no
 * script: a V8 one that names no address, and an empty one, which
 * JavaScriptCore gives code that `eval` or `new Function` made (`eval
 * code@`, `anonymous@`). Undefined for a line of no frame: no part of a
 * line that is not a frame, such as a message, is read as a place.
 */
function frameLocations(line: string): string[] | typeof AMBIGUOUS | undefined {
  const v8 = /^\s*at (.+)$/.exec(line);

  if (v8) {
    const inner = v8[1];

    if (!inner.endsWith(')')) {
      return placesOfV8(inner.replace(/^(?:async )?(?:new )?/, ''));
    }

    // The bracket that opens the last one: `f (where)`, `eval (eval at f (where), …)`.
    let depth = 0;

    for (let i = inner.length - 1; i >= 0; i--) {
      if (inner[i] === ')') {
        depth++;
      } else if (inner[i] === '(' && --depth === 0) {
        return placesOfV8(inner.slice(i + 1, -1));
      }
    }

    return undefined;
  }

  const trimmed = line.trim();

  if (ADDRESS.test(trimmed)) {
    return [trimmed];
  }

  const starts: number[] = [];

  for (
    let at = trimmed.indexOf('@');
    at >= 0;
    at = trimmed.indexOf('@', at + 1)
  ) {
    starts.push(at + 1);
  }

  if (!starts.length) {
    return undefined;
  }

  const addresses = starts.filter((start) => SCHEME.test(trimmed.slice(start)));
  const place =
    addresses.length > 1
      ? ''
      : trimmed.slice(addresses[0] ?? starts[starts.length - 1]);

  return place ? [place] : AMBIGUOUS;
}

/**
 * The places of code that no script holds, which say nothing of whose code
 * ran: the browser's own functions (V8's `<anonymous>` and `native`,
 * JavaScriptCore's `[native code]`), V8's bookkeeping of `Promise.all`
 * (`index 0`), WebAssembly (`[wasm code]`) and Gecko's self-hosted code.
 */
const ENGINE_PLACE =
  /^(?:<anonymous>|native|\[native code\]|\[wasm code\]|index \d{1,9}|self-hosted(?::\d{1,9}){0,2})$/;

/**
 * Whose code a frame's place is: the page's own (`origin`), another's (a
 * browser extension, another site), `none` for the engine's own code or a
 * WebAssembly module, which say nothing of whose code ran, and `AMBIGUOUS`
 * for any other place without an address: a script of an origin the page
 * cannot tell, such as code another script named (`lodash.templateSources[0]`),
 * a relative name, or an address a bracket cut.
 */
function placeOf(
  origin: string,
  location: string
): 'own' | 'other' | 'none' | typeof AMBIGUOUS {
  if (ENGINE_PLACE.test(location)) {
    return 'none';
  }

  const address = location.replace(/(?::\d+){1,2}$/, '');

  if (!SCHEME.test(address)) {
    return AMBIGUOUS;
  }

  if (/^wasm:/i.test(address)) {
    return 'none';
  }

  try {
    return new URL(address).origin === origin ? 'own' : 'other';
  } catch {
    return 'other';
  }
}

/**
 * Where an error comes from, by the frames of its stack (`stackFrames`) or
 * its file name, each line read for the place of its code alone: `other`
 * when one frame is another's (a browser extension, another site), `page`
 * when one is the page's own (`origin`) and none another's, and `unknown`
 * otherwise. A WebAssembly frame, or the browser's own code, says nothing
 * of whose code ran: an error that names no script of the page's is
 * `unknown`, as is a text that holds a line of no frame, a frame whose
 * place cannot be told (`frameLocations`, `placeOf`: also a script of an
 * origin the page cannot tell) or more places than the page weighs, and any
 * error with a stack the page could not read (`UNREADABLE_STACK`), whatever
 * its file name says. The page records an error only when it comes from the
 * page. `skip` leaves out the first frames, those of the page's own hook
 * that made the stack, so a call is the page's only when a frame of the
 * page's own calls it.
 */
export function errorSource(
  origin: string,
  where: unknown[],
  skip = 0
): 'page' | 'other' | 'unknown' {
  const places: Array<'own' | 'other' | 'none'> = [];

  for (const text of where) {
    // A stack the page could not read could hold another's frames.
    if (text === UNREADABLE_STACK) {
      return 'unknown';
    }

    if (typeof text !== 'string' || !text) {
      continue;
    }

    if (text.length > STACK_MAX) {
      return 'unknown';
    }

    for (const line of text.split('\n')) {
      if (!line.trim()) {
        continue;
      }

      const locations = frameLocations(line);

      if (
        locations === undefined ||
        locations === AMBIGUOUS ||
        places.length + locations.length > FRAMES_MAX
      ) {
        return 'unknown';
      }

      for (const location of locations) {
        const place = placeOf(origin, location);

        if (place === AMBIGUOUS) {
          return 'unknown';
        }

        places.push(place);
      }
    }
  }

  const read = places.slice(skip);

  if (read.includes('other')) {
    return 'other';
  }

  return read.includes('own') ? 'page' : 'unknown';
}

/**
 * The words an error of the page's own checks (`CheckError`) may have: a
 * step that did not answer in time, a part of a probe that was refused or
 * read wrong, by GL status, error name and numbers. Nothing else of an
 * error is kept: a driver's log, an image's ID or another error's message
 * are replaced by the error's name.
 */
const CHECK_ERROR_SOURCES: string[] = (() => {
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
  ];
})();
const CHECK_ERROR_WORDS = CHECK_ERROR_SOURCES.map(
  (source) => new RegExp(`^(?:${source})$`)
);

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
  try {
    if (error instanceof CheckError && isCheckErrorWords(error.message)) {
      return error.message;
    }

    return errorNameOf(
      typeof error === 'object' && error !== null
        ? (error as { name?: unknown }).name
        : undefined
    );
  } catch {
    // An error whose fields throw when read: its name alone, unread.
    return 'Error';
  }
}

// ---------------------------------------------------------------------------
// The transfer syntaxes of the decode checks, which name their rows

/** A transfer syntax of the decode checks, with its test image. */
export type DecodeSyntax = {
  uid: string;
  name: string;
  /** A name of a few letters for a summary. */
  short?: string;
  /** The file in the test images; the CT image of 512 x 512. */
  file: string;
  lossless: boolean;
  kilobytes: number;
};

const syntaxFile = (name: string, uid: string) =>
  `CTImage.dcm_${name}_${uid}.dcm`;

/** The uncompressed reference, which the others are compared with. */
export const REFERENCE_SYNTAX: DecodeSyntax = {
  uid: '1.2.840.10008.1.2.1',
  name: 'Explicit VR Little Endian',
  file: syntaxFile('LittleEndianExplicitTransferSyntax', '1.2.840.10008.1.2.1'),
  lossless: true,
  kilobytes: 531,
};

/** The syntaxes in groups, one check each, from common to rare. */
export const SYNTAX_GROUPS: Record<string, DecodeSyntax[]> = {
  jpeg: [
    {
      uid: '1.2.840.10008.1.2.4.50',
      name: 'JPEG Baseline (8-bit)',
      short: 'JPEG baseline',
      file: syntaxFile('JPEGProcess1TransferSyntax', '1.2.840.10008.1.2.4.50'),
      lossless: false,
      kilobytes: 70,
    },
    {
      uid: '1.2.840.10008.1.2.4.51',
      name: 'JPEG Extended (12-bit)',
      file: syntaxFile(
        'JPEGProcess2_4TransferSyntax',
        '1.2.840.10008.1.2.4.51'
      ),
      lossless: false,
      kilobytes: 84,
    },
    {
      uid: '1.2.840.10008.1.2.4.70',
      name: 'JPEG Lossless, first-order prediction',
      short: 'JPEG lossless',
      file: syntaxFile(
        'JPEGProcess14SV1TransferSyntax',
        '1.2.840.10008.1.2.4.70'
      ),
      lossless: true,
      kilobytes: 199,
    },
    {
      uid: '1.2.840.10008.1.2.4.57',
      name: 'JPEG Lossless',
      file: syntaxFile('JPEGProcess14TransferSyntax', '1.2.840.10008.1.2.4.57'),
      lossless: true,
      kilobytes: 207,
    },
  ],
  jpegls: [
    {
      uid: '1.2.840.10008.1.2.4.80',
      name: 'JPEG-LS Lossless',
      short: 'JPEG-LS',
      file: syntaxFile(
        'JPEGLSLosslessTransferSyntax',
        '1.2.840.10008.1.2.4.80'
      ),
      lossless: true,
      kilobytes: 167,
    },
    {
      uid: '1.2.840.10008.1.2.4.81',
      name: 'JPEG-LS Near-lossless',
      file: syntaxFile('JPEGLSLossyTransferSyntax', '1.2.840.10008.1.2.4.81'),
      lossless: false,
      kilobytes: 127,
    },
  ],
  j2k: [
    {
      uid: '1.2.840.10008.1.2.4.90',
      name: 'JPEG 2000 Lossless',
      short: 'JPEG 2000',
      file: syntaxFile(
        'JPEG2000LosslessOnlyTransferSyntax',
        '1.2.840.10008.1.2.4.90'
      ),
      lossless: true,
      kilobytes: 174,
    },
    {
      uid: '1.2.840.10008.1.2.4.91',
      name: 'JPEG 2000',
      file: syntaxFile('JPEG2000TransferSyntax', '1.2.840.10008.1.2.4.91'),
      lossless: false,
      kilobytes: 145,
    },
  ],
  htj2k: [
    {
      uid: '1.2.840.10008.1.2.4.201',
      name: 'HTJ2K Lossless',
      short: 'HTJ2K',
      file: syntaxFile(
        'HTJ2KLosslessTransferSyntax',
        '1.2.840.10008.1.2.4.201'
      ),
      lossless: true,
      kilobytes: 184,
    },
  ],
  rle: [
    {
      uid: '1.2.840.10008.1.2.5',
      name: 'RLE Lossless',
      short: 'RLE',
      file: syntaxFile('RLELosslessTransferSyntax', '1.2.840.10008.1.2.5'),
      lossless: true,
      kilobytes: 244,
    },
  ],
  deflate: [
    {
      uid: '1.2.840.10008.1.2.1.99',
      name: 'Deflated Explicit VR Little Endian',
      file: syntaxFile(
        'DeflatedExplicitVRLittleEndianTransferSyntax',
        '1.2.840.10008.1.2.1.99'
      ),
      lossless: true,
      kilobytes: 251,
    },
    {
      uid: '1.2.840.10008.1.2.8.1',
      name: 'Deflated Image Frame Compression',
      file: syntaxFile(
        'DeflatedImageFrameCompressionTransferSyntax',
        '1.2.840.10008.1.2.8.1'
      ),
      lossless: true,
      kilobytes: 254,
    },
  ],
  jpegxl: [
    {
      uid: '1.2.840.10008.1.2.4.110',
      name: 'JPEG XL Lossless',
      short: 'JPEG XL',
      file: syntaxFile(
        'JPEGXLLosslessTransferSyntax',
        '1.2.840.10008.1.2.4.110'
      ),
      lossless: true,
      kilobytes: 162,
    },
  ],
  others: [
    {
      uid: '1.2.840.10008.1.2',
      name: 'Implicit VR Little Endian',
      file: syntaxFile(
        'LittleEndianImplicitTransferSyntax',
        '1.2.840.10008.1.2'
      ),
      lossless: true,
      kilobytes: 531,
    },
    {
      uid: '1.2.840.10008.1.2.2',
      name: 'Explicit VR Big Endian (retired)',
      file: syntaxFile(
        'BigEndianExplicitTransferSyntax',
        '1.2.840.10008.1.2.2'
      ),
      lossless: true,
      kilobytes: 531,
    },
    {
      uid: '1.2.840.10008.1.2.1.98',
      name: 'Encapsulated Uncompressed',
      file: syntaxFile(
        'EncapsulatedUncompressedExplicitVRLittleEndianTransferSyntax',
        '1.2.840.10008.1.2.1.98'
      ),
      lossless: true,
      kilobytes: 531,
    },
    {
      uid: '1.2.840.10008.1.2.4.53',
      name: 'JPEG Spectral Selection (retired)',
      file: syntaxFile(
        'JPEGProcess6_8TransferSyntax',
        '1.2.840.10008.1.2.4.53'
      ),
      lossless: false,
      kilobytes: 83,
    },
    {
      uid: '1.2.840.10008.1.2.4.55',
      name: 'JPEG Full Progression (retired)',
      file: syntaxFile(
        'JPEGProcess10_12TransferSyntax',
        '1.2.840.10008.1.2.4.55'
      ),
      lossless: false,
      kilobytes: 80,
    },
  ],
};

// ---------------------------------------------------------------------------
// The words of a report
//
// Every text a report holds is one the page writes from fixed words and
// typed values: the label of a row, its value, a summary, a warning, a line
// of evidence, a cell. The grammar below gives, for each check, the exact
// form of each: fixed words, and holes for numbers, GL names, error names and
// the names of formats, panes and checks, each of a bounded form. The page
// checks its own report against it (`repair`), and the function checks a
// submitted one (`strict`): a text of any other form is left out by the page
// and refused by the function. No text of a report is free.

/** A control or format character, or a line break. */
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const escapeText = (text: string) =>
  text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** The rules of the grammar by name, each the source of a regular expression. */
const RULES: Record<string, string> = Object.create(null);

/** The source of a template: its text as it is, each `{NAME}` the rule NAME. */
function words(template: string): string {
  return template.replace(
    /\{([A-Z][A-Z\d_]*)\}|[^{]+|\{/g,
    (part: string, name?: string) => {
      if (!name) {
        return escapeText(part);
      }

      if (!Object.hasOwn(RULES, name)) {
        throw new Error(`The report's grammar has no rule ${name}.`);
      }

      return `(?:${RULES[name]})`;
    }
  );
}

/** Any of the sources. */
const any = (...sources: string[]) => sources.map((s) => `(?:${s})`).join('|');
/** The source, or nothing. */
const maybe = (source: string) => `(?:${source})?`;

/** A rule: any of the templates. */
function rule(name: string, ...templates: string[]): void {
  RULES[name] = any(...templates.map(words));
}

/** A rule given as the source of a regular expression. */
function source(name: string, text: string): void {
  RULES[name] = text;
}

/** A rule: one of these texts, as they are. */
function oneOf(name: string, texts: readonly string[]): void {
  // The longest first, so a name that starts another does not stop short.
  RULES[name] = [...texts]
    .sort((a, b) => b.length - a.length)
    .map(escapeText)
    .join('|');
}

/** A rule: one to `max` of a rule, with a separator between them. */
function listOf(name: string, item: string, separator: string, max: number) {
  const one = `(?:${RULES[item]})`;

  RULES[name] = `${one}(?:${escapeText(separator)}${one}){0,${max - 1}}`;
}

/** A matcher of whole texts: any of the templates. */
const matcherOf = (templates: readonly string[]) =>
  new RegExp(`^(?:${any(...templates.map(words))})$`);

// Numbers, each as its producer writes it. Counts and sizes are whole, of
// at most seven digits. `NUM` is a value a GL read gave, or a pixel value,
// kept exact to explain a pixel that reads wrong (`short` in gl.ts gives
// most): it alone may be negative, fractional to many digits, NaN or
// infinite. Each measurement has its own precision and range below, the
// same wherever it appears.
source('UINT', '0|[1-9]\\d{0,6}');
source('INT', '-?(?:0|[1-9]\\d{0,6})');
source(
  'NUM',
  '-?(?:0|[1-9]\\d{0,20})(?:\\.\\d{1,17})?(?:e[+-]?\\d{1,3})?|NaN|[-+]?Infinity|-?Inf'
);
source('HEX8', '0x[\\dA-F]{8}');
source('HEXN', '0x[\\da-f]{1,8}');
/** A time as `milliseconds` in util.ts gives it: tenths under 10 ms, else whole. */
source('MS', '(?:\\d\\.\\d|10\\.0|[1-9]\\d{1,7}) ms|unknown');
/** A time in whole ms, as a scene rounds its step times. */
source('WHOLE_MS', '0|[1-9]\\d{0,7}');
/** A time as `duration` gives it. */
source(
  'DURATION',
  '(?:\\d|[1-9]\\d{1,2}|1000) ms|(?:[1-9]|[1-5]\\d|60)\\.\\d s|[1-9]\\d{0,5} min (?:\\d|[1-5]\\d) s'
);
/** Bytes as `megabytes` gives them: tenths under 10 MB, else whole. */
source('MB', '(?:\\d|10)\\.\\d MB|[1-9]\\d{1,8} MB|unknown|Infinity MB');
source('WHOLE_MB', '(?:0|[1-9]\\d{0,8}) MB');
/** A number to three significant figures, as `Number(x.toPrecision(3))`. */
source(
  'SIG3',
  [
    '0',
    '[1-9](?:\\d?[1-9])?0{0,18}',
    '[1-9]\\.\\d?[1-9]',
    '[1-9]\\d\\.[1-9]',
    '0\\.0{0,5}[1-9](?:\\d?[1-9])?',
    '[1-9](?:\\.\\d?[1-9])?e(?:-(?:[7-9]|[1-9]\\d|[12]\\d\\d|3[0-2]\\d)|\\+(?:2[1-9]|[3-9]\\d|[12]\\d\\d|30[0-8]))',
  ].join('|')
);
/** A share or a correlation as `Number(x.toFixed(3))` gives it, from -1 to 1. */
source('CORR3', '-?(?:0\\.\\d{0,2}[1-9]|1)|0');
/** A correlation as `x.toFixed(4)` gives it, from -1 to 1. */
source('CORR4', '-?(?:0\\.\\d{4}|1\\.0000)');
/** A small measure as `Number(x.toFixed(1))` gives it, not negative. */
source('R1', '(?:0|[1-9]\\d{0,6})(?:\\.[1-9])?');
/** Ratios and rates as `x.toFixed(1)` and `x.toFixed(2)` give them. */
source('FIXED1', '(?:0|[1-9]\\d{0,6})\\.\\d');
source('FIXED2', '(?:0|[1-9]\\d{0,6})\\.\\d{2}');
/** A whole percentage. */
source('PERCENT', '\\d|[1-9]\\d|100');
/** A screen's colour depth, as its fact takes it: 1 to 64 bits. */
source('COLOR_DEPTH', '[1-9]|[1-5]\\d|6[0-4]');
/** A texture size of WebGL, as its facts take it: 0 to 65536. */
source(
  'TEX_SIZE',
  '\\d|[1-9]\\d{1,3}|[1-5]\\d{4}|6[0-4]\\d{3}|65[0-4]\\d\\d|655[0-2]\\d|6553[0-6]'
);
/** The JS heap limit in whole MB, as its fact takes it: 1 to 10,000,000. */
source('HEAP_MB', '(?:[1-9]\\d{0,6}|10000000) MB');
/** Bits of precision a GPU reports, as their facts take them: 0 to 64. */
source('BITS', '\\d|[1-5]\\d|6[0-4]');
oneOf('YESNO', ['yes', 'no', 'unknown']);
oneOf('TF', ['true', 'false']);
oneOf('ERROR_NAME', ERROR_NAMES);
source('CHECK_WORDS', CHECK_ERROR_SOURCES.join('|'));
rule('ERR', '{ERROR_NAME}', '{CHECK_WORDS}');
oneOf(
  'CHECK_TITLE',
  CATALOG.map((entry) => entry.title)
);
oneOf('GL_ERROR_NAME', [
  'none',
  'INVALID_ENUM',
  'INVALID_VALUE',
  'INVALID_OPERATION',
  'INVALID_FRAMEBUFFER_OPERATION',
  'OUT_OF_MEMORY',
  'CONTEXT_LOST',
]);
rule('GLERR', '{GL_ERROR_NAME}', '{HEXN}');
oneOf('FB_STATUS_NAME', [
  'complete',
  'INCOMPLETE_ATTACHMENT',
  'INCOMPLETE_MISSING_ATTACHMENT',
  'INCOMPLETE_DIMENSIONS',
  'UNSUPPORTED',
  'INCOMPLETE_MULTISAMPLE',
]);
rule('FBSTATUS', '{FB_STATUS_NAME}', '{HEXN}');
listOf('NUMS', 'NUM', ', ', 8);
rule('NUM_LIST', '[{NUMS}]', '[]');

// ---------------------------------------------------------------------------
// The device, as the report names it

/** A browser family and its major version, as the page names it. */
const BROWSER_FAMILIES = [
  'Chrome',
  'Chromium',
  'Edge',
  'Opera',
  'Firefox',
  'Safari',
  'Samsung Internet',
  'Chrome on iOS',
  'Firefox on iOS',
  'Edge on iOS',
];
oneOf('BROWSER_FAMILY', BROWSER_FAMILIES);
source('BROWSER_MAJOR', '[1-9]\\d{0,2}');
rule('BROWSER', '{BROWSER_FAMILY} {BROWSER_MAJOR}', 'an unknown browser');

/**
 * A system and the version the browser gives reliably, if any: the major of
 * Android (4 to 99) and the major and minor of macOS (10.0 to 99.99), from
 * the client hints. Other systems have no version.
 */
source(
  'SYSTEM',
  'Android(?: (?:[4-9]|[1-9]\\d))?|macOS(?: [1-9]\\d\\.(?:0|[1-9]\\d?))?|iOS|Windows|Linux|ChromeOS'
);
/** The model codes a browser reports that the page keeps; others it omits. */
source(
  'MODEL',
  [
    'CPH\\d{4}',
    'RMX\\d{4}',
    'SM-[A-Z]\\d{3,4}[A-Z\\d]{0,3}',
    'XQ-[A-Z]{2}\\d{2}',
    'Pixel (?:\\d{1,2}a?(?: Pro)?(?: XL| Fold)?|Fold|Tablet)',
    '(?:iPhone|iPad)\\d{1,2},\\d{1,2}',
  ].join('|')
);
const BROWSER_WORDS = new RegExp(`^(?:${RULES.BROWSER})$`);
const SYSTEM_WORDS = new RegExp(`^(?:${RULES.SYSTEM})$`);
const MODEL_CODE = new RegExp(`^(?:${RULES.MODEL})$`);

/** True for a model code of a known format, such as `CPH2747`. */
export function isModelCode(value: string): boolean {
  return value.length <= 40 && MODEL_CODE.test(value);
}

/** True for a browser family and major, as the page words it. */
export const isBrowserWords = (value: string) =>
  value.length <= 40 && BROWSER_WORDS.test(value);
/** True for a system family and reliable version, as the page words it. */
export const isSystemWords = (value: string) =>
  value.length <= 40 && SYSTEM_WORDS.test(value);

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
oneOf('PROCESSORS', PROCESSOR_WORDS);
/** The memory a browser reports, in its own buckets of GB. */
const MEMORY_GB = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64];
oneOf('MEMORY_GB', MEMORY_GB.map(String));
/** A pixel ratio rounded to the nearest 0.25, from 0.25 to 16, as its fact. */
source('QUARTER', '(?:[1-9]|1[0-5])(?:\\.(?:25|5|75))?|16|0\\.(?:25|5|75)');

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
const DEVICE_IDS = /\s*\(0x[\da-f]{1,16}\)/gi;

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
oneOf(
  'GPU_BACKEND',
  ANGLE_BACKENDS.map(([, name]) => name)
);

/**
 * The GPUs the report names by model: families whose names take a known
 * form. Another name gives only its vendor, and a name of no known vendor
 * gives `unknown`, so a renderer string never reaches the report as it is.
 */
const GPU_FAMILIES = [
  'Apple (?:M\\d{1,2}(?: Pro| Max| Ultra)?|A\\d{1,2}(?: Pro| X| Z| Bionic)?|GPU|Paravirtual device)',
  'Adreno \\d{3,4}',
  '(?:Mali|Immortalis)-[GT]\\d{2,4}(?:-Immortalis)?(?: M[CP]\\d{1,2})?',
  // Volcanic names have three or four letters (DXT, CXTP); under Vulkan the
  // driver adds the core count (MC1).
  'PowerVR (?:Rogue [A-Z]{2}\\d{4}|[A-E]-Series [A-E]X[A-Z]{1,2}-\\d{1,3}-\\d{1,4}(?: MC\\d{1,2})?|SGX ?\\d{3,4}[A-Z]{0,3})',
  '(?:Samsung )?Xclipse \\d{3,4}',
  'NVIDIA (?:GeForce (?:RTX|GTX|GT|MX) ?\\d{2,4}[A-Z]{0,2}(?: Ti)?(?: SUPER)?(?: \\d{1,2}GB)?(?: Laptop GPU)?|(?:RTX|Quadro|Tesla|TITAN) [A-Z]{0,2}\\d{1,5}[A-Z]{0,3}(?: Ada Generation| Laptop GPU)?|TITAN (?:RTX|Xp|V|X)|Tegra(?: X1| K1| Orin)?)',
  '(?:AMD )?Radeon(?: (?:RX|Pro|R[579]|HD|Vega))?(?: \\d{1,4}[A-Z]{0,3})?(?: XTX| XT| Series)?(?: Graphics)?',
  // Mesa (Linux, ChromeOS) ends each name with its chip code, as `(ADL-N)`,
  // `(ADL-S GT0.5)`, `(BMG G21)`, `(GLK 2)` or `(DG2)`; Windows names the
  // GPU's memory on some Arc parts, as `Arc 140V GPU (16GB)`.
  '(?:Mesa )?Intel (?:(?:UHD |HD |Iris (?:Xe (?:MAX |Max )?|Plus |Pro )?|Xe )?Graphics(?: P?\\d{3,4}(?:/P?\\d{3,4})?)?|Arc(?: Pro)?(?: [AB]?\\d{2,3}[A-Z]?(?:/[AB]\\d{2,3})?)?(?: Graphics| GPU(?: \\(\\d{1,2}GB\\))?)?|Data Center GPU (?:Flex|Max) \\d{3,4}[A-Z]?)(?: \\([A-Z]{2,4}\\d?(?:-[A-Z]{1,3})?(?: GT\\d(?:\\.\\d)?[A-Z]?| G\\d{2}| \\d)?\\))?',
  'SwiftShader Device(?: \\((?:LLVM \\d{1,2}\\.\\d{1,2}\\.\\d{1,2}|Subzero)\\))?',
  'llvmpipe(?: \\(LLVM \\d{1,2}\\.\\d{1,2}\\.\\d{1,2}, \\d{3} bits\\))?',
  'softpipe',
  'Microsoft Basic Render Driver',
  'WebKit WebGL',
];
source('GPU_FAMILY', GPU_FAMILIES.join('|'));

/** The vendors a renderer names, as the report gives them for another GPU. */
const GPU_VENDORS: Array<[RegExp, string]> = [
  [/apple/i, 'Apple'],
  [/nvidia|geforce|quadro/i, 'NVIDIA'],
  [/\bamd\b|\bati\b|radeon/i, 'AMD'],
  [/intel/i, 'Intel'],
  [/qualcomm|adreno/i, 'Qualcomm'],
  [/\barm\b|mali|immortalis/i, 'ARM'],
  [/imagination|powervr/i, 'Imagination'],
  [/samsung|xclipse/i, 'Samsung'],
  [/google|swiftshader/i, 'Google'],
  [/microsoft/i, 'Microsoft'],
  [/mesa|llvmpipe|softpipe/i, 'Mesa'],
  [/broadcom|videocore/i, 'Broadcom'],
  [/vmware|svga/i, 'VMware'],
];
oneOf('GPU_VENDOR', [...GPU_VENDORS.map(([, name]) => name), 'unknown']);

const GPU_FAMILY = new RegExp(`^(?:${RULES.GPU_FAMILY})$`);

/** The GPU's line as the report gives it: see `gpuLine`. */
source(
  'GPU_LINE',
  `(?:${RULES.GPU_FAMILY}|${RULES.GPU_VENDOR})` +
    maybe(`${maybe(` · (?:${RULES.GPU_BACKEND})`)} \\(ANGLE\\)`) +
    maybe(', or similar') +
    maybe(' · software')
);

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

/**
 * The device of a renderer, without the words around its name. Samsung's
 * own ANGLE, under Chrome's, names its GPU as `ANGLE ((Samsung Xclipse 940)
 * on Vulkan 1.3.279)`.
 */
const deviceName = (device: string) =>
  device
    .replace(/^ANGLE \(\((.*)\) on Vulkan [\d.]+\)$/, '$1')
    .replace(/^ANGLE \w+ Renderer: /, '')
    .replace(/^Vulkan [\d.]+ \((.*)\)$/, '$1')
    .replace(/\s+Direct3D ?\d+.*$/i, '')
    .replace(/\((?:TM|R)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The device as the report names it: its model, else its vendor. */
function namedDevice(device: string, vendorWords: string): string {
  if (device.length <= 80 && GPU_FAMILY.test(device)) {
    return device;
  }

  const text = `${vendorWords} ${device}`;

  return GPU_VENDORS.find(([pattern]) => pattern.test(text))?.[1] ?? 'unknown';
}

/**
 * The GPU that draws, in one line, from the renderer the browser names: the
 * device and the graphics API it draws with, as `Apple M4 Max · Metal
 * (ANGLE)` or `Adreno 840 · OpenGL ES (ANGLE)`. A device of a known family
 * keeps its model; another gives its vendor, or `unknown`, so the browser's
 * string is never kept as it is, and numeric device IDs never. A generic
 * name stays as the browser gives it; "or similar" and the software flag
 * stay; nothing is guessed. The report keeps this line, nothing else of the
 * renderer.
 */
export function gpuLine(
  renderer: string | undefined,
  software = false
): string {
  const text = withoutDeviceIds((renderer ?? '').slice(0, 400)).trim();
  const similar = /,? or similar\.?$/i.test(text);
  const bare = text.replace(/,? or similar\.?$/i, '').trim();
  const angle = /^ANGLE \((.*)\)$/.exec(bare);
  let line: string;

  if (angle) {
    const parts = angleParts(angle[1] ?? '');
    const backend = ANGLE_BACKENDS.find(([pattern]) => pattern.test(bare))?.[1];

    line = `${namedDevice(deviceName(parts[1] ?? ''), parts[0] ?? '')}${backend ? ` · ${backend}` : ''} (ANGLE)`;
  } else {
    line = bare ? namedDevice(deviceName(bare), '') : 'unknown';
  }

  return `${line}${similar ? ', or similar' : ''}${software ? ' · software' : ''}`;
}

/** The version and shading language of WebGL2, as browsers name them. */
source(
  'WEBGL_VERSION',
  'WebGL 2\\.0(?: \\(OpenGL ES 3\\.0 Chromium\\))?|unknown'
);
source(
  'GLSL_VERSION',
  'WebGL GLSL ES 3\\.00(?: \\(OpenGL ES GLSL ES 3\\.0 Chromium\\))?|unknown'
);

const WEBGL_VERSION = new RegExp(`^(?:${RULES.WEBGL_VERSION})$`);
const GLSL_VERSION = new RegExp(`^(?:${RULES.GLSL_VERSION})$`);

/** The version of WebGL2 a browser names, or `unknown` for another form. */
export const webglVersionWords = (value: string) =>
  value.length <= 60 && WEBGL_VERSION.test(value) ? value : 'unknown';
/** The shading language a browser names, or `unknown` for another form. */
export const glslWords = (value: string) =>
  value.length <= 80 && GLSL_VERSION.test(value) ? value : 'unknown';

// ---------------------------------------------------------------------------
// The words of each check

/** What a check may write: each a list of templates of the grammar. */
type CheckWords = {
  summary: string[];
  /**
   * The statuses the check gives a result it measured, as its code sets
   * them; by default any of passed, warning and failed. A skip, a stop, a
   * reload and a limit have statuses of their own.
   */
  statuses?: CheckStatus[];
  /**
   * The statuses some summaries go with, where the check gives more than
   * one status besides passed: a result with such a summary has one of them.
   */
  verdicts?: Array<[summary: string, statuses: CheckStatus[]]>;
  /**
   * The statuses other than passed the check gives without a warning; any
   * other result that did not pass has one, and one that passed has none.
   */
  quiet?: CheckStatus[];
  /** The summaries of a skip: a result is `skipped` with one, and only then. */
  skips?: string[];
  /** Each row: its label and the forms of its value. */
  rows?: Array<[label: string, values: string[]]>;
  warnings?: string[];
  evidence?: string[];
  notes?: string[];
  tables?: Array<{ title: string; header: string[]; cells: string[][] }>;
};

/** What an earlier check left set in the probe context, and was reset. */
oneOf('STATE_FLAG', [
  'active texture unit',
  'program',
  'framebuffer',
  'vertex array',
  'unpack buffer',
  'pack buffer',
  'BLEND',
  'CULL_FACE',
  'DEPTH_TEST',
  'POLYGON_OFFSET_FILL',
  'RASTERIZER_DISCARD',
  'SAMPLE_ALPHA_TO_COVERAGE',
  'SAMPLE_COVERAGE',
  'SCISSOR_TEST',
  'STENCIL_TEST',
  'colour mask',
]);
oneOf('PIXEL_STORE', [
  'PACK_ALIGNMENT',
  'PACK_ROW_LENGTH',
  'PACK_SKIP_PIXELS',
  'PACK_SKIP_ROWS',
  'UNPACK_ALIGNMENT',
  'UNPACK_ROW_LENGTH',
  'UNPACK_IMAGE_HEIGHT',
  'UNPACK_SKIP_PIXELS',
  'UNPACK_SKIP_ROWS',
  'UNPACK_SKIP_IMAGES',
  'UNPACK_FLIP_Y_WEBGL',
  'UNPACK_PREMULTIPLY_ALPHA_WEBGL',
]);
rule(
  'STATE_ITEM',
  '{STATE_FLAG}',
  'sampler on unit {UINT}',
  '{PIXEL_STORE} {INT}',
  '{PIXEL_STORE} {TF}'
);
listOf('STATE_ITEMS', 'STATE_ITEM', ', ', 64);
rule('STATE', 'clean', 'reset: {STATE_ITEMS}');

// The readback check of known words (gl.ts).
listOf('HEX_WORDS', 'HEX8', ' ', 4);
rule(
  'WORD_READ',
  'right',
  'GL error {GLERR}',
  'drew {HEX_WORDS}, read {HEX_WORDS}',
  '{ERR}'
);
rule(
  'FLOAT_READ',
  'right',
  'GL error {GLERR}',
  'drew {NUM_LIST}, read {NUM_LIST}',
  '{ERR}'
);
rule(
  'HIGHP_OUTPUT',
  'keeps all 32 bits',
  'keeps the low 16 bits',
  'clamps to 0xFFFF',
  '{WORD_READ}'
);
const STATE_ROW: [string, string[]] = ['State before the probe', ['{STATE}']];
const READBACK_ROWS: Array<[string, string[]]> = [
  ['Readback: RGBA32UI target, highp output', ['{WORD_READ}']],
  ['Readback: RGBA8 target, bytes packed', ['{WORD_READ}']],
  ['Readback: RGBA32F target', ['{FLOAT_READ}']],
  ['Integer output without highp', ['{HIGHP_OUTPUT}']],
];

// The texture formats and targets (textureChecks.ts). `filters`: the
// format is tried with LINEAR filtering too; integer formats cannot be.
const TEXTURE_FORMATS: Array<
  [name: string, use: string, in3d: boolean, filters: boolean]
> = [
  ['R8', 'labelmaps, 8-bit', true, true],
  ['RG8', '2-channel', false, true],
  ['RGBA8', 'color images', true, true],
  ['R16_SNORM (norm16)', 'signed 16-bit (CT)', true, true],
  ['R16 (norm16)', 'unsigned 16-bit (MR)', true, true],
  ['RGBA16 (norm16)', '16-bit color', false, true],
  ['R16F (half float data)', '16-bit fallback', true, true],
  ['R16F (float data)', '16-bit from float32', false, true],
  ['R32F', 'float (PET/scaled)', true, true],
  ['RG32F', '2-channel float', false, true],
  ['RGBA32F', 'color float, LUTs', false, true],
  ['R16I', 'exact signed 16-bit', true, false],
  ['R16UI', 'exact unsigned 16-bit', false, false],
];
const shortFormat = (name: string) =>
  name.replace(' (norm16)', '').replace(' float data)', ')');

oneOf(
  'TEX_FORMAT',
  TEXTURE_FORMATS.map(([name]) => name)
);
listOf('TEX_FORMATS', 'TEX_FORMAT', ', ', 13);
oneOf(
  'TEX_SHORT',
  TEXTURE_FORMATS.map(([name]) => shortFormat(name))
);
listOf('TEX_SHORTS', 'TEX_SHORT', ', ', 13);
/** The reads of a format, in the order the check makes them. */
const FORMAT_READS = [
  'upload',
  'stored',
  'texelFetch',
  'texture()',
  'via RGBA8',
  'texImage via RGBA8',
];
/** The reads of a format with LINEAR filtering, after the others. */
const LINEAR_READS = ['LINEAR', 'LINEAR via RGBA8'];
oneOf('EXT', [
  'EXT_texture_norm16',
  'OES_texture_float_linear',
  'EXT_color_buffer_float',
  'EXT_color_buffer_half_float',
  'EXT_float_blend',
  'EXT_texture_filter_anisotropic',
  'WEBGL_debug_renderer_info',
  'WEBGL_lose_context',
  'EXT_disjoint_timer_query_webgl2',
  'KHR_parallel_shader_compile',
]);
listOf('EXTS', 'EXT', ', ', 10);
oneOf('STEP_NAME', [...FORMAT_READS, ...LINEAR_READS]);
listOf('NUMS3', 'NUM', ', ', 3);
rule('SHORT_LIST', '[{NUMS3}]');
rule('MISMATCH', 'read {SHORT_LIST} for {SHORT_LIST}');
rule(
  'STEP_DETAIL',
  'ok',
  'right',
  'right (mid {NUM})',
  'right (8-bit read)',
  '{UINT}/{UINT} wrong: {MISMATCH}',
  '{UINT}/{UINT} wrong: {MISMATCH} (8-bit read)',
  '{UINT}/{UINT} wrong: {MISMATCH} without {EXT}',
  'refused: {GLERR}',
  'not read (not renderable)',
  'not read: framebuffer {FBSTATUS}',
  'not read: {GLERR}',
  'not filterable (needs {EXT}), read 0',
  'filters without {EXT}',
  'read 0: LINEAR refused, the texture is incomplete',
  '{ERR}'
);
rule('STEP', '{STEP_NAME} {STEP_DETAIL}');
listOf('STEPS', 'STEP', '; ', 10);
oneOf('FORMAT_CAUSE', [
  'upload refused',
  'probe threw',
  'no readback path works',
  'sampling wrong, stored values right',
  'upload stores wrong values',
  'every read wrong',
  'texStorage upload reads wrong, texImage right',
  'texImage upload reads wrong, texStorage right',
  "RGBA32UI reads wrong, RGBA8 (Cornerstone's way) right",
  'reads disagree, cannot tell',
  'framebuffer read wrong, sampling right',
  'LINEAR wrong',
  "LINEAR via RGBA32UI wrong, via RGBA8 (Cornerstone's way) right",
  'LINEAR reads disagree, cannot tell',
]);
rule(
  'TRIAL_EVIDENCE',
  '{GLERR}',
  '{ERR}',
  '{MISMATCH}',
  'stored {MISMATCH}',
  'stored {ERR}',
  'upload refused: {GLERR}',
  'texImage upload refused: {GLERR}',
  'read 0 for {SHORT_LIST}: LINEAR refused'
);
rule(
  'BROKEN_PATH',
  'RGBA32UI {WORD_READ}',
  'RGBA8 {WORD_READ}',
  'RGBA32F {FLOAT_READ}'
);
listOf('BROKEN_PATHS', 'BROKEN_PATH', '; ', 3);

/** The words of the 2D or 3D format check. */
function formatWords(dimension: '2D' | '3D'): CheckWords {
  return {
    verdicts: [
      ['context lost during {TEX_FORMAT}', ['failed']],
      ['{UINT}/{UINT} failed: {TEX_FORMATS}', ['failed']],
      ['{UINT}/{UINT} unclear: {TEX_FORMATS}', ['warning']],
      // In 2D, a readback path that misreads warns too.
      [
        '{UINT} formats ok',
        dimension === '2D' ? ['passed', 'warning'] : ['passed'],
      ],
    ],
    // A context lost during a format says so in the summary alone.
    quiet: ['failed'],
    summary: [
      'context lost during {TEX_FORMAT}',
      '{UINT}/{UINT} failed: {TEX_FORMATS}',
      '{UINT}/{UINT} unclear: {TEX_FORMATS}',
      '{UINT} formats ok',
    ],
    rows: [
      STATE_ROW,
      ...READBACK_ROWS,
      ...TEXTURE_FORMATS.filter(([, , in3d]) => dimension === '2D' || in3d).map(
        ([name, use]): [string, string[]] => [
          `${name}: ${use}`,
          ['not available (no EXT_texture_norm16)', '{STEPS}'],
        ]
      ),
    ],
    // A format that failed fails without filtering, or reads right without
    // filtering and wrong only with it; the check runs before Cornerstone
    // starts, so it says nothing of what Cornerstone draws.
    warnings: [
      `${dimension} formats that fail even without filtering: {TEX_FORMATS}.`,
      `${dimension} formats that read right without filtering and wrong with linear filtering: {TEX_FORMATS}.`,
      `${dimension} formats the page cannot judge: {TEX_FORMATS}.`,
      'A readback path misreads known words ({BROKEN_PATHS}); the probes judge by the paths that read right.',
    ],
    evidence: [
      '{TEX_SHORTS}: {FORMAT_CAUSE}',
      '{TEX_SHORTS}: {FORMAT_CAUSE}; {TRIAL_EVIDENCE}',
      '{TEX_SHORTS}: {FORMAT_CAUSE}; {TEX_SHORT}: {TRIAL_EVIDENCE}',
      'the WebGL context was lost during {TEX_FORMAT}',
    ],
  };
}

oneOf('TARGET', [
  'RGBA8',
  'R8',
  'RG8',
  'R16 (norm16)',
  'R16F',
  'RGBA16F',
  'R32F',
  'RG32F',
  'RGBA32F',
  'R11F_G11F_B10F',
  'R16I',
  'R16UI',
  'R32I',
  'RGBA32UI',
]);
rule(
  'TARGET_TRY',
  'ok ({NUM})',
  'allocation refused: {GLERR}',
  'not renderable: framebuffer {FBSTATUS}',
  'draw failed: {GLERR}',
  'read refused: {GLERR}',
  'drew {NUM}, read {NUM}; cleared to it, read {NUM}',
  'drew {NUM}, read {NUM}; cleared to it, read read refused: {GLERR}',
  'not renderable without {EXT}',
  '{ERR}'
);
rule(
  'BLEND_TRY',
  'ok (1.5 + 1.5 = 3)',
  'not renderable: framebuffer {FBSTATUS}',
  'blending refused: {GLERR}',
  'read {NUM}, not 3',
  '{ERR}'
);
rule(
  'TARGET_ROW',
  '{TARGET}',
  'RGBA16F blend',
  'RGBA32F blend',
  'Translucency MRT (RGBA16F, R16F, DEPTH32F)',
  'Float render targets'
);
listOf('TARGET_ROWS', 'TARGET_ROW', ', ', 20);
rule(
  'TARGET_VALUE',
  '{TARGET_TRY}',
  '{BLEND_TRY}',
  '{BLEND_TRY} (no EXT_float_blend; expected)',
  'complete',
  'framebuffer {FBSTATUS}',
  'EXT_color_buffer_float missing'
);

// The 3D texture sizes (textureChecks.ts).
rule(
  'VOLUME_TRY',
  'ok',
  'context lost at the allocation',
  'context lost at the upload',
  'context lost at the draw',
  'allocation failed: {GLERR}',
  'upload failed: {GLERR}',
  'draw failed: {GLERR}',
  'read {NUM}, not {NUM}',
  '{ERR}'
);
rule(
  'SIZE3D_ROW',
  'Control: R8 4 x 4 x 4',
  'Control: R16F 4 x 4 x 4',
  'R8 depth {UINT} (limit)',
  'R8 width {UINT} (limit)',
  'R16F {UINT} x {UINT} x {UINT} ({MB})'
);
rule(
  'SIZE3D_VALUE',
  '{VOLUME_TRY}',
  'skipped (above {MB} cap)',
  'skipped (deeper than {UINT})',
  'skipped: time',
  'skipped (after {MB} failed)'
);

// The quirks (quirkChecks.ts).
oneOf('WAY', ['RGBA32F', 'RGBA8 bytes']);
oneOf('ANY_WAY', ['RGBA32UI', 'RGBA32F', 'RGBA8 bytes']);
const READBACK_CHECK_ROW: [string, string[]] = [
  'Readback check (known words)',
  [
    'RGBA32UI {WORD_READ}; RGBA8 {WORD_READ}',
    'RGBA32UI {WORD_READ}; RGBA8 {WORD_READ}; RGBA32F {FLOAT_READ}',
  ],
];

/** The warning of a result that no readback, or only one, reads right. */
const unjudged = (what: string) => [
  `No readback path read known words right, so the page cannot judge ${what}.`,
  `${what} reads right one way and wrong the other, so the page cannot tell which is at fault.`,
];

oneOf('LAYOUT', [
  'A: interleaved pos+uv, stride 20, uv @12, 120 B (vtk.js)',
  'B: A + 256 B padding',
  'C: separate pos and uv buffers (@0)',
  'D: pos only (120 B), uv from shader',
  'E: interleaved uv+pos, uv @0, pos @8, stride 20, 120 B',
]);
oneOf('LAYOUT_LETTER', ['A', 'B', 'C', 'D', 'E']);
oneOf('OK_FAIL', ['ok', 'fail']);
rule('LAYOUT_RESULT', 'ok', '{UINT}/{UINT} px wrong ({UINT} above diagonal)');
oneOf('VERTEX_END', [
  'reads all vertices',
  'drops last vertex; padding fixes it',
  'padding not enough; needs uv from position',
  'fails even with padding or shader uv',
]);
rule(
  'VERTEX_VERDICT',
  'A {OK_FAIL}, B {OK_FAIL}, C {OK_FAIL}, D {OK_FAIL}, E {OK_FAIL}: {VERTEX_END}'
);
oneOf('JUDGED', ['right', 'wrong', 'unclear', 'unread']);
oneOf('UNJUDGED', ['unclear', 'unread']);
oneOf('SPECIAL', ['NaN', '+Inf', '-Inf']);
rule('SPECIAL_CHANGE', '{SPECIAL} reads as {NUM}');
listOf('SPECIAL_CHANGES', 'SPECIAL_CHANGE', ', ', 5);
rule(
  'NAMED_CHANGE',
  'R32F {SPECIAL_CHANGES}',
  'R16F {SPECIAL_CHANGES}',
  'R32F {SPECIAL_CHANGES}; R16F {SPECIAL_CHANGES}'
);
rule('SECOND_CHANGE', '{WAY}: {SPECIAL_CHANGES}', '{WAY}: right');
rule('X_MISS', 'x {UINT}: read {NUM}, not {NUM}');
listOf('X_MISSES', 'X_MISS', '; ', 3);
rule('X_WORDS', 'exact', '{UINT} wrong; {X_MISSES}');
rule(
  'DERIVATIVE_MISS',
  'pixel ({UINT}, {UINT}): dFdx {NUM}, dFdy {NUM}, not {NUM}',
  'pixel ({UINT}, {UINT}): dFdx {NUM}, not {NUM}'
);
rule(
  'DERIVATIVE_WORDS',
  '{UINT}/{UINT} px wrong; {DERIVATIVE_MISS}',
  'ok ({UINT} drawn px)'
);
oneOf('UNPACK_CASE', [
  ...[1, 3, 5, 255].flatMap((width) =>
    [1, 4].map((alignment) => `R8, width ${width}, alignment ${alignment}`)
  ),
  'R16, width 3, alignment 2',
  'R16, width 3, alignment 4',
  'RGB8, width 5, alignment 1',
]);
listOf('UNPACK_CASES', 'UNPACK_CASE', '; ', 11);
rule('TEXEL_MISS', '({UINT}, {UINT}): read {NUM}, not {NUM}');
listOf('TEXEL_MISSES', 'TEXEL_MISS', '; ', 3);
rule(
  'STORED_WORDS',
  'not read (framebuffer {FBSTATUS})',
  'not read ({GLERR})',
  'the texture holds wrong values',
  'the texture holds the right values'
);
oneOf('UNPACK_CAUSE', [
  'an upload is refused',
  'the upload stores wrong values',
  'sampling reads wrong values; the texture holds the right ones',
  'the values read wrong',
  'the probe threw',
]);
listOf('UNPACK_CAUSES', 'UNPACK_CAUSE', '; ', 5);
rule('LARGE_MISS', '{NUM}: read {NUM}, not {NUM}');
listOf('LARGE_MISSES', 'LARGE_MISS', '; ', 3);
rule('LARGE_WORDS', 'exact', '{LARGE_MISSES}');
/** Bits of a filter's weight, from a GL read: below 0 when it reads far off. */
source('FILTER_BITS', '-?(?:0|[1-9]\\d{0,2})|-Infinity');
rule(
  'FILTER_WORDS',
  '~{FILTER_BITS} bits (max err {NUM} over 0..{UINT}, at t {NUM}: read {NUM}, not {NUM})'
);
oneOf('CONTEXT_STEP', [
  'Draws before',
  'Lost',
  'Restored',
  'Draws after',
  'Loss and restore',
]);
listOf('CONTEXT_STEPS', 'CONTEXT_STEP', ', ', 5);
rule(
  'CONTEXT_MEANING',
  'the new context does not draw',
  'the context was not lost when asked',
  'a lost context does not come back, so after a GPU reset the page must be reloaded',
  'the restored context does not draw',
  'loss and restore failed: {ERR}'
);
listOf('CONTEXT_MEANINGS', 'CONTEXT_MEANING', '; ', 5);

// The checks of Cornerstone (cornerstoneChecks.ts).
oneOf('RESLICE', ['none', 'gather', 'resample', 'texture3d']);
oneOf('DRAW', ['webgl', 'canvas']);
oneOf('PLAN_REASON', [
  'slab',
  'slabWork',
  'texture2d',
  'texture3d',
  'notSampled',
  'floatFilter',
  'textureSize',
  'textureReduced',
  'textureFailed',
  'slabTooLarge',
  'pinned',
  'noWebGL',
  'contextLost',
]);
rule('PLAN', '{RESLICE}/{DRAW}', '{RESLICE}/{DRAW} ({PLAN_REASON})');
listOf('PLANS', 'PLAN', ', ', 16);
rule('BACKENDS', '{DRAW}', '{DRAW}, {DRAW}', 'nothing drawn');
oneOf('VERDICT', ['match', 'weak', 'mismatch', 'blank', 'flat', 'noCanvas']);
// A picture check's numbers as `checkPicture` rounds them: the correlation
// and the labelmap's overlap to three places, the mean error to one.
source(
  'PICTURE_WORDS',
  `(?:${RULES.VERDICT})` +
    maybe(`, correlation (?:${RULES.CORR3})`) +
    maybe(`, mean error (?:${RULES.R1})`) +
    maybe(`, labelmap overlap (?:${RULES.CORR3})`)
);
rule(
  'PICTURE_ROW',
  '{PICTURE_WORDS}; {PLANS}; draw {MS}',
  '{PICTURE_WORDS}; {PLANS}; no draw',
  '{PICTURE_WORDS}; ; draw {MS}',
  '{PICTURE_WORDS}; ; no draw'
);
source(
  'SHORT_PICTURE',
  `(?:${RULES.VERDICT})` +
    maybe(` (?:${RULES.CORR3})`) +
    maybe(`, mean error (?:${RULES.R1})`) +
    maybe(`, overlap (?:${RULES.CORR3})`)
);
rule('PARITY', 'corr {CORR3}, mean diff {R1}/255, {PERCENT}% >16 apart');

/** The words of a check of pictures, by `outcomeOf` in cornerstoneChecks. */
function pictureWords(
  what: string,
  labels: string[],
  extra: Partial<CheckWords> = {}
): CheckWords {
  const name = `ROW_${what.toUpperCase().replace(/\W+/g, '_')}`;

  rule(name, ...labels);
  listOf(`${name}_LIST`, name, ', ', labels.length + 2);

  return {
    statuses: ['passed', 'failed'],
    summary: [
      `{UINT}/{UINT} failed: {${name}_LIST}`,
      ...[1, 2, 3].map((count) =>
        Array.from(
          { length: count },
          () => `{${name}}: {SHORT_PICTURE_OR_PARITY}`
        ).join('; ')
      ),
      ...(extra.summary ?? []),
    ],
    rows: extra.rows ?? labels.map((label) => [label, ['{PICTURE_ROW}']]),
    warnings: [
      `${what}: {${name}} failed ({PICTURE_ROW}).`,
      `${what}: {${name}} failed ({PARITY}).`,
      ...(extra.warnings ?? []),
    ],
  };
}

rule('SHORT_PICTURE_OR_PARITY', '{SHORT_PICTURE}', '{PARITY}');
oneOf('BACKEND_ASKED', ['auto', 'gpu', 'cpu']);
rule(
  'WHY',
  "pinned '{BACKEND_ASKED}'",
  "pinned '{BACKEND_ASKED}' (?cpu=1)",
  'auto -> CPU (no WebGL2)',
  'auto -> CPU (WebGL blocked after crash)',
  'auto -> GPU',
  'auto -> GPU (software)'
);
/** The speed of a GPU preset of Cornerstone, a whole number. */
source('GPU_SPEED', '0|[1-9]\\d{0,2}');
oneOf('PRESET', [
  'auto',
  'low-tablet',
  'low',
  'medium',
  'high',
  'high-texture-4096',
]);
rule(
  'GPU_SETTINGS',
  'id {PRESET}, maxTextureEdge {UINT}, textureMemory {WHOLE_MB}, speed {GPU_SPEED}'
);
oneOf('LIMIT_SOURCE', ['hardConfig', 'hardUser', 'user', 'config', 'start']);
oneOf('CS_FORMAT', [
  'norm16 (R16_SNORM)',
  'norm16 linear',
  'unorm16 (R16)',
  'unorm16 linear',
  'float (R32F)',
  'float linear',
  'half float (R16F)',
  'half float linear',
]);
/**
 * The four 3D formats that Cornerstone's own probe tests and its init
 * compares with the page's 3D format check: the format as the check names
 * it shortly, and the flags of Cornerstone's profile that say whether its
 * probe read it right without filtering and with linear filtering.
 */
export const PROBE_PAIRS: ReadonlyArray<
  readonly [format: string, flag: string, linearFlag: string]
> = [
  ['R16_SNORM', 'norm16', 'norm16Linear'],
  ['R16', 'unorm16', 'unorm16Linear'],
  ['R16F (half)', 'halfFloat', 'halfFloatLinear'],
  ['R32F', 'float', 'floatLinear'],
];
oneOf(
  'PROBE_FORMAT',
  PROBE_PAIRS.map(([format]) => format)
);
oneOf(
  'PROBE_FLAG',
  PROBE_PAIRS.map(([, flag]) => flag)
);
rule(
  'PAGE_VERDICT',
  'passed',
  'warning',
  'failed',
  'warning: {FORMAT_CAUSE}',
  'failed: {FORMAT_CAUSE}'
);
const PROBE_FORMATS = PROBE_PAIRS.map(([format]) => format);
const PAGE_VERDICT = new RegExp(`^(?:${RULES.PAGE_VERDICT})$`);

/**
 * The page's verdicts of the 3D formats that Cornerstone's own probe tests,
 * which its init compares, from the 3D format check's verdicts of every
 * format: only those four, each in the words the check gives it. Undefined
 * for none.
 */
export function probeVerdictsOf(
  value: unknown
): Record<string, string> | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const verdicts = Object.fromEntries(
    PROBE_FORMATS.filter((name) => {
      const verdict = Object.hasOwn(value, name) ? value[name] : undefined;

      return (
        typeof verdict === 'string' &&
        verdict.length <= 120 &&
        PAGE_VERDICT.test(verdict)
      );
    }).map((name) => [name, value[name] as string])
  );

  return Object.keys(verdicts).length ? verdicts : undefined;
}

/**
 * A format whose reads without filtering both probes find right, and whose
 * linear filtering both find wrong: the page's check failed it for LINEAR
 * alone, and Cornerstone's probe did not pass it with linear filtering.
 * Each format with its own two flags.
 */
export const probeAgreement = (
  format: string,
  flag: string,
  linearFlag: string
) =>
  `${format}: both read it right without filtering and wrong with linear filtering (${flag}, ${linearFlag})`;

/**
 * A format that both probes read right without filtering, where
 * Cornerstone's probe finds its linear filtering working and the page's
 * check reads it wrong: a real disagreement, of linear filtering.
 */
export const probeLinearDisagreement = (format: string, linearFlag: string) =>
  `${format}: Cornerstone's probe finds its linear filtering working (${linearFlag}), the page's failed: LINEAR wrong`;

rule(
  'PROBE_DIFFER',
  "{PROBE_FORMAT}: Cornerstone's probe finds it working ({PROBE_FLAG}), the page's {PAGE_VERDICT}",
  "{PROBE_FORMAT}: Cornerstone's probe does not use it ({PROBE_FLAG}), the page's {PAGE_VERDICT}",
  ...PROBE_PAIRS.map(([format, , linearFlag]) =>
    probeLinearDisagreement(format, linearFlag)
  )
);
listOf('PROBE_DIFFERS', 'PROBE_DIFFER', '; ', 4);
rule(
  'PROBE_AGREE',
  ...PROBE_PAIRS.map(([format, flag, linearFlag]) =>
    probeAgreement(format, flag, linearFlag)
  )
);
listOf('PROBE_AGREES', 'PROBE_AGREE', '; ', 4);
oneOf('DATA_TYPE', ['Int16', 'Uint16', 'Float32']);
listOf('DATA_TYPES', 'DATA_TYPE', ', ', 3);
oneOf('TEXTURE_NAME', ['R16_SNORM', 'R16', 'R32F', 'R16F', 'R8', 'unknown']);
listOf('TEXTURE_NAMES', 'TEXTURE_NAME', ', ', 3);
rule('DATA_TEXTURE', '{DATA_TYPE} {TEXTURE_NAME}');
listOf('DATA_TEXTURES', 'DATA_TEXTURE', ', ', 3);
oneOf('FILTER', ['linear', 'nearest']);
oneOf('GPU_KIND', ['texture', 'canvas', 'renderBuffer', 'context']);
rule('KIND_MB', '{GPU_KIND} {MB}');
listOf('KINDS_MB', 'KIND_MB', ', ', 4);
rule('LEDGER', '{MB} ({KINDS_MB})', '{MB} (unknown)', '{MB} ()');
oneOf('ENGINE_LABEL', [
  'planar viewports',
  'oblique planes',
  'MIPs',
  'labelmap',
  'fusion',
  '3D viewport',
  'surface',
  'context loss',
  'draw benchmarks',
]);
rule('SCROLL_PANE', '{BACKENDS}', 'CPU');
rule(
  'STEP_TIMES',
  'median {MS}, p95 {MS}, max {MS}',
  'median {MS}, p95 {MS}, max {MS}, {UINT} missed'
);
rule(
  'DRAW_SPEED',
  'Scroll {SCROLL_PANE}: median {MS}',
  'MIP turn {SCROLL_PANE}: median {MS}'
);
listOf('DRAW_SPEEDS', 'DRAW_SPEED', '; ', 4);

// The decoders (decodeChecks.ts).
oneOf(
  'SYNTAX',
  Object.values(SYNTAX_GROUPS)
    .flat()
    .map((syntax) => syntax.name)
);
listOf('SYNTAXES', 'SYNTAX', ', ', 20);
oneOf(
  'SYNTAX_ROW',
  [REFERENCE_SYNTAX, ...Object.values(SYNTAX_GROUPS).flat()].map(
    (syntax) => `${syntax.name} (${syntax.uid})`
  )
);
oneOf(
  'SYNTAX_SHORT',
  Object.values(SYNTAX_GROUPS)
    .flat()
    .map((syntax) => syntax.short ?? syntax.name)
);
rule('FAILURE', 'HTTP {UINT}', 'HTTP error', '{ERR}');
rule(
  'DECODE_VALUE',
  'exact match',
  '{UINT}/{UINT} px differ (max {NUM})',
  'lossy (corr {CORR4})'
);
rule('DECODE_TIMES', 'decode {MS}, total {MS}', 'total {MS}');
rule(
  'SYNTAX_RESULT',
  'skipped: time',
  'download failed: {FAILURE}',
  'failed: {FAILURE}',
  '{DECODE_VALUE}; {DECODE_TIMES}; {UINT} KB'
);
rule('DECODE_SPEED', '{SYNTAX_SHORT} {MS}');
listOf('DECODE_SPEEDS', 'DECODE_SPEED', ', ', 8);

/** The words of a check of a group of transfer syntaxes. */
const decodeWords = (): CheckWords => ({
  // Without the reference or any download, the check skips (`CHECK_SKIPS`).
  summary: ['{UINT} failed: {SYNTAXES}', '{UINT}/{UINT} ok'],
  statuses: ['passed', 'failed'],
  rows: [['{SYNTAX_ROW}', ['{SYNTAX_RESULT}']]],
  warnings: [
    '{SYNTAX} does not decode: {FAILURE}.',
    '{SYNTAX} decodes with {UINT} of {UINT} values unlike the uncompressed image (largest difference {NUM}).',
    '{SYNTAX} decodes with a correlation of {CORR4} to the uncompressed image, under 0.98.',
  ],
  evidence: ['{SYNTAX_ROW}: {SYNTAX_RESULT}'],
});

// The scenes of the rendering check, in frames of the page.
oneOf('SCENE_STATUS', ['rendered', 'partial', 'failed', 'stopped', 'skipped']);
/** The stages of a scene, as its frame marks them; then `finished: <status>`. */
export const SCENE_STAGES = [
  'start',
  'init',
  'self-test',
  'metadata',
  'mount',
  'first picture',
  'loading',
  'labelmap',
  'DICOM SEG',
  'settle',
  'check',
  'SEG places',
  'scroll',
  'reformat',
  'rotate MIP',
] as const;
rule('STAGE', ...SCENE_STAGES, 'finished: {SCENE_STATUS}');
source(
  'MARK',
  `(?:${RULES.STAGE})` +
    maybe(', \\d{1,6} of \\d{1,6} images') +
    maybe(`, image cache (?:${RULES.MB})`)
);
source(
  'TIMES',
  maybe(`metadata (?:${RULES.MS}), `) +
    maybe(`first picture (?:${RULES.MS}), `) +
    maybe(`loaded (?:${RULES.MS}), `) +
    maybe(`self-test (?:${RULES.MS}), `) +
    `whole (?:${RULES.MS})`
);
// A scene's step times in whole ms, as its frame rounds them.
source(
  'STEP_MEDIANS',
  any(
    'none',
    `scroll (?:${RULES.WHOLE_MS}) ms` +
      maybe(`, oblique (?:${RULES.WHOLE_MS}) ms`) +
      maybe(`, MIP turn (?:${RULES.WHOLE_MS}) ms`),
    `oblique (?:${RULES.WHOLE_MS}) ms` +
      maybe(`, MIP turn (?:${RULES.WHOLE_MS}) ms`),
    `MIP turn (?:${RULES.WHOLE_MS}) ms`
  )
);
rule('PANE_CHECK', '{VERDICT}', '{VERDICT} {CORR3}', 'no check');
rule(
  'PANE_VALUE',
  '{PANE_CHECK}',
  '{PANE_CHECK}; oblique {VERDICT}',
  '{PANE_CHECK}; oblique {VERDICT} {CORR3}'
);

// Devices, workers, APIs and WebGL (deviceChecks.ts, webglChecks.ts).
rule(
  'ISOLATION_CAUSE',
  'the headers could not be read ({ERR})',
  'the server sent Cross-Origin-Opener-Policy not at all, not same-origin',
  'the server sent Cross-Origin-Opener-Policy with another value, not same-origin',
  'the server sent Cross-Origin-Embedder-Policy not at all, not require-corp',
  'the server sent Cross-Origin-Embedder-Policy with another value, not require-corp',
  'the headers are right, so the browser or a frame around the page keeps it from isolation'
);
oneOf('WORKER_ROW', [
  'Worker',
  'Module worker',
  'Worker OffscreenCanvas 2D',
  'Worker WebGL2',
  'SharedArrayBuffer in worker',
  'BroadcastChannel',
  'structuredClone transfer',
]);
listOf('WORKER_ROWS', 'WORKER_ROW', ', ', 7);
source('PIXEL', '\\d{1,3}|NaN');
listOf('PIXELS', 'PIXEL', ', ', 4);
rule(
  'WORKER_VALUE',
  'answered',
  'ok: rgba({PIXELS})',
  'not available',
  'no WebGL2 in worker',
  'ok (worker wrote, page read)',
  'delivered',
  'got another message',
  'ok',
  '{ERR}'
);
oneOf('API_ROW', [
  'createImageBitmap (PNG)',
  'CompressionStream deflate',
  'CompressionStream deflate-raw',
  'IndexedDB',
  'localStorage',
  'OffscreenCanvas (main thread)',
]);
rule(
  'API_VALUE',
  'ok',
  '{UINT} B -> {UINT} B -> ok',
  '2D and WebGL2',
  '2D only',
  'no',
  '{ERR}'
);
rule(
  'REFUSAL',
  'the browser gave no reason',
  'the browser blocked WebGL',
  'the browser refused it',
  '{ERR}'
);
oneOf('WEBGL_LIMIT', [
  'MAX_TEXTURE_SIZE',
  'MAX_3D_TEXTURE_SIZE',
  'MAX_ARRAY_TEXTURE_LAYERS',
  'MAX_RENDERBUFFER_SIZE',
  'MAX_VIEWPORT_DIMS',
  'MAX_TEXTURE_IMAGE_UNITS',
  'MAX_SAMPLES',
  'MAX_DRAW_BUFFERS',
  'MAX_COLOR_ATTACHMENTS',
  'IMPLEMENTATION_COLOR_READ_FORMAT',
  'IMPLEMENTATION_COLOR_READ_TYPE',
]);
rule('LIMIT_VALUE', '{UINT}', '{UINT} x {UINT}', 'unknown', '{ERR}');
/** A texture size as the summary gives it: a number, or NaN for none. */
rule('TEX_LIMIT', '{TEX_SIZE}', 'NaN');
oneOf(
  'PRECISION_TYPE',
  ['vertex', 'fragment'].flatMap((shader) =>
    [
      'high float',
      'medium float',
      'low float',
      'high int',
      'medium int',
      'low int',
    ].map((type) => `${shader} ${type}`)
  )
);
rule('UPLOAD_RATE', '{UINT} MB/s', 'Infinity MB/s');
listOf('UPLOAD_RATES', 'UPLOAD_RATE', ', ', 3);
rule('UPLOAD', '{MB} in {UINT} ms: {UPLOAD_RATE}');
/** A version of Cornerstone3D: a release, or a prerelease of the project. */
source(
  'VERSION',
  '\\d{1,3}\\.\\d{1,3}\\.\\d{1,4}(?:-(?:alpha|beta|rc|next|canary)(?:\\.\\d{1,10}){1,2})?'
);

source(
  'DEVICE_LINE',
  maybe(`(?:${RULES.MODEL}); `) +
    maybe(`(?:${RULES.SYSTEM}); `) +
    maybe(`(?:${RULES.BROWSER}); `) +
    `(?:no WebGL2|${RULES.GPU_LINE})` +
    maybe(`; pixel ratio (?:${RULES.QUARTER})`)
);

/** The words of each check, by its id; a scene's come from its catalog. */
const CHECK_WORDS: Record<string, CheckWords> = {
  'device.browser': {
    summary: [
      '{BROWSER}, {PROCESSORS} logical processors',
      '{BROWSER}, {MODEL}, {PROCESSORS} logical processors',
      '{BROWSER}, {PROCESSORS} logical processors, {MEMORY_GB} GB',
      '{BROWSER}, {MODEL}, {PROCESSORS} logical processors, {MEMORY_GB} GB',
    ],
    rows: [
      ['Browser', ['{BROWSER}']],
      ['System', ['{SYSTEM}', 'unknown']],
      ['Model reported by browser', ['{MODEL}', 'not reported']],
      ['Embedded browser', ['yes']],
      ['Logical processors reported', ['{PROCESSORS}']],
      ['Device memory', ['{MEMORY_GB} GB (browser rounded)', 'not reported']],
      ['JS heap limit', ['{HEAP_MB}', 'not reported']],
    ],
    statuses: ['passed'],
  },
  'device.screen': {
    summary: [
      'pixel ratio {QUARTER}, srgb',
      'pixel ratio {QUARTER}, p3',
      'pixel ratio {QUARTER}, rec2020',
      'pixel ratio {QUARTER}, unknown gamut',
    ],
    rows: [
      ['Pixel ratio', ['{QUARTER} (rounded to 0.25)']],
      ['Color depth', ['{COLOR_DEPTH} bits']],
      ['Color gamut', ['srgb', 'p3', 'rec2020', 'unknown']],
      ['HDR', ['{YESNO}']],
      ['HDR video', ['{YESNO}']],
    ],
    statuses: ['passed'],
  },
  'device.isolation': {
    summary: ['isolated {YESNO}, shared memory {YESNO}'],
    rows: [
      ['Cross-origin isolated', ['{YESNO}']],
      ['SharedArrayBuffer', ['{YESNO}']],
      ['Secure context', ['{YESNO}']],
      ['Tab previously discarded', ['{YESNO}']],
      [
        'Cross-Origin-Opener-Policy sent',
        ['expected', 'missing', 'other', 'not read: {ERR}'],
      ],
      [
        'Cross-Origin-Embedder-Policy sent',
        ['expected', 'missing', 'other', 'not read: {ERR}'],
      ],
    ],
    warnings: [
      'Page is not cross-origin isolated: {ISOLATION_CAUSE}. SharedArrayBuffer, multi-threaded decoding, and page memory measurement are disabled.',
    ],
    statuses: ['passed', 'warning'],
  },
  'js.wasm': {
    summary: ['{UINT}/{UINT} features; SIMD {YESNO}', 'no WebAssembly'],
    verdicts: [
      ['no WebAssembly', ['failed']],
      ['{UINT}/{UINT} features; SIMD yes', ['passed']],
      ['{UINT}/{UINT} features; SIMD no', ['warning']],
    ],
    rows: [
      [
        'SIMD (128-bit)',
        ['yes (volume reslicer and codecs)', 'no (volume reslicer and codecs)'],
      ],
      [
        'Threads (shared memory and atomics)',
        [
          'yes (multi-threaded codecs, needs isolation)',
          'no (multi-threaded codecs, needs isolation)',
        ],
      ],
      ['Shared memory', ['yes', 'no (needs isolation)']],
      ['Streaming compile', ['{YESNO}']],
    ],
    warnings: [
      'WebAssembly unavailable; codecs and reslicer cannot run.',
      'WebAssembly SIMD unavailable; reslicer and codecs use slower paths.',
    ],
  },
  'js.workers': {
    summary: ['{UINT}/{UINT} failed: {WORKER_ROWS}', '{UINT}/{UINT} ok'],
    verdicts: [
      ['{UINT}/{UINT} ok', ['passed']],
      ['{UINT}/{UINT} failed: {WORKER_ROWS}', ['warning', 'failed']],
    ],
    // A worker feature other than the workers that fails warns of nothing.
    quiet: ['warning'],
    rows: [['{WORKER_ROW}', ['{WORKER_VALUE}']]],
    warnings: [
      'Workers failed to start; Cornerstone decodes images in workers.',
    ],
  },
  'js.apis': {
    summary: ['{UINT}/{UINT} available'],
    statuses: ['passed', 'warning'],
    rows: [['{API_ROW}', ['{API_VALUE}']]],
    warnings: [
      'createImageBitmap (PNG) failed: {ERR}.',
      'IndexedDB failed: {ERR}.',
      'localStorage failed: {ERR}.',
    ],
  },
  'webgl.contexts': {
    summary: ['no WebGL2 (CPU fallback)', '{GPU_LINE}', 'WebGL2'],
    rows: [
      ['WebGL2', ['{WEBGL_VERSION}', 'not available: {REFUSAL}']],
      ['WebGL 1', ['{YESNO}']],
      ['Shading language', ['{GLSL_VERSION}']],
      ['Renderer', ['{GPU_LINE}', 'hidden']],
      ['Software rasterizer', ['yes (slow)', 'no']],
      ['Major performance caveat', ['no', 'yes (slow GPU)', '{ERR}']],
    ],
    warnings: [
      'WebGL2 unavailable ({REFUSAL}). Planar viewports use CPU; 3D viewports disabled.',
      'WebGL uses software rendering ({GPU_LINE}); drawing will be slow.',
    ],
  },
  'webgl.limits': {
    summary: [
      '2D {TEX_LIMIT}, 3D {TEX_LIMIT}, layers {LIMIT_VALUE}, samples {LIMIT_VALUE}',
    ],
    statuses: ['passed', 'warning'],
    rows: [
      // The two sizes the facts keep, in the facts' range.
      ['MAX_TEXTURE_SIZE', ['{TEX_SIZE}', 'unknown', '{ERR}']],
      ['MAX_3D_TEXTURE_SIZE', ['{TEX_SIZE}', 'unknown', '{ERR}']],
      ['{WEBGL_LIMIT}', ['{LIMIT_VALUE}']],
    ],
    warnings: [
      'Max 3D texture is {TEX_SIZE} px/side; larger volumes scale down or use 2D textures.',
      'Max 2D texture is {TEX_SIZE} px/side; larger images scale down.',
    ],
  },
  'webgl.precision': {
    summary: ['fragment highp {BITS} bits'],
    statuses: ['passed', 'warning'],
    tables: [
      {
        title: 'Reported shader precision',
        header: ['Type', 'Range', 'Precision bits'],
        cells: [
          ['{PRECISION_TYPE}'],
          ['2^-{UINT} to 2^{UINT}', 'unknown'],
          ['{BITS}', 'unknown'],
        ],
      },
    ],
    warnings: [
      'Fragment highp float has {BITS} bits; 16-bit data will lose precision.',
    ],
  },
  'webgl.extensions': {
    summary: ['{UINT}/{UINT} of the extensions Cornerstone reads'],
    statuses: ['passed', 'warning'],
    rows: [['{EXT}', ['loaded', 'listed but failed to load', 'not available']]],
    warnings: ['{UINT} WebGL2 extensions listed but failed to load: {EXTS}.'],
  },
  'textures.2d': formatWords('2D'),
  'textures.3d': formatWords('3D'),
  'textures.targets': {
    summary: ['{UINT} failed: {TARGET_ROWS}', '{UINT} targets ok'],
    statuses: ['passed', 'failed'],
    rows: [STATE_ROW, ['{TARGET_ROW}', ['{TARGET_VALUE}']]],
    warnings: [
      'Render targets that do not take or keep a drawn value: {TARGET_ROWS}.',
    ],
    evidence: ['{TARGET_ROW}: {TARGET_VALUE}'],
  },
  'quirks.lastVertex': {
    verdicts: [
      ['reads all vertices', ['passed']],
      ['drops last vertex; padding fixes it', ['warning']],
      ['drops last vertex; padding not enough', ['failed']],
    ],
    summary: [
      'reads all vertices',
      'drops last vertex; padding fixes it',
      'drops last vertex; padding not enough',
    ],
    rows: [
      STATE_ROW,
      ['{LAYOUT}', ['{LAYOUT_RESULT}']],
      ['Verdict', ['{VERTEX_VERDICT}']],
    ],
    warnings: [
      'GPU drops the last vertex of interleaved buffers (Galaxy S24 bug). Padding avoids it; Cornerstone pads its buffers.',
      'GPU drops the last vertex of interleaved buffers and padding does not fix it: {VERTEX_VERDICT}.',
    ],
    evidence: ['{LAYOUT_LETTER}: {LAYOUT_RESULT}'],
  },
  'quirks.shaderMath': {
    verdicts: [
      [
        'highp {BITS} bits, mediump {BITS} bits; product exact',
        ['passed', 'failed'],
      ],
      [
        'highp {BITS} bits, mediump {BITS} bits; product {UNJUDGED}',
        ['warning', 'failed'],
      ],
      ['highp {BITS} bits, mediump {BITS} bits; product wrong', ['failed']],
    ],
    summary: [
      'highp {BITS} bits, mediump {BITS} bits; product exact',
      'highp {BITS} bits, mediump {BITS} bits; product {UNJUDGED}',
      'highp {BITS} bits, mediump {BITS} bits; product wrong',
    ],
    rows: [
      STATE_ROW,
      ['highp smallest step at 1.0', ['2^-{BITS} ({BITS} bits)']],
      [
        'mediump smallest step at 1.0',
        ['2^-{BITS} ({BITS} bits)', '2^-{BITS} ({BITS} bits, lower precision)'],
      ],
      ['highp 4095 x 4097 = 16777215 (RGBA32UI)', ['exact', 'read {NUM}']],
      ['highp 4095 x 4097 = 16777215 ({WAY})', ['exact', 'read {NUM}']],
      READBACK_CHECK_ROW,
    ],
    warnings: [
      'Fragment highp float changes 1.0 only by 2^-{BITS} or more ({BITS} bits, not 24): 16-bit data and coordinates lose precision.',
      'A highp product of two exact floats comes out wrong: highp math loses precision.',
      ...unjudged('The 4095 x 4097 product'),
    ],
    evidence: [
      'highp 1.0 + 2^-k differs from 1.0 up to k = {BITS}; mediump up to k = {BITS}',
      '4095 x 4097 read {NUM} through RGBA32UI and {NUM} through {WAY}, not 16777215',
    ],
  },
  'quirks.nanInf': {
    verdicts: [
      ['0/0 {NUM}; textures keep NaN yes', ['passed']],
      ['0/0 {NUM}; textures keep NaN no', ['warning']],
      ['0/0 {NUM}; textures keep NaN {UNJUDGED}', ['warning']],
    ],
    summary: [
      '0/0 {NUM}; textures keep NaN yes',
      '0/0 {NUM}; textures keep NaN no',
      '0/0 {NUM}; textures keep NaN {UNJUDGED}',
    ],
    statuses: ['passed', 'warning'],
    rows: [
      STATE_ROW,
      ['Shader 0 / 0', ['NaN', '{NUM} (NaN not supported)']],
      ['Shader 1 / 0', ['+Infinity', '{NUM}']],
      ['isnan(0/0)', ['{TF}']],
      ['isinf(1/0)', ['{TF}']],
      ['R32F NaN and infinities (RGBA32UI)', ['{NUM_LIST}']],
      ['R32F NaN and infinities ({WAY})', ['{NUM_LIST}']],
      ['R32F denormal (1e-40)', ['no (flushed to 0)', 'yes ({NUM})']],
      ['R16F half subnormals', ['yes', 'no ({NUM}, {NUM})']],
      ['R16F infinity and NaN (RGBA32UI)', ['{NUM_LIST}']],
      ['R16F infinity and NaN ({WAY})', ['{NUM_LIST}']],
      ['RGBA32F target NaN/inf', ['{NUM_LIST}']],
      READBACK_CHECK_ROW,
    ],
    warnings: [
      'Float textures change NaN or infinity ({NAMED_CHANGE}): float data with such values draws differently.',
      'Float textures change NaN or infinity ({SECOND_CHANGE}): float data with such values draws differently.',
      ...unjudged('NaN and infinity in float textures'),
    ],
    evidence: [
      'RGBA32UI: {NAMED_CHANGE}; {SECOND_CHANGE}',
      'RGBA32UI: right; {SECOND_CHANGE}',
    ],
  },
  'quirks.fragCoord': {
    verdicts: [
      ['{UINT}/{UINT} px off', ['failed']],
      ['exact across {UINT} px', ['passed']],
      ['{UNJUDGED}: the readbacks disagree', ['warning']],
    ],
    summary: [
      '{UINT}/{UINT} px off',
      'exact across {UINT} px',
      '{UNJUDGED}: the readbacks disagree',
    ],
    rows: [
      STATE_ROW,
      ['gl_FragCoord.x ({UINT} px, RGBA32UI)', ['{X_WORDS}']],
      ['gl_FragCoord.x ({UINT} px, {WAY})', ['{X_WORDS}']],
      ['gl_FragCoord.y (row 0)', ['{NUM}']],
      READBACK_CHECK_ROW,
    ],
    warnings: [
      'gl_FragCoord.x is off at {UINT} of {UINT} pixels: shaders that read it place pixels wrong on large canvases.',
      ...unjudged('gl_FragCoord'),
    ],
    evidence: ['RGBA32UI: {X_WORDS}', '{WAY}: {X_WORDS}'],
  },
  'quirks.discard': {
    summary: ['ok', '{UINT}/{UINT} px wrong', '{UNJUDGED}'],
    statuses: ['passed', 'warning'],
    verdicts: [
      ['ok', ['passed']],
      ['{UINT}/{UINT} px wrong', ['warning']],
      ['{UNJUDGED}', ['warning']],
    ],
    rows: [
      STATE_ROW,
      ['dFdx/dFdy after discard (RGBA32UI)', ['{DERIVATIVE_WORDS}']],
      ['dFdx/dFdy after discard ({WAY})', ['{DERIVATIVE_WORDS}']],
      ['dFdx/dFdy, no discard ({ANY_WAY})', ['{DERIVATIVE_WORDS}']],
      READBACK_CHECK_ROW,
    ],
    warnings: [
      'Derivatives next to discarded pixels are wrong, and right without the discard: shaders using dFdx/dFdy after discard (smooth edges) may draw seams.',
      'dFdx/dFdy are wrong even without a discard: shaders that use derivatives draw wrong here.',
      ...unjudged('Derivatives after discard'),
    ],
    evidence: [
      'after discard: RGBA32UI {DERIVATIVE_WORDS}; {WAY} {DERIVATIVE_WORDS}',
      'no discard: {DERIVATIVE_WORDS}',
    ],
  },
  'quirks.unpack': {
    summary: ['{UINT}/{UINT} failed', '{UINT} cases ok'],
    statuses: ['passed', 'failed'],
    rows: [
      STATE_ROW,
      [
        '{UNPACK_CASE}',
        [
          'ok',
          'upload refused: {GLERR}',
          '{UINT} values wrong; {TEXEL_MISSES}; {STORED_WORDS}',
          '{ERR}',
        ],
      ],
    ],
    warnings: [
      'Odd-width uploads read wrong ({UNPACK_CASES}): {UNPACK_CAUSES}. Images of such widths may draw sheared.',
    ],
    evidence: [
      '{UNPACK_CASE}: upload refused: {GLERR}',
      '{UNPACK_CASE}: {TEXEL_MISSES}; {STORED_WORDS}',
      '{UNPACK_CASE}: {ERR}',
    ],
  },
  'quirks.floatTextures': {
    summary: [
      'large values exact; filter ~{FILTER_BITS} bits',
      'large values changed; filter ~{FILTER_BITS} bits',
      'large values {UNJUDGED}; filter ~{FILTER_BITS} bits',
    ],
    statuses: ['passed', 'warning'],
    rows: [
      STATE_ROW,
      ['R32F large values (RGBA32UI)', ['{LARGE_WORDS}']],
      ['R32F large values ({WAY})', ['{LARGE_WORDS}']],
      ['LINEAR weight bits (R32F, {UINT} steps, RGBA32UI)', ['{FILTER_WORDS}']],
      ['LINEAR weight bits (R16F, {UINT} steps, RGBA32UI)', ['{FILTER_WORDS}']],
      ['LINEAR weight bits ({WAY})', ['{FILTER_WORDS}']],
      READBACK_CHECK_ROW,
    ],
    warnings: [
      'R32F textures change large values ({LARGE_MISSES}): such float data draws wrong.',
      ...unjudged('Large R32F values'),
      'Linear filtering keeps about {FILTER_BITS} bits of weight: interpolated images may show steps.',
      ...unjudged('The linear filter weight'),
    ],
    evidence: [
      'large values: RGBA32UI {LARGE_WORDS}; {WAY} {LARGE_WORDS}',
      'LINEAR: RGBA32UI {FILTER_WORDS}; {WAY} {FILTER_WORDS}',
    ],
  },
  webgpu: {
    // Without WebGPU or an adapter, the check skips (`CHECK_SKIPS`).
    summary: ['device created', 'device failed: {ERR}'],
    statuses: ['passed'],
    rows: [
      ['WebGPU', ['available']],
      ['Device', ['created', 'failed: {ERR}']],
    ],
  },
  'cs.init': {
    summary: ['{VERSION}; {WHY}'],
    statuses: ['passed', 'warning'],
    rows: [
      ['Version', ['{VERSION}']],
      ['Init time', ['{MS}']],
      ['Backend requested', ['{BACKEND_ASKED}']],
      ['Backend used', ['gpu ({WHY})', 'cpu ({WHY})']],
      ['Texture mode', ['auto', '2d', '3d']],
      ['Engine mode', ['contextPool', 'tiled', 'default']],
      ['WebGL2 probe', ['{TF}']],
      ['Software rasterizer', ['{TF}']],
      ['Max texture size', ['{UINT}']],
      ['Max 3D texture size', ['{UINT}']],
      ['Fast canvas copy', ['{TF}']],
      ['Drawable float textures', ['{TF}']],
      ['Format: {CS_FORMAT}', ['used', 'not used']],
      ['Renderer class', ['none', 'software', 'mobile', 'desktop']],
      [
        'GPU memory limit',
        ['{MB} ({LIMIT_SOURCE})', '{MB} ({LIMIT_SOURCE}, hard)', 'none'],
      ],
      ['WebGL crash block', ['{TF}']],
      ['GPU settings', ['{GPU_SETTINGS}', '']],
      [
        "Cornerstone's probe vs the page's 3D formats",
        [
          'agree',
          '{PROBE_DIFFERS}',
          // Formats whose linear filtering both probes read wrong agree.
          'agree; {PROBE_AGREES}',
          '{PROBE_DIFFERS}; {PROBE_AGREES}',
        ],
      ],
      [
        'Cached capabilities',
        [
          'v{UINT}; edge {UINT}',
          'v{UINT}; edge none',
          'v{UINT}; edge {UINT}, failed {UINT}',
          'v{UINT}; edge none, failed {UINT}',
        ],
      ],
    ],
    warnings: [
      'Cornerstone uses CPU rendering: {WHY}.',
      'Neither norm16 nor half-float textures work; 16-bit data uses 32-bit floats (2x memory).',
      "Cornerstone's own texture probe and the page's 3D format check disagree; one of the two probes is at fault, and their rows say how each read.",
    ],
    evidence: ['{PROBE_DIFFERS}'],
  },
  'cs.selfTest': {
    summary: [
      'passed: {TEXTURE_NAMES}',
      'failed: {DATA_TYPES}',
      'failed: stopped with an error',
    ],
    statuses: ['passed', 'failed'],
    rows: [
      [
        '{DATA_TYPE} as {TEXTURE_NAME} ({FILTER})',
        [
          'ok (max err {SIG3})',
          '{UINT}/{UINT} px off, max err {SIG3}',
          '{UINT}/{UINT} px off, max err {SIG3}; right values, not smoothed on this device, because it cannot filter float textures',
        ],
      ],
      [
        'Screen copy',
        [
          'drawImage, ok',
          'drawImage, fail',
          'readPixels, ok',
          'readPixels, fail',
          'no 2D canvas',
        ],
      ],
      ['norm16 hidden on probe fail', ['{TF}']],
      ['Time', ['{MS}']],
      ['Error', ['stopped with an error']],
    ],
    warnings: [
      'Cornerstone draw self-test failed.',
      'Cornerstone draw self-test failed ({DATA_TEXTURES}).',
      'Cornerstone draw self-test failed: stopped with an error.',
      'Cornerstone draw self-test failed ({DATA_TEXTURES}): stopped with an error.',
    ],
  },
  'cs.planar': pictureWords(
    'Planar viewport',
    ['Axial ({BACKENDS})', 'Axial (CPU)', 'Backend vs CPU parity'],
    {
      rows: [
        ['Axial ({BACKENDS})', ['{PICTURE_ROW}']],
        ['Axial (CPU)', ['{PICTURE_ROW}']],
        ['Backend vs CPU parity', ['{PARITY}']],
      ],
    }
  ),
  'cs.reformat': pictureWords('Oblique reformat', [
    'Oblique 25° ({BACKENDS})',
    'Oblique 25° (CPU)',
  ]),
  'cs.mip': pictureWords('MIP', ['MIP ({BACKENDS})', 'MIP (CPU)']),
  'cs.labelmap': pictureWords('Labelmap', ['Fill and outline', 'Smooth edges']),
  'cs.fusion': pictureWords('Fusion', ['Color over gray']),
  'cs.volume3d': {
    summary: ['rendered in {MS}', 'blank in {MS}', 'did not render'],
    statuses: ['passed', 'failed'],
    rows: [
      ['Rendered', ['{MS}', 'no render event']],
      ['Non-blank', ['mean {R1} +/- {R1}']],
    ],
    warnings: ['3D viewport failed to draw; volume rendering unavailable.'],
  },
  'cs.contextLoss': pictureWords(
    'Context loss',
    [
      'Before',
      'Lost',
      'While lost',
      'Restored',
      'Auto-redraw',
      'After',
      'Loss and restore',
    ],
    {
      summary: [
        'restored; auto-redraw yes; after: {SHORT_PICTURE}',
        'restored; auto-redraw no; after: {SHORT_PICTURE}',
        'restored; auto-redraw yes; after: none',
        'restored; auto-redraw no; after: none',
      ],
      rows: [
        ['Before', ['{PICTURE_ROW}']],
        ['Lost', ['{UINT} contexts, {MS}']],
        ['While lost', ['plan: {PLANS}', 'plan: ']],
        ['Restored', ['{MS}']],
        ['Auto-redraw', ['yes', 'no (needed manual render)']],
        ['After', ['{PICTURE_ROW}']],
        ['Loss and restore', ['{ERR}']],
      ],
      warnings: [
        'Context loss: Lost failed ({UINT} contexts, {MS}).',
        'Context loss: Restored failed ({MS}).',
        'Context loss: Auto-redraw failed (no (needed manual render)).',
        'Context loss: Loss and restore failed ({ERR}).',
      ],
    }
  ),
  'bench.draw': {
    summary: ['{DRAW_SPEEDS}'],
    statuses: ['passed'],
    rows: [
      ['Scroll {SCROLL_PANE} (30 steps)', ['{STEP_TIMES}']],
      ['MIP turn {SCROLL_PANE} (12 x 15°)', ['{STEP_TIMES}']],
    ],
  },
  'bench.reslice': {
    summary: ['{MS}/MP wide, {MS}/MP narrow ({FIXED1}x)'],
    statuses: ['passed'],
    rows: [
      ['Oblique 256 x 256 (SIMD vector)', ['{MS}/plane, {MS}/MP']],
      ['Oblique 112 x 256 (scalar)', ['{MS}/plane, {MS}/MP']],
      ['Scalar / vector ratio', ['{FIXED2}x', '{FIXED2}x (no speedup)']],
    ],
  },
  'bench.upload': {
    summary: ['{UPLOAD_RATES}'],
    statuses: ['passed'],
    rows: [
      ['3D R16F', ['{UPLOAD}']],
      ['3D R16_SNORM (norm16)', ['{UPLOAD}']],
      ['2D R16F (per slice)', ['{UPLOAD}']],
    ],
  },
  'decode.reference': {
    summary: ['{UINT} px, {INT}..{INT}'],
    statuses: ['passed'],
    rows: [
      [
        `${REFERENCE_SYNTAX.name} (${REFERENCE_SYNTAX.uid})`,
        ['{UINT} px ({INT}..{INT}); total {MS}; {UINT} KB'],
      ],
      ['Source', [`public test image ${REFERENCE_SYNTAX.file}`]],
    ],
  },
  'decode.jpeg': decodeWords(),
  'decode.jpegls': decodeWords(),
  'decode.j2k': decodeWords(),
  'decode.htj2k': decodeWords(),
  'decode.rle': decodeWords(),
  'decode.deflate': decodeWords(),
  'decode.jpegxl': decodeWords(),
  'decode.others': decodeWords(),
  'bench.decode': {
    summary: ['{DECODE_SPEEDS}'],
    statuses: ['passed'],
    rows: [
      [
        '{SYNTAX}',
        [
          'decode {MS}, total {MS} (median of 5); {FIXED1} MP/s',
          'no decode time, total {MS} (median of 5); {FIXED1} MP/s',
          'skipped: time',
          'not measured: {FAILURE}',
        ],
      ],
    ],
  },
  'textures.size3d': {
    verdicts: [
      ['a 4x4x4 texture reads wrong: {VOLUME_TRY}', ['warning']],
      ['max {MB} (cap {MB}), edge {UINT} ok', ['passed', 'warning']],
      ['max {MB} (cap {MB}), edge {UINT} fail', ['failed']],
    ],
    summary: [
      'a 4x4x4 texture reads wrong: {VOLUME_TRY}',
      'max {MB} (cap {MB}), edge {UINT} ok',
      'max {MB} (cap {MB}), edge {UINT} fail',
    ],
    rows: [
      STATE_ROW,
      ['Read through', ['RGBA32UI target', 'RGBA8 bytes (RGBA32UI misreads)']],
      ['{SIZE3D_ROW}', ['{SIZE3D_VALUE}']],
    ],
    warnings: [
      '3D texture sizes: even a 4 x 4 x 4 texture reads wrong here (R8 4 x 4 x 4: {VOLUME_TRY}), so a failure is not about size and the page cannot judge the sizes; the format checks say more.',
      '3D texture sizes: even a 4 x 4 x 4 texture reads wrong here (R16F 4 x 4 x 4: {VOLUME_TRY}), so a failure is not about size and the page cannot judge the sizes; the format checks say more.',
      'A 3D texture at MAX_3D_TEXTURE_SIZE ({UINT}) fails although the GPU promises it; the 4 x 4 x 4 controls read right.',
      '3D texture of {MB} failed (largest that worked: {MB}).',
    ],
    evidence: ['{SIZE3D_ROW}: {SIZE3D_VALUE}'],
  },
  'quirks.contextLoss': {
    summary: ['failed at: {CONTEXT_STEPS}', 'lost, restored, redrew'],
    statuses: ['passed', 'failed'],
    rows: [
      ['Draws before', ['ok']],
      ['Lost', ['{UINT} ms']],
      ['Restored', ['{UINT} ms']],
      ['Draws after', ['ok']],
      ['Loss and restore', ['{ERR}']],
    ],
    warnings: ['WebGL context loss: {CONTEXT_MEANINGS}.'],
    evidence: [
      '{CONTEXT_STEP}: ok',
      '{CONTEXT_STEP}: {UINT} ms',
      '{CONTEXT_STEP}: {ERR}',
    ],
  },
  'cs.surface': {
    summary: [
      'no surface after {MS}',
      'PolySeg {MS}; visible',
      'PolySeg {MS}; not visible',
    ],
    statuses: ['passed', 'failed'],
    rows: [
      [
        'PolySeg conversion',
        ['no surface created', '{UINT} surfaces, {UINT} points, {MS}'],
      ],
      ['Visible in 3D', ['{UINT}% pixels changed; drawn at {MS}']],
    ],
    warnings: [
      'PolySeg failed to convert labelmap to surface.',
      'PolySeg surface did not appear in 3D viewport.',
    ],
  },
  memory: {
    summary: ['heap {WHOLE_MB} of {WHOLE_MB}', 'heap not reported'],
    statuses: ['passed'],
    rows: [
      ['JS heap used', ['{WHOLE_MB}', 'not reported']],
      ['JS heap limit', ['{WHOLE_MB}', 'not reported']],
      ['Device memory', ['{MEMORY_GB} GB', 'not reported']],
      [
        'Page memory',
        [
          'needs isolation',
          'not supported',
          '{ERR}',
          '{WHOLE_MB}',
          'timed out waiting for GC',
        ],
      ],
      ['GPU ledger (start)', ['{LEDGER}', 'unavailable after reload']],
      ['GPU ledger ({ENGINE_LABEL})', ['{LEDGER}; image cache {MB}']],
      ['GPU ledger (end, engines destroyed)', ['{LEDGER}']],
      ['GPU ledger (end)', ['{LEDGER}']],
      ['Image cache (end)', ['{MB}']],
      ['GPU ledger', ['Cornerstone not started']],
    ],
  },
};

// ---------------------------------------------------------------------------
// The scenes, from the rendering check's catalog

/**
 * The scenes of the rendering check as the report names them: a scene's
 * title, the ids and labels of its panes, and the labels of its series. The
 * page and the function pass the catalog of `renderingCheck/scenarios.ts`
 * (`sceneCatalogOf`); this module imports nothing.
 */
export type SceneCatalog = ReadonlyArray<{
  id: string;
  title: string;
  panes: ReadonlyArray<{ id: string; label: string }>;
  seriesLabels: readonly string[];
  /** The pane the scene turns to oblique planes, which has more pictures. */
  reformatPane?: string;
  /** Its voxels in MB and its download in MB, as `scenarios.ts` counts them. */
  memoryMB: number;
  downloadMB: number;
}>;

/**
 * The catalog of the scenes, from the scenarios and series of the check, in
 * their order: a scene's place numbers the folder of its pictures.
 */
export function sceneCatalogOf(
  scenarios: ReadonlyArray<{
    id: string;
    title: string;
    panes: ReadonlyArray<{ id: string; label: string }>;
    series: readonly string[];
    reformatPane?: string;
    dicomSeg?: { series: string; downloadMB: number };
  }>,
  series: Readonly<
    Record<
      string,
      {
        label: string;
        modality?: string;
        slices?: number;
        rows?: number;
        columns?: number;
        downloadMB?: number;
      }
    >
  >
): SceneCatalog {
  const voxels = (key: string) =>
    (series[key]?.slices ?? 0) *
    (series[key]?.rows ?? 0) *
    (series[key]?.columns ?? 0);

  return scenarios.map(
    ({ id, title, panes, series: keys, reformatPane, dicomSeg }) => ({
      id,
      title,
      panes: panes.map((pane) => ({ id: pane.id, label: pane.label })),
      seriesLabels: keys.map((key) => series[key]?.label ?? key),
      ...(reformatPane ? { reformatPane } : {}),
      // As `voxelMemoryOf` and `downloadOf` in scenarios.ts count them.
      memoryMB: Math.round(
        keys.reduce(
          (total, key) =>
            total +
            (voxels(key) * (series[key]?.modality === 'PT' ? 4 : 2)) / 1e6,
          (dicomSeg ? voxels(dicomSeg.series) : 0) / 1e6
        )
      ),
      downloadMB: keys.reduce(
        (total, key) => total + (series[key]?.downloadMB ?? 0),
        dicomSeg?.downloadMB ?? 0
      ),
    })
  );
}

const quoted = (source: string) => `"(?:${source})"`;

/** The words of a check that runs a scene of the rendering check. */
function sceneWords(scene: SceneCatalog[number]): CheckWords {
  const paneLabel = any(...scene.panes.map((pane) => escapeText(pane.label)));
  const paneId = any(...scene.panes.map((pane) => escapeText(pane.id)));
  const describe =
    `(?:${paneLabel}) \\((?:after the oblique turn, )?(?:${RULES.VERDICT}|no check)` +
    `${maybe(`, correlation (?:${RULES.CORR3})`)}\\)`;
  const problem = any(
    `(?:${RULES.UINT}) of (?:${RULES.UINT}) panes did not match the expected picture: ${describe}(?:; ${describe}){0,11}\\.`,
    `The WebGL context was lost (?:${RULES.UINT}) times\\.`,
    `A render path failed: (?:${paneId}): (?:${RULES.ERR})\\.`,
    `(?:${RULES.UINT}) images failed to load\\.`
  );

  source(
    'SCENE_REASON',
    any(
      `The tab stopped during ${quoted(RULES.STAGE)} and the browser reloaded it\\. A tab that runs out of memory stops this way\\.`,
      `The test did not finish within (?:${RULES.UINT}) s; it was at ${quoted(RULES.STAGE)}\\.`,
      `The test threw during ${quoted(RULES.STAGE)}: (?:${RULES.ERR})`,
      'No pane was created\\.',
      `(?:${problem})(?: (?:${problem})){0,4}`
    )
  );
  source('SCENE_PANE', `Pane (?:${paneLabel})`);
  source('SCENE_TITLE', escapeText(scene.title));

  return {
    summary: [
      '{SCENE_STATUS}',
      '{SCENE_STATUS}; first picture {MS}',
      '{SCENE_STATUS}, loaded {MS}',
      '{SCENE_STATUS}; first picture {MS}, loaded {MS}',
      'no result after {MS}',
    ],
    rows: [
      ['Status', ['{SCENE_STATUS}']],
      ['Why', ['{SCENE_REASON}']],
      ['Times', ['{TIMES}']],
      ['Step median', ['{STEP_MEDIANS}']],
      ['Render paths', ['{PLANS}', '']],
      ['{SCENE_PANE}', ['{PANE_VALUE}']],
      ['Memory after load', ['GPU ledger {MB}, image cache {MB}']],
      [
        'Events',
        [
          'context lost {UINT}, render path errors {UINT}, image load failures {UINT}, errors {UINT}',
        ],
      ],
      ['Note', ['tab was hidden; timings unreliable']],
    ],
    warnings: [
      'Scenario "{SCENE_TITLE}" timed out.',
      'Scenario "{SCENE_TITLE}": {SCENE_STATUS}',
      'Scenario "{SCENE_TITLE}": {SCENE_STATUS} ({SCENE_REASON})',
    ],
  };
}

/**
 * The words of a check whose tab the browser stopped during a large series
 * (`deviceLimitOutcome`): a limit of the device, with how far it got.
 */
function limitWords(
  entry: CatalogEntry,
  scene: SceneCatalog[number] | undefined
): CheckWords {
  // The scene's series and sizes, as `deviceLimitOutcome` words them.
  source(
    'LIMIT_SERIES',
    scene
      ? escapeText(
          `${scene.seriesLabels.join('; ')} (~${scene.memoryMB} MB memory, ${scene.downloadMB} MB download)`
        )
      : '(?!)'
  );
  source(
    'SCENE_SERIES',
    scene
      ? escapeText(
          scene.seriesLabels.length > 1
            ? `${scene.seriesLabels.length} series (~${scene.memoryMB} MB decoded)`
            : `a series (~${scene.memoryMB} MB decoded)`
        )
      : 'a large series'
  );

  return {
    summary: ['tab stopped: {MARK}', 'tab stopped: before progress saved'],
    rows: [
      ['What happened', ['browser stopped and reloaded tab during test']],
      ['Series', ['{LIMIT_SERIES}']],
      ['Progress', ['{MARK} ({DURATION} elapsed)', 'not saved before reload']],
      ['GPU ledger', ['{MB}']],
      ['Device', ['{DEVICE_LINE}']],
      ['Device memory', ['{MEMORY_GB} GB', 'not reported']],
      ['Logical processors reported', ['{PROCESSORS}']],
    ],
    warnings: [
      `Browser stopped the tab during "${entry.title}" (holding {MB} of {SCENE_SERIES}). Likely exceeded the tab memory limit (device limit, not a Cornerstone bug).`,
      `Browser stopped the tab during "${entry.title}" (holding {MB} of {SCENE_SERIES} ({UINT} of {UINT} images)). Likely exceeded the tab memory limit (device limit, not a Cornerstone bug).`,
      `Browser stopped the tab during "${entry.title}" (loading {SCENE_SERIES}, before progress was saved). Likely exceeded the tab memory limit (device limit, not a Cornerstone bug).`,
    ],
    evidence: [
      'progress: {MARK} ({DURATION} elapsed)',
      'progress: not saved before reload',
      'GPU ledger {MB}',
    ],
    notes: [
      'Progress saves every 1 s, so loading may have gone up to 1 s further.',
    ],
  };
}

/** The runner's skips: the heavy test left out, or, in a past run, for time. */
const RUNNER_SKIPS = [
  'heavy test unchecked',
  'out of time (needs ~{DURATION}, {DURATION} left)',
];

/**
 * A skip a check writes of itself: its summary, and the rows and facts that
 * skip holds, and no other. `echo`: the summary is `prefix` and the value
 * of the row of `label`, one error's words written twice.
 */
type SkipSpec = {
  summary: string;
  rows?: Array<[label: string, values: string[]]>;
  facts?: Record<string, FactValue>;
  echo?: { prefix: string; label: string };
};

/**
 * The skips a check writes of itself, by check: without WebGL2, WebGPU, the
 * reference image, downloads or the scene. Its result is then `skipped`, as
 * is no other result of the check but a skip of the runner, and it holds
 * only what its skip writes.
 */
const CHECK_SKIPS: Record<string, SkipSpec[]> = Object.assign(
  Object.create(null),
  {
    ...Object.fromEntries(
      [
        'webgl.limits',
        'webgl.precision',
        'webgl.extensions',
        'textures.2d',
        'textures.3d',
        'textures.targets',
        'textures.size3d',
        'bench.upload',
        'quirks.lastVertex',
        'quirks.shaderMath',
        'quirks.nanInf',
        'quirks.fragCoord',
        'quirks.discard',
        'quirks.unpack',
        'quirks.floatTextures',
      ].map((id) => [id, [{ summary: 'no WebGL2' }]])
    ),
    'quirks.contextLoss': [
      { summary: 'no WebGL2' },
      { summary: 'WEBGL_lose_context unavailable' },
    ],
    webgpu: [
      {
        summary: 'not supported',
        rows: [['WebGPU', ['not supported']]],
        facts: { available: false },
      },
      {
        summary: 'no adapter: {ERR}',
        rows: [['WebGPU adapter', ['{ERR}']]],
        facts: { available: true, device: 'no adapter' },
        echo: { prefix: 'no adapter: ', label: 'WebGPU adapter' },
      },
      {
        summary: 'no adapter',
        rows: [['WebGPU adapter', ['none']]],
        facts: { available: true, device: 'no adapter' },
      },
    ],
    'cs.volume3d': [{ summary: 'needs WebGL2' }],
    'cs.surface': [{ summary: 'needs WebGL2' }],
    'cs.contextLoss': [
      { summary: 'no GPU context' },
      {
        summary: 'no WebGL context found',
        rows: [['Before', ['{PICTURE_ROW}']]],
      },
    ],
    'decode.reference': [
      {
        summary: 'download failed: {FAILURE}',
        rows: [['Reference image', ['{FAILURE}']]],
        echo: { prefix: 'download failed: ', label: 'Reference image' },
      },
    ],
    'bench.decode': [
      {
        summary: 'not measured (no downloads)',
        rows: [
          [
            '{SYNTAX}',
            [
              'skipped: time',
              'not measured: {FAILURE}',
              'no decode time, total {MS} (median of 5); {FIXED1} MP/s',
            ],
          ],
        ],
      },
    ],
    ...Object.fromEntries(
      Object.keys(SYNTAX_GROUPS).map((group) => [
        `decode.${group}`,
        [
          {
            summary: 'reference failed to load: {FAILURE}',
            rows: [[REFERENCE_SYNTAX.name, ['{FAILURE}']]],
            echo: {
              prefix: 'reference failed to load: ',
              label: REFERENCE_SYNTAX.name,
            },
          },
          {
            summary: 'nothing downloaded',
            rows: [
              ['{SYNTAX_ROW}', ['skipped: time', 'download failed: {FAILURE}']],
            ],
          },
        ],
      ])
    ),
    // A scene the catalog does not have.
    ...Object.fromEntries(
      CATALOG.filter((entry) => entry.id.startsWith(SCENE_PREFIX)).map(
        (entry) => [entry.id, [{ summary: 'no such scenario' }]]
      )
    ),
  }
);

// ---------------------------------------------------------------------------
// The steps a check saves, so a reload names the one that ran

/**
 * The first steps of a probe on a new context: the readback check of known
 * words (`readbackPaths` in gl.ts), each named as its row.
 */
const READBACK_STEPS = [
  'Readback: RGBA32UI target, highp output',
  'Integer output without highp',
  'Readback: RGBA8 target, bytes packed',
  'Readback: RGBA32F target',
];

/** Each read of each format of the 2D or 3D format check, as `R32F: LINEAR`. */
const formatSteps = (dimension: '2D' | '3D') =>
  TEXTURE_FORMATS.filter(([, , in3d]) => dimension === '2D' || in3d).flatMap(
    ([name, , , filters]) =>
      [...FORMAT_READS, ...(filters ? LINEAR_READS : [])].map(
        (read) => `${name}: ${read}`
      )
  );

oneOf('READBACK_STEP', READBACK_STEPS);
oneOf('FORMAT_STEP_2D', formatSteps('2D'));
oneOf('FORMAT_STEP_3D', formatSteps('3D'));

/**
 * The steps of the low-level GPU probes that try several things in a row,
 * by check: before each, the page saves the step it starts in the run it
 * keeps (`step` of a check's context), so that a reload during it names
 * the check and the step. Fixed words of the checks' own lists only, as
 * their rows name them: a format and its read, a size, a target, a layout,
 * a case. Cornerstone's own checks and its scenes save none.
 */
const CHECK_STEPS: Record<string, string[]> = Object.assign(
  Object.create(null),
  {
    'textures.2d': ['{READBACK_STEP}', '{FORMAT_STEP_2D}'],
    'textures.3d': ['{READBACK_STEP}', '{FORMAT_STEP_3D}'],
    'textures.targets': [
      '{TARGET}',
      'RGBA16F blend',
      'RGBA32F blend',
      'Translucency MRT (RGBA16F, R16F, DEPTH32F)',
    ],
    'quirks.lastVertex': ['{LAYOUT}'],
    'quirks.shaderMath': [
      '{READBACK_STEP}',
      'highp smallest step at 1.0',
      'highp 4095 x 4097 = 16777215 ({WAY})',
    ],
    'quirks.nanInf': [
      '{READBACK_STEP}',
      'Shader 0 / 0',
      'R32F NaN and infinities ({ANY_WAY})',
      'R16F infinity and NaN ({ANY_WAY})',
      'RGBA32F target NaN/inf',
    ],
    'quirks.fragCoord': [
      '{READBACK_STEP}',
      'gl_FragCoord.x ({UINT} px, {ANY_WAY})',
    ],
    'quirks.discard': [
      '{READBACK_STEP}',
      'dFdx/dFdy after discard ({ANY_WAY})',
      'dFdx/dFdy, no discard ({ANY_WAY})',
    ],
    'quirks.unpack': ['{UNPACK_CASE}'],
    'quirks.floatTextures': [
      '{READBACK_STEP}',
      'R32F large values ({ANY_WAY})',
      'LINEAR weight bits (R32F, {UINT} steps, RGBA32UI)',
      'LINEAR weight bits (R16F, {UINT} steps, RGBA32UI)',
      'LINEAR weight bits ({WAY})',
    ],
    'textures.size3d': ['{READBACK_STEP}', '{SIZE3D_ROW}'],
    'quirks.contextLoss': ['Draws before', 'Lost', 'Restored', 'Draws after'],
  }
);

/** The longest step a check names. */
export const STEP_MAX = 120;

/** The rule of each check's steps, by its id. */
const STEP_RULES: Record<string, string> = Object.create(null);

for (const [id, templates] of Object.entries(CHECK_STEPS)) {
  STEP_RULES[id] = `STEPS_${id.toUpperCase().replace(/\W+/g, '_')}`;
  rule(STEP_RULES[id], ...templates);
}

const STEP_MATCHERS: Record<string, RegExp> = Object.fromEntries(
  Object.entries(STEP_RULES).map(([id, name]) => [
    id,
    new RegExp(`^(?:${RULES[name]})$`),
  ])
);

/**
 * True for the words of a step this check saves (`CHECK_STEPS`): what a
 * stored run may name as the step that ran, and a reload may name.
 */
export function isStepOf(checkId: string, words: unknown): words is string {
  return (
    typeof words === 'string' &&
    words.length <= STEP_MAX &&
    Object.hasOwn(STEP_MATCHERS, checkId) &&
    !CONTROL.test(words) &&
    STEP_MATCHERS[checkId].test(words)
  );
}

/**
 * The warning of a check the page stopped in by reloading: with the step
 * that ran, when the run kept it (`isStepOf`).
 */
export const reloadWarning = (title: string, step?: string) =>
  `Page reloaded during "${title}"${step ? ` at "${step}"` : ''} (likely browser tab crash or memory limit).`;

/** The words the runner writes of any check: a skip, a stop, a reload. */
function runnerWords(entry: CatalogEntry): CheckWords {
  return {
    summary: [
      'heavy test unchecked',
      'out of time (needs ~{DURATION}, {DURATION} left)',
      'stopped: {ERR}',
      'page reloaded during check',
    ],
    skips: RUNNER_SKIPS,
    warnings: [
      `${entry.title} stopped: {ERR}`,
      reloadWarning(entry.title),
      // The title as it is, the step as a hole of the check's steps.
      ...(Object.hasOwn(STEP_RULES, entry.id)
        ? [reloadWarning(entry.title, `{${STEP_RULES[entry.id]}}`)]
        : []),
    ],
    evidence: ['the check had run {DURATION} when the page loaded again'],
  };
}

/** The warning of a reload that names its step, by check, compiled once. */
const reloadAtMatchers = new Map<string, RegExp>();

/**
 * True for the one warning of a reload during this check: the runner's,
 * with the step the run kept or without one.
 */
function isReloadWarning(entry: CatalogEntry, text: string): boolean {
  if (text === reloadWarning(entry.title)) {
    return true;
  }

  if (!Object.hasOwn(STEP_RULES, entry.id)) {
    return false;
  }

  let matcher = reloadAtMatchers.get(entry.id);

  if (!matcher) {
    matcher = matcherOf([
      reloadWarning(entry.title, `{${STEP_RULES[entry.id]}}`),
    ]);
    reloadAtMatchers.set(entry.id, matcher);
  }

  return matcher.test(text);
}

// ---------------------------------------------------------------------------
// The facts a report keeps of each check

type FactRule =
  | 'boolean'
  /** A flag the check writes only when it holds. */
  | 'true'
  | { integer: [min: number, max: number] }
  | { oneOf: readonly number[] }
  /** A number rounded to the nearest 0.25, as a pixel ratio. */
  | 'quarter'
  /** Text of one form of the grammar: the name of its rule. */
  | { words: string; max: number };

/** The values of each check the report keeps for its summary at the top. */
const FACTS: Record<string, Record<string, FactRule>> = Object.assign(
  Object.create(null),
  {
    'device.browser': {
      browser: { words: 'BROWSER', max: 40 },
      system: { words: 'SYSTEM', max: 40 },
      model: { words: 'MODEL', max: 40 },
      logicalProcessors: { words: 'PROCESSORS', max: 30 },
      deviceMemoryGB: { oneOf: MEMORY_GB },
      heapLimitMB: { integer: [1, 10_000_000] },
      embedded: 'true',
    },
    'device.screen': {
      pixelRatio: 'quarter',
      gamut: { words: 'GAMUT', max: 10 },
      hdr: { words: 'YESNO', max: 10 },
      hdrVideo: { words: 'YESNO', max: 10 },
      colorDepth: { integer: [1, 64] },
    },
    'webgl.contexts': {
      webgl2: 'boolean',
      renderer: { words: 'GPU_LINE', max: 160 },
      software: 'boolean',
      version: { words: 'WEBGL_VERSION', max: 60 },
      glsl: { words: 'GLSL_VERSION', max: 80 },
    },
    'webgl.limits': {
      maxTextureSize: { integer: [0, 65536] },
      max3DTextureSize: { integer: [0, 65536] },
    },
    'webgl.precision': { fragmentHighPrecision: { integer: [0, 64] } },
    'quirks.shaderMath': { highBits: { integer: [0, 64] } },
    'textures.2d': {
      integerOutputWithoutHighp: { words: 'HIGHP_OUTPUT', max: 200 },
    },
    webgpu: {
      available: 'boolean',
      device: { words: 'WEBGPU_DEVICE', max: 160 },
    },
  }
);

oneOf('GAMUT', ['srgb', 'p3', 'rec2020']);
rule('WEBGPU_DEVICE', 'created', 'no adapter', 'failed: {ERR}');

/** The facts a check keeps in a report, for the page that builds one. */
export function reportFacts(id: string): string[] {
  return Object.hasOwn(FACTS, id) ? Object.keys(FACTS[id]) : [];
}

// ---------------------------------------------------------------------------
// Checking a report

/** The bounds of a report, so a stored one stays small. */
const LIMITS = {
  summary: 300,
  rowName: 120,
  rowValue: 2000,
  rows: 160,
  tables: 8,
  tableTitle: 160,
  tableColumns: 8,
  tableRows: 240,
  cell: 240,
  messages: 60,
  message: 1000,
  notes: 12,
  note: 300,
  errors: 240,
  version: 60,
  wakeLock: 40,
  wakeLockAnswer: 80,
};

/**
 * Why a report is refused that holds words a page of an earlier version
 * wrote (`EARLIER_WORDS`): the function asks that page to refresh, as it
 * asks a page of an earlier report version.
 */
export const EARLIER_PAGE =
  'words of a page opened before the site was updated';

/** Why a report was refused; the words are fixed, so they can be logged. */
export class ReportRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ReportRefused';
  }
}

/**
 * What the page says when its own report cannot be made safely, as of a run
 * an older page saved: only a new run gives a report.
 */
export const FRESH_RUN = 'Run the check again to get a report.';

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

/** Refuses in both modes: what the report cannot do without. */
function insist(condition: boolean, mode: CleanMode, reason: string): void {
  if (!condition) {
    throw new ReportRefused(mode === 'strict' ? reason : FRESH_RUN);
  }
}

/** The forms of one kind of a check's result: its words, rows and tables. */
type FieldSet = {
  /** Its summaries, without `(left out)`. */
  summary: RegExp;
  /** Labels with no hole, by their text. */
  labels: Map<string, RegExp>;
  /** Labels with holes: the label's matcher and its values'. */
  patterns: Array<[RegExp, RegExp]>;
  warnings: RegExp;
  evidence: RegExp;
  notes: RegExp;
  tables: Array<{ title: string; header: string[]; cells: RegExp[] }>;
};

/**
 * The matchers of a check, from its words: the forms of every kind of its
 * result together (`cleanResult` keeps a text only in one of them), and
 * each kind's own (`outcomeKind` keeps a result only in its kind's).
 */
type Matchers = FieldSet & {
  facts: Record<string, FactRule>;
  /** What the check writes of a result it measured, or of its scene. */
  measured: FieldSet;
  /** What a limit of the device writes (`deviceLimitOutcome`). */
  limit?: FieldSet;
  /** What the runner writes: a stop and a reload. */
  runner: FieldSet;
  /** Each of the check's own skips, with what it holds. */
  skips: Array<FieldSet & { spec: SkipSpec }>;
  /** The statuses the check gives a result it measured. */
  statuses: CheckStatus[];
  /** The statuses some of its summaries go with. */
  verdicts: Array<[RegExp, CheckStatus[]]>;
  /** The statuses besides passed it gives without a warning. */
  quiet: CheckStatus[];
  /** Warnings that pages of earlier versions wrote (`EARLIER_WORDS`). */
  earlier: RegExp;
};

/**
 * Warnings that pages of earlier versions wrote and this version no longer
 * takes, by check. From 6.0.0-beta.18 to 6.0.0-beta.21 the format checks
 * said that a format failing only with linear filtering reads wrong every
 * way and that Cornerstone draws it wrong, which was not true. The page
 * writes none of them and does not restore a run that holds one; the
 * function asks a page that sends one to refresh (`EARLIER_PAGE`).
 */
const EARLIER_WORDS: Record<string, string[]> = Object.assign(
  Object.create(null),
  {
    'textures.2d': [
      '2D formats that read wrong every way, so Cornerstone draws them wrong: {TEX_FORMATS}.',
    ],
    'textures.3d': [
      '3D formats that read wrong every way, so Cornerstone draws them wrong: {TEX_FORMATS}.',
    ],
  }
);

/** A matcher of none of a list: a check that writes no such text. */
const NOTHING = /(?!)/;
/** What a text says where the page left its words out: in every field. */
const leftOut = escapeText(LEFT_OUT);

/** The forms of these parts of a check's words together. */
function fieldSet(parts: Array<Partial<CheckWords>>): FieldSet {
  const all = (key: 'summary' | 'warnings' | 'evidence' | 'notes') =>
    parts.flatMap((part) => part[key] ?? []);
  const texts = (templates: string[]) =>
    templates.length ? matcherOf(templates) : NOTHING;
  const labels = new Map<string, RegExp>();
  const patterns: Array<[RegExp, RegExp]> = [];
  // The forms of each label's value, from every part that has the label.
  const byLabel = new Map<string, string[]>();

  for (const [label, values] of parts.flatMap((part) => part.rows ?? [])) {
    byLabel.set(label, [...(byLabel.get(label) ?? []), ...values]);
  }

  for (const [label, values] of byLabel) {
    const value = new RegExp(`^(?:${any(...values.map(words), leftOut)})$`);

    if (/\{[A-Z]/.test(label)) {
      patterns.push([matcherOf([label]), value]);
    } else {
      labels.set(label, value);
    }
  }

  return {
    summary: texts(all('summary')),
    labels,
    patterns,
    warnings: texts(all('warnings')),
    evidence: texts(all('evidence')),
    notes: texts(all('notes')),
    tables: parts
      .flatMap((part) => part.tables ?? [])
      .map(({ title, header, cells }) => ({
        title,
        header,
        cells: cells.map(
          (column) => new RegExp(`^(?:${any(...column.map(words), leftOut)})$`)
        ),
      })),
  };
}

function compile(
  measured: CheckWords | undefined,
  skips: SkipSpec[],
  limit: CheckWords | undefined,
  runner: CheckWords,
  facts: Record<string, FactRule>,
  earlier: string[]
): Matchers {
  const skipParts = skips.map((spec) => ({
    summary: [spec.summary],
    rows: spec.rows ?? [],
  }));
  const own = measured ? [measured] : [];
  const parts = [...own, ...skipParts, ...(limit ? [limit] : []), runner];
  const union = fieldSet(parts);
  const summaries = parts.flatMap((part) => part.summary ?? []);

  return {
    ...union,
    // Every kind's summaries, and `(left out)`: what a text may be.
    summary: new RegExp(`^(?:${any(...summaries.map(words), leftOut)})$`),
    facts,
    measured: fieldSet(own),
    limit: limit && fieldSet([limit]),
    runner: fieldSet([runner]),
    skips: skips.map((spec, index) => ({
      ...fieldSet([skipParts[index]]),
      spec,
    })),
    statuses: measured?.statuses ?? ['passed', 'warning', 'failed'],
    verdicts: (measured?.verdicts ?? []).map(([summary, statuses]) => [
      matcherOf([summary]),
      statuses,
    ]),
    quiet: measured?.quiet ?? [],
    earlier: earlier.length ? matcherOf(earlier) : NOTHING,
  };
}

const compiled = new WeakMap<SceneCatalog, Record<string, Matchers>>();

/** The matchers of every check, with the scenes of the catalog. */
function matchersOf(scenes: SceneCatalog): Record<string, Matchers> {
  const known = compiled.get(scenes);

  if (known) {
    return known;
  }

  const byCheck: Record<string, Matchers> = Object.create(null);

  for (const entry of CATALOG) {
    const scene = entry.id.startsWith(SCENE_PREFIX)
      ? scenes.find(({ id }) => id === entry.id.slice(SCENE_PREFIX.length))
      : undefined;
    // A scene's words define its own rules: compiled before the next.
    const measured = Object.hasOwn(CHECK_WORDS, entry.id)
      ? CHECK_WORDS[entry.id]
      : scene
        ? sceneWords(scene)
        : undefined;

    byCheck[entry.id] = compile(
      measured,
      Object.hasOwn(CHECK_SKIPS, entry.id) ? CHECK_SKIPS[entry.id] : [],
      entry.deviceLimitOnStop ? limitWords(entry, scene) : undefined,
      runnerWords(entry),
      Object.hasOwn(FACTS, entry.id) ? FACTS[entry.id] : Object.create(null),
      Object.hasOwn(EARLIER_WORDS, entry.id) ? EARLIER_WORDS[entry.id] : []
    );
  }

  compiled.set(scenes, byCheck);

  return byCheck;
}

/**
 * A text of a field that one of the check's forms allows. Its type and
 * length are checked first, so no pattern ever reads a text longer than its
 * field allows: `strict` refuses another text, and `repair` puts `(left
 * out)` in its place, keeping no part of it.
 */
function cleanText(
  value: unknown,
  max: number,
  matcher: RegExp,
  mode: CleanMode,
  what: string
): string | undefined {
  if (typeof value !== 'string') {
    return refuse(mode, `${what} is not text`);
  }

  if (value.length > max) {
    return mode === 'strict' ? refuse(mode, `${what} is too long`) : LEFT_OUT;
  }

  if (CONTROL.test(value) || !matcher.test(value)) {
    return mode === 'strict'
      ? refuse(mode, `${what} is not in the form the report takes`)
      : LEFT_OUT;
  }

  return value;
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
  keys: readonly string[],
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

/** The value matcher of a row's label, or undefined for a label it may not have. */
function rowMatcher(label: string, matchers: Matchers): RegExp | undefined {
  return (
    matchers.labels.get(label) ??
    matchers.patterns.find(([pattern]) => pattern.test(label))?.[1]
  );
}

function cleanRow(
  value: unknown,
  matchers: Matchers,
  mode: CleanMode
): ReportRow | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'a row is not an object');
  }

  onlyKeys(value, ['name', 'ok', 'warn', 'value'], mode, 'a row');

  const { name } = value;
  const values =
    typeof name === 'string' &&
    name.length <= LIMITS.rowName &&
    !CONTROL.test(name)
      ? rowMatcher(name, matchers)
      : undefined;

  if (!values) {
    // A row of no label of the check: refused, or left out whole.
    return refuse(mode, 'a row of what the page does not record');
  }

  const row: ReportRow = { name: name as string };

  for (const flag of ['ok', 'warn'] as const) {
    if (value[flag] !== undefined) {
      const kept = cleanBoolean(value[flag], mode, 'a row flag');

      if (kept !== undefined) {
        row[flag] = kept;
      }
    }
  }

  const raw = value.value;

  if (
    (typeof raw === 'number' && Number.isFinite(raw)) ||
    typeof raw === 'boolean'
  ) {
    // A number or a flag, as its text has a form of the label.
    row.value = values.test(String(raw))
      ? raw
      : (refuse(mode, 'a row value is not in the form the report takes') ??
        LEFT_OUT);
  } else if (raw !== undefined) {
    const kept = cleanText(raw, LIMITS.rowValue, values, mode, 'a row value');

    if (kept !== undefined) {
      row.value = kept;
    }
  }

  return row;
}

function cleanTable(
  value: unknown,
  matchers: Matchers,
  mode: CleanMode
): ReportTable | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'a table is not an object');
  }

  onlyKeys(value, ['title', 'header', 'rows', 'fold'], mode, 'a table');

  const spec = matchers.tables.find((entry) => entry.title === value.title);

  if (!spec) {
    return refuse(mode, 'a table the check does not have');
  }

  if (
    value.header !== undefined &&
    (!Array.isArray(value.header) ||
      value.header.length !== spec.header.length ||
      value.header.some((cell, index) => cell !== spec.header[index]))
  ) {
    return refuse(mode, 'a table header the check does not have');
  }

  // Each row of a table once, by its first cell: one measurement each.
  const keys = new Set<string>();
  const table: ReportTable = {
    title: spec.title,
    header: [...spec.header],
    rows: (cleanList(value.rows, LIMITS.tableRows, mode, 'a table', (entry) =>
      Array.isArray(entry) && entry.length === spec.cells.length
        ? entry.map((cell, index) =>
            typeof cell === 'number' && Number.isFinite(cell)
              ? spec.cells[index].test(String(cell))
                ? cell
                : (refuse(mode, 'a cell is not in the form the report takes') ??
                  LEFT_OUT)
              : (cleanText(
                  cell,
                  LIMITS.cell,
                  spec.cells[index],
                  mode,
                  'a cell'
                ) ?? LEFT_OUT)
          )
        : refuse(mode, 'a table row is not a row of the table')
    ) ?? []) as ReportTable['rows'],
  };

  table.rows = (table.rows as Array<Array<string | number>>).filter((row) => {
    const key = String(row[0]);

    if (keys.has(key)) {
      return refuse(mode, 'a table row is there twice') !== undefined;
    }

    keys.add(key);

    return true;
  });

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
  rules: Record<string, FactRule>,
  mode: CleanMode
): Record<string, FactValue> | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'facts are not an object');
  }

  const facts: Record<string, FactValue> = Object.create(null);

  for (const [key, fact] of Object.entries(value)) {
    // Own keys only: a key such as `constructor` names no rule.
    const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;
    let kept: FactValue | undefined;

    if (!rule) {
      refuse(mode, 'a check has a fact the report does not take');
      continue;
    }

    if (rule === 'boolean') {
      kept = cleanBoolean(fact, mode, 'a fact');
    } else if (rule === 'true') {
      kept =
        fact === true
          ? true
          : refuse(mode, 'a fact is not one the report takes');
    } else if (rule === 'quarter') {
      kept = cleanNumber(fact, mode, 'a fact', { min: 0.25, max: 16 });

      if (kept !== undefined && kept * 4 !== Math.round(kept * 4)) {
        kept = refuse(mode, 'a fact is finer than the report takes');
      }
    } else if ('integer' in rule) {
      const [min, max] = rule.integer;

      kept = cleanNumber(fact, mode, 'a fact', { integer: true, min, max });
    } else if ('oneOf' in rule) {
      kept = rule.oneOf.includes(fact as number)
        ? (fact as number)
        : refuse(mode, 'a fact is not one the report takes');
    } else {
      const text =
        typeof fact === 'string' && fact.length <= rule.max ? fact : undefined;

      kept =
        text !== undefined &&
        new RegExp(`^(?:${RULES[rule.words]})$`).test(text)
          ? text
          : refuse(mode, 'a fact is not in the form the report takes');
    }

    if (kept !== undefined) {
      facts[key] = kept;
    }
  }

  return { ...facts };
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
  matchers: Matchers,
  mode: CleanMode
): ReportResult {
  insist(isObject(value), mode, 'a result is not an object');

  const result = value as Record<string, unknown>;

  onlyKeys(result, RESULT_KEYS, mode, 'a result');
  insist(
    STATUSES.includes(result.status as CheckStatus),
    mode,
    'a result has no known status'
  );

  const cleaned: ReportResult = {
    status: result.status as CheckStatus,
    ms:
      cleanNumber(result.ms, mode, 'a time', {
        integer: true,
        min: 0,
        max: 3_600_000,
      }) ?? 0,
    summary:
      cleanText(
        result.summary,
        LIMITS.summary,
        matchers.summary,
        mode,
        'a summary'
      ) ?? LEFT_OUT,
  };

  if (result.rows !== undefined) {
    const labels = new Set<string>();

    // Each row once: the page writes each label of a check once.
    cleaned.rows = cleanList(
      result.rows,
      LIMITS.rows,
      mode,
      'rows',
      (entry) => {
        const row = cleanRow(entry, matchers, mode);

        if (row && labels.has(row.name)) {
          return refuse(mode, 'a row is there twice');
        }

        labels.add(row?.name as string);

        return row;
      }
    );
  }

  if (result.tables !== undefined) {
    const titles = new Set<string>();

    cleaned.tables = cleanList(
      result.tables,
      LIMITS.tables,
      mode,
      'tables',
      (entry) => {
        const table = cleanTable(entry, matchers, mode);

        if (table && titles.has(table.title)) {
          return refuse(mode, 'a table is there twice');
        }

        titles.add(table?.title as string);

        return table;
      }
    );
  }

  for (const [key, max, length, matcher] of [
    ['warnings', LIMITS.messages, LIMITS.message, matchers.warnings],
    ['evidence', LIMITS.messages, LIMITS.message, matchers.evidence],
    ['notes', LIMITS.notes, LIMITS.note, matchers.notes],
  ] as const) {
    if (result[key] !== undefined) {
      cleaned[key] = cleanList(result[key], max, mode, key, (entry) => {
        // Words of a page opened before the site was updated: the function
        // asks it to refresh, as a page of an earlier report version.
        if (
          mode === 'strict' &&
          key === 'warnings' &&
          typeof entry === 'string' &&
          entry.length <= length &&
          !CONTROL.test(entry) &&
          !matcher.test(entry) &&
          matchers.earlier.test(entry)
        ) {
          throw new ReportRefused(EARLIER_PAGE);
        }

        const text = cleanText(entry, length, matcher, mode, key);

        // A line of no form of the check is left out whole.
        return text === LEFT_OUT ? undefined : text;
      });
    }
  }

  if (result.wasHidden !== undefined) {
    if (cleanBoolean(result.wasHidden, mode, 'wasHidden')) {
      cleaned.wasHidden = true;
    }
  }

  if (result.facts !== undefined) {
    const facts = cleanFacts(result.facts, matchers.facts, mode);

    if (facts && Object.keys(facts).length) {
      cleaned.facts = facts;
    }
  }

  return cleaned;
}

function cleanError(
  value: unknown,
  checks: ReadonlySet<string>,
  mode: CleanMode
): ReportError | undefined {
  if (!isObject(value)) {
    return refuse(mode, 'an error is not an object');
  }

  onlyKeys(value, ['check', 'kind', 'code', 'count'], mode, 'an error');

  const { check, kind, code } = value;

  if (
    typeof check !== 'string' ||
    !checks.has(check) ||
    !isErrorOf(check, kind, code)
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
        check,
        kind: kind as ErrorKind,
        code: code as ErrorCode,
        count,
      };
}

/** The browser's answer to keeping the screen on, as the page words it. */
source(
  'WAKE_ANSWER',
  'yes|not asked|no \\(not supported\\)|no \\(refused: (?:' +
    RULES.ERROR_NAME +
    ')\\)'
);
const FIRST_WAKE_LOCK = new RegExp(`^(?:${RULES.WAKE_ANSWER})$`);
/** After a reload, with whether a tap asked; `not asked` when none did. */
const LATER_WAKE_LOCK = new RegExp(
  `^(?:(?:${RULES.WAKE_ANSWER}) \\((?:from tap|no tap)\\)|not asked)$`
);
const VERSION_WORDS = new RegExp(`^(?:${RULES.VERSION})$`);

/** True for a version of Cornerstone3D as a report gives it. */
export const isVersionWords = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= LIMITS.version &&
  VERSION_WORDS.test(value);

/** True for what a check says of an error: a name or a check's own words. */
export const isErrorWords = (value: unknown): value is string =>
  (ERROR_NAMES as readonly unknown[]).includes(value) ||
  isCheckErrorWords(value);

/**
 * True when a check may write this text as the value of a row of this
 * label: the words a page keeps of a stored result, as a scene's reason.
 */
export function acceptsRow(
  checkId: string,
  label: string,
  text: string,
  scenes: SceneCatalog
): boolean {
  const matchers = Object.hasOwn(matchersOf(scenes), checkId)
    ? matchersOf(scenes)[checkId]
    : undefined;
  const values = matchers && rowMatcher(label, matchers);

  return (
    !!values &&
    text.length <= LIMITS.rowValue &&
    text !== LEFT_OUT &&
    !CONTROL.test(text) &&
    values.test(text)
  );
}

/**
 * The result of one check as a report holds it: only the words and facts
 * the report takes, times in whole ms. What the page keeps of a check in
 * this browser after its verdict, so a reload goes on from it; undefined
 * for a result of no form the check has.
 */
export function checkResultOf(
  checkId: string,
  result: unknown,
  scenes: SceneCatalog
): ReportResult | undefined {
  const matchers = Object.hasOwn(matchersOf(scenes), checkId)
    ? matchersOf(scenes)[checkId]
    : undefined;

  if (!matchers || !isObject(result)) {
    return undefined;
  }

  const kept = Object.hasOwn(FACTS, checkId) ? Object.keys(FACTS[checkId]) : [];
  const facts = isObject(result.facts)
    ? Object.fromEntries(
        Object.entries(result.facts).filter(
          ([key, value]) =>
            kept.includes(key) && value !== undefined && value !== null
        )
      )
    : {};
  const { id: _id, pageNote: _note, ...rest } = result;

  try {
    return cleanResult(
      {
        ...rest,
        ms: typeof rest.ms === 'number' ? Math.round(rest.ms) : rest.ms,
        ...(Object.keys(facts).length ? { facts } : { facts: undefined }),
      },
      matchers,
      'repair'
    );
  } catch {
    return undefined;
  }
}

/**
 * True for the browser's answer to keeping the screen on as the page keeps
 * it: of the first page load, or of a load after a reload (`later`).
 */
export const isWakeLockAnswer = (value: unknown, later = false) =>
  typeof value === 'string' &&
  value.length <= LIMITS.wakeLockAnswer &&
  (later ? LATER_WAKE_LOCK : FIRST_WAKE_LOCK).test(value);

/** The skip for time of a past run, with its two times. */
const OUT_OF_TIME = new RegExp(
  `^out of time \\(needs ~(${RULES.DURATION}), (${RULES.DURATION}) left\\)$`
);

/** Whether a past run skipped this check for time (`PAST_TIME_LIMIT`). */
export const isTimeSkip = (result: { summary: string } | undefined) =>
  !!result && OUT_OF_TIME.test(result.summary);

const STOPPED = new RegExp(`^stopped: (?:${RULES.ERR})$`);

/**
 * The times `duration` words this way, as a range [from, to) in ms: what a
 * skip for time can say of the time left.
 */
function durationRange(text: string): [number, number] | undefined {
  const ms = /^(\d+) ms$/.exec(text);
  const seconds = /^(\d+)\.(\d) s$/.exec(text);
  const minutes = /^(\d+) min (\d+) s$/.exec(text);

  if (ms) {
    const value = Number(ms[1]);

    return [Math.max(0, value - 0.5), Math.min(1000, value + 0.5)];
  }

  if (seconds) {
    const value = Number(seconds[1]) * 1000 + Number(seconds[2]) * 100;

    return [Math.max(1000, value - 50), Math.min(59_500, value + 50)];
  }

  if (minutes) {
    const value = (Number(minutes[1]) * 60 + Number(minutes[2])) * 1000;

    return [Math.max(59_500, value - 500), value + 500];
  }

  return undefined;
}

/**
 * Whether a skip for time says what the runner of a past run said at the
 * check's start: its estimate, and a time left it had then (`left`, within
 * `slack`), less than the estimate.
 */
function saysTimeLeft(
  summary: string,
  estimateMs: number,
  left: number,
  slack: number
): boolean {
  const [, needs, said] = OUT_OF_TIME.exec(summary) ?? [];
  const range = said === undefined ? undefined : durationRange(said);

  if (needs !== duration(estimateMs) || !range) {
    return false;
  }

  // The time left the runner may have had, as it words it: never below 0.
  const from = Math.max(range[0], Math.max(0, left - slack));
  const to = Math.min(range[1], estimateMs);

  return from <= Math.max(0, left + slack) && from < to;
}

/** What a result is, by its status and the form of its words. */
type OutcomeKind =
  | 'heavy'
  | 'time'
  | 'skip'
  | 'stop'
  | 'reload'
  | 'limit'
  | 'no result'
  | 'scene'
  | 'measured';

/** The fields of a result that hold more than its status, time and summary. */
const FIELDS = [
  'rows',
  'tables',
  'warnings',
  'evidence',
  'notes',
  'facts',
  'wasHidden',
] as const;

type Field = (typeof FIELDS)[number];

/** True for a row of a label and value of these forms. */
function rowOf(set: FieldSet, row: ReportRow): boolean {
  const values =
    set.labels.get(row.name) ??
    set.patterns.find(([pattern]) => pattern.test(row.name))?.[1];

  return (
    !!values &&
    (row.value === undefined ||
      row.value === LEFT_OUT ||
      values.test(String(row.value)))
  );
}

/**
 * Keeps only the fields a kind of result holds, each row, text and table in
 * the kind's forms: another field, row, text or table is refused, or left
 * out in `repair` mode. An empty list holds nothing.
 */
function holdsOnly(
  result: ReportResult,
  set: FieldSet,
  allowed: readonly Field[],
  mode: CleanMode,
  what: string
): void {
  for (const field of FIELDS) {
    const value = result[field];

    if (
      value === undefined ||
      (Array.isArray(value) && !value.length) ||
      (field === 'facts' && !Object.keys(value as object).length)
    ) {
      continue;
    }

    if (!allowed.includes(field)) {
      refuse(mode, `${what} holds what it does not write`);
      delete result[field];
      continue;
    }

    if (field === 'rows') {
      result.rows = (result.rows ?? []).filter(
        (row) =>
          rowOf(set, row) ||
          refuse(mode, `${what} holds a row it does not write`) !== undefined
      );
    } else if (field === 'tables') {
      result.tables = (result.tables ?? []).filter(
        (table) =>
          set.tables.some((spec) => spec.title === table.title) ||
          refuse(mode, `${what} holds a table it does not write`) !== undefined
      );
    } else if (
      field === 'warnings' ||
      field === 'evidence' ||
      field === 'notes'
    ) {
      result[field] = (result[field] ?? []).filter(
        (text) =>
          set[field].test(text) ||
          refuse(mode, `${what} holds a line it does not write`) !== undefined
      );
    }
  }
}

/** The value of a row by its label, or undefined. */
const rowValue = (result: ReportResult, name: string) =>
  result.rows?.find((row) => row.name === name)?.value;

/** True when a list holds exactly these texts, in order. */
const exactly = (list: string[] | undefined, texts: string[]) =>
  (list ?? []).length === texts.length &&
  texts.every((text, index) => list?.[index] === text);

/**
 * The kind of a result by its status and the form of its words, never by
 * words left out: a skip of the runner or of the check, a stop or a reload
 * of the runner, a limit of the device, a scene with no result, a scene's
 * own result, or a result the check measured. Each kind holds only what it
 * writes: the fields, rows and texts of its own forms, and the status the
 * kind gives.
 */
function outcomeKind(
  entry: CatalogEntry,
  result: ReportResult,
  matchers: Matchers,
  report: DebugReport,
  scenes: SceneCatalog,
  mode: CleanMode
): OutcomeKind {
  const { summary, status } = result;
  const stopped = report.interrupted.includes(entry.id);
  const scene = entry.id.startsWith(SCENE_PREFIX)
    ? scenes.find(({ id }) => id === entry.id.slice(SCENE_PREFIX.length))
    : undefined;
  const runner =
    summary === 'heavy test unchecked'
      ? 'heavy'
      : isTimeSkip(result)
        ? 'time'
        : undefined;
  const skip = matchers.skips.find((set) => set.summary.test(summary));

  // A check is skipped with the words of a skip, and only then.
  insist(
    (status === 'skipped') === (runner !== undefined || skip !== undefined),
    mode,
    status === 'skipped'
      ? 'a check is skipped without the words of a skip'
      : 'a check has the words of a skip and another status'
  );
  insist(
    (runner === 'heavy') === (!!entry.heavy && !report.options.heavy),
    mode,
    'a heavy test is not as the options say'
  );
  insist(
    runner !== 'time' || Object.hasOwn(PAST_TIME_LIMIT.estimatesMs, entry.id),
    mode,
    'a check that always ran was skipped for time'
  );
  insist(
    (status === 'limit') === (stopped && !!entry.deviceLimitOnStop),
    mode,
    'a device limit is not of an interrupted test of a large series'
  );
  insist(
    !stopped ||
      status === 'limit' ||
      (status === 'failed' && summary === 'page reloaded during check'),
    mode,
    'an interrupted check has no result of a reload'
  );
  insist(
    stopped || summary !== 'page reloaded during check',
    mode,
    'a check stopped by a reload is not interrupted'
  );

  if (runner) {
    holdsOnly(result, matchers.runner, [], mode, 'a skip');
    insist(result.ms === 0, mode, 'a skip holds what a check measures');
    return runner;
  }

  if (skip) {
    const { spec } = skip;

    holdsOnly(
      result,
      skip,
      spec.facts ? ['rows', 'facts', 'wasHidden'] : ['rows', 'wasHidden'],
      mode,
      'a skip'
    );
    insist(
      !spec.facts ||
        JSON.stringify(Object.entries(result.facts ?? {}).sort()) ===
          JSON.stringify(Object.entries(spec.facts).sort()),
      mode,
      'a skip holds facts of another outcome'
    );

    if (spec.echo) {
      const value = rowValue(result, spec.echo.label);

      insist(
        value === undefined ||
          value === LEFT_OUT ||
          summary === `${spec.echo.prefix}${value}`,
        mode,
        'a skip says two things of one error'
      );
    }

    return 'skip';
  }

  if (status === 'limit') {
    insist(
      !!matchers.limit && matchers.limit.summary.test(summary),
      mode,
      'a device limit holds what a check measures'
    );
    holdsOnly(
      result,
      matchers.limit as FieldSet,
      ['rows', 'warnings', 'evidence', 'notes'],
      mode,
      'a device limit'
    );
    limitShowsItsMark(result, report, mode);
    return 'limit';
  }

  if (summary === 'page reloaded during check') {
    holdsOnly(
      result,
      matchers.runner,
      ['warnings', 'evidence'],
      mode,
      'a reload'
    );
    // One warning, which names the step that ran when the run kept it.
    insist(
      result.warnings?.length === 1 &&
        isReloadWarning(entry, result.warnings[0]) &&
        exactly(result.evidence, [
          `the check had run ${duration(result.ms)} when the page loaded again`,
        ]),
      mode,
      'a reload holds what a check measures'
    );
    return 'reload';
  }

  if (STOPPED.test(summary)) {
    holdsOnly(
      result,
      matchers.runner,
      ['warnings', 'wasHidden'],
      mode,
      'a stop'
    );
    insist(
      status === 'failed' &&
        exactly(result.warnings, [
          `${entry.title} stopped: ${summary.slice('stopped: '.length)}`,
        ]),
      mode,
      'a stop holds what a check measures'
    );
    return 'stop';
  }

  if (scene && /^no result after /.test(summary)) {
    holdsOnly(
      result,
      matchers.measured,
      ['warnings', 'wasHidden'],
      mode,
      'a scene with no result'
    );
    insist(
      status === 'failed' &&
        exactly(result.warnings, [`Scenario "${scene.title}" timed out.`]),
      mode,
      'a scene with no result holds what a scene measures'
    );
    return 'no result';
  }

  insist(
    summary === LEFT_OUT || matchers.measured.summary.test(summary),
    mode,
    'a result has words of another outcome'
  );

  if (scene) {
    holdsOnly(
      result,
      matchers.measured,
      ['rows', 'warnings', 'wasHidden'],
      mode,
      'a scene'
    );
    sceneShowsItsVerdict(result, scene, mode);
    return 'scene';
  }

  holdsOnly(result, matchers.measured, FIELDS, mode, 'a result');
  // The verdict as the check's code gives it: one of its statuses, the one
  // its summary goes with, and a warning exactly when it did not pass.
  const verdict =
    summary === LEFT_OUT
      ? undefined
      : matchers.verdicts.find(([words]) => words.test(summary))?.[1];

  insist(
    matchers.statuses.includes(status) &&
      (!verdict || verdict.includes(status)),
    mode,
    'a check has a status its code does not give'
  );
  insist(
    status === 'passed'
      ? !result.warnings?.length
      : !!result.warnings?.length || matchers.quiet.includes(status),
    mode,
    'a check says another verdict than its warnings'
  );

  const shown = Object.hasOwn(SHOWN, entry.id)
    ? SHOWN[entry.id](result.facts ?? {}, report)
    : undefined;
  const fromRows = Object.hasOwn(SUMMARY_OF, entry.id)
    ? SUMMARY_OF[entry.id](result)
    : undefined;
  // A summary its facts or rows give in the form is that summary: another
  // one, or one left out, is refused, and in `repair` mode the page writes
  // the one its validated values give, as its code does.
  const given = [
    typeof shown?.summary === 'string' ? shown.summary : undefined,
    SUMMARY_STARTS.includes(entry.id) ? undefined : fromRows,
  ].find((text) => text !== undefined);

  if (
    given !== undefined &&
    given.length <= LIMITS.summary &&
    matchers.measured.summary.test(given) &&
    result.summary !== given
  ) {
    refuse(mode, 'a summary says another value than its facts or rows');
    result.summary = given;
  }

  if (shown) {
    showsItsFacts(result, shown, mode);
  }

  if (
    fromRows !== undefined &&
    result.summary !== LEFT_OUT &&
    !(SUMMARY_STARTS.includes(entry.id)
      ? result.summary.startsWith(fromRows)
      : result.summary === fromRows)
  ) {
    refuse(mode, 'a summary says another value than its rows');
    result.summary = LEFT_OUT;
  }

  return 'measured';
}

/**
 * A scene's verdict from its own status, its Status row: the check's status
 * (`passed` for rendered, `warning` for partial, `failed` for any other),
 * the row's mark, the verdict its summary names and its one warning, which
 * names the verdict and the reason its Why row gives.
 */
function sceneShowsItsVerdict(
  result: ReportResult,
  scene: SceneCatalog[number],
  mode: CleanMode
): void {
  const row = result.rows?.find((entry) => entry.name === 'Status');
  const verdict = row?.value;

  insist(
    typeof verdict === 'string' &&
      ['rendered', 'partial', 'failed', 'stopped', 'skipped'].includes(verdict),
    mode,
    "a scene's result has no status of its own"
  );

  const passed = verdict === 'rendered';
  const why = rowValue(result, 'Why');
  // The times the summary gives again, as its Times row has them.
  const times = rowValue(result, 'Times');

  if (typeof times === 'string' && times !== LEFT_OUT) {
    const first = /(?:^|, )first picture ([^,]+), /.exec(times)?.[1];
    const loaded = /(?:^|, )loaded ([^,]+), /.exec(times)?.[1];
    const expected = `${verdict}${first ? `; first picture ${first}` : ''}${loaded ? `, loaded ${loaded}` : ''}`;

    if (result.summary !== expected) {
      refuse(mode, "a scene's summary says other times than its Times row");
      result.summary = expected;
    }
  }

  const said = /^(rendered|partial|failed|stopped|skipped)(?:[;,]|$)/.exec(
    result.summary
  )?.[1];

  insist(
    result.status ===
      (passed ? 'passed' : verdict === 'partial' ? 'warning' : 'failed') &&
      row?.ok === passed &&
      (result.summary === LEFT_OUT || said === verdict) &&
      exactly(
        result.warnings,
        passed || why === LEFT_OUT
          ? []
          : [
              `Scenario "${scene.title}": ${verdict}${why === undefined ? '' : ` (${why})`}`,
            ]
      ),
    mode,
    "a scene's status is not its verdict"
  );
}

/**
 * A limit of the device as `deviceLimitOutcome` writes it from the mark its
 * scene left: the mark of the summary in its Progress row and evidence, the
 * GPU ledger only of a mark, and the device as the report's facts give it.
 */
function limitShowsItsMark(
  result: ReportResult,
  report: DebugReport,
  mode: CleanMode
): void {
  const mark = result.summary.slice('tab stopped: '.length);
  const saved = mark !== 'before progress saved';
  const progress = rowValue(result, 'Progress');
  const ledger = rowValue(result, 'GPU ledger');
  const browser = report.results['device.browser']?.facts ?? {};
  const device: Record<string, string> = {
    Device: deviceLine(report.results),
    'Device memory':
      browser.deviceMemoryGB === undefined
        ? 'not reported'
        : `${browser.deviceMemoryGB} GB`,
    'Logical processors reported': String(
      browser.logicalProcessors ?? 'unknown'
    ),
  };

  // The device of the report: no other model, browser or GPU.
  result.rows = (result.rows ?? []).filter(
    (row) =>
      !Object.hasOwn(device, row.name) ||
      row.value === LEFT_OUT ||
      row.value === device[row.name] ||
      refuse(mode, 'a device limit shows another device') !== undefined
  );

  const progressWords =
    typeof progress === 'string' && progress !== LEFT_OUT
      ? progress
      : undefined;
  const evidence = result.evidence ?? [];
  const progressLines = evidence.filter((text) =>
    text.startsWith('progress: ')
  );
  const ledgerLines = evidence.filter((text) => text.startsWith('GPU ledger '));

  insist(
    saved
      ? (progressWords === undefined ||
          progressWords.startsWith(`${mark} (`)) &&
          progressLines.every(
            (text) =>
              text.startsWith(`progress: ${mark} (`) &&
              (progressWords === undefined ||
                text === `progress: ${progressWords}`)
          ) &&
          (ledger === undefined ||
            ledger === LEFT_OUT ||
            ledgerLines.every((text) => text === `GPU ledger ${ledger}`))
      : (progressWords === undefined ||
          progressWords === 'not saved before reload') &&
          ledger === undefined &&
          !ledgerLines.length &&
          progressLines.every(
            (text) => text === 'progress: not saved before reload'
          ) &&
          !result.notes?.length &&
          (result.warnings ?? []).every((text) =>
            text.includes(', before progress was saved). ')
          ),
    mode,
    'a device limit says two things of its progress'
  );
}

/** The rows of a result, when each is whole: none left out. */
const wholeRows = (result: ReportResult) =>
  (result.rows ?? []).every((row) => row.value !== LEFT_OUT)
    ? (result.rows ?? [])
    : undefined;

/** "n/m failed: a, b" or what a check says when none failed. */
const failedOr = (failed: string[], total: number, none: string) =>
  failed.length
    ? `${failed.length}/${total} failed: ${failed.join(', ')}`
    : none;

/**
 * The summary a check writes from its own rows, where its code writes it
 * so: a count of its rows that held, the values of rows again. Undefined
 * when its rows do not say, as when one is left out. A summary that says
 * otherwise shows one measurement twice, two ways.
 */
const SUMMARY_OF: Record<string, (result: ReportResult) => string | undefined> =
  Object.assign(Object.create(null), {
    'device.isolation': (result: ReportResult) => {
      const isolated = rowValue(result, 'Cross-origin isolated');
      const shared = rowValue(result, 'SharedArrayBuffer');

      return typeof isolated === 'string' &&
        typeof shared === 'string' &&
        isolated !== LEFT_OUT &&
        shared !== LEFT_OUT
        ? `isolated ${isolated}, shared memory ${shared}`
        : undefined;
    },
    'js.wasm': (result: ReportResult) => {
      const rows = wholeRows(result);
      const simd = rows?.find((row) => row.name === 'SIMD (128-bit)');

      return rows?.length && simd && rows.every((row) => row.ok !== undefined)
        ? `${rows.filter((row) => row.ok).length}/${rows.length} features; SIMD ${simd.ok ? 'yes' : 'no'}`
        : undefined;
    },
    'js.workers': (result: ReportResult) => {
      const rows = wholeRows(result);

      return rows?.length
        ? failedOr(
            rows.filter((row) => row.ok === false).map((row) => row.name),
            rows.length,
            `${rows.length}/${rows.length} ok`
          )
        : undefined;
    },
    'js.apis': (result: ReportResult) => {
      const rows = wholeRows(result);

      return rows?.length
        ? `${rows.filter((row) => row.ok).length}/${rows.length} available`
        : undefined;
    },
    'webgl.extensions': (result: ReportResult) => {
      const rows = wholeRows(result);

      return rows?.length
        ? `${rows.filter((row) => row.ok).length}/${rows.length} of the extensions Cornerstone reads`
        : undefined;
    },
    'webgl.limits': (result: ReportResult) => {
      const rows = wholeRows(result);
      const value = (name: string) =>
        rows?.find((row) => row.name === name)?.value;
      const [size, size3d, layers, samples] = [
        'MAX_TEXTURE_SIZE',
        'MAX_3D_TEXTURE_SIZE',
        'MAX_ARRAY_TEXTURE_LAYERS',
        'MAX_SAMPLES',
      ].map(value);

      return [size, size3d, layers, samples].every((part) => part !== undefined)
        ? `2D ${Number(size)}, 3D ${Number(size3d)}, layers ${layers}, samples ${samples}`
        : undefined;
    },
    'textures.targets': (result: ReportResult) => {
      const rows = wholeRows(result);
      const failed = rows?.filter((row) => row.ok === false) ?? [];

      return rows?.length
        ? failed.length
          ? `${failed.length} failed: ${failed.map((row) => row.name).join(', ')}`
          : `${rows.filter((row) => row.ok).length} targets ok`
        : undefined;
    },
    'quirks.unpack': (result: ReportResult) => {
      const rows = wholeRows(result)?.filter(
        (row) => row.name !== 'State before the probe'
      );
      const failed = rows?.filter((row) => row.ok === false) ?? [];

      return rows?.length
        ? failed.length
          ? `${failed.length}/${rows.length} failed`
          : `${rows.length} cases ok`
        : undefined;
    },
    'quirks.contextLoss': (result: ReportResult) => {
      const rows = wholeRows(result);
      const failed = rows?.filter((row) => row.ok === false) ?? [];

      return rows?.length
        ? failed.length
          ? `failed at: ${failed.map((row) => row.name).join(', ')}`
          : 'lost, restored, redrew'
        : undefined;
    },
    'quirks.shaderMath': (result: ReportResult) => {
      const words = (name: string) =>
        /\((\d+) bits/.exec(String(rowValue(result, name) ?? ''))?.[1];
      const high = words('highp smallest step at 1.0');
      const medium = words('mediump smallest step at 1.0');

      return high && medium
        ? `highp ${high} bits, mediump ${medium} bits; `
        : undefined;
    },
    memory: (result: ReportResult) => {
      const used = rowValue(result, 'JS heap used');
      const limit = rowValue(result, 'JS heap limit');

      return used === 'not reported' && limit === 'not reported'
        ? 'heap not reported'
        : typeof used === 'string' &&
            typeof limit === 'string' &&
            used.endsWith(' MB') &&
            limit.endsWith(' MB')
          ? `heap ${used} of ${limit}`
          : undefined;
    },
    ...Object.fromEntries(
      Object.entries(SYNTAX_GROUPS).map(([group, syntaxes]) => [
        `decode.${group}`,
        (result: ReportResult) => {
          const rows = wholeRows(result);
          const failed = (rows ?? [])
            .filter((row) => row.ok === false)
            .map((row) => row.name.replace(/ \([\d.]+\)$/, ''));

          return rows?.length
            ? failed.length
              ? `${failed.length} failed: ${failed.join(', ')}`
              : `${rows.filter((row) => row.ok !== undefined).length}/${syntaxes.length} ok`
            : undefined;
        },
      ])
    ),
  });

/** Checks whose summary from their rows is how it starts, not all of it. */
const SUMMARY_STARTS = ['quirks.shaderMath'];

/**
 * What a check shows again of its facts, as the page writes it from them,
 * and only from them: a fact that is absent shows as absent. A row's value
 * by its label: the text, a test of the text, null for no row (or one left
 * out), undefined for a row the facts say nothing of. Its summary: the
 * text, a test of it, or null when it must be left out. Its warnings,
 * exactly, and its status, where the facts give them.
 */
type Shown = {
  rows?: Record<
    string,
    string | null | undefined | ((value: string) => boolean)
  >;
  summary?: string | null | ((summary: string) => boolean);
  warnings?: string[];
  status?: CheckStatus;
  /** A cell of a table by its title, the first cell of its row and its column. */
  cells?: Array<{
    table: string;
    key: string;
    column: number;
    is: (value: string) => boolean;
  }>;
};

/** A fact as text, or undefined for no fact. */
const shownFact = (value: FactValue | undefined) =>
  value === undefined ? undefined : String(value);

/** A fact's text, or null where the fact is absent. */
const factOrNone = (value: FactValue | undefined) =>
  value === undefined ? null : String(value);

/** The values each check shows again of its facts. */
const SHOWN: Record<
  string,
  (facts: Record<string, FactValue>, report: DebugReport) => Shown
> = Object.assign(Object.create(null), {
  'device.browser': (facts: Record<string, FactValue>): Shown => ({
    rows: {
      Browser: factOrNone(facts.browser),
      System: shownFact(facts.system) ?? 'unknown',
      'Model reported by browser': shownFact(facts.model) ?? 'not reported',
      'Embedded browser': facts.embedded === true ? 'yes' : null,
      'Logical processors reported': factOrNone(facts.logicalProcessors),
      'Device memory':
        facts.deviceMemoryGB === undefined
          ? 'not reported'
          : `${facts.deviceMemoryGB} GB (browser rounded)`,
      'JS heap limit':
        facts.heapLimitMB === undefined
          ? 'not reported'
          : `${facts.heapLimitMB} MB`,
    },
    summary:
      facts.browser === undefined || facts.logicalProcessors === undefined
        ? null
        : [
            facts.browser,
            facts.model,
            `${facts.logicalProcessors} logical processors`,
            facts.deviceMemoryGB !== undefined && `${facts.deviceMemoryGB} GB`,
          ]
            .filter(Boolean)
            .join(', '),
  }),
  'device.screen': (facts: Record<string, FactValue>): Shown => ({
    rows: {
      'Pixel ratio':
        facts.pixelRatio === undefined
          ? null
          : `${facts.pixelRatio} (rounded to 0.25)`,
      'Color depth':
        facts.colorDepth === undefined ? null : `${facts.colorDepth} bits`,
      'Color gamut': shownFact(facts.gamut) ?? 'unknown',
      HDR: factOrNone(facts.hdr),
      'HDR video': factOrNone(facts.hdrVideo),
    },
    summary:
      facts.pixelRatio === undefined
        ? null
        : `pixel ratio ${facts.pixelRatio}, ${facts.gamut ?? 'unknown gamut'}`,
  }),
  'webgl.contexts': (facts: Record<string, FactValue>): Shown =>
    facts.webgl2 === false
      ? {
          rows: {
            WebGL2: (value) => value.startsWith('not available: '),
            'Shading language': null,
            Renderer: null,
            'Software rasterizer': null,
            'Major performance caveat': null,
          },
          summary: 'no WebGL2 (CPU fallback)',
          status: 'failed',
        }
      : facts.webgl2 === true
        ? {
            rows: {
              WebGL2: factOrNone(facts.version),
              'WebGL 1': null,
              'Shading language': factOrNone(facts.glsl),
              Renderer: shownFact(facts.renderer) ?? 'hidden',
              'Software rasterizer':
                facts.software === undefined
                  ? null
                  : facts.software
                    ? 'yes (slow)'
                    : 'no',
            },
            summary: shownFact(facts.renderer) ?? 'WebGL2',
            warnings: facts.software
              ? [
                  `WebGL uses software rendering (${facts.renderer}); drawing will be slow.`,
                ]
              : [],
            status: facts.software ? 'warning' : 'passed',
          }
        : {
            rows: {
              WebGL2: null,
              'Shading language': null,
              Renderer: null,
              'Software rasterizer': null,
            },
            summary: null,
          },
  'webgl.limits': (facts: Record<string, FactValue>): Shown => {
    const size = (fact: FactValue | undefined) =>
      typeof fact === 'number' ? String(fact) : 'NaN';
    const sizeRow = (fact: FactValue | undefined) =>
      typeof fact === 'number'
        ? String(fact)
        : (value: string) => !/^\d/.test(value);
    const max2d = facts.maxTextureSize as number | undefined;
    const max3d = facts.max3DTextureSize as number | undefined;
    const warnings = [
      ...(max3d && max3d < 2048
        ? [
            `Max 3D texture is ${max3d} px/side; larger volumes scale down or use 2D textures.`,
          ]
        : []),
      ...(max2d && max2d < 8192
        ? [`Max 2D texture is ${max2d} px/side; larger images scale down.`]
        : []),
    ];

    return {
      rows: {
        MAX_TEXTURE_SIZE: sizeRow(max2d),
        MAX_3D_TEXTURE_SIZE: sizeRow(max3d),
      },
      summary: (summary) =>
        summary.startsWith(`2D ${size(max2d)}, 3D ${size(max3d)}, `),
      warnings,
      status: warnings.length ? 'warning' : 'passed',
    };
  },
  'webgl.precision': (facts: Record<string, FactValue>): Shown => {
    const bits = facts.fragmentHighPrecision;

    return typeof bits === 'number'
      ? {
          summary: `fragment highp ${bits} bits`,
          cells: [
            {
              table: 'Reported shader precision',
              key: 'fragment high float',
              column: 2,
              is: (value) =>
                value === String(bits) || (bits === 0 && value === 'unknown'),
            },
          ],
          warnings:
            bits >= 23
              ? []
              : [
                  `Fragment highp float has ${bits} bits; 16-bit data will lose precision.`,
                ],
          status: bits >= 23 ? 'passed' : 'warning',
        }
      : { summary: null, warnings: [], status: 'passed' };
  },
  'quirks.shaderMath': (facts: Record<string, FactValue>): Shown => {
    const bits = facts.highBits;

    return typeof bits === 'number'
      ? {
          rows: {
            'highp smallest step at 1.0': `2^-${bits - 1} (${bits} bits)`,
          },
          summary: (summary) => summary.startsWith(`highp ${bits} bits, `),
        }
      : { rows: { 'highp smallest step at 1.0': null }, summary: null };
  },
  'textures.2d': (facts: Record<string, FactValue>): Shown => ({
    rows: {
      'Integer output without highp': factOrNone(
        facts.integerOutputWithoutHighp
      ),
    },
  }),
  webgpu: (facts: Record<string, FactValue>): Shown =>
    facts.available === true && typeof facts.device === 'string'
      ? {
          rows: { WebGPU: 'available', Device: facts.device },
          summary: `device ${facts.device}`,
        }
      : { rows: { WebGPU: null, Device: null }, summary: null },
  // The heap and the device's memory again: as the browser check found them.
  memory: (_facts: Record<string, FactValue>, report: DebugReport): Shown => {
    const browser = report.results['device.browser'];
    const facts = browser?.facts ?? {};
    const measured =
      !!browser && browser.status === 'passed' && !!browser.facts?.browser;

    return measured
      ? {
          rows: {
            'JS heap limit':
              facts.heapLimitMB === undefined
                ? 'not reported'
                : `${facts.heapLimitMB} MB`,
            'Device memory':
              facts.deviceMemoryGB === undefined
                ? 'not reported'
                : `${facts.deviceMemoryGB} GB`,
          },
          summary: (summary) =>
            facts.heapLimitMB === undefined
              ? summary === 'heap not reported'
              : summary.endsWith(` of ${facts.heapLimitMB} MB`),
        }
      : {};
  },
});

/**
 * Keeps a check's rows, summary, cells, warnings and status only where they
 * show its facts as the page writes them from them: another value is
 * refused, or left out in `repair` mode, as is a row the facts leave out;
 * a status or warnings the facts do not give are refused in both modes.
 */
function showsItsFacts(
  result: ReportResult,
  shown: Shown,
  mode: CleanMode
): void {
  if (result.rows) {
    result.rows = result.rows.filter((row) => {
      const expected =
        shown.rows && Object.hasOwn(shown.rows, row.name)
          ? shown.rows[row.name]
          : undefined;

      return (
        expected === undefined ||
        row.value === LEFT_OUT ||
        (typeof expected === 'function'
          ? expected(String(row.value))
          : expected !== null && String(row.value) === expected) ||
        refuse(mode, 'a row shows a fact as another value') !== undefined
      );
    });
  }

  const { summary } = shown;

  if (
    summary !== undefined &&
    result.summary !== LEFT_OUT &&
    (summary === null ||
      (typeof summary === 'function'
        ? !summary(result.summary)
        : result.summary !== summary))
  ) {
    refuse(mode, 'a summary shows a fact as another value');
    result.summary = LEFT_OUT;
  }

  for (const cell of shown.cells ?? []) {
    const table = result.tables?.find((entry) => entry.title === cell.table);
    const row = (
      table?.rows as Array<Array<string | number>> | undefined
    )?.find((entry) => entry[0] === cell.key);
    const value = row?.[cell.column];

    if (row && value !== LEFT_OUT && !cell.is(String(value))) {
      refuse(mode, 'a cell shows a fact as another value');
      row[cell.column] = LEFT_OUT;
    }
  }

  insist(
    (shown.warnings === undefined ||
      exactly(result.warnings, shown.warnings)) &&
      (shown.status === undefined || result.status === shown.status),
    mode,
    'a check says another verdict than its facts give'
  );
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
 * A report with only the fields and values it may hold: each text in a
 * form the check writes, and the run whole and coherent. `strict` throws
 * `ReportRefused` at the first value it would not keep; `repair` leaves out
 * a text of another form, or a row the check does not write, so the page's
 * own report always passes `strict` afterwards. What a report cannot do
 * without (its version, options and finished results, each check of the
 * run, a coherent set of skips, reloads and limits) is refused in both
 * modes: the page then needs a new run. A report of another kind or version
 * is refused in both. `scenes` names the scenes of the rendering check
 * (`sceneCatalogOf`). `unfinished` checks the report of a run that has not
 * finished, as a page reloaded in the middle of it holds: the results of
 * the checks that ran, each as a finished run would hold it. A check may be
 * left out before one that ran: one that a past run skipped for time.
 */
export function cleanReport(
  value: unknown,
  mode: CleanMode,
  scenes: SceneCatalog,
  { unfinished = false }: { unfinished?: boolean } = {}
): DebugReport {
  if (
    !isObject(value) ||
    value.kind !== REPORT_KIND ||
    value.version !== REPORT_VERSION
  ) {
    throw new ReportRefused(REFRESH_MESSAGE);
  }

  onlyKeys(value, REPORT_KEYS, mode, 'the report');

  const options = isObject(value.options) ? value.options : {};

  insist(
    typeof value.cornerstone === 'string' &&
      value.cornerstone.length <= LIMITS.version &&
      VERSION_WORDS.test(value.cornerstone),
    mode,
    'the version is not a version'
  );
  onlyKeys(
    options,
    ['heavy', 'phone', 'cpu', 'budgetSeconds'],
    mode,
    'the options'
  );
  insist(
    ['heavy', 'phone', 'cpu'].every((key) => typeof options[key] === 'boolean'),
    mode,
    'an option is not true or false'
  );
  insist(value.finished === !unfinished, mode, 'the run did not finish');

  insist(
    Number.isInteger(value.reloads) &&
      (value.reloads as number) >= 0 &&
      (value.reloads as number) <= 1000,
    mode,
    'the reloads are not a count'
  );

  const reloads = value.reloads as number;
  const report: DebugReport = {
    kind: REPORT_KIND,
    version: REPORT_VERSION,
    cornerstone: value.cornerstone as string,
    options: {
      heavy: options.heavy as boolean,
      phone: options.phone as boolean,
      cpu: options.cpu as boolean,
    },
    durationMs: 0,
    finished: !unfinished,
    reloads,
    interrupted: [],
    wakeLock: [],
    results: {},
    errors: [],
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

  // Every check of the run has a result, and no other check has one; a run
  // that has not finished has results of the checks that ran.
  const catalog = catalogOf(report.options);
  const listed = new Set(catalog.map((entry) => entry.id));
  const results = isObject(value.results) ? value.results : undefined;

  insist(!!results, mode, 'the results are not an object');

  for (const id of Object.keys(results as object)) {
    if (!listed.has(id)) {
      refuse(mode, 'a result is not of a check of the run');
    }
  }

  const checks = unfinished
    ? catalog.filter((entry) => Object.hasOwn(results as object, entry.id))
    : catalog;

  const matchers = matchersOf(scenes);

  for (const entry of checks) {
    insist(
      Object.hasOwn(results as object, entry.id),
      mode,
      'a check of the run has no result'
    );
    report.results[entry.id] = cleanResult(
      (results as Record<string, unknown>)[entry.id],
      matchers[entry.id],
      mode
    );
  }

  // The time of the run is the time of its checks.
  const spent = Object.values(report.results).reduce(
    (sum, result) => sum + result.ms,
    0
  );

  if (value.durationMs !== spent) {
    refuse(mode, 'the duration is not the time of the checks');
  }

  report.durationMs = spent;

  const interrupted = Array.isArray(value.interrupted)
    ? (value.interrupted as unknown[])
    : [undefined];

  insist(
    interrupted.length <= reloads &&
      new Set(interrupted).size === interrupted.length &&
      interrupted.every(
        (id) => typeof id === 'string' && Object.hasOwn(report.results, id)
      ),
    mode,
    'an interrupted check is not a check of the run'
  );
  report.interrupted = interrupted as string[];

  // Each result in the shape of its kind (`outcomeKind`): a skip, a stop, a
  // reload or a limit as the runner gives it, a scene's status as its own
  // Status row says, and the values a check shows again of its facts, as it
  // writes them from them. A run has no time limit, so a check may start
  // whatever the time spent. Only a run that says it had one, by its budget
  // or a skip for time, is a past run (`PAST_TIME_LIMIT`), whose starts and
  // skips are as that limit allowed them: a check ran when its estimate fit
  // the time left, the limit less the time of the checks before it, which
  // the runner summed of their times within half a ms of each one's whole
  // ms, and rounded once more at each reload; a check that started could run
  // past it. All before a count or a set of pictures is read of the report.
  const limited =
    report.options.budgetSeconds !== undefined ||
    Object.values(report.results).some(isTimeSkip);
  const limit =
    (report.options.budgetSeconds
      ? report.options.budgetSeconds * 1000
      : PAST_TIME_LIMIT.runMs) +
    (report.options.heavy ? PAST_TIME_LIMIT.heavyMs : 0);
  let spentBefore = 0;
  let ranBefore = 0;
  /** The checks that ran: only they, and the page around them, see errors. */
  const ran = new Set<string>();

  for (const entry of checks) {
    const result = report.results[entry.id];
    const kind = outcomeKind(
      entry,
      result,
      matchers[entry.id],
      report,
      scenes,
      mode
    );
    const estimate = PAST_TIME_LIMIT.estimatesMs[entry.id];
    const left = limit - spentBefore;
    const slack = 0.5 * (ranBefore + reloads) + 1e-6;

    if (kind === 'time') {
      insist(
        estimate > left - slack &&
          saysTimeLeft(result.summary, estimate, left, slack),
        mode,
        'a check was skipped for time with time left'
      );
    } else if (limited && kind !== 'heavy' && estimate !== undefined) {
      insist(
        estimate <= left + slack,
        mode,
        'a check started without the time for it'
      );
    }

    if (kind !== 'heavy' && kind !== 'time') {
      ranBefore++;
      ran.add(entry.id);
    }

    spentBefore += result.ms;
  }

  // A run that has not finished runs its first check without a result now:
  // it may have seen errors already.
  const next = catalog.find(({ id }) => !report.results[id])?.id;

  // The version that ran the checks is the one Cornerstone's init found.
  const init = report.results['cs.init'];
  const versionRow = init?.rows?.find((row) => row.name === 'Version');

  insist(
    !init ||
      ((!versionRow ||
        versionRow.value === LEFT_OUT ||
        versionRow.value === report.cornerstone) &&
        (!/^\d/.test(init.summary) ||
          init.summary.startsWith(`${report.cornerstone}; `))),
    mode,
    'the version is not the one that ran the checks'
  );

  const wakeLock = Array.isArray(value.wakeLock)
    ? (value.wakeLock as unknown[])
    : [];

  insist(
    wakeLock.length === reloads + 1 &&
      wakeLock.every(
        (entry, index) =>
          typeof entry === 'string' &&
          entry.length <= LIMITS.wakeLockAnswer &&
          (index ? LATER_WAKE_LOCK : FIRST_WAKE_LOCK).test(entry)
      ),
    mode,
    'a wake lock answer is not one the page gives'
  );
  report.wakeLock = wakeLock as string[];

  if (value.saveFailed !== undefined) {
    if (cleanBoolean(value.saveFailed, mode, 'saveFailed')) {
      report.saveFailed = true;
    }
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

    // Not across a reload: the two samples would be of different pages.
    if (reloads) {
      refuse(mode, 'a frame rate across a reload');
    } else if (start && end) {
      report.frameRate = { start, end };
    }
  }

  const errorChecks = new Set([
    'page',
    'between checks',
    ...ran,
    ...(next ? [next] : []),
  ]);
  const errors =
    cleanList(value.errors, LIMITS.errors, mode, 'errors', (entry) =>
      cleanError(entry, errorChecks, mode)
    ) ?? [];
  const seen = new Set<string>();

  for (const entry of errors) {
    const key = `${entry.check}|${entry.kind}|${entry.code}`;

    if (seen.has(key)) {
      refuse(mode, 'an error is counted twice');
      continue;
    }

    seen.add(key);
    report.errors.push(entry);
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

/**
 * Which pictures a submission holds, in the words of its record: every
 * scene that ran, or only those that did not pass (the pictures of all were
 * too large to send), each with or without some pictures this browser no
 * longer had; or none, and why.
 */
export const PICTURE_SETS = {
  all: 'all scenes',
  'all:partial': 'all scenes, without some pictures this browser no longer had',
  'not-passed': 'only the scenes that did not pass: all of them were too large',
  'not-passed:partial':
    'only the scenes that did not pass, without some pictures this browser no longer had: all of them were too large',
  'none:too-large': 'left out: too large',
  'none:no-scenes': 'none: no scene ran',
  'none:zip-failed': 'left out: the page could not build them',
  'none:unavailable': 'none: this browser had no picture of the scenes',
} as const;

export type PictureSet = keyof typeof PICTURE_SETS;

const NOT_PASSED: readonly CheckStatus[] = ['failed', 'warning', 'limit'];

/**
 * The scenes whose pictures a set may hold: the scenes that ran, or those of
 * them that did not pass; none for a set without pictures.
 */
export function scenesOfSet(report: DebugReport, set: PictureSet): string[] {
  const notPassed = set === 'not-passed' || set === 'not-passed:partial';

  if (!notPassed && set !== 'all' && set !== 'all:partial') {
    return [];
  }

  return Object.entries(report.results)
    .filter(
      ([id, result]) =>
        id.startsWith(SCENE_PREFIX) &&
        result.status !== 'skipped' &&
        (!notPassed || NOT_PASSED.includes(result.status))
    )
    .map(([id]) => id.slice(SCENE_PREFIX.length));
}

/**
 * Whether a set agrees with the report: no scene ran exactly for
 * `none:no-scenes`, and only the scenes that did not pass are sent when
 * some passed and some did not.
 */
export function isPictureSetOf(report: DebugReport, set: PictureSet): boolean {
  const ran = scenesOfSet(report, 'all').length;
  const notPassed = scenesOfSet(report, 'not-passed').length;

  if (set === 'none:no-scenes') {
    return !ran;
  }

  if (set === 'not-passed' || set === 'not-passed:partial') {
    return notPassed > 0 && notPassed < ran;
  }

  return ran > 0;
}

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
    // The GPU's line as the check kept it (`gpuLine`).
    webgl.webgl2 === false ? 'no WebGL2' : (webgl.renderer ?? 'unknown'),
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
        browser.heapLimitMB ? `JS heap limit ${browser.heapLimitMB} MB` : ''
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
          ? String(webgl.renderer ?? 'unknown')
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
