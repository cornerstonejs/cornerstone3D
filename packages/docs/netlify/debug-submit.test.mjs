/**
 * Tests of the function that takes device check submissions
 * (functions/debug-submit.mts), against a local Netlify Blobs server.
 *
 * Run from the repository root with Node 24, after `pnpm install`:
 *
 *   node --test packages/docs/netlify/debug-submit.test.mjs
 *
 * `DEBUG_SUBMIT_INVOKE=<module>` runs the same tests through another way of
 * calling the function, such as its deploy bundle. That module exports
 * `invoke(request, context, blobs)`, where `context` is what Netlify would
 * pass and `blobs` the local server's address, token and site; it resolves
 * to the Response.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  constants as zlibConstants,
  crc32,
  deflateRawSync,
  deflateSync,
  inflateSync,
} from 'node:zlib';
import { getStore } from '@netlify/blobs';
import { BlobsServer } from '@netlify/blobs/server';
import {
  DEVICE_NAME_REFUSED,
  checkDeviceName,
} from '../../core/examples/debug/shared/deviceName.ts';
import {
  MAX_PICTURES,
  drawnPictureNamesOf,
  inflateExact,
  pictureNamesOf,
  reencodedPng,
  strippedPng,
} from '../../core/examples/debug/shared/pictureFiles.ts';
import {
  ALL_SCENARIOS,
  SERIES,
} from '../../core/examples/renderingCheck/scenarios.ts';
import {
  readZipEntries,
  writeZip,
} from '../../core/examples/renderingCheck/zip.ts';
import {
  CheckError,
  EARLIER_PAGE,
  FRESH_RUN,
  PAST_TIME_LIMIT,
  PICTURE_SETS,
  PROBE_PAIRS,
  REFRESH_MESSAGE,
  ReportRefused,
  STEP_MAX,
  catalogOf,
  checkResultOf,
  cleanReport,
  counts,
  duration,
  sceneCatalogOf,
  errorCode,
  errorSource,
  errorTextOf,
  errorWords,
  gpuLine,
  isCheckErrorWords,
  isStepOf,
  probeAgreement,
  probeLinearDisagreement,
  probeVerdictsOf,
  reloadWarning,
  reportMarkdown,
  safe,
  scenesOfSet,
  stackFrames,
  UNREADABLE_STACK,
  uncaughtMessage,
} from '../../core/examples/debug/shared/reportFormat.ts';

const STORE = 'debug-submissions';
const ID = /^(\d{6})-[0-9A-HJKMNP-TV-Z]{6}$/;
const BLOBS = { siteID: 'test-site', token: 'test-token' };
const NOT_TAKEN = 'the report holds a value the server does not take';
/** What Netlify would know of the person: none of it may be stored. */
const IP = '198.51.100.23';
const PRIVATE = [
  IP,
  'COOKIE-MARKER',
  'UA-MARKER',
  'REFERER-MARKER',
  'GEO-MARKER',
];
const CONTEXT = {
  deploy: { context: 'dev', id: 'test-deploy' },
  ip: IP,
  geo: { city: 'GEO-MARKER-CITY', latitude: 12.3456, longitude: 65.4321 },
  cookies: { get: () => 'COOKIE-MARKER' },
};

/** The scenes of the rendering check, as the page and the function name them. */
const SCENES = sceneCatalogOf(ALL_SCENARIOS, SERIES);
const OPTIONS = { heavy: true, phone: true, cpu: false };

/**
 * The results of a run on a phone with the heavy test that the tests look
 * at closely: what a few checks say, a format that reads wrong, a rendered
 * scene, and the heavy test meeting a limit of the device in the one
 * reload. Every other check of the run ran as `FILLER` gives it.
 */
const DETAILED = {
  'device.browser': {
    status: 'passed',
    ms: 500,
    summary: 'Chrome 159, CPH2747, 8 or more logical processors, 8 GB',
    rows: [
      { name: 'Browser', value: 'Chrome 159' },
      { name: 'System', value: 'Android 17' },
      { name: 'Model reported by browser', value: 'CPH2747' },
      { name: 'Embedded browser', value: 'yes' },
      { name: 'Logical processors reported', value: '8 or more' },
      { name: 'Device memory', value: '8 GB (browser rounded)' },
      { name: 'JS heap limit', value: 'not reported' },
    ],
    facts: {
      browser: 'Chrome 159',
      system: 'Android 17',
      model: 'CPH2747',
      embedded: true,
      logicalProcessors: '8 or more',
      deviceMemoryGB: 8,
    },
  },
  'device.screen': {
    status: 'passed',
    ms: 1,
    summary: 'pixel ratio 3.5, srgb',
    rows: [
      { name: 'Pixel ratio', value: '3.5 (rounded to 0.25)' },
      { name: 'HDR', value: 'yes' },
    ],
    facts: {
      pixelRatio: 3.5,
      gamut: 'srgb',
      hdr: 'yes',
      hdrVideo: 'unknown',
      colorDepth: 24,
    },
  },
  'webgl.contexts': {
    status: 'passed',
    ms: 5,
    summary: 'Adreno 840 · OpenGL ES (ANGLE)',
    rows: [
      { name: 'WebGL2', ok: true, value: 'WebGL 2.0 (OpenGL ES 3.0 Chromium)' },
      { name: 'Renderer', value: 'Adreno 840 · OpenGL ES (ANGLE)' },
      { name: 'Software rasterizer', ok: true, value: 'no' },
    ],
    facts: {
      webgl2: true,
      renderer: 'Adreno 840 · OpenGL ES (ANGLE)',
      software: false,
      version: 'WebGL 2.0 (OpenGL ES 3.0 Chromium)',
    },
  },
  'textures.2d': {
    status: 'failed',
    ms: 1,
    summary: '1/13 failed: R16F (half float data)',
    rows: [
      {
        name: 'R16F (half float data): 16-bit fallback',
        ok: false,
        value:
          'upload ok; stored right; texelFetch 1/8 wrong: read [0] for [0.5]; texture() right',
      },
    ],
    warnings: [
      '2D formats that fail even without filtering: R16F (half float data).',
    ],
    evidence: [
      'R16F (half): sampling wrong, stored values right; read [0] for [0.5]',
    ],
  },
  'quirks.nanInf': {
    status: 'warning',
    ms: 1,
    summary: '0/0 NaN; textures keep NaN unclear',
    warnings: [
      'NaN and infinity in float textures reads right one way and wrong the other, so the page cannot tell which is at fault.',
    ],
  },
  'cs.scenario.wholeBodyCtMpr': {
    status: 'passed',
    ms: 20000,
    summary: 'rendered; first picture 2100 ms, loaded 3000 ms',
    rows: [
      { name: 'Status', ok: true, value: 'rendered' },
      { name: 'Pane CT axial', ok: true, value: 'match 0.989' },
      {
        name: 'Pane CT sagittal',
        ok: true,
        value: 'match 0.99; oblique weak 0.91',
      },
      { name: 'Pane CT coronal', ok: true, value: 'match 0.98' },
    ],
  },
  'cs.scenario.thinCtMpr': {
    status: 'limit',
    ms: 30000,
    summary: 'tab stopped: loading, 812 of 1232 images, image cache 410 MB',
    rows: [
      {
        name: 'What happened',
        value: 'browser stopped and reloaded tab during test',
      },
    ],
  },
  memory: { status: 'passed', ms: 1, summary: 'heap not reported' },
};

/** A scene that rendered, as its check words it. */
const RENDERED = {
  status: 'passed',
  ms: 3000,
  summary: 'rendered',
  rows: [{ name: 'Status', ok: true, value: 'rendered' }],
};

/** What every other check of the run says: as little as it writes. */
const FILLER = {
  'device.browser': DETAILED['device.browser'],
  'device.isolation': {
    status: 'passed',
    ms: 2,
    summary: 'isolated yes, shared memory yes',
  },
  'js.wasm': { status: 'passed', ms: 2, summary: '4/4 features; SIMD yes' },
  'js.workers': { status: 'passed', ms: 30, summary: '7/7 ok' },
  'js.apis': { status: 'passed', ms: 20, summary: '6/6 available' },
  'webgl.limits': {
    status: 'passed',
    ms: 1,
    summary: '2D 16384, 3D 2048, layers 2048, samples 4',
    facts: { maxTextureSize: 16384, max3DTextureSize: 2048 },
  },
  'webgl.precision': {
    status: 'passed',
    ms: 1,
    summary: 'fragment highp 23 bits',
    facts: { fragmentHighPrecision: 23 },
  },
  'webgl.extensions': {
    status: 'passed',
    ms: 1,
    summary: '8/10 of the extensions Cornerstone reads',
  },
  'textures.3d': { status: 'passed', ms: 40, summary: '6 formats ok' },
  'textures.targets': { status: 'passed', ms: 20, summary: '14 targets ok' },
  'quirks.lastVertex': {
    status: 'passed',
    ms: 5,
    summary: 'reads all vertices',
  },
  'quirks.shaderMath': {
    status: 'passed',
    ms: 5,
    summary: 'highp 24 bits, mediump 16 bits; product exact',
    facts: { highBits: 24 },
  },
  'quirks.fragCoord': {
    status: 'passed',
    ms: 5,
    summary: 'exact across 4096 px',
  },
  'quirks.discard': { status: 'passed', ms: 5, summary: 'ok' },
  'quirks.unpack': { status: 'passed', ms: 5, summary: '11 cases ok' },
  'quirks.floatTextures': {
    status: 'passed',
    ms: 5,
    summary: 'large values exact; filter ~8 bits',
  },
  webgpu: {
    status: 'skipped',
    ms: 1,
    summary: 'not supported',
    facts: { available: false },
  },
  'cs.init': {
    status: 'passed',
    ms: 300,
    summary: '6.0.0-beta.17; auto -> GPU',
  },
  'cs.selfTest': {
    status: 'passed',
    ms: 200,
    summary: 'passed: R16_SNORM, R16, R32F',
  },
  'cs.planar': {
    status: 'passed',
    ms: 400,
    summary: 'Axial (webgl): match 0.99',
  },
  'cs.reformat': {
    status: 'passed',
    ms: 300,
    summary: 'Oblique 25° (webgl): match 0.98',
  },
  'cs.mip': { status: 'passed', ms: 300, summary: 'MIP (webgl): match 0.97' },
  'cs.labelmap': {
    status: 'passed',
    ms: 300,
    summary: 'Fill and outline: match 0.99',
  },
  'cs.fusion': {
    status: 'passed',
    ms: 300,
    summary: 'Color over gray: match 0.99',
  },
  'cs.volume3d': { status: 'passed', ms: 300, summary: 'rendered in 25 ms' },
  'bench.draw': {
    status: 'passed',
    ms: 600,
    summary: 'Scroll webgl: median 3.0 ms',
  },
  'bench.reslice': {
    status: 'passed',
    ms: 200,
    summary: '2.0 ms/MP wide, 3.0 ms/MP narrow (1.5x)',
  },
  'bench.upload': { status: 'passed', ms: 200, summary: '900 MB/s' },
  'decode.reference': {
    status: 'passed',
    ms: 100,
    summary: '262144 px, -1024..3071',
  },
  ...Object.fromEntries(
    [
      'jpeg',
      'jpegls',
      'j2k',
      'htj2k',
      'rle',
      'deflate',
      'jpegxl',
      'others',
    ].map((group) => [
      `decode.${group}`,
      { status: 'passed', ms: 100, summary: '1/1 ok' },
    ])
  ),
  'bench.decode': { status: 'passed', ms: 300, summary: 'JPEG-LS 12 ms' },
  'textures.size3d': {
    status: 'passed',
    ms: 900,
    summary: 'max 256 MB (cap 512 MB), edge 2048 ok',
  },
  'quirks.contextLoss': {
    status: 'passed',
    ms: 100,
    summary: 'lost, restored, redrew',
  },
  'cs.contextLoss': {
    status: 'passed',
    ms: 900,
    summary: 'restored; auto-redraw yes; after: match 0.99',
  },
  'cs.scenario.wholeBodyPetMpr': RENDERED,
  'cs.scenario.wholeBodyPetMip': RENDERED,
  'cs.scenario.wholeBodyFusionMpr': RENDERED,
  'cs.scenario.tmtv': RENDERED,
  'cs.surface': {
    status: 'passed',
    ms: 1200,
    summary: 'PolySeg 1200 ms; visible',
  },
  'cs.scenario.thinCtMpr': { ...RENDERED, ms: 60_000 },
};

/** The time limit a page up to 6.0.0-beta.31 gave a run, in ms. */
const pastLimitOf = (options) =>
  (options.budgetSeconds
    ? options.budgetSeconds * 1000
    : PAST_TIME_LIMIT.runMs) + (options.heavy ? PAST_TIME_LIMIT.heavyMs : 0);

/** The words with which such a page skipped a check, with this time left. */
const timeSkip = (id, left) =>
  `out of time (needs ~${duration(PAST_TIME_LIMIT.estimatesMs[id])}, ${duration(Math.max(0, left))} left)`;

/**
 * The results of every check of a run, as the runner gives them: a heavy
 * test the options leave out is skipped; any other runs, whatever the time
 * spent, and says what `detailed` or `FILLER` gives it. In a `past` run, of a
 * page up to 6.0.0-beta.31 that had a time limit, a check whose estimate is
 * more than the time left is skipped for time, in the words of that page.
 */
function runResults(
  options = OPTIONS,
  detailed = DETAILED,
  past = options.budgetSeconds !== undefined
) {
  const limit = past ? pastLimitOf(options) : Infinity;
  let spent = 0;

  return Object.fromEntries(
    catalogOf(options).map((entry) => {
      const result =
        entry.heavy && !options.heavy
          ? { status: 'skipped', ms: 0, summary: 'heavy test unchecked' }
          : PAST_TIME_LIMIT.estimatesMs[entry.id] > limit - spent
            ? {
                status: 'skipped',
                ms: 0,
                summary: timeSkip(entry.id, limit - spent),
              }
            : (detailed[entry.id] ?? FILLER[entry.id]);

      spent += result.ms;

      return [entry.id, result];
    })
  );
}

/** A value as JSON keeps it. */
const plainOf = (value) => JSON.parse(JSON.stringify(value));

/** The time of a run: the time of its checks. */
const durationOf = (results) =>
  Object.values(results).reduce((sum, result) => sum + result.ms, 0);

/** A report of version 3 as the page sends it, cleaned already. */
const REPORT = {
  kind: 'cornerstone-device-check',
  version: 3,
  cornerstone: '6.0.0-beta.17',
  options: OPTIONS,
  durationMs: durationOf(runResults()),
  finished: true,
  reloads: 1,
  interrupted: ['cs.scenario.thinCtMpr'],
  wakeLock: ['yes', 'no (refused: NotAllowedError) (no tap)'],
  results: runResults(),
  errors: [
    {
      check: 'cs.contextLoss',
      kind: 'warn',
      code: 'context lost during context-loss test',
      count: 1,
    },
  ],
};

/** A result of the run changed by `edit`, in a copy of the report. */
const editResult = (id, edit) => (report) => {
  edit(report.results[id]);

  return report;
};

/**
 * What a page of another kind, or someone, could put in a report that the
 * format does not take: each refused by the function, and left out or
 * refused by the page's own check. A marker, EXAMPLE, must not survive.
 */
const REPORT_INJECTIONS = [
  ['a field it may not have', (r) => ({ ...r, runId: 'b5de3c2c6e0a' })],
  ['a start time', (r) => ({ ...r, startedAt: '2026-12-19T10:00:00Z' })],
  [
    'a result of no check',
    (r) => (
      (r.results['device.secret'] = { status: 'passed', ms: 0, summary: 'ok' }),
      r
    ),
  ],
  [
    'a user agent in a row',
    editResult(
      'device.browser',
      (x) =>
        (x.rows[0].value =
          'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/159.0.0.0')
    ),
  ],
  [
    'a row of the user agent',
    editResult('device.browser', (x) =>
      x.rows.push({ name: 'User agent', value: 'K' })
    ),
  ],
  [
    'a user agent in a summary',
    editResult(
      'device.browser',
      (x) => (x.summary = 'Chrome/159.0.0.0 Mobile Safari/537.36')
    ),
  ],
  [
    'the raw user agent as the summary',
    editResult('device.browser', (x) => (x.summary = 'Mozilla/5.0 EXAMPLE')),
  ],
  [
    'another agent as the summary',
    editResult(
      'device.browser',
      (x) => (x.summary = 'ExampleAgent/1.0 EXAMPLE')
    ),
  ],
  [
    'a user agent among the facts',
    editResult('device.browser', (x) => (x.facts.userAgent = 'K')),
  ],
  [
    'an installed fonts row',
    editResult('device.browser', (x) =>
      x.rows.push({ name: 'Installed fonts', value: 'EXAMPLE' })
    ),
  ],
  [
    'a made-up model in its row',
    editResult('device.browser', (x) => (x.rows[2].value = 'EXAMPLE')),
  ],
  [
    'a model in small letters',
    editResult('device.browser', (x) => (x.facts.model = 'cph2747')),
  ],
  [
    'a model with more words',
    editResult('device.browser', (x) => (x.rows[2].value = 'CPH2747 EXAMPLE')),
  ],
  [
    'a model that is not a model code',
    editResult('device.browser', (x) => (x.facts.model = 'Sam phone')),
  ],
  [
    'a minor version of Android',
    editResult('device.browser', (x) => (x.facts.system = 'Android 17.9')),
  ],
  [
    'a version of Android in another script',
    editResult('device.browser', (x) => (x.facts.system = 'Android ١٧')),
  ],
  [
    'a browser version in wide digits',
    editResult('device.browser', (x) => (x.rows[0].value = 'Chrome １５９')),
  ],
  [
    'a count of processors instead of its bucket',
    editResult('device.browser', (x) => (x.facts.cores = 16)),
  ],
  [
    'an inherited key among the facts',
    editResult('device.browser', (x) => (x.facts.constructor = 'EXAMPLE')),
  ],
  [
    'a key among the facts of a check with none',
    editResult('quirks.nanInf', (x) => (x.facts = { anything: 'EXAMPLE' })),
  ],
  [
    'a language table',
    editResult(
      'device.browser',
      (x) => (x.tables = [{ title: 'EXAMPLE', rows: [['Language', 'en-CA']] }])
    ),
  ],
  [
    'a warning the check does not write',
    editResult('device.browser', (x) => {
      x.status = 'warning';
      x.warnings = ['EXAMPLE exception from private window'];
    }),
  ],
  [
    'an address in an evidence line',
    editResult(
      'textures.2d',
      (x) => (x.evidence = ['see https://example.test/a?run=1'])
    ),
  ],
  [
    'a line break in a summary',
    editResult(
      'textures.2d',
      (x) => (x.summary = '1/13 failed:\nR16F (half float data)')
    ),
  ],
  [
    'a driver log in a summary',
    editResult('webgl.contexts', (x) => {
      x.status = 'failed';
      x.summary = 'shader: EXAMPLE diagnostic text';
    }),
  ],
  [
    'a renderer row with a numeric device ID',
    editResult(
      'webgl.contexts',
      (x) => (x.rows[1].value = 'Example GPU (0x00002206) EXAMPLE')
    ),
  ],
  [
    'a renderer with a numeric device ID',
    editResult(
      'webgl.contexts',
      (x) =>
        (x.facts.renderer =
          'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 (0x00002206) Direct3D11 vs_5_0 ps_5_0, D3D11)')
    ),
  ],
  [
    'a renderer with its ID in capitals',
    editResult(
      'webgl.contexts',
      (x) => (x.facts.renderer = 'NVIDIA GeForce RTX 3080 (0X00002206)')
    ),
  ],
  [
    'a renderer of no known family',
    editResult(
      'webgl.contexts',
      (x) => (x.facts.renderer = 'EXAMPLE GPU 9000')
    ),
  ],
  [
    'a free WebGPU outcome',
    (r) => {
      r.results.webgpu = {
        status: 'passed',
        ms: 0,
        summary: 'device created',
        facts: { available: true, device: 'EXAMPLE' },
      };
      return r;
    },
  ],
  [
    'a screen size among the facts',
    editResult('device.screen', (x) => (x.facts.screen = '3840x1620')),
  ],
  [
    'a pixel ratio finer than a quarter',
    editResult('device.screen', (x) => (x.facts.pixelRatio = 2.625)),
  ],
  ...[
    ['the battery', { name: 'Battery', value: '77%, charging' }],
    ['the storage quota', { name: 'Storage quota', value: '10739 MB' }],
    ['the touch points', { name: 'Touch points', value: 5 }],
    ['the window', { name: 'Window', value: '1914 x 1469' }],
  ].map(([what, row]) => [
    `a row of ${what}`,
    editResult('device.screen', (x) => x.rows.push(row)),
  ]),
  [
    'a frame rate as a number',
    (r) => ({
      ...r,
      reloads: 0,
      interrupted: [],
      wakeLock: ['yes'],
      frameRate: { start: 60, end: 59.94 },
    }),
  ],
  [
    'a frame pair across a reload',
    (r) => ({ ...r, frameRate: { start: '75+', end: '75+' } }),
  ],
  [
    'a run that did not finish, with no results',
    (r) => ({ ...r, finished: false, results: {} }),
  ],
  [
    'a check of the run with no result',
    (r) => (delete r.results['js.wasm'], r),
  ],
  [
    'TMTV on a phone',
    (r) => (
      (r.results['cs.scenario.tmtv'] = {
        status: 'skipped',
        ms: 0,
        summary: 'out of time (needs ~2.0 s, 1.2 s left)',
      }),
      r
    ),
  ],
  [
    'a duration that is not the time of its checks',
    (r) => ({ ...r, durationMs: r.durationMs + 1 }),
  ],
  [
    'an interrupted check of no reload',
    (r) => ({ ...r, reloads: 0, wakeLock: ['yes'] }),
  ],
  ['a device limit not interrupted', (r) => ({ ...r, interrupted: [] })],
  [
    'a device limit of a check of no large series',
    editResult('cs.planar', (x) => (x.status = 'limit')),
  ],
  [
    'the heavy test skipped although ticked',
    editResult('cs.scenario.thinCtMpr', (x) => {
      x.status = 'skipped';
      x.summary = 'heavy test unchecked';
    }),
  ],
  [
    'the memory check, which always ran, skipped for time',
    editResult('memory', (x) => {
      x.status = 'skipped';
      x.summary = 'out of time (needs ~2.0 s, 1.2 s left)';
    }),
  ],
  [
    'a wake lock answer with the browser’s words',
    (r) => ({
      ...r,
      wakeLock: [
        'yes',
        'no (refused: Wake Lock permission request denied) (no tap)',
      ],
    }),
  ],
  [
    'a refusal of no known name',
    (r) => ({ ...r, wakeLock: ['no (refused: EXAMPLE)', 'yes (from tap)'] }),
  ],
  [
    'a wake lock answer for a load that was not',
    (r) => ({ ...r, wakeLock: ['yes', 'yes (from tap)', 'yes (from tap)'] }),
  ],
  [
    'a version with free words',
    (r) => ({ ...r, cornerstone: '6.0.0-EXAMPLE' }),
  ],
  [
    'the text of an error',
    (r) => ({
      ...r,
      errors: [
        {
          check: 'page',
          kind: 'error',
          code: 'WebGL error',
          count: 1,
          text: 'at chrome-extension://abc/x.js',
        },
      ],
    }),
  ],
  [
    'an error of no known code',
    (r) => ({
      ...r,
      errors: [{ check: 'page', kind: 'error', code: 'my text', count: 1 }],
    }),
  ],
  [
    'an error of no check of the run',
    (r) => ({
      ...r,
      errors: [
        {
          check: 'cs.scenario.tmtv',
          kind: 'error',
          code: 'WebGL error',
          count: 1,
        },
      ],
    }),
  ],
  [
    'an error counted twice',
    (r) => ({ ...r, errors: [...r.errors, ...r.errors] }),
  ],
  [
    'a context lost on purpose outside the context checks',
    (r) => ({
      ...r,
      errors: [
        {
          check: 'cs.planar',
          kind: 'warn',
          code: 'context lost during context-loss test',
          count: 1,
        },
      ],
    }),
  ],
];

/** Names the rules refused from the start. */
const REFUSED_NAMES = [
  'Sam’s iPhone',
  "Sam's iPhone",
  'john@example.com',
  'example.com',
  'https://x.io/a',
  '+1 555 123 4567',
  '550e8400-e29b-41d4-a716-446655440000',
  'Serial C02XK0Q0JG5H',
  'IMEI 356938035643809',
  'Asset tag 12345',
  '12345678',
  '!!!',
  'x'.repeat(61),
  'Pixel\u202E8',
  'Pixel\u00078',
  'iPhone\u200B15',
];

/**
 * Names the rules refuse whatever the script of their digits, and labels
 * spaced or not: a phone number or serial in Arabic-Indic, Persian or
 * Devanagari digits, a label glued to its word or number, an address.
 */
const REFUSED_IN_ANY_SCRIPT = [
  'Phone ١٢٣٤٥٦٧٨',
  'Phone ۱۲۳ ۴۵۶ ۷۸۹۰',
  'Phone १२३४५६७८',
  'Phone １２３４５６７８',
  '手机 ١٢٣٤٥٦٧',
  'SerialNumber 123',
  'Serial Number 5',
  'SerialNo 77',
  'SerialC02XK0Q0',
  'AssetTag 9',
  'Asset-Tag 9',
  'Asset 9',
  'IMEI1 3569',
  'IMEI 2',
  'S.N. 12',
  'SN 12',
  'ESN 4',
  'MEID A1',
  'UDID x',
  'Service Tag 7',
  'ServiceTag 7',
  'Inventory 4',
  'Device 192.0.2.1',
  'Device ١٩٢.٠.٢.١',
  'Pixel 00-1A-2B-3C-4D-5E',
  'Pixel 001a.2b3c.4d5e',
  '𝐗'.repeat(61),
  'Pixel\u200F8',
];

/** Makes and models of many scripts, which the rules keep as NFKC writes them. */
const KEPT_NAMES = [
  ['Galaxy S24+', 'Galaxy S24+'],
  ['MacBook Pro (M4 Max)', 'MacBook Pro (M4 Max)'],
  ['Pixel 8 Pro', 'Pixel 8 Pro'],
  ['小米 14 Ultra', '小米 14 Ultra'],
  ['Redmi Note 13 Pro+', 'Redmi Note 13 Pro+'],
  ['Galaxy 갤럭시 S24', 'Galaxy 갤럭시 S24'],
  ['گلکسی S24', 'گلکسی S24'],
  ['Galaxy A٥٥', 'Galaxy A٥٥'],
  ['手机 9', '手机 9'],
  ['Moto G (2024)', 'Moto G (2024)'],
  ['TAG Heuer Connected', 'TAG Heuer Connected'],
  ['Mac mini M2', 'Mac mini M2'],
  ['Ｐｉｘｅｌ　８', 'Pixel 8'],
  ['X'.repeat(60), 'X'.repeat(60)],
  ['𝐗'.repeat(60), 'X'.repeat(60)],
];

test('the device name rules refuse identifiers in the digits of any script and keep models of every script', () => {
  for (const name of [...REFUSED_NAMES, ...REFUSED_IN_ANY_SCRIPT]) {
    assert.equal(checkDeviceName(name).kind, 'invalid', JSON.stringify(name));
  }

  for (const [typed, kept] of KEPT_NAMES) {
    assert.deepEqual(
      checkDeviceName(typed),
      { kind: 'valid', name: kept },
      JSON.stringify(typed)
    );
  }
});

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
/** The channels of each colour type at 8 bits. */
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** A chunk of a PNG, with its length and CRC. */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);

  length.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(typed));

  return Buffer.concat([length, typed, crc]);
}

/**
 * A PNG of `width` x `height` pixels of a colour type at 8 bits: `pixels`,
 * or a pattern, each row with `filter` (the data as it is for 0), with the
 * chunks `before` and `after` the pixels and bytes after its end.
 */
function png({
  width = 1,
  height = 1,
  colourType = 0,
  pixels,
  filter = 0,
  before = [],
  after = [],
  idat,
  header,
  tail = Buffer.alloc(0),
} = {}) {
  const row = width * CHANNELS[colourType];
  const data =
    pixels ??
    Buffer.from(
      Array.from({ length: row * height }, (_, index) =>
        colourType === 3 ? index % 2 : (index * 37) % 256
      )
    );
  const raw = Buffer.alloc((row + 1) * height);

  for (let y = 0; y < height; y++) {
    raw[y * (row + 1)] = filter;
    data.copy(raw, y * (row + 1) + 1, y * row, (y + 1) * row);
  }

  const ihdr = Buffer.alloc(13);

  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colourType;

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header ?? ihdr),
    ...before,
    chunk('IDAT', idat ?? deflateSync(raw)),
    ...after,
    chunk('IEND', Buffer.alloc(0)),
    tail,
  ]);
}

/** The chunks and pixels of a PNG, read by this test's own decoder. */
function decoded(bytes) {
  const file = Buffer.from(bytes);
  const chunks = [];
  const idat = [];
  let at = 8;
  let header;

  assert.ok(file.subarray(0, 8).equals(PNG_SIGNATURE));

  while (at < file.length) {
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const data = file.subarray(at + 8, at + 8 + length);

    assert.equal(
      file.readUInt32BE(at + 8 + length),
      crc32(file.subarray(at + 4, at + 8 + length)),
      `the CRC of ${type}`
    );
    chunks.push(type);

    if (type === 'IHDR') {
      header = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    }

    at += 12 + length;
  }

  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const bpp = CHANNELS[header[9]];
  const row = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(row * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];

    for (let x = 0; x < row; x++) {
      const left = x >= bpp ? pixels[y * row + x - bpp] : 0;
      const up = y ? pixels[(y - 1) * row + x] : 0;
      const upLeft = y && x >= bpp ? pixels[(y - 1) * row + x - bpp] : 0;
      const estimate = left + up - upLeft;
      const near = [left, up, upLeft].map((value) =>
        Math.abs(estimate - value)
      );
      const paeth =
        near[0] <= near[1] && near[0] <= near[2]
          ? left
          : near[1] <= near[2]
            ? up
            : upLeft;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter];

      pixels[y * row + x] = (raw[y * (row + 1) + 1 + x] + predicted) & 255;
    }
  }

  return { chunks, width, height, colourType: header[9], pixels };
}

/** The data of a PNG's IDAT chunks, one after the other. */
function decodedIdat(bytes) {
  const file = Buffer.from(bytes);
  const parts = [];

  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);

    if (file.toString('latin1', at + 4, at + 8) === 'IDAT') {
      parts.push(file.subarray(at + 8, at + 8 + length));
    }

    at += 12 + length;
  }

  return Buffer.concat(parts);
}

/** Node's zlib as the function passes it. */
const ZLIB = {
  deflate: (data) => new Uint8Array(deflateSync(data, { level: 9 })),
};

/** The EXIF chunk of WebKit's PNG files: sRGB, width 182 and height 200. */
const WEBKIT_EXIF = Buffer.from(
  '4d4d002a00000008000187690004000000010000001a000000000003a00100030000000100010000a002000400000001000000b6a003000400000001000000c800000000',
  'hex'
);
/** A picture as WebKit writes it: RGBA with sRGB and that EXIF chunk. */
const WEBKIT_PNG = png({
  width: 6,
  height: 5,
  colourType: 6,
  before: [chunk('sRGB', Buffer.from([0])), chunk('eXIf', WEBKIT_EXIF)],
});

/** A picture as Chromium writes it, small: RGBA and nothing else. */
const PNG = png({ width: 4, height: 3, colourType: 6 });
const DRAWN = 'pictures/10-wholeBodyCtMpr/wb_ct_axial-drawn.png';
const EXPECTED = 'pictures/10-wholeBodyCtMpr/wb_ct_axial-expected.png';

/**
 * A zip of these entries, stored unless `deflate`, dated `time` and `day`
 * as the zip format keeps them, with an optional comment.
 */
function zipOf(entries, { comment = '', time = 0x6b52, day = 0x5b8c } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const { name, data, deflate = false } of entries) {
    const nameBytes = Buffer.from(name);
    const packed = deflate ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    const central = Buffer.alloc(46);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }

  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  const commentBytes = Buffer.from(comment);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);

  return new Uint8Array(
    Buffer.concat([...locals, directory, end, commentBytes])
  );
}

/**
 * The pictures of the page's zip: every picture the scene that ran drew, as
 * its Pane rows say, one of them as WebKit writes it.
 */
const KEPT = [
  { name: DRAWN, data: PNG },
  { name: EXPECTED, data: WEBKIT_PNG },
  ...['wb_ct_sagittal', 'wb_ct_sagittal-oblique', 'wb_ct_coronal'].flatMap(
    (pane) =>
      ['drawn', 'expected'].map((kind) => ({
        name: `pictures/10-wholeBodyCtMpr/${pane}-${kind}.png`,
        data: PNG,
      }))
  ),
];
/** The page's zip. */
const ZIP = zipOf(KEPT);

/**
 * The report with a scene that failed, with the two pictures of the pane it
 * drew: the scenes that did not pass hold pictures. A device limit draws
 * none: its tab stopped before it saved any.
 */
const PET = SCENES.find((scene) => scene.id === 'wholeBodyPetMpr');
const FAILED_SCENE_REPORT = withResult('cs.scenario.wholeBodyPetMpr', {
  status: 'failed',
  ms: 3000,
  summary: 'failed',
  rows: [
    { name: 'Status', ok: false, value: 'failed' },
    { name: `Pane ${PET.panes[0].label}`, ok: false, value: 'mismatch 0.2' },
  ],
  warnings: [`Scenario "${PET.title}": failed`],
});
const NOT_PASSED = ['drawn', 'expected'].map((kind) => ({
  name: `pictures/11-wholeBodyPetMpr/${PET.panes[0].id}-${kind}.png`,
  data: PNG,
}));
/**
 * Files a zip of the page never holds, each refused: not a picture of a
 * scene of the set, packed, or not a whole PNG of the check.
 */
const NOT_TAKEN_FILES = [
  ['a summary', { name: 'summary.txt', data: Buffer.from('text') }],
  [
    'a report',
    { name: 'report.json', data: Buffer.from('{"userAgent":"UA-MARKER"}') },
  ],
  ['a path out of the folder', { name: '../outside.png', data: PNG }],
  [
    'a picture of a scene that did not run',
    { name: 'pictures/7-tmtv/t_mip-drawn.png', data: PNG },
  ],
  [
    'a pane the scene does not have',
    { name: 'pictures/10-wholeBodyCtMpr/x_axial-drawn.png', data: PNG },
  ],
  [
    'a scene in another folder',
    { name: 'pictures/99-wholeBodyCtMpr/wb_ct_axial-drawn.png', data: PNG },
  ],
  [
    'an oblique picture of a pane the scene does not turn',
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_axial-oblique-drawn.png',
      data: PNG,
    },
  ],
  [
    'a picture of a scene that ran but drew none',
    {
      name: 'pictures/11-wholeBodyPetMpr/wb_pt_axial-drawn.png',
      data: PNG,
    },
  ],
  ['a name with more after it', { name: `${DRAWN}.txt`, data: PNG }],
  [
    'a JPEG name',
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_axial-drawn.jpg',
      data: PNG,
    },
  ],
  [
    'text that is not a PNG',
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-drawn.png',
      data: Buffer.from('not a png'),
    },
  ],
  [
    'a PNG signature alone',
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-drawn.png',
      data: PNG_SIGNATURE,
    },
  ],
  [
    'a PNG with data after its end',
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-drawn.png',
      data: Buffer.concat([PNG, Buffer.from('APPENDED-MARKER')]),
    },
  ],
  [
    'a packed PNG',
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_coronal-drawn.png',
      data: PNG,
      deflate: true,
    },
  ],
];

/** The entries of a zip as the function wrote it. */
function readZip(bytes) {
  const zip = Buffer.from(bytes);
  const end = zip.length - 22;
  const entries = [];

  assert.equal(
    zip.readUInt32LE(end),
    0x06054b50,
    'the zip ends with no comment'
  );

  let at = zip.readUInt32LE(end + 16);

  for (let index = 0; index < zip.readUInt16LE(end + 10); index++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const localAt = zip.readUInt32LE(at + 42);
    const size = zip.readUInt32LE(at + 20);
    const start = localAt + 30 + zip.readUInt16LE(localAt + 26);

    entries.push({
      name: zip.toString('utf8', at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      times: [zip.readUInt16LE(at + 12), zip.readUInt16LE(localAt + 10)],
      days: [zip.readUInt16LE(at + 14), zip.readUInt16LE(localAt + 12)],
      data: zip.subarray(start, start + size),
    });
    at += 46 + nameLength;
  }

  return entries;
}

/**
 * A zip of stored entries as `zipOf` writes it, built from parts that a
 * test may change first (`change`): each entry's local and directory
 * fields, its offset, a gap after it or no local header at all, and the end
 * record's counts, disk, directory and comment.
 */
function zipWith(entries, change = () => {}) {
  const zip = {
    parts: entries.map(({ name, data }) => {
      const field = (value) => ({ local: value, central: value });

      return {
        name: field(Buffer.from(name)),
        needs: field(20),
        flags: field(0x0800),
        method: field(0),
        crc: field(crc32(data)),
        packed: field(data.length),
        size: field(data.length),
        extra: field(Buffer.alloc(0)),
        data: Buffer.from(data),
        gap: Buffer.alloc(0),
        offset: undefined,
        noLocal: false,
      };
    }),
    disk: 0,
    diskCount: undefined,
    count: undefined,
    directorySize: undefined,
    directoryOffset: undefined,
    comment: Buffer.alloc(0),
    tail: Buffer.alloc(0),
  };

  change(zip);

  const locals = [];
  const centrals = [];
  let at = 0;

  for (const part of zip.parts) {
    const offset = part.offset ?? at;

    if (!part.noLocal) {
      const local = Buffer.alloc(30);

      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(part.needs.local, 4);
      local.writeUInt16LE(part.flags.local, 6);
      local.writeUInt16LE(part.method.local, 8);
      local.writeUInt32LE(part.crc.local, 14);
      local.writeUInt32LE(part.packed.local, 18);
      local.writeUInt32LE(part.size.local, 22);
      local.writeUInt16LE(part.name.local.length, 26);
      local.writeUInt16LE(part.extra.local.length, 28);
      locals.push(
        local,
        part.name.local,
        part.extra.local,
        part.data,
        part.gap
      );
      at +=
        30 +
        part.name.local.length +
        part.extra.local.length +
        part.data.length +
        part.gap.length;
    }

    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(part.needs.central, 6);
    central.writeUInt16LE(part.flags.central, 8);
    central.writeUInt16LE(part.method.central, 10);
    central.writeUInt32LE(part.crc.central, 16);
    central.writeUInt32LE(part.packed.central, 20);
    central.writeUInt32LE(part.size.central, 24);
    central.writeUInt16LE(part.name.central.length, 28);
    central.writeUInt16LE(part.extra.central.length, 30);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, part.name.central, part.extra.central);
  }

  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip.disk, 4);
  end.writeUInt16LE(zip.diskCount ?? zip.parts.length, 8);
  end.writeUInt16LE(zip.count ?? zip.parts.length, 10);
  end.writeUInt32LE(zip.directorySize ?? directory.length, 12);
  end.writeUInt32LE(zip.directoryOffset ?? at, 16);
  end.writeUInt16LE(zip.comment.length, 20);

  return new Uint8Array(
    Buffer.concat([...locals, directory, end, zip.comment, zip.tail])
  );
}

/** A zip whose second entry in the directory points at the first's data. */
const sharedOffsets = () =>
  zipWith(KEPT, (zip) => {
    zip.parts[1].offset = 0;
    zip.parts[1].noLocal = true;
  });

/** The form the page sends; a field set to undefined is left out. */
function form(fields = {}) {
  const { report, record, deviceName, pictures, pictureSet } = {
    report: REPORT,
    pictures: ZIP,
    pictureSet: 'all',
    ...fields,
  };
  const body = new FormData();

  if (report !== undefined) {
    body.append(
      'report',
      new Blob([typeof report === 'string' ? report : JSON.stringify(report)], {
        type: 'application/json',
      }),
      'report.json'
    );
  }

  if (record !== undefined) {
    body.append('record', new Blob([JSON.stringify(record)]), 'record.json');
  }

  if (deviceName !== undefined) {
    body.append('deviceName', deviceName);
  }

  if (typeof pictures === 'string') {
    body.append('pictures', pictures);
  } else if (pictures !== undefined) {
    body.append(
      'pictures',
      new Blob([pictures], { type: 'application/zip' }),
      'pictures.zip'
    );
  }

  if (pictureSet !== undefined) {
    body.append('pictureSet', pictureSet);
  }

  return body;
}

function post(body, headers = { origin: 'https://cornerstonejs.org' }) {
  return new Request('https://cornerstonejs.org/api/debug-submit', {
    method: 'POST',
    body,
    headers,
  });
}

/**
 * The report with one result changed: its fields merged into the result of
 * the run, whose time stays the run's.
 */
function withResult(id, changes) {
  const results = {
    ...REPORT.results,
    [id]: { ...(REPORT.results[id] ?? {}), ...changes },
  };

  return { ...REPORT, results, durationMs: durationOf(results) };
}

let server;
let directory;
let store;
let invoke;
let blobsUrl;
const logs = [];
const log = console.log;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'debug-submit-blobs-'));
  server = new BlobsServer({
    directory,
    token: BLOBS.token,
    port: Number(process.env.DEBUG_SUBMIT_BLOBS_PORT) || undefined,
  });

  const { port } = await server.start();

  blobsUrl = `http://localhost:${port}`;

  const blobsContext = (url) =>
    Buffer.from(
      JSON.stringify({
        deployID: '0',
        edgeURL: url,
        uncachedEdgeURL: url,
        primaryRegion: 'dev',
        ...BLOBS,
      })
    ).toString('base64');

  // As `netlify dev` hands a function its local Blobs server.
  process.env.NETLIFY_BLOBS_CONTEXT = blobsContext(blobsUrl);
  store = getStore({
    name: STORE,
    edgeURL: blobsUrl,
    uncachedEdgeURL: blobsUrl,
    consistency: 'strong',
    ...BLOBS,
  });

  // Every line the function logs, to check what it says.
  console.log = (...values) => {
    logs.push(values.join(' '));
    log(...values);
  };

  if (process.env.DEBUG_SUBMIT_INVOKE) {
    const way = await import(process.env.DEBUG_SUBMIT_INVOKE);

    invoke = (request, context = CONTEXT, url = blobsUrl) =>
      way.invoke(request, context, { url, ...BLOBS });
  } else {
    const { default: submit } = await import('./functions/debug-submit.mts');

    invoke = async (request, context = CONTEXT, url = blobsUrl) => {
      process.env.NETLIFY_BLOBS_CONTEXT = blobsContext(url);

      try {
        return await submit(request, context);
      } finally {
        process.env.NETLIFY_BLOBS_CONTEXT = blobsContext(blobsUrl);
      }
    };
  }
});

after(async () => {
  console.log = log;
  await server?.stop();
  await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  logs.length = 0;
});

const keys = async (prefix) =>
  (await store.list(prefix ? { prefix } : {})).blobs
    .map(({ key }) => key)
    .sort();

/** Sends a submission and expects a new ID. */
async function stored(request, context) {
  const response = await invoke(request, context);
  const body = await response.json();

  assert.equal(response.status, 201, JSON.stringify(body));
  assert.match(body.id, ID);

  return body.id;
}

test('the report of the tests is one the page could send', () => {
  assert.deepEqual(
    cleanReport(structuredClone(REPORT), 'strict', SCENES),
    REPORT
  );
});

/**
 * Every text a report holds, each set by `edit` on a copy of the report:
 * what a page could send at any length.
 */
const TEXT_FIELDS = [
  ['the version', (report, text) => (report.cornerstone = text)],
  [
    'a summary',
    (report, text) => (report.results['quirks.nanInf'].summary = text),
  ],
  [
    'a row name',
    (report, text) => (report.results['device.screen'].rows[0].name = text),
  ],
  [
    'a row value',
    (report, text) => (report.results['device.screen'].rows[0].value = text),
  ],
  [
    'a table title',
    (report, text) =>
      (report.results['quirks.nanInf'].tables = [
        { title: text, rows: [['a', 1]] },
      ]),
  ],
  [
    'a table header',
    (report, text) =>
      (report.results['quirks.nanInf'].tables = [
        { title: 'T', header: [text], rows: [['a']] },
      ]),
  ],
  [
    'a table cell',
    (report, text) =>
      (report.results['quirks.nanInf'].tables = [
        { title: 'T', rows: [[text]] },
      ]),
  ],
  [
    'a warning',
    (report, text) => (report.results['textures.2d'].warnings = [text]),
  ],
  [
    'an evidence line',
    (report, text) => (report.results['textures.2d'].evidence = [text]),
  ],
  ['a note', (report, text) => (report.results['textures.2d'].notes = [text])],
  ...['browser', 'system', 'model', 'logicalProcessors'].map((key) => [
    `the fact ${key}`,
    (report, text) => (report.results['device.browser'].facts[key] = text),
  ]),
  ...['gamut', 'hdr', 'hdrVideo'].map((key) => [
    `the fact ${key}`,
    (report, text) => (report.results['device.screen'].facts[key] = text),
  ]),
  [
    'the fact renderer',
    (report, text) => (report.results['webgl.contexts'].facts.renderer = text),
  ],
  ['a wake lock answer', (report, text) => (report.wakeLock = [text])],
  ['an interrupted check', (report, text) => (report.interrupted = [text])],
  ['the check of an error', (report, text) => (report.errors[0].check = text)],
  ['the code of an error', (report, text) => (report.errors[0].code = text)],
  [
    'a frame band',
    (report, text) => (report.frameRate = { start: text, end: '75+' }),
  ],
  [
    'a status',
    (report, text) => (report.results['quirks.nanInf'].status = text),
  ],
];

/** Texts that made the old patterns search again from every position. */
const SLOW_SHAPES = [
  (length) => 'A'.repeat(length),
  (length) => `${'a'.repeat(length)}@`,
  (length) => 'a.'.repeat(length / 2),
  (length) => `data:${'a'.repeat(length)}`,
];

describe('a text longer than its field', () => {
  for (const [what, edit] of TEXT_FIELDS) {
    test(`${what} is refused at once, before a pattern reads it`, () => {
      const report = structuredClone(REPORT);
      const short = structuredClone(REPORT);

      edit(report, 'A'.repeat(1_000_000));
      // The same field short first: the engine compiles the patterns once.
      edit(short, 'A');
      assert.throws(() => cleanReport(short, 'strict', SCENES), /./);

      const started = performance.now();

      assert.throws(() => cleanReport(report, 'strict', SCENES), /./);
      assert.ok(performance.now() - started < 50, `${what} took too long`);
    });
  }

  test('is left out whole by the page, with no part of it kept', () => {
    const report = structuredClone(REPORT);

    report.results['quirks.nanInf'].summary = `NaN ${'A'.repeat(100_000)}`;

    const repaired = cleanReport(report, 'repair', SCENES);

    assert.equal(repaired.results['quirks.nanInf'].summary, '(left out)');
    assert.equal(
      cleanReport(repaired, 'strict', SCENES).results['quirks.nanInf'].summary,
      '(left out)'
    );
  });

  test('takes about the same time however long it grows', () => {
    const median = (shape, length) => {
      const report = structuredClone(REPORT);
      const times = [];

      report.results['device.browser'].summary = shape(length);

      for (let trial = 0; trial < 7; trial++) {
        const started = performance.now();

        assert.throws(() => cleanReport(report, 'strict', SCENES));
        times.push(performance.now() - started);
      }

      return times.sort((a, b) => a - b)[3];
    };

    for (const shape of SLOW_SHAPES) {
      median(shape, 400);

      const times = [400, 1600, 6400, 25_600, 102_400, 409_600].map((length) =>
        median(shape, length)
      );

      // Searches that restart at each position grew fourfold per doubling:
      // 50 ms at 6,400 characters. Now the length decides first.
      assert.ok(
        Math.max(...times) < times[0] * 4 + 2,
        `${shape(8)}…: ${times.map((ms) => ms.toFixed(3)).join(', ')} ms`
      );
    }
  });

  test('of a device name is refused before it is normalized', () => {
    for (const shape of SLOW_SHAPES) {
      const times = [400, 6400, 102_400, 1_638_400].map((length) => {
        const text = shape(length);
        const started = performance.now();

        assert.equal(checkDeviceName(text).kind, 'invalid');

        return performance.now() - started;
      });

      assert.ok(Math.max(...times) < 5, times.join(', '));
    }

    // Spaces count before they are collapsed: a name is refused whole.
    assert.equal(checkDeviceName(`${' '.repeat(300)}Pixel 8`).kind, 'invalid');
    assert.deepEqual(checkDeviceName(`${' '.repeat(100)}Pixel 8`), {
      kind: 'valid',
      name: 'Pixel 8',
    });
  });
});

describe('the errors the page records', () => {
  const PAGE = 'https://cornerstonejs.org';
  const BUNDLE = `${PAGE}/live-examples/debug.js`;
  /** A V8 stack: the hook's own frame first, then its callers. */
  const v8 = (...files) =>
    [
      'Error',
      ...files.map((file, i) => `    at f${i} (${file}:1:${i + 1})`),
    ].join('\n');
  /** A WebKit or Firefox stack: no first line, `name@address` frames. */
  const webkit = (...files) =>
    files.map((file, i) => `f${i}@${file}:1:${i + 1}`).join('\n');
  /** The frames of a stack that a hook makes, as the page reads them. */
  const frames = (stack) => stackFrames({ stack, message: '' });

  test('come only from a frame of the page’s own scripts, past the hook', () => {
    for (const stack of [v8, webkit]) {
      // The hook alone, or a caller that names no script: not read.
      assert.equal(errorSource(PAGE, [frames(stack(BUNDLE))], 1), 'unknown');
      assert.equal(errorSource(PAGE, [''], 1), 'unknown');
      assert.equal(errorSource(PAGE, [undefined, null, {}], 0), 'unknown');
      // A caller of the page's own bundle or an inline script, also with
      // WebAssembly between them.
      assert.equal(
        errorSource(PAGE, [frames(stack(BUNDLE, BUNDLE))], 1),
        'page'
      );
      assert.equal(
        errorSource(PAGE, [frames(stack(BUNDLE, `${PAGE}/debug`))], 1),
        'page'
      );
      assert.equal(
        errorSource(
          PAGE,
          [frames(stack(BUNDLE, 'wasm://wasm/00a1b2c3', BUNDLE))],
          1
        ),
        'page'
      );
      // An extension's or another site's frame anywhere: theirs.
      for (const other of [
        'chrome-extension://abcdefghijklmnop/content.js',
        'moz-extension://0123/x.js',
        'safari-web-extension://4567/y.js',
        'webkit-masked-url://hidden/',
        'https://cdn.example.com/lib.js',
        'http://cornerstonejs.org/live-examples/debug.js',
      ]) {
        assert.equal(
          errorSource(PAGE, [frames(stack(BUNDLE, other))], 1),
          'other'
        );
        assert.equal(
          errorSource(PAGE, [frames(stack(BUNDLE, BUNDLE, other))], 1),
          'other'
        );
      }
    }

    // An uncaught error's file, with or without a stack.
    assert.equal(errorSource(PAGE, [BUNDLE, '']), 'page');
    assert.equal(errorSource(PAGE, ['', '']), 'unknown');
    assert.equal(
      errorSource(PAGE, ['', frames(v8('chrome-extension://abc/x.js'))]),
      'other'
    );
  });

  test('read the places of frames, never an address of a message', () => {
    const error = (name, message, ...files) => {
      const value = { name, message };

      value.stack = [
        `${name}: ${message}`,
        ...files.map((file, i) => `    at f${i} (${file}:1:${i + 1})`),
      ].join('\n');
      return value;
    };
    const foreign = 'chrome-extension://abcdefghijklmnop/content.js';

    // A message that names the page, of any length, with another's caller.
    for (const length of [10, 1000, 1990, 2010, 5000]) {
      const message = `${PAGE}/debug ${'a'.repeat(length)}`;

      assert.notEqual(
        errorSource(PAGE, [stackFrames(error('TypeError', message, foreign))]),
        'page',
        String(length)
      );
    }

    // A message that holds lines like frames of the page's own.
    const forged = `failed\n    at g (${BUNDLE}:1:1)\ng@${BUNDLE}:2:2`;

    assert.equal(
      errorSource(PAGE, [stackFrames(error('TypeError', forged, foreign))]),
      'other'
    );
    assert.equal(
      errorSource(PAGE, [stackFrames(error('TypeError', forged))]),
      'unknown'
    );
    // The page's frame after it is read as the page's.
    assert.equal(
      errorSource(PAGE, [stackFrames(error('TypeError', forged, BUNDLE))]),
      'page'
    );
    // An error named after it threw (`CheckError`) keeps its first name.
    assert.equal(
      errorSource(PAGE, [
        stackFrames({
          ...error('Error', 'readback mismatch', BUNDLE),
          name: 'CheckError',
        }),
      ]),
      'page'
    );

    // A message changed after the stack was made: its first line is no
    // frame, so the stack cannot be read.
    assert.equal(
      errorSource(PAGE, [
        stackFrames({
          ...error('TypeError', `${BUNDLE} fetch failed`, foreign),
          message: 'x',
        }),
      ]),
      'unknown'
    );
    // Frames beyond what the page weighs: no frame of them is trusted.
    assert.equal(
      errorSource(PAGE, [
        stackFrames(error('TypeError', 'x', ...Array(130).fill(BUNDLE))),
      ]),
      'unknown'
    );
    assert.equal(
      stackFrames(error('TypeError', 'x', ...Array(400).fill(BUNDLE))),
      UNREADABLE_STACK
    );
  });

  test('cap a stack before any search, and take one it cannot read as unknown, whatever its file', () => {
    const own = `    at f (${BUNDLE}:2:1)`;
    const foreign =
      '    at g (chrome-extension://abcdefghijklmnop/content.js:1:1)';
    const searched = [];
    const methods = ['indexOf', 'startsWith', 'split', 'slice', 'trim'];
    const originals = methods.map((name) => String.prototype[name]);

    // A stack longer than a header, its message and the frames the page
    // reads is not searched at all.
    try {
      methods.forEach((name, index) => {
        String.prototype[name] = function (...args) {
          if (this.length > 30_000) {
            searched.push(`${name} ${this.length}`);
          }

          return originals[index].apply(this, args);
        };
      });

      for (const size of [22_064, 262_144, 1_048_576, 4_194_304]) {
        for (const message of ['', 'short']) {
          const stack = `TypeError: ${message}\n${own}\n${foreign.repeat(Math.ceil(size / foreign.length))}`;

          assert.equal(stackFrames({ stack, message }), UNREADABLE_STACK);
          assert.equal(
            errorSource(PAGE, [BUNDLE, stackFrames({ stack, message })]),
            'unknown'
          );
        }
      }
    } finally {
      methods.forEach((name, index) => {
        String.prototype[name] = originals[index];
      });
    }

    assert.deepEqual(searched, []);

    // A message too long to take off: unreadable, never the page's.
    const long = 'x'.repeat(2001);

    assert.equal(
      stackFrames({
        stack: `TypeError: ${long}\n${own}\n${foreign}`,
        message: long,
      }),
      UNREADABLE_STACK
    );
    assert.equal(
      errorSource(PAGE, [
        BUNDLE,
        stackFrames({
          stack: `TypeError: ${long}\n${own}\n${foreign}`,
          message: long,
        }),
      ]),
      'unknown'
    );
    // No stack at all: the file the browser names decides.
    assert.equal(
      errorSource(PAGE, [BUNDLE, stackFrames({ message: 'x' })]),
      'page'
    );
    assert.equal(errorSource(PAGE, [BUNDLE, stackFrames(undefined)]), 'page');
    // A field whose reading throws: unreadable, and nothing throws.
    const throwing = {
      get stack() {
        throw new Error('trap');
      },
    };
    const proxy = new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
      }
    );

    assert.equal(stackFrames(throwing), UNREADABLE_STACK);
    assert.equal(stackFrames(proxy), UNREADABLE_STACK);
    assert.equal(errorSource(PAGE, [BUNDLE, stackFrames(proxy)]), 'unknown');
    assert.equal(errorWords(proxy), 'Error');
  });

  test('take evaluated code by every script that evaluated it, and a frame whose place cannot be told as unknown', () => {
    const foreign = 'chrome-extension://abcdefghijklmnop/content.js';
    const own = `    at f (${BUNDLE}:2:1)`;
    const v8Source = (...lines) =>
      errorSource(PAGE, [
        stackFrames({
          stack: ['TypeError: x', ...lines].join('\n'),
          message: 'x',
        }),
      ]);
    const otherSource = (stack) => errorSource(PAGE, [stackFrames({ stack })]);

    // V8: code that `eval` or `new Function` made, called by the page's
    // own frames, is the script's that evaluated it, also nested.
    for (const script of [foreign, 'https://cdn.example.com/lib.js']) {
      assert.equal(
        v8Source(
          `    at eval (eval at <anonymous> (${script}:1:15), <anonymous>:3:8)`,
          own
        ),
        'other'
      );
      assert.equal(
        v8Source(
          `    at eval (eval at g (eval at <anonymous> (${script}:1:15), <anonymous>:1:1), <anonymous>:3:8)`,
          own
        ),
        'other'
      );
      assert.equal(v8Source(`    at async new ${script}:1:1`, own), 'other');
    }

    // The page's own evaluated code stays the page's.
    assert.equal(
      v8Source(
        `    at eval (eval at f (${BUNDLE}:1:15), <anonymous>:3:8)`,
        own
      ),
      'page'
    );
    assert.equal(v8Source(`    at async new ${BUNDLE}:1:1`), 'page');
    // Evaluated code that names no script: its place cannot be told.
    assert.equal(
      v8Source(
        '    at eval (eval at <anonymous> (<anonymous>:1:15), <anonymous>:3:8)',
        own
      ),
      'unknown'
    );
    // The places of evaluated code count toward those the page weighs.
    const twice = `    at eval (eval at ${BUNDLE} (${BUNDLE}:1:1), <anonymous>:1:1)`;

    assert.equal(v8Source(...Array(60).fill(twice)), 'page');
    assert.equal(v8Source(...Array(61).fill(twice)), 'unknown');

    // JavaScriptCore and Gecko: a name may hold an `@`, and so may an
    // address; with an address after more than one `@`, the name and the
    // place cannot be told apart.
    assert.equal(
      otherSource(`team@addon@${foreign}:1:2\nf@${BUNDLE}:2:1`),
      'other'
    );
    assert.equal(otherSource(`f@${PAGE}/node_modules/@scope/x.js:1:2`), 'page');
    assert.equal(otherSource(`a@b:c@${BUNDLE}:1:2`), 'unknown');
    assert.equal(otherSource(`forEach@[native code]\nf@${BUNDLE}:2:1`), 'page');
    // JavaScriptCore names no script for code that `eval` or `new Function`
    // made: its place cannot be told, whoever called it.
    for (const line of ['anonymous@', 'eval code@', 'evaluated@', '@']) {
      assert.equal(otherSource(`${line}\nf@${BUNDLE}:2:1`), 'unknown', line);
    }
    // Gecko's evaluated code names the script that evaluated it first.
    assert.equal(
      otherSource(`f@${foreign} line 1 > eval:3:8\ng@${BUNDLE}:2:1`),
      'other'
    );
    assert.equal(otherSource(`f@${BUNDLE} line 1 > Function:3:8`), 'page');

    // A stack that is there but not text is unreadable, whatever the file;
    // no stack at all lets the file decide.
    for (const stack of [[], {}, 7, null, new String(own)]) {
      assert.equal(stackFrames({ stack, message: 'x' }), UNREADABLE_STACK);
      assert.equal(
        errorSource(PAGE, [BUNDLE, stackFrames({ stack, message: 'x' })]),
        'unknown'
      );
    }

    assert.equal(
      errorSource(PAGE, [
        BUNDLE,
        stackFrames({ stack: undefined, message: 'x' }),
      ]),
      'page'
    );
  });

  test('attribute an error to the page only for a whole stack with a frame of the page and no other’s (seeded)', () => {
    // Stacks of known frames: the page's, another's, no one's (WebAssembly,
    // the browser's code), in V8's and WebKit's forms, of every length up
    // to well past the page's limits, with and without a file.
    let state = 20261220;
    const random = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 2 ** 32;
    };
    const pick = (list) => list[Math.floor(random() * list.length)];
    const OWN = [BUNDLE, `${PAGE}/debug`, `${PAGE}/live-examples/debug.js?v=1`];
    const OTHER = [
      'chrome-extension://abcdefghijklmnop/content.js',
      'https://cdn.example.com/lib.js',
      'http://cornerstonejs.org/live-examples/debug.js',
    ];
    const NONE = [
      'wasm://wasm/00a1b2c3',
      'wasm://wasm/00a1b2c3:wasm-function[2]:0x1f',
    ];
    // Places of scripts of an origin the page cannot tell.
    const UNTOLD = [
      'lodash.templateSources[0]',
      'view.js',
      '/assets/widget.js',
      '<anonymous>',
    ];
    let cases = 0;
    let page = 0;

    for (let n = 0; n < 3000; n++) {
      const count = Math.floor(random() ** 3 * 600);
      const kinds = Array.from({ length: count }, () =>
        pick([
          'own',
          'other',
          'none',
          'own',
          'none',
          'engine',
          ...(random() < 0.3 ? ['untold'] : []),
        ])
      );
      const padding =
        random() < 0.1 ? 'p'.repeat(Math.floor(random() * 40_000)) : '';
      const place = (kind) =>
        kind === 'own'
          ? `${pick(OWN)}${padding ? `#${padding}` : ''}`
          : kind === 'other'
            ? pick(OTHER)
            : kind === 'untold'
              ? pick(UNTOLD)
              : pick(NONE);
      const webkitForm = random() < 0.5;
      // The engine's own frames name no line.
      const lines = kinds.map((kind, i) =>
        kind === 'engine'
          ? webkitForm
            ? `f${i}@[native code]`
            : `    at f${i} (<anonymous>)`
          : webkitForm
            ? `f${i}@${place(kind)}:1:${i + 1}`
            : `    at f${i} (${place(kind)}:1:${i + 1})`
      );
      const message =
        random() < 0.3 ? 'm'.repeat(Math.floor(random() * 3000)) : 'short';
      const stack =
        random() < 0.1
          ? undefined
          : webkitForm
            ? lines.join('\n')
            : [`TypeError: ${message}`, ...lines].join('\n');
      const file = pick(['', BUNDLE, OTHER[0]]);
      const frames = stackFrames({ stack, message });
      const source = errorSource(PAGE, [file, frames]);
      // What may be the page's: a stack read whole (or none) of a frame or
      // file of the page's own, no other's, within the frames the page weighs.
      const readable =
        stack === undefined ||
        (message.length <= 2000 &&
          (webkitForm ? stack.length : stack.length - message.length - 11) <=
            20_000);
      const places = [
        file && (file === BUNDLE ? 'own' : 'other'),
        ...(stack === undefined ? [] : kinds),
      ].filter(Boolean);
      const truth =
        readable &&
        places.length <= 120 &&
        !places.includes('other') &&
        !places.includes('untold') &&
        places.includes('own');

      cases++;

      if (source === 'page') {
        page++;
        assert.ok(
          truth,
          `case ${n}: attributed without a whole stack of the page's own`
        );
      } else if (truth) {
        assert.fail(
          `case ${n}: a whole stack of the page's own was not attributed`
        );
      }

      if (!readable) {
        assert.equal(
          frames === UNREADABLE_STACK || stack === undefined,
          true,
          `case ${n}`
        );
      }
    }

    assert.equal(cases, 3000);
    assert.ok(page > 50, `${page} attributed`);
  });

  test('take a WebAssembly frame, or the browser’s own code, as no one’s', () => {
    for (const place of [
      'wasm://wasm/00876543',
      'wasm://wasm/00876543:wasm-function[12]:0x1a2b',
    ]) {
      assert.equal(errorSource(PAGE, [`    at f (${place})`]), 'unknown');
      assert.equal(errorSource(PAGE, [`    at ${place}`]), 'unknown');
      assert.equal(
        errorSource(PAGE, [`    at f (${place})\n    at g (${BUNDLE}:1:1)`]),
        'page'
      );
    }

    for (const line of [
      '<?>.wasm-function[3]@[wasm code]',
      'wasm-stub@[wasm code]',
      'forEach@[native code]',
      '    at Array.forEach (<anonymous>)',
      '    at new Promise (<anonymous>)',
      '    at async Promise.all (index 0)',
      '    at Array.map (native)',
      'map@self-hosted:221:47',
    ]) {
      assert.equal(errorSource(PAGE, [line]), 'unknown', line);
      assert.equal(
        errorSource(PAGE, [`${line}\nf@${BUNDLE}:1:1`]),
        'page',
        line
      );
    }

    // Evaluated code is the code of the script that evaluated it.
    assert.equal(
      errorSource(PAGE, [
        `    at eval (eval at f (${BUNDLE}:1:1), <anonymous>:1:1)`,
      ]),
      'page'
    );
  });

  test('take a frame of a script of an origin it cannot tell as unknown, also between frames of the page (Lodash’s _.template)', () => {
    const own = 'http://127.0.0.1:4171';
    const dispatcher = `${own}/dispatcher.js`;
    // Chromium 147 and WebKit 26.4, for a greeting that Lodash 4.18.1
    // compiled with `_.template` in a script of another origin (4172), and
    // the page's dispatcher called with a null user.
    const message = "Cannot read properties of null (reading 'name')";
    const chromium = {
      name: 'TypeError',
      message,
      stack: `TypeError: ${message}\n    at eval (lodash.templateSources[0]:9:16)\n    at dispatch (${dispatcher}:1:107)`,
    };
    const webkit = {
      name: 'TypeError',
      message: "null is not an object (evaluating 'user.name')",
      stack: `@\ndispatch@${dispatcher}:1:107`,
    };

    // The uncaught error, with the file the browser names, and the rejection.
    assert.equal(
      errorSource(own, ['lodash.templateSources[0]', stackFrames(chromium)]),
      'unknown'
    );
    assert.equal(errorSource(own, [stackFrames(chromium)]), 'unknown');
    assert.equal(errorSource(own, ['', stackFrames(webkit)]), 'unknown');
    assert.equal(errorSource(own, [stackFrames(webkit)]), 'unknown');

    // The same code of the page's own script stays the page's.
    assert.equal(
      errorSource(own, [
        dispatcher,
        stackFrames({
          ...chromium,
          stack: `TypeError: ${message}\n    at window.own (${dispatcher}:1:44)\n    at dispatch (${dispatcher}:1:107)`,
        }),
      ]),
      'page'
    );

    // Every other place of a script without an address: code another script
    // named, a relative name, an address that a `(` cut, nothing, or what
    // a browser gives for a frame it cannot read.
    for (const frame of [
      '    at eval (lodash.templateSources[0]:9:16)',
      '    at eval (view.js:3:8)',
      '    at eval (/assets/widget.js:3:8)',
      '    at eval (test-script.js:3:8)',
      '    at normal (http://127.0.0.1:4172/lib(test.js:5:26)',
      '    at normal (http://127.0.0.1:4172/widget.js?q=(:5:26)',
      '    at <anonymous>:1:7',
      '    at @',
      '    at (unreadable)',
      'f@lodash.templateSources[0]:9:16',
    ]) {
      assert.equal(
        errorSource(own, [
          `TypeError\n${frame}\n    at dispatch (${dispatcher}:1:107)`,
        ]),
        'unknown',
        frame
      );
    }
  });

  test('read a stack only when it is text, and an error’s words only when they are', () => {
    let read = 0;
    const trap = {
      get stack() {
        read++;
        return { toString: () => 'chrome-extension://abc/x.js' };
      },
      message: 'x',
    };

    // A stack that is not text is not read: it could hold another's frames.
    assert.equal(stackFrames(trap), UNREADABLE_STACK);
    assert.equal(stackFrames(undefined), '');
    assert.equal(stackFrames('a string'), '');
    assert.equal(read, 1);

    let converted = 0;
    const object = {
      toString() {
        converted++;
        return 'WebGL error MARKER';
      },
    };

    assert.equal(errorTextOf([object, 42, null, Symbol('s')]), '');
    assert.equal(converted, 0);
    // An error's message only: not its name.
    assert.equal(
      errorTextOf(['shader failed', new TypeError('bad')]),
      'shader failed bad'
    );
    assert.equal(uncaughtMessage('Uncaught TypeError: x is null'), 'x is null');
    assert.equal(uncaughtMessage('Uncaught worker failed'), 'worker failed');
    assert.equal(uncaughtMessage(undefined), '');
    assert.equal(errorTextOf(['x'.repeat(10_000)]).length, 300);
  });

  test('keep a code only for a message that names a failure', () => {
    // An ordinary console error or warning of no known kind: dropped, its
    // error's name with it.
    assert.equal(errorCode('error', 'EXAMPLE', 'page', 'TypeError'), undefined);
    assert.equal(errorCode('warn', 'EXAMPLE', 'page', 'RangeError'), undefined);
    assert.equal(
      errorCode('error', 'TypeError: EXAMPLE', 'page', 'TypeError'),
      undefined
    );
    // A message that only mentions a worker, a texture or WebGL, or says
    // that one worked, also when an error of that message is logged or
    // thrown: the error's name is not read.
    for (const text of [
      'background worker started',
      'service worker registered',
      'texture cache warmed up',
      'WebGL2 context created',
      'shader cache hit',
      'shader compiled successfully',
      'program linked',
      'framebuffer ready',
    ]) {
      const error = new TypeError(text);

      assert.equal(errorCode('warn', text, 'page'), undefined, text);
      assert.equal(
        errorCode('warn', errorTextOf([error]), 'page', error.name),
        undefined,
        text
      );
      assert.equal(
        errorCode('warn', `TypeError: ${text}`, 'page'),
        undefined,
        text
      );
    }

    // A message that names the failure keeps its code.
    for (const [text, code] of [
      ['worker failed to start', 'worker error'],
      ['the decode worker terminated', 'worker error'],
      ['Error in worker: decode', 'worker error'],
      ['texture upload failed', 'texture error'],
      ['texture too large for the GPU', 'texture error'],
      ['GL_INVALID_OPERATION: glDrawArrays', 'WebGL error'],
      ['WebGL: INVALID_VALUE: texImage3D', 'WebGL error'],
      ['WebGL error: context limit', 'WebGL error'],
      ['shader compile failed', 'shader did not compile or link'],
      ['program link error', 'shader did not compile or link'],
      ['the vertex shader did not compile', 'shader did not compile or link'],
      ["the program couldn't link", 'shader did not compile or link'],
      ['framebuffer incomplete: missing attachment', 'framebuffer incomplete'],
      ['image failed to load', 'image did not load or decode'],
      ['failed to decode frame 3', 'image did not load or decode'],
      ['wasm streaming compile failed', 'WebAssembly error'],
      ['CompileError: WebAssembly.instantiate()', 'WebAssembly error'],
      ['out of memory', 'out of memory'],
      ['WebGL context lost', 'WebGL context lost'],
    ]) {
      assert.equal(errorCode('error', text, 'page'), code, text);
    }

    // The name stands for an uncaught error or a rejection of the page.
    assert.equal(
      errorCode('uncaught', 'EXAMPLE', 'page', 'TypeError'),
      'TypeError'
    );
    assert.equal(
      errorCode('rejection', 'EXAMPLE', 'page', 'NotAllowedError'),
      'NotAllowedError'
    );
    assert.equal(
      errorCode('rejection', 'EXAMPLE', 'page', 'EXAMPLE'),
      undefined
    );
    // A context lost on purpose keeps its own code.
    assert.equal(
      errorCode('context', 'lost', 'cs.contextLoss'),
      'context lost during context-loss test'
    );
  });

  test('of a check keep its own closed words and no driver log, ID or message', () => {
    for (const words of [
      'the fragment shader did not compile',
      'the vertex shader did not compile',
      'the program did not link',
      'not a synthetic image',
      'the worker did not start',
      'the worker answered wrong',
      'the worker wrote 7, the page read 0',
      'read rgba(0, 0, 254, 255)',
      'the target is not complete: INCOMPLETE_ATTACHMENT',
      'GL error INVALID_OPERATION at the draw',
      'the worker did not answer within 4000 ms',
      'Texture upload speed did not answer within 32000 ms',
      'CORNERSTONE_WEBGL_CONTEXT_RESTORED did not answer within 8000 ms',
    ]) {
      assert.ok(isCheckErrorWords(words), words);
      assert.equal(errorWords(new CheckError(words)), words);
    }

    for (const words of [
      'shader: EXAMPLE diagnostic text',
      'link: ERROR: 0:3: EXAMPLE undeclared identifier',
      'not a synthetic image: synthetic:ct:12',
      'answered 41',
      'got EXAMPLE',
      'EXAMPLE did not answer within 10 ms',
      'the worker did not answer within 4000 ms EXAMPLE',
      `the target is not complete: ${'A'.repeat(200)}`,
    ]) {
      assert.equal(isCheckErrorWords(words), false, words);
      assert.equal(errorWords(new CheckError(words)), 'Error', words);
    }

    // Told by its class: an error named CheckError by hand is only an error.
    const named = new Error('EXAMPLE https://example.test/x.png');

    named.name = 'CheckError';
    assert.equal(errorWords(named), 'Error');
    assert.equal(
      errorWords({ name: 'NotAllowedError', message: 'EXAMPLE' }),
      'NotAllowedError'
    );
    assert.equal(errorWords({ name: 'EXAMPLE' }), 'Error');
    assert.equal(errorWords('EXAMPLE'), 'Error');
    assert.equal(errorWords(undefined), 'Error');
  });
});

describe('a report of version 3', () => {
  /** The repair of the page and the check of the function, one after the other. */
  function repairThenCheck(report, what) {
    assert.throws(
      () => cleanReport(structuredClone(report), 'strict', SCENES),
      ReportRefused,
      what
    );

    let repaired;

    try {
      repaired = cleanReport(structuredClone(report), 'repair', SCENES);
    } catch (error) {
      // What the report cannot do without asks for a new run.
      assert.equal(error.message, FRESH_RUN, what);
      return;
    }

    assert.deepEqual(
      cleanReport(structuredClone(repaired), 'strict', SCENES),
      repaired,
      `${what}: the repaired report passes the function`
    );
    assert.ok(!JSON.stringify(repaired).includes('EXAMPLE'), what);
    assert.ok(!reportMarkdown(repaired).includes('EXAMPLE'), what);
  }

  test('refuses every injection of the review, and the page keeps none of it', () => {
    for (const [what, edit] of REPORT_INJECTIONS) {
      repairThenCheck(edit(structuredClone(REPORT)), what);
    }
  });

  /** Results that write each measurement as their producers do. */
  const INIT = {
    status: 'passed',
    ms: 10,
    summary: '6.0.0-beta.17; auto -> GPU',
    rows: [
      { name: 'Version', value: '6.0.0-beta.17' },
      { name: 'Init time', value: '123 ms' },
    ],
  };
  const SELF_TEST = {
    status: 'passed',
    ms: 10,
    summary: 'passed: R16_SNORM',
    rows: [
      {
        name: 'Int16 as R16_SNORM (linear)',
        ok: true,
        value: 'ok (max err 0.123)',
      },
    ],
  };
  const SCENE = DETAILED['cs.scenario.wholeBodyCtMpr'];
  const withRow = (id, base, name, value) =>
    withResult(id, {
      ...base,
      rows: [
        ...(base.rows ?? []).filter((row) => row.name !== name),
        { name, value },
      ],
    });

  test('takes each measurement in the precision and range its producer gives it, wherever it appears', () => {
    // What the producers write.
    for (const report of [
      ...[
        '0',
        '0.123',
        '0.0123',
        '0.00000123',
        '1.23e-7',
        '1.2',
        '12.3',
        '123',
        '1230',
        '1.23e+21',
      ].map((value) =>
        withRow(
          'cs.selfTest',
          SELF_TEST,
          'Int16 as R16_SNORM (linear)',
          `ok (max err ${value})`
        )
      ),
      ...['0.4 ms', '9.9 ms', '10.0 ms', '10 ms', '12345 ms', 'unknown'].map(
        (value) => withRow('cs.init', INIT, 'Init time', value)
      ),
      ...[
        'scroll 0 ms',
        'scroll 12 ms, oblique 30 ms',
        'MIP turn 1500 ms',
        'none',
      ].map((value) =>
        withRow('cs.scenario.wholeBodyCtMpr', SCENE, 'Step median', value)
      ),
      ...[1, 24, 30, 48, 64].map((depth) =>
        withResult('device.screen', {
          rows: [{ name: 'Color depth', value: `${depth} bits` }],
          facts: { ...DETAILED['device.screen'].facts, colorDepth: depth },
        })
      ),
    ]) {
      assert.ok(cleanReport(structuredClone(report), 'strict', SCENES));
    }

    // Another precision, sign, infinity or range of the same measurement.
    for (const [what, report] of [
      ...[
        '0.12345678901234567',
        '0.1234',
        '1.234',
        '1234',
        '-0.5',
        'NaN',
        'Infinity',
        '1.230',
      ].map((value) => [
        `a self-test error of ${value}`,
        withRow(
          'cs.selfTest',
          SELF_TEST,
          'Int16 as R16_SNORM (linear)',
          `ok (max err ${value})`
        ),
      ]),
      ...[
        '6.12345678901234567 ms',
        '9.99 ms',
        '12.5 ms',
        '-1 ms',
        'Infinity ms',
        '010 ms',
      ].map((value) => [
        `an init time of ${value}`,
        withRow('cs.init', INIT, 'Init time', value),
      ]),
      ...[
        'scroll -Infinity ms',
        'scroll 12.5 ms',
        'scroll -1 ms',
        'oblique NaN ms',
      ].map((value) => [
        `a step median of ${value}`,
        withRow('cs.scenario.wholeBodyCtMpr', SCENE, 'Step median', value),
      ]),
      ...['4294967296 bits', '0 bits', '65 bits', '24.5 bits'].map((value) => [
        `a colour depth row of ${value}`,
        withRow(
          'device.screen',
          DETAILED['device.screen'],
          'Color depth',
          value
        ),
      ]),
      [
        'a parity of more places',
        withRow(
          'cs.planar',
          { status: 'passed', ms: 1, summary: 'Axial (webgl): match 0.99' },
          'Backend vs CPU parity',
          'corr 0.99876, mean diff 1.25/255, 3% >16 apart'
        ),
      ],
    ]) {
      repairThenCheck(report, what);
    }
  });

  test('takes each row and table of a check once', () => {
    const browser = DETAILED['device.browser'];

    repairThenCheck(
      withResult('device.browser', {
        rows: [
          ...browser.rows,
          { name: 'Model reported by browser', value: 'CPH2747' },
          { name: 'Model reported by browser', value: 'iPhone18,1' },
        ],
      }),
      'two more model codes'
    );
    repairThenCheck(
      withResult('device.browser', {
        rows: [...browser.rows, browser.rows[0]],
      }),
      'a row twice, of the same value'
    );
  });

  test('takes a value a check shows again of its facts only as the fact', () => {
    const browser = DETAILED['device.browser'];
    const screen = DETAILED['device.screen'];

    for (const [what, report] of [
      [
        'a model row other than the model fact',
        withRow(
          'device.browser',
          browser,
          'Model reported by browser',
          'RMX3741'
        ),
      ],
      [
        'a model row with no model fact',
        withResult('device.browser', {
          facts: { ...browser.facts, model: undefined },
          summary: 'Chrome 159, 8 or more logical processors, 8 GB',
        }),
      ],
      [
        'a browser summary with another model',
        withResult('device.browser', {
          summary: 'Chrome 159, RMX3741, 8 or more logical processors, 8 GB',
        }),
      ],
      [
        'an embedded row of no embedded fact',
        withResult('device.browser', {
          facts: { ...browser.facts, embedded: undefined },
        }),
      ],
      [
        'a colour depth row other than its fact',
        withResult('device.screen', {
          rows: [...screen.rows, { name: 'Color depth', value: '30 bits' }],
        }),
      ],
      [
        'a pixel ratio summary other than its fact',
        withResult('device.screen', { summary: 'pixel ratio 2, srgb' }),
      ],
      [
        'a renderer row other than the GPU fact',
        withRow(
          'webgl.contexts',
          DETAILED['webgl.contexts'],
          'Renderer',
          'Adreno 750 · OpenGL ES (ANGLE)'
        ),
      ],
      [
        'a WebGPU device row other than its fact',
        withResult('webgpu', {
          status: 'passed',
          ms: 1,
          summary: 'device created',
          rows: [
            { name: 'WebGPU', ok: true, value: 'available' },
            { name: 'Device', ok: false, value: 'failed: OperationError' },
          ],
          facts: { available: true, device: 'created' },
        }),
      ],
    ]) {
      repairThenCheck(report, what);
    }

    // As the page writes them, they pass.
    assert.ok(
      cleanReport(
        withResult('webgpu', {
          status: 'passed',
          ms: 1,
          summary: 'device created',
          rows: [
            { name: 'WebGPU', ok: true, value: 'available' },
            { name: 'Device', ok: true, value: 'created' },
          ],
          facts: { available: true, device: 'created' },
        }),
        'strict',
        SCENES
      )
    );
  });

  test('takes skips, stops, reloads and limits only in their own shapes', () => {
    // A past run of one second: the checks that fit ran, every other was
    // skipped for time with the time left when it came, as its page gave it.
    const SHORT_OPTIONS = { ...OPTIONS, heavy: false, budgetSeconds: 1 };
    const shortResults = runResults(SHORT_OPTIONS, {
      ...DETAILED,
      'device.browser': { ...DETAILED['device.browser'], ms: 600 },
    });
    const SHORT = {
      ...REPORT,
      options: SHORT_OPTIONS,
      results: shortResults,
      durationMs: durationOf(shortResults),
      reloads: 0,
      interrupted: [],
      wakeLock: ['yes'],
      errors: [],
    };
    const onShort = (id, edit) => {
      const report = structuredClone(SHORT);

      edit(report.results[id], report);
      report.durationMs = durationOf(report.results);

      return report;
    };

    assert.match(
      SHORT.results['cs.selfTest'].summary,
      /^out of time \(needs ~2\.5 s, \d+ ms left\)$/
    );
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(cleanReport(structuredClone(SHORT), 'strict', SCENES))
      ),
      SHORT
    );

    for (const [what, report] of [
      [
        'an unchecked heavy test with its rows and time',
        (() => {
          const r = structuredClone(REPORT);

          r.options = { ...r.options, heavy: false };
          Object.assign(r.results['cs.scenario.thinCtMpr'], {
            status: 'skipped',
            summary: 'heavy test unchecked',
          });
          r.interrupted = [];
          return r;
        })(),
      ],
      [
        'a check that always runs, skipped with its measurements',
        editResult('memory', (x) => (x.status = 'skipped')),
      ],
      [
        'a passed check with the words of a skip',
        onShort('cs.selfTest', (x) => (x.status = 'passed')),
      ],
      [
        'a skip for time with rows',
        onShort('cs.selfTest', (x) => (x.rows = SELF_TEST.rows)),
      ],
      [
        'a skip for time that took time',
        onShort('cs.selfTest', (x) => (x.ms = 5)),
      ],
      [
        'the first check skipped for time with the whole run ahead',
        withResult('device.browser', {
          status: 'skipped',
          ms: 0,
          summary: 'out of time (needs ~500 ms, 2 min 0 s left)',
          rows: undefined,
          facts: undefined,
        }),
      ],
      [
        'skips for time with the time of a longer run left',
        onShort('memory', (x, r) => (r.options.budgetSeconds = 100)),
      ],
      [
        'a skip for time with another estimate',
        onShort(
          'cs.selfTest',
          (x) => (x.summary = x.summary.replace('2.5 s', '2.0 s'))
        ),
      ],
      [
        'a skip for time with another time left',
        onShort(
          'cs.selfTest',
          (x) => (x.summary = 'out of time (needs ~2.5 s, 900 ms left)')
        ),
      ],
      [
        'a check of a past run that ran with no time left for it',
        onShort('cs.init', (x) => Object.assign(x, FILLER['cs.init'])),
      ],
      [
        'a stop with rows',
        withResult('cs.selfTest', {
          status: 'failed',
          ms: 5,
          summary: 'stopped: TimeoutError',
          rows: SELF_TEST.rows,
          warnings: ['Draw self-test stopped: TimeoutError'],
        }),
      ],
      [
        'a device limit with facts',
        editResult(
          'cs.scenario.thinCtMpr',
          (x) => (x.facts = { status: 'limit' })
        ),
      ],
    ]) {
      repairThenCheck(
        typeof report === 'function' ? report(structuredClone(REPORT)) : report,
        what
      );
    }

    assert.ok(
      cleanReport(
        withResult('cs.selfTest', {
          status: 'failed',
          ms: 5,
          summary: 'stopped: TimeoutError',
          warnings: ['Draw self-test stopped: TimeoutError'],
        }),
        'strict',
        SCENES
      )
    );
  });

  test('takes an error only of a kind and code the page records', () => {
    for (const [what, error] of [
      [
        'a warning named after an exception',
        { check: 'page', kind: 'warn', code: 'TypeError', count: 1 },
      ],
      [
        'a console error named after an exception',
        { check: 'page', kind: 'error', code: 'RangeError', count: 1 },
      ],
      [
        'a context that fails a texture',
        { check: 'page', kind: 'context', code: 'texture error', count: 1 },
      ],
      [
        'a refused context from the console',
        {
          check: 'page',
          kind: 'error',
          code: 'WebGL context refused',
          count: 1,
        },
      ],
      [
        'a context lost by chance in the context loss check',
        {
          check: 'cs.contextLoss',
          kind: 'context',
          code: 'WebGL context lost',
          count: 1,
        },
      ],
      [
        'a context lost on purpose elsewhere',
        {
          check: 'cs.planar',
          kind: 'context',
          code: 'context lost during context-loss test',
          count: 1,
        },
      ],
    ]) {
      repairThenCheck({ ...REPORT, errors: [...REPORT.errors, error] }, what);
    }

    for (const error of [
      { check: 'page', kind: 'uncaught', code: 'TypeError', count: 1 },
      { check: 'page', kind: 'rejection', code: 'NotAllowedError', count: 2 },
      { check: 'page', kind: 'warn', code: 'texture error', count: 1 },
      {
        check: 'cs.planar',
        kind: 'context',
        code: 'WebGL context refused',
        count: 1,
      },
      {
        check: 'cs.planar',
        kind: 'error',
        code: 'WebGL context lost',
        count: 1,
      },
    ]) {
      assert.ok(
        cleanReport({ ...REPORT, errors: [error] }, 'strict', SCENES),
        JSON.stringify(error)
      );
    }
  });

  test('takes a scene’s status only as its verdict, before a picture is picked', () => {
    for (const [what, edit] of [
      ['a rendered scene marked failed', (x) => (x.status = 'failed')],
      ['a rendered scene marked warning', (x) => (x.status = 'warning')],
      [
        'a partial scene marked passed',
        (x) => (x.summary = 'partial; first picture 2100 ms, loaded 3000 ms'),
      ],
      [
        'a Status row of another verdict',
        (x) => (x.rows = [{ name: 'Status', ok: true, value: 'failed' }]),
      ],
      [
        'a Status row that does not mark a rendered scene',
        (x) => (x.rows = [{ name: 'Status', ok: false, value: 'rendered' }]),
      ],
      [
        'a passed scene with a warning',
        (x) =>
          (x.warnings = [
            `Scenario "${SCENES.find(({ id }) => id === 'wholeBodyCtMpr').title}": partial`,
          ]),
      ],
      [
        'a scene with no result that holds rows',
        (x) =>
          Object.assign(x, {
            status: 'failed',
            summary: 'no result after 180000 ms',
          }),
      ],
    ]) {
      const report = editResult(
        'cs.scenario.wholeBodyCtMpr',
        edit
      )(structuredClone(REPORT));

      repairThenCheck(report, what);
    }

    assert.ok(
      cleanReport(
        editResult('cs.scenario.wholeBodyCtMpr', (x) =>
          Object.assign(x, {
            status: 'warning',
            summary: 'partial; first picture 2100 ms, loaded 3000 ms',
            rows: [{ name: 'Status', ok: false, value: 'partial' }],
            warnings: [
              `Scenario "${SCENES.find(({ id }) => id === 'wholeBodyCtMpr').title}": partial`,
            ],
          })
        )(structuredClone(REPORT)),
        'strict',
        SCENES
      )
    );
  });

  test('takes the version only as the one Cornerstone’s init found', () => {
    assert.ok(cleanReport(withResult('cs.init', INIT), 'strict', SCENES));

    for (const [what, report] of [
      [
        'a report of another version than init',
        { ...withResult('cs.init', INIT), cornerstone: '5.0.0' },
      ],
      [
        'an init summary of another version',
        withResult('cs.init', {
          ...INIT,
          summary: '6.0.0-beta.9; auto -> GPU',
        }),
      ],
      [
        'a version row of another version',
        withRow('cs.init', INIT, 'Version', '6.0.0-beta.9'),
      ],
    ]) {
      repairThenCheck(report, what);
    }
  });

  test('passes every repair it makes, whatever value of the report changed', () => {
    const paths = [];
    const walk = (value, path) => {
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          walk(child, [...path, key]);
        }
      } else {
        paths.push(path);
      }
    };

    walk(REPORT, []);

    for (const path of paths) {
      for (const replacement of ['EXAMPLE', -1, 0.5, true, null, {}, []]) {
        const report = structuredClone(REPORT);
        const parent = path
          .slice(0, -1)
          .reduce((node, key) => node[key], report);

        if (Object.is(parent[path[path.length - 1]], replacement)) {
          continue;
        }

        parent[path[path.length - 1]] = replacement;

        let repaired;

        try {
          repaired = cleanReport(structuredClone(report), 'repair', SCENES);
        } catch (error) {
          assert.ok(error instanceof ReportRefused, path.join('.'));
          continue;
        }

        assert.deepEqual(
          cleanReport(structuredClone(repaired), 'strict', SCENES),
          repaired,
          `${path.join('.')} = ${JSON.stringify(replacement)}`
        );
        assert.ok(
          !JSON.stringify(repaired).includes('EXAMPLE'),
          path.join('.')
        );
      }
    }
  });

  test('asks for a new run when the version cannot be kept', () => {
    assert.throws(
      () =>
        cleanReport({ ...REPORT, cornerstone: 'unknown' }, 'repair', SCENES),
      new RegExp(FRESH_RUN)
    );
  });

  test('keeps the device and GPU as the page words them, from known forms only', () => {
    const line = (renderer, software) =>
      cleanReport(
        withResult('webgl.contexts', {
          facts: { webgl2: true, renderer },
          summary: renderer,
          rows: [{ name: 'Renderer', value: renderer }],
          ...(software ? {} : {}),
        }),
        'strict',
        SCENES
      ).results['webgl.contexts'].facts.renderer;

    for (const renderer of [
      'Apple M4 Max · Metal (ANGLE)',
      'Adreno 840 · OpenGL ES (ANGLE)',
      'NVIDIA GeForce RTX 3080 · Direct3D 11 (ANGLE)',
      'Apple GPU',
      'Radeon R9 200 Series, or similar',
      'SwiftShader Device (Subzero) · Vulkan (ANGLE) · software',
      'Intel · Direct3D 11 (ANGLE)',
      'Samsung Xclipse 940 · Vulkan (ANGLE)',
      'PowerVR C-Series CXTP-48-1536 MC1 · Vulkan (ANGLE)',
      'Intel Graphics (ADL-N) · Vulkan (ANGLE)',
      'Mesa Intel UHD Graphics (ADL-S GT0.5) · OpenGL ES (ANGLE)',
      'unknown',
    ]) {
      assert.equal(line(renderer), renderer);
    }
  });

  test('names the GPU model of the renderers phones and Chromebooks sent', () => {
    // Renderer strings as browsers gave them: a Galaxy S24 (Samsung's own
    // ANGLE under Chrome's), Pixel 11 and 10 under Vulkan, an Intel N100
    // Chromebook under Vulkan, and Mesa and Windows names of Intel parts.
    for (const [renderer, expected] of [
      [
        'ANGLE (Samsung Electronics Co. Ltd., ANGLE ((Samsung Xclipse 940) on Vulkan 1.3.279), OpenGL ES 3.2)',
        'Samsung Xclipse 940 · Vulkan (ANGLE)',
      ],
      [
        'ANGLE (Imagination Technologies, Vulkan 1.4.317 (PowerVR C-Series CXTP-48-1536 MC1 (0x70061042)), PowerVR C-Series Vulkan Driver-1.662.3024)',
        'PowerVR C-Series CXTP-48-1536 MC1 · Vulkan (ANGLE)',
      ],
      [
        'ANGLE (Imagination Technologies, Vulkan 1.4.344 (PowerVR D-Series DXT-48-1536 MC1 (0x71061212)), PowerVR D-Series Vulkan Driver)',
        'PowerVR D-Series DXT-48-1536 MC1 · Vulkan (ANGLE)',
      ],
      [
        'ANGLE (Intel, Vulkan 1.3.289 (Intel(R) Graphics (ADL-N) (0x000046D1)), Intel open-source Mesa driver-24.1.0)',
        'Intel Graphics (ADL-N) · Vulkan (ANGLE)',
      ],
      [
        'ANGLE (Intel, Mesa Intel(R) Arc(tm) A770 Graphics (DG2), OpenGL ES 3.2)',
        'Mesa Intel Arc A770 Graphics (DG2) · OpenGL ES (ANGLE)',
      ],
      [
        'ANGLE (Intel, Mesa Intel(R) UHD Graphics 770 (ADL-S GT1), OpenGL ES 3.2)',
        'Mesa Intel UHD Graphics 770 (ADL-S GT1) · OpenGL ES (ANGLE)',
      ],
      [
        'ANGLE (Intel, Intel(R) Arc(TM) 140V GPU (16GB) (0x000064A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'Intel Arc 140V GPU (16GB) · Direct3D 11 (ANGLE)',
      ],
      // Another name inside the same forms still gives only the vendor.
      [
        'ANGLE (Samsung Electronics Co. Ltd., ANGLE ((EXAMPLE GPU 9000) on Vulkan 1.3.279), OpenGL ES 3.2)',
        'Samsung · Vulkan (ANGLE)',
      ],
      [
        'ANGLE (Intel, Vulkan 1.3.289 (Intel(R) Graphics (EXAMPLE) (0x000046D1)), Intel open-source Mesa driver)',
        'Intel · Vulkan (ANGLE)',
      ],
    ]) {
      assert.equal(gpuLine(renderer), expected, renderer);
    }
  });

  test('takes the heap limit and the texture memory in whole MB only', () => {
    // The memory check says the heap limit again, as the browser check.
    const browser = (value, heapLimitMB) => {
      const report = withResult('device.browser', {
        rows: DETAILED['device.browser'].rows.map((row) =>
          row.name === 'JS heap limit' ? { ...row, value } : row
        ),
        facts: { ...DETAILED['device.browser'].facts, heapLimitMB },
      });

      report.results.memory = {
        ...report.results.memory,
        summary: 'heap 100 MB of 4295 MB',
      };

      return report;
    };
    const settings = (value) =>
      withResult('cs.init', {
        status: 'passed',
        ms: 1,
        summary: '6.0.0-beta.17; auto -> GPU',
        rows: [{ name: 'GPU settings', value }],
      });

    assert.equal(
      cleanReport(browser('4295 MB', 4295), 'strict', SCENES).results[
        'device.browser'
      ].facts.heapLimitMB,
      4295
    );
    assert.ok(
      cleanReport(
        settings(
          'id auto, maxTextureEdge 16384, textureMemory 1074 MB, speed 1'
        ),
        'strict',
        SCENES
      )
    );

    for (const [what, report] of [
      ['a heap limit in bytes', browser('4294705152 B', undefined)],
      ['a heap limit to the kB', browser('4294.705 MB', undefined)],
      ['a heap limit fact in bytes', browser('4295 MB', 4294705152)],
      ['a heap limit fact to the kB', browser('4295 MB', 4294.705)],
      [
        'a texture memory in bytes',
        settings(
          'id auto, maxTextureEdge 16384, textureMemory 1073741824, speed 1'
        ),
      ],
      [
        'a texture memory to the kB',
        settings(
          'id auto, maxTextureEdge 16384, textureMemory 1073.742 MB, speed 1'
        ),
      ],
    ]) {
      assert.throws(
        () => cleanReport(report, 'strict', SCENES),
        ReportRefused,
        what
      );
    }
  });
});

describe('one rule for every form of a result', () => {
  const SCENE_ID = 'cs.scenario.wholeBodyCtMpr';
  const LEFT_OUT = '(left out)';
  /** A copy of the report changed by `edit`, its time the time of its checks. */
  const changed = (edit, base = REPORT) => {
    const report = structuredClone(base);

    edit(report, report.results);
    report.durationMs = durationOf(report.results);

    return report;
  };
  const refused = (report, what) =>
    assert.throws(
      () => cleanReport(structuredClone(report), 'strict', SCENES),
      ReportRefused,
      what
    );
  const PRECISION = {
    title: 'Reported shader precision',
    header: ['Type', 'Range', 'Precision bits'],
    rows: [['fragment high float', '2^-127 to 2^127', 23]],
  };

  test('takes a verdict from its outcome, never from words left out', () => {
    for (const [what, report] of [
      [
        'a rendered scene marked failed, its summary left out',
        changed((r, x) =>
          Object.assign(x[SCENE_ID], { status: 'failed', summary: LEFT_OUT })
        ),
      ],
      [
        'a scene marked failed with its rendered Status row',
        changed((r, x) => (x[SCENE_ID].status = 'failed')),
      ],
      [
        'a scene with no Status row',
        changed((r, x) => (x[SCENE_ID].rows = x[SCENE_ID].rows.slice(1))),
      ],
      [
        'the mandatory memory check skipped, its summary left out',
        changed((r, x) =>
          Object.assign(x.memory, { status: 'skipped', summary: LEFT_OUT })
        ),
      ],
      [
        'the memory check failed with what it measured',
        changed((r, x) => (x.memory.status = 'failed')),
      ],
      [
        'a skip of no such scenario with a rendered result',
        changed((r, x) =>
          Object.assign(x[SCENE_ID], {
            status: 'skipped',
            summary: 'no such scenario',
          })
        ),
      ],
      [
        'a skip without WebGL2 that keeps its limits',
        changed((r, x) =>
          Object.assign(x['webgl.limits'], {
            status: 'skipped',
            summary: 'no WebGL2',
          })
        ),
      ],
      [
        'a passed check with the words of a skip',
        changed((r, x) => (x['webgl.extensions'].summary = 'no WebGL2')),
      ],
      [
        'a status its summary does not go with',
        changed((r, x) => (x['quirks.nanInf'].status = 'passed')),
      ],
      [
        'a warning status with no warning',
        changed((r, x) => (x['js.apis'].status = 'warning')),
      ],
      [
        'a passed check with a warning',
        changed(
          (r, x) =>
            (x['js.apis'].warnings = ['IndexedDB failed: QuotaExceededError.'])
        ),
      ],
    ]) {
      refused(report, what);
    }
  });

  test('takes each measurement once, in its producer’s range, with or without its fact', () => {
    // A table with one row of each type, its bits as the fact.
    assert.ok(
      cleanReport(
        changed((r, x) => (x['webgl.precision'].tables = [PRECISION])),
        'strict',
        SCENES
      )
    );

    for (const [what, report] of [
      [
        'a limit row of another device on a scene that rendered',
        changed((r, x) =>
          x[SCENE_ID].rows.push({
            name: 'Device',
            value: 'CPH2747; no WebGL2',
          })
        ),
      ],
      [
        'a model in a row and another in the summary, without the facts',
        changed((r, x) => {
          const browser = x['device.browser'];

          delete browser.facts;
          browser.rows.find(
            (row) => row.name === 'Model reported by browser'
          ).value = 'iPhone18,1';
        }),
      ],
      [
        'a second row of one precision type',
        changed(
          (r, x) =>
            (x['webgl.precision'].tables = [
              {
                ...PRECISION,
                rows: [
                  ...PRECISION.rows,
                  ['fragment high float', '2^-127 to 2^127', 8],
                ],
              },
            ])
        ),
      ],
      [
        'a precision row of other bits than its fact',
        changed(
          (r, x) =>
            (x['webgl.precision'].tables = [
              {
                ...PRECISION,
                rows: [['fragment high float', '2^-127 to 2^127', 10]],
              },
            ])
        ),
      ],
      [
        'a texture size beyond its fact’s range, without the fact',
        changed((r, x) => {
          const limits = x['webgl.limits'];

          delete limits.facts;
          limits.summary = '2D 9999999, 3D 2048, layers 2048, samples 4';
          limits.rows = [{ name: 'MAX_TEXTURE_SIZE', value: '9999999' }];
        }),
      ],
      [
        'a texture size in a row and not in its fact',
        changed(
          (r, x) =>
            (x['webgl.limits'].rows = [
              { name: 'MAX_TEXTURE_SIZE', value: '8192' },
            ])
        ),
      ],
      [
        'a device limit of another device',
        changed((r, x) =>
          x['cs.scenario.thinCtMpr'].rows.push({
            name: 'Device',
            value:
              'CPH2747; Android 17; Chrome 159; Adreno 840 · OpenGL ES (ANGLE); pixel ratio 2',
          })
        ),
      ],
      [
        'a device limit with the timings of a scene that rendered',
        changed((r, x) =>
          x['cs.scenario.thinCtMpr'].rows.push(
            { name: 'Status', ok: true, value: 'rendered' },
            { name: 'Step median', value: 'scroll 17 ms' }
          )
        ),
      ],
      [
        'a pixel ratio fact beyond 16 in its row',
        changed((r, x) => {
          x['device.screen'].rows[0].value = '16.5 (rounded to 0.25)';
        }),
      ],
      [
        'an embedded flag the page does not write',
        changed((r, x) => (x['device.browser'].facts.embedded = false)),
      ],
      [
        'the memory check with a heap limit the browser check does not give',
        changed((r, x) => (x.memory.summary = 'heap 50 MB of 4295 MB')),
      ],
      [
        'a count of rows that do not count so',
        changed((r, x) => {
          x['js.apis'].rows = [
            { name: 'IndexedDB', ok: true, value: 'ok' },
            { name: 'localStorage', ok: true, value: 'ok' },
          ];
        }),
      ],
    ]) {
      refused(report, what);
    }

    // The page writes the summary its rows and facts give, never another.
    const repaired = cleanReport(
      changed((r, x) => {
        x['js.apis'].rows = [
          { name: 'IndexedDB', ok: true, value: 'ok' },
          { name: 'localStorage', ok: false, value: 'SecurityError' },
        ];
        x['js.apis'].summary = '6/6 available';
        x['device.browser'].summary = LEFT_OUT;
      }),
      'repair',
      SCENES
    );

    assert.equal(repaired.results['js.apis'].summary, '1/2 available');
    assert.equal(
      repaired.results['device.browser'].summary,
      DETAILED['device.browser'].summary
    );
  });

  test('takes a check of a past run that started only when its limit let it start (seeded)', () => {
    // Runs of every budget and first check, as their pages gave them, and
    // each changed to start a check without the time for it, or to skip one
    // that had the time.
    let state = 1299709;
    const random = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 2 ** 32;
    };
    let runs = 0;
    let timeLeft = 0;

    for (let n = 0; n < 300; n++) {
      const options = {
        ...OPTIONS,
        heavy: random() < 0.5,
        budgetSeconds: 1 + Math.floor(random() * 200),
      };
      const first = Math.floor(random() * options.budgetSeconds * 1200);
      const results = runResults(options, {
        ...DETAILED,
        'device.browser': { ...DETAILED['device.browser'], ms: first },
        'cs.scenario.thinCtMpr': undefined,
      });
      const report = {
        ...REPORT,
        options,
        results,
        durationMs: durationOf(results),
        reloads: 0,
        interrupted: [],
        wakeLock: ['yes'],
        errors: [],
      };

      assert.ok(
        cleanReport(structuredClone(report), 'strict', SCENES),
        `run ${n} as the runner gives it`
      );
      runs++;

      const skipped = Object.keys(results).filter((id) =>
        results[id].summary.startsWith('out of time')
      );
      const order = catalogOf(options).map((x) => x.id);
      /** The time the run had left when this check was due. */
      const leftAt = (id) =>
        order
          .slice(0, order.indexOf(id))
          .reduce(
            (left, other) => left - results[other].ms,
            pastLimitOf(options)
          );
      // Checks that started with time to spare: a skip for time of one, in
      // the words of the time really left, says only what was not so.
      const started = Object.keys(results).filter(
        (id) =>
          !results[id].summary.startsWith('out of time') &&
          results[id].status !== 'skipped' &&
          id !== 'memory' &&
          id !== 'device.browser' &&
          PAST_TIME_LIMIT.estimatesMs[id] < leftAt(id) - 100
      );

      if (skipped.length) {
        const id = skipped[Math.floor(random() * skipped.length)];

        refused(
          changed(
            (r, x) => Object.assign(x[id], FILLER[id] ?? DETAILED[id]),
            report
          ),
          `run ${n}: ${id} started without the time for it`
        );
      }

      if (started.length) {
        const id = started[Math.floor(random() * started.length)];

        refused(
          changed(
            (r, x) =>
              (x[id] = {
                status: 'skipped',
                ms: 0,
                summary: timeSkip(id, leftAt(id)),
              }),
            report
          ),
          `run ${n}: ${id} skipped for time with time left`
        );
        timeLeft++;
      }
    }

    assert.equal(runs, 300);
    assert.ok(timeLeft > 100, `${timeLeft} skips for time with time left`);
  });

  test('takes a run of any length, and a skip for time only of a past run', () => {
    const THIN_CT = 'cs.scenario.thinCtMpr';
    /** A run whose checks before thin CT took this long, on a computer. */
    const runOf = (heavy, before, past = false) => {
      const options = { ...OPTIONS, phone: false, heavy };
      const detailed = { ...DETAILED, [THIN_CT]: undefined };
      const others = durationOf(
        runResults({ ...options, heavy: false }, detailed)
      );
      const results = runResults(
        options,
        {
          ...detailed,
          'cs.surface': {
            ...FILLER['cs.surface'],
            ms:
              before -
              others +
              FILLER['cs.surface'].ms +
              (detailed.memory ?? FILLER.memory).ms,
          },
        },
        past
      );

      return {
        ...REPORT,
        options,
        results,
        durationMs: durationOf(results),
        reloads: 0,
        interrupted: [],
        wakeLock: ['yes'],
        errors: [],
      };
    };
    const taken = (report) =>
      cleanReport(structuredClone(report), 'strict', SCENES);

    // 131.38 s before thin CT: a page with the limit skipped it, as the
    // submission of 6.0.0-beta.30 says, and its report is still taken.
    const skipped = runOf(true, 131_380, true);

    assert.deepEqual(skipped.results[THIN_CT], {
      status: 'skipped',
      ms: 0,
      summary: 'out of time (needs ~2 min 0 s, 1 min 49 s left)',
    });
    assert.deepEqual(plainOf(taken(skipped)), skipped);
    assert.match(reportMarkdown(taken(skipped)), /1 min 49 s left/);

    // The same run now goes on with it, as does one of any length.
    for (const before of [131_380, 239_999, 3_600_000]) {
      const ran = runOf(true, before);

      assert.equal(ran.results[THIN_CT].status, 'passed');
      assert.deepEqual(plainOf(taken(ran)), ran, `${before} ms before it`);
    }

    // Without the heavy test the runner leaves out only that one.
    const light = runOf(false, 600_000);

    assert.deepEqual(
      Object.keys(light.results).filter((id) =>
        /unchecked|out of time/.test(light.results[id].summary)
      ),
      [THIN_CT]
    );
    assert.deepEqual(plainOf(taken(light)), light);

    // A run that says it had the limit is held to it: another time left, or
    // a check that started without the time for it.
    refused(
      changed(
        (r, x) => (x[THIN_CT].summary = timeSkip(THIN_CT, 90_000)),
        skipped
      ),
      'a skip with another time left'
    );
    refused(
      changed((r) => (r.options.budgetSeconds = 60), runOf(true, 131_380)),
      'a budget that its checks did not keep to'
    );
  });

  test('takes errors only of a check that ran, of a kind and code it records', () => {
    const short = runResults(
      { ...OPTIONS, heavy: false, budgetSeconds: 1 },
      {
        ...DETAILED,
        'device.browser': { ...DETAILED['device.browser'], ms: 900 },
      }
    );
    const report = {
      ...REPORT,
      options: { ...OPTIONS, heavy: false, budgetSeconds: 1 },
      results: short,
      durationMs: durationOf(short),
      reloads: 0,
      interrupted: [],
      wakeLock: ['yes'],
      errors: [],
    };

    assert.equal(short['cs.init'].status, 'skipped');

    for (const [what, error] of [
      [
        'an error of a check that never ran',
        { check: 'cs.init', kind: 'uncaught', code: 'TypeError', count: 1 },
      ],
      [
        'a console warning with the name of an error',
        { check: 'device.browser', kind: 'warn', code: 'TypeError', count: 1 },
      ],
      [
        'a context refused by a console',
        {
          check: 'device.browser',
          kind: 'error',
          code: 'WebGL context refused',
          count: 1,
        },
      ],
    ]) {
      refused({ ...report, errors: [error] }, what);
    }

    assert.ok(
      cleanReport(
        {
          ...report,
          errors: [
            {
              check: 'device.browser',
              kind: 'uncaught',
              code: 'TypeError',
              count: 1,
            },
            { check: 'page', kind: 'warn', code: 'texture error', count: 2 },
          ],
        },
        'strict',
        SCENES
      )
    );
  });
});

describe('what the page checks of a run it keeps', () => {
  test('takes a run that has not finished with the results of the checks that ran', () => {
    const results = runResults();
    const ids = catalogOf(OPTIONS).map((entry) => entry.id);
    const firstChecks = (count) =>
      Object.fromEntries(ids.slice(0, count).map((id) => [id, results[id]]));
    const unfinished = (partial) => ({
      ...REPORT,
      finished: false,
      reloads: 0,
      interrupted: [],
      wakeLock: ['yes'],
      results: partial,
      durationMs: durationOf(partial),
    });

    for (const count of [0, 1, 5, 20]) {
      assert.ok(
        cleanReport(unfinished(firstChecks(count)), 'repair', SCENES, {
          unfinished: true,
        }),
        String(count)
      );
    }

    // A run goes on with a check it left out, which a past run skipped for
    // time; the report of a finished run holds every check.
    const gap = firstChecks(5);

    delete gap[ids[2]];

    // It may have seen errors of that check, its next, but of no later one.
    const goingOn = (check) => ({
      ...unfinished(gap),
      errors: [{ check, kind: 'uncaught', code: 'TypeError', count: 1 }],
    });

    assert.deepEqual(
      plainOf(
        cleanReport(goingOn(ids[2]), 'strict', SCENES, { unfinished: true })
      ),
      plainOf(goingOn(ids[2]))
    );
    assert.throws(
      () =>
        cleanReport(goingOn(ids[5]), 'strict', SCENES, { unfinished: true }),
      ReportRefused
    );

    for (const [what, report, options] of [
      [
        'a finished run without one',
        { ...unfinished(gap), finished: true },
        {},
      ],
      ['a finished run as one that has not', REPORT, { unfinished: true }],
      [
        'a run that has not finished as a finished one',
        unfinished(firstChecks(5)),
        {},
      ],
    ]) {
      assert.throws(
        () => cleanReport(structuredClone(report), 'repair', SCENES, options),
        { message: FRESH_RUN },
        what
      );
    }

    // The function takes finished runs only.
    assert.throws(
      () => cleanReport(unfinished(firstChecks(5)), 'strict', SCENES),
      ReportRefused
    );
  });

  test('keeps the page’s verdicts of the four formats init compares, in the words of the check', () => {
    assert.deepEqual(
      probeVerdictsOf({
        R8: 'passed',
        R16_SNORM: 'failed: LINEAR wrong',
        R16: 'warning: reads disagree, cannot tell',
        'R16F (half)': 'passed',
        R32F: 'EXAMPLE',
        R16I: 'failed: upload refused',
      }),
      {
        R16_SNORM: 'failed: LINEAR wrong',
        R16: 'warning: reads disagree, cannot tell',
        'R16F (half)': 'passed',
      }
    );

    for (const value of [undefined, null, 'passed', [], { R8: 'passed' }]) {
      assert.equal(probeVerdictsOf(value), undefined);
    }
  });

  test('names the sizes of each scene as its catalog counts them', async () => {
    const { downloadOf, voxelMemoryOf } = await import(
      '../../core/examples/renderingCheck/scenarios.ts'
    );

    for (const scenario of ALL_SCENARIOS) {
      const scene = SCENES.find(({ id }) => id === scenario.id);

      assert.equal(scene.memoryMB, voxelMemoryOf(scenario), scenario.id);
      assert.equal(scene.downloadMB, downloadOf(scenario), scenario.id);
    }
  });
});

describe('what the page keeps of a check between page loads', () => {
  test('keeps a result only as the report takes it, its time in whole ms', () => {
    const result = DETAILED['device.browser'];
    const kept = checkResultOf(
      'device.browser',
      {
        ...structuredClone(result),
        id: 'device.browser',
        pageNote: 'shown on the page only',
        ms: 3.4,
        userAgent: 'UA-MARKER',
        evidence: ['UA-MARKER'],
        rows: [
          ...result.rows,
          { name: 'User agent', value: 'UA-MARKER' },
          { name: 'System', value: 'Android 17 UA-MARKER' },
        ],
        facts: {
          ...result.facts,
          userAgent: 'UA-MARKER',
          heapLimit: 4294705152,
          gpu: null,
        },
      },
      SCENES
    );

    // A row of no label, and a second row of a label, are left out whole.
    assert.deepEqual(kept, {
      ...result,
      ms: 3,
      evidence: [],
    });
    assert.ok(!JSON.stringify(kept).includes('MARKER'));
  });

  test('keeps every result of a report as it is', () => {
    for (const [id, result] of Object.entries(REPORT.results)) {
      assert.deepEqual(
        checkResultOf(id, structuredClone(result), SCENES),
        result,
        id
      );
    }
  });

  test('keeps nothing of a result of no form', () => {
    for (const [id, result] of [
      ['cs.unknown', DETAILED['device.browser']],
      ['__proto__', DETAILED['device.browser']],
      ['toString', DETAILED['device.browser']],
      ['device.browser', 'passed'],
      ['device.browser', null],
      ['device.browser', [DETAILED['device.browser']]],
      ['device.browser', { ...DETAILED['device.browser'], status: 'fine' }],
    ]) {
      assert.equal(checkResultOf(id, result, SCENES), undefined, id);
    }
  });
});

/** Why the function refuses a report, or undefined when it takes it. */
function refusedFor(report) {
  try {
    cleanReport(structuredClone(report), 'strict', SCENES);
  } catch (error) {
    assert.ok(error instanceof ReportRefused);
    return error.message;
  }

  return undefined;
}

describe("what the format checks and Cornerstone's init say", () => {
  const S24_LINEAR =
    'LINEAR 3/3 wrong: read [-1024, 3071.5, 3071.5] for [-0.125, 1023.8, 2047.6]; LINEAR via RGBA8 3/3 wrong: read [-1024, 3071.5, 3071.5] for [-0.125, 1023.8, 2047.6]';
  const UNFILTERED_RIGHT =
    'upload ok; stored right; texelFetch right; texture() right; via RGBA8 right; texImage via RGBA8 right';
  /**
   * The 2D and 3D format checks of the Galaxy S24 (261221-JCX11C), whose
   * formats read right without filtering and wrong with LINEAR alone, in
   * the words of this version.
   */
  const S24 = {
    'textures.2d': {
      status: 'failed',
      ms: 808,
      summary: '3/10 failed: R32F, RG32F, RGBA32F',
      rows: [
        {
          name: 'R32F: float (PET/scaled)',
          ok: false,
          value: `${UNFILTERED_RIGHT}; ${S24_LINEAR}`,
        },
      ],
      warnings: [
        '2D formats that read right without filtering and wrong with linear filtering: R32F, RG32F, RGBA32F.',
      ],
      evidence: [
        'R32F, RG32F, RGBA32F: LINEAR wrong; R32F: read [-1024, 3071.5, 3071.5] for [-0.125, 1023.8, 2047.6]',
      ],
    },
    'textures.3d': {
      status: 'failed',
      ms: 209,
      summary: '1/5 failed: R32F',
      rows: [
        {
          name: 'R32F: float (PET/scaled)',
          ok: false,
          value: `${UNFILTERED_RIGHT}; ${S24_LINEAR}`,
        },
      ],
      warnings: [
        '3D formats that read right without filtering and wrong with linear filtering: R32F.',
      ],
      evidence: [
        'R32F: LINEAR wrong; read [-1024, 3071.5, 3071.5] for [-0.125, 1023.8, 2047.6]',
      ],
    },
  };
  /** The sentence the format checks wrote up to 6.0.0-beta.21. */
  const OLD = (dimension, names) =>
    `${dimension} formats that read wrong every way, so Cornerstone draws them wrong: ${names}.`;
  const withResults = (results) => {
    const merged = { ...REPORT.results, ...results };

    return { ...REPORT, results: merged, durationMs: durationOf(merged) };
  };

  test('say which formats fail even without filtering, and which read wrong only with linear filtering', () => {
    for (const [what, report] of [
      ['the S24', withResults(S24)],
      [
        'formats of both kinds',
        withResult('textures.2d', {
          ...S24['textures.2d'],
          summary: '4/10 failed: R16F (half float data), R32F, RG32F, RGBA32F',
          warnings: [
            '2D formats that fail even without filtering: R16F (half float data).',
            '2D formats that read right without filtering and wrong with linear filtering: R32F, RG32F, RGBA32F.',
          ],
        }),
      ],
    ]) {
      assert.deepEqual(
        cleanReport(structuredClone(report), 'strict', SCENES),
        report,
        what
      );
    }

    // The words say nothing of Cornerstone, which the check runs before.
    for (const result of Object.values(S24)) {
      assert.ok(!result.warnings.join(' ').includes('Cornerstone'));
    }
  });

  test('take the words pages wrote up to 6.0.0-beta.21 as of a page to refresh, and the page restores no result with them', () => {
    for (const [id, dimension, names] of [
      ['textures.2d', '2D', 'R32F, RG32F, RGBA32F'],
      ['textures.3d', '3D', 'R32F'],
    ]) {
      const report = withResults({
        ...S24,
        [id]: { ...S24[id], warnings: [OLD(dimension, names)] },
      });

      assert.equal(refusedFor(report), EARLIER_PAGE, id);

      // The page leaves the words out of its own report, which the function
      // then takes.
      const repaired = cleanReport(structuredClone(report), 'repair', SCENES);

      assert.deepEqual(repaired.results[id].warnings, [], id);
      assert.deepEqual(
        cleanReport(structuredClone(repaired), 'strict', SCENES),
        repaired,
        id
      );
      // What the page keeps of a result between page loads is not the
      // result: a run that holds the words is not restored.
      assert.notDeepEqual(
        checkResultOf(id, structuredClone(report.results[id]), SCENES),
        report.results[id],
        id
      );
    }

    // The old words where a check never wrote them, or of the other
    // dimension, are refused as any other words.
    for (const [id, words] of [
      ['textures.targets', OLD('2D', 'R32F')],
      ['textures.3d', OLD('2D', 'R32F')],
    ]) {
      const reason = refusedFor(
        withResult(id, {
          status: 'failed',
          ms: 20,
          summary:
            id === 'textures.targets' ? '1 failed: R32F' : '1/5 failed: R32F',
          warnings: [words],
        })
      );

      assert.ok(reason && reason !== EARLIER_PAGE, `${id}: ${reason}`);
    }
  });

  test('asks a page opened before the site was updated to refresh, and stores nothing of it', async () => {
    const before = await keys();
    const response = await invoke(
      post(
        form({
          report: withResults({
            ...S24,
            'textures.2d': {
              ...S24['textures.2d'],
              warnings: [OLD('2D', 'R32F, RG32F, RGBA32F')],
            },
          }),
        })
      )
    );

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: REFRESH_MESSAGE });
    assert.ok(logs.includes(`debug-submit refused: 400 ${EARLIER_PAGE}`));
    assert.deepEqual(await keys(), before);

    // In the words of this version, the S24's run is stored.
    const id = await stored(post(form({ report: withResults(S24) })));
    const markdown = await store.get(`${id}/report.md`);

    assert.ok(
      markdown.includes(
        '2D formats that read right without filtering and wrong with linear filtering: R32F, RG32F, RGBA32F.'
      )
    );
    assert.ok(!markdown.includes('every way'));
  });

  test("take Cornerstone's init to agree on a format both probes read wrong only with linear filtering, and to disagree otherwise", () => {
    const ROW = "Cornerstone's probe vs the page's 3D formats";
    const DISAGREE =
      "Cornerstone's own texture probe and the page's 3D format check disagree; one of the two probes is at fault, and their rows say how each read.";
    const init = (value, warn) =>
      withResult('cs.init', {
        status: warn ? 'warning' : 'passed',
        ms: 300,
        summary: '6.0.0-beta.17; auto -> GPU',
        rows: [
          { name: 'Version', value: '6.0.0-beta.17' },
          {
            name: ROW,
            ...(warn ? { warn: true } : { ok: true }),
            value,
          },
        ],
        ...(warn ? { warnings: [DISAGREE], evidence: [warn] } : {}),
      });
    const agreeR32F = probeAgreement('R32F', 'float', 'floatLinear');

    assert.equal(
      agreeR32F,
      'R32F: both read it right without filtering and wrong with linear filtering (float, floatLinear)'
    );

    const disagreeR16F =
      "R16F (half): Cornerstone's probe finds it working (halfFloat), the page's failed: every read wrong";

    for (const [what, report] of [
      ['the S24: agreement, in words', init(`agree; ${agreeR32F}`)],
      [
        'two formats both probes read alike',
        init(
          `agree; ${agreeR32F}; ${probeAgreement('R16F (half)', 'halfFloat', 'halfFloatLinear')}`
        ),
      ],
      [
        'a real disagreement next to an agreement',
        init(`${disagreeR16F}; ${agreeR32F}`, disagreeR16F),
      ],
      [
        'a disagreement of linear filtering',
        init(
          probeLinearDisagreement('R32F', 'floatLinear'),
          probeLinearDisagreement('R32F', 'floatLinear')
        ),
      ],
      // A report of a page of beta.21, whose S24 said they disagree.
      [
        'the S24 as beta.21 compared it',
        init(
          "R32F: Cornerstone's probe finds it working (float), the page's failed: LINEAR wrong",
          "R32F: Cornerstone's probe finds it working (float), the page's failed: LINEAR wrong"
        ),
      ],
    ]) {
      assert.deepEqual(
        cleanReport(structuredClone(report), 'strict', SCENES),
        report,
        what
      );
    }

    for (const [what, report] of [
      [
        'an agreement with the flags of another format',
        init(
          'agree; R32F: both read it right without filtering and wrong with linear filtering (halfFloat, halfFloatLinear)'
        ),
      ],
      ['an agreement with a warning', init(`agree; ${agreeR32F}`, agreeR32F)],
      [
        'an agreement as the evidence of a disagreement',
        init(`${disagreeR16F}; ${agreeR32F}`, agreeR32F),
      ],
    ]) {
      assert.ok(refusedFor(report), what);
    }

    // Each format of Cornerstone's probe with its own two flags.
    assert.deepEqual(
      PROBE_PAIRS.map(([format, flag, linearFlag]) => [
        format,
        flag,
        linearFlag,
      ]),
      [
        ['R16_SNORM', 'norm16', 'norm16Linear'],
        ['R16', 'unorm16', 'unorm16Linear'],
        ['R16F (half)', 'halfFloat', 'halfFloatLinear'],
        ['R32F', 'float', 'floatLinear'],
      ]
    );
  });
});

describe('a reload during a probe that saves its steps', () => {
  /** The report with one more reload, during `id`, whose result says `warning`. */
  const reloadedDuring = (id, warning, ms = 12000) => {
    const results = {
      ...REPORT.results,
      [id]: {
        status: 'failed',
        ms,
        summary: 'page reloaded during check',
        warnings: [warning],
        evidence: [
          `the check had run ${duration(ms)} when the page loaded again`,
        ],
      },
    };

    return {
      ...REPORT,
      reloads: REPORT.reloads + 1,
      interrupted: [...REPORT.interrupted, id],
      wakeLock: [...REPORT.wakeLock, 'yes (from tap)'],
      results,
      durationMs: durationOf(results),
    };
  };

  test('takes a reload that names the check and the step that ran, in the words of that check alone', () => {
    const named = reloadedDuring(
      'textures.3d',
      reloadWarning('3D texture formats', 'R32F: LINEAR')
    );

    assert.equal(
      named.results['textures.3d'].warnings[0],
      'Page reloaded during "3D texture formats" at "R32F: LINEAR" (likely browser tab crash or memory limit).'
    );
    assert.equal(
      named.results['textures.3d'].evidence[0],
      'the check had run 12.0 s when the page loaded again'
    );

    for (const [id, title, step] of [
      ['textures.3d', '3D texture formats', 'R32F: LINEAR'],
      ['textures.3d', '3D texture formats', undefined],
      [
        'textures.2d',
        '2D texture formats',
        'Readback: RGBA8 target, bytes packed',
      ],
      ['textures.2d', '2D texture formats', 'R16UI: texImage via RGBA8'],
      ['textures.2d', '2D texture formats', 'RG32F: LINEAR via RGBA8'],
      [
        'textures.targets',
        'Render targets',
        'Translucency MRT (RGBA16F, R16F, DEPTH32F)',
      ],
      [
        'textures.size3d',
        '3D texture size limit',
        'R16F 512 x 512 x 512 (268 MB)',
      ],
      ['textures.size3d', '3D texture size limit', 'R8 depth 2048 (limit)'],
      [
        'quirks.lastVertex',
        'Last vertex fetch (Galaxy S24 bug)',
        'E: interleaved uv+pos, uv @0, pos @8, stride 20, 120 B',
      ],
      ['quirks.unpack', 'Odd-width row uploads', 'RGB8, width 5, alignment 1'],
      [
        'quirks.nanInf',
        'NaN, infinity, tiny floats',
        'R16F infinity and NaN (RGBA8 bytes)',
      ],
      [
        'quirks.floatTextures',
        'Float range and linear filtering',
        'LINEAR weight bits (R32F, 1024 steps, RGBA32UI)',
      ],
      ['quirks.contextLoss', 'WebGL context loss', 'Restored'],
      // A check that saves no step says the check alone.
      ['js.workers', 'Workers and OffscreenCanvas', undefined],
    ]) {
      const report = reloadedDuring(id, reloadWarning(title, step));

      assert.deepEqual(
        cleanReport(structuredClone(report), 'strict', SCENES),
        report,
        `${id} at ${step}`
      );
      // As the Markdown writes any line: `@0` as code, never a mention.
      assert.ok(
        reportMarkdown(report).includes(safe(reloadWarning(title, step))),
        `${id} at ${step}: the Markdown`
      );
    }

    for (const [what, id, warning] of [
      [
        'a step of another check',
        'textures.2d',
        reloadWarning('2D texture formats', 'Lost'),
      ],
      [
        'a format the 3D check does not try',
        'textures.3d',
        reloadWarning('3D texture formats', 'RG8: upload'),
      ],
      [
        'LINEAR of an integer format',
        'textures.2d',
        reloadWarning('2D texture formats', 'R16I: LINEAR'),
      ],
      [
        'a step of no list',
        'textures.2d',
        reloadWarning('2D texture formats', 'R32F: EXAMPLE'),
      ],
      [
        'a step of a check that saves none',
        'js.workers',
        reloadWarning('Workers and OffscreenCanvas', 'R32F: LINEAR'),
      ],
      [
        'the title of another check',
        'textures.2d',
        reloadWarning('3D texture formats', 'R32F: LINEAR'),
      ],
      [
        'a step with quotes in it',
        'textures.2d',
        'Page reloaded during "2D texture formats" at "R32F: LINEAR" at "R8: upload" (likely browser tab crash or memory limit).',
      ],
    ]) {
      const report = reloadedDuring(id, warning);

      assert.ok(refusedFor(report), what);
      // The page leaves the line out, and a reload without its warning
      // asks for a new run.
      assert.throws(
        () => cleanReport(structuredClone(report), 'repair', SCENES),
        { message: FRESH_RUN },
        what
      );
    }

    // One warning only, the step's or the check's.
    const twice = reloadedDuring(
      'textures.2d',
      reloadWarning('2D texture formats', 'R32F: LINEAR')
    );

    twice.results['textures.2d'].warnings.push(
      reloadWarning('2D texture formats')
    );
    assert.ok(refusedFor(twice), 'two warnings');
  });

  test('take as a step only the fixed words of the check, within their length', () => {
    const formats2d = [
      ['R8', true],
      ['RG8', true],
      ['RGBA8', true],
      ['R16_SNORM (norm16)', true],
      ['R16 (norm16)', true],
      ['RGBA16 (norm16)', true],
      ['R16F (half float data)', true],
      ['R16F (float data)', true],
      ['R32F', true],
      ['RG32F', true],
      ['RGBA32F', true],
      ['R16I', false],
      ['R16UI', false],
    ];
    const in3d = [
      'R8',
      'RGBA8',
      'R16_SNORM (norm16)',
      'R16 (norm16)',
      'R16F (half float data)',
      'R32F',
      'R16I',
    ];
    const reads = [
      'upload',
      'stored',
      'texelFetch',
      'texture()',
      'via RGBA8',
      'texImage via RGBA8',
    ];
    const linear = ['LINEAR', 'LINEAR via RGBA8'];

    for (const [name, filters] of formats2d) {
      for (const read of [...reads, ...linear]) {
        const filtered = linear.includes(read);

        assert.equal(
          isStepOf('textures.2d', `${name}: ${read}`),
          !filtered || filters,
          `2D ${name}: ${read}`
        );
        assert.equal(
          isStepOf('textures.3d', `${name}: ${read}`),
          in3d.includes(name) && (!filtered || filters),
          `3D ${name}: ${read}`
        );
      }
    }

    for (const [id, words, taken] of [
      ['textures.2d', 'Readback: RGBA32UI target, highp output', true],
      ['textures.3d', 'Integer output without highp', true],
      ['textures.size3d', 'Readback: RGBA32F target', true],
      ['textures.targets', 'Readback: RGBA32F target', false],
      ['textures.size3d', 'Control: R16F 4 x 4 x 4', true],
      ['textures.size3d', 'R16F 512 x 512 x 99999999 (1 MB)', false],
      ['textures.targets', 'Float render targets', false],
      ['quirks.contextLoss', 'Loss and restore', false],
      ['quirks.discard', 'dFdx/dFdy, no discard (RGBA32UI)', true],
      ['quirks.fragCoord', 'gl_FragCoord.x (16384 px, RGBA8 bytes)', true],
      ['quirks.shaderMath', 'highp 4095 x 4097 = 16777215 (RGBA32UI)', false],
      ['quirks.shaderMath', 'highp 4095 x 4097 = 16777215 (RGBA32F)', true],
      ['cs.init', 'R32F: LINEAR', false],
      ['cs.scenario.thinCtMpr', 'loading', false],
      ['__proto__', 'R32F: LINEAR', false],
      ['textures.2d', 'R32F: LINEAR\n', false],
      ['textures.2d', ' R32F: LINEAR', false],
      ['textures.2d', 7, false],
      ['textures.2d', undefined, false],
    ]) {
      assert.equal(isStepOf(id, words), taken, `${id}: ${String(words)}`);
    }

    // Every step a check saves fits the bound, which a stored run checks.
    const longest = [
      ...formats2d.map(([name]) => `${name}: texImage via RGBA8`),
      'E: interleaved uv+pos, uv @0, pos @8, stride 20, 120 B',
      'Translucency MRT (RGBA16F, R16F, DEPTH32F)',
    ].reduce((max, words) => Math.max(max, words.length), 0);

    assert.ok(longest < STEP_MAX, `longest ${longest}`);
    assert.equal(isStepOf('textures.2d', 'R'.repeat(STEP_MAX + 1)), false);
  });
});

describe('the pictures of a submission, one by one', () => {
  test('are named exactly by the scenes of their set', () => {
    const named = (...ids) => [...pictureNamesOf(SCENES, ids)].sort();

    assert.deepEqual(named('wholeBodyCtMpr'), [
      'pictures/10-wholeBodyCtMpr/wb_ct_axial-drawn.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_axial-expected.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_coronal-drawn.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_coronal-expected.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-drawn.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-expected.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-oblique-drawn.png',
      'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-oblique-expected.png',
    ]);
    assert.equal(named('tmtv').length, 22);
    assert.ok(
      named('tmtv').every((name) => name.startsWith('pictures/7-tmtv/'))
    );
    assert.deepEqual(named('nothing'), []);
    assert.ok(named(...SCENES.map(({ id }) => id)).length <= MAX_PICTURES);
    // The scenes of a run of the device check on a computer: 64 pictures.
    assert.equal(
      named(
        'wholeBodyCtMpr',
        'wholeBodyPetMpr',
        'wholeBodyPetMip',
        'wholeBodyFusionMpr',
        'tmtv',
        'thinCtMpr'
      ).length,
      64
    );
  });

  test('keeps a whole PNG with its pixels and how to show them, nothing else', () => {
    const markers = [
      chunk('tEXt', Buffer.from('Comment\0TEXT-MARKER')),
      chunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0ITXT-MARKER')),
      chunk(
        'zTXt',
        Buffer.concat([Buffer.from('Author\0\0'), deflateSync('ZTXT-MARKER')])
      ),
      chunk('tIME', Buffer.from([7, 234, 12, 20, 10, 0, 0])),
      chunk('pHYs', Buffer.from([0, 0, 11, 19, 0, 0, 11, 19, 1])),
      chunk(
        'iCCP',
        Buffer.concat([Buffer.from('ICC-MARKER\0\0'), deflateSync('profile')])
      ),
      chunk('prVt', Buffer.from('PRIVATE-MARKER')),
    ];

    for (const [what, sent, colour] of [
      ['Chromium', PNG, []],
      ['WebKit', WEBKIT_PNG, ['sRGB']],
      [
        'one with text, times, a profile and a private chunk',
        png({
          width: 7,
          height: 3,
          colourType: 2,
          before: [
            chunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])),
            chunk('cHRM', Buffer.alloc(32, 1)),
            ...markers,
          ],
          after: markers,
        }),
        [],
      ],
      [
        'a full-colour picture that suggests a palette',
        png({
          width: 5,
          height: 4,
          colourType: 6,
          before: [chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))],
        }),
        [],
      ],
      [
        'grey with alpha, of the largest size',
        png({ width: 200, height: 200, colourType: 4 }),
        [],
      ],
      [
        'pixels of every row filter',
        png({ width: 9, height: 2, colourType: 6, filter: 4 }),
        [],
      ],
      [
        'its pixels in many IDAT chunks',
        (() => {
          const whole = png({ width: 8, height: 8, colourType: 2 });
          const one = decodedIdat(whole);

          return Buffer.concat([
            whole.subarray(0, 33),
            ...Array.from({ length: Math.ceil(one.length / 7) }, (_, index) =>
              chunk('IDAT', one.subarray(index * 7, index * 7 + 7))
            ),
            chunk('IEND', Buffer.alloc(0)),
          ]);
        })(),
        [],
      ],
    ]) {
      const again = reencodedPng(new Uint8Array(sent), ZLIB);
      const stripped = strippedPng(new Uint8Array(sent));

      for (const [how, kept] of [
        ['encoded again', again],
        ['stripped', stripped],
      ]) {
        assert.ok(kept, `${what}: ${how}`);

        const before = decoded(sent);
        const after = decoded(kept);

        assert.ok(after.pixels.equals(before.pixels), `${what}: ${how}`);
        assert.deepEqual(
          after.chunks,
          ['IHDR', ...colour, 'IDAT', 'IEND'],
          `${what}: ${how}`
        );
        assert.ok(!Buffer.from(kept).includes('MARKER'), `${what}: ${how}`);
        assert.ok(!Buffer.from(kept).includes(WEBKIT_EXIF), `${what}: ${how}`);
      }
    }
  });

  test('keeps no ancillary chunk but a valid sRGB, whatever it holds or where it is (seeded)', () => {
    // Pictures with ancillary chunks of every kind, size, content and place,
    // each with a marker: whatever both encoders keep holds no marker, the
    // same pixels, and only IHDR, IDAT, IEND and sRGB with a valid intent.
    let state = 1_500_000;
    const random = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 2 ** 32;
    };
    const pick = (list) => list[Math.floor(random() * list.length)];
    const TYPES = [
      'gAMA',
      'cHRM',
      'sRGB',
      'iCCP',
      'tEXt',
      'iTXt',
      'zTXt',
      'eXIf',
      'pHYs',
      'sBIT',
      'bKGD',
      'hIST',
      'sPLT',
      'tIME',
      'prVt',
      'zzZz',
      'cICP',
      'mDCv',
      'cLLi',
    ];
    let kept = 0;
    let refused = 0;

    for (let n = 0; n < 1500; n++) {
      const marker = Buffer.from(`FUZZ-${n}-MARKER`);
      const ancillary = () => {
        const type = pick(TYPES);
        const size = pick([0, 1, 4, 32, 100]);
        const data =
          type === 'sRGB' && random() < 0.5
            ? Buffer.from([Math.floor(random() * 6)])
            : Buffer.concat([
                marker,
                Buffer.alloc(Math.max(0, size - marker.length), 0x41),
              ]).subarray(
                0,
                Math.max(size, random() < 0.5 ? marker.length : 0)
              );

        return { type, data, bytes: chunk(type, data) };
      };
      const before = Array.from(
        { length: Math.floor(random() * 4) },
        ancillary
      );
      const after = Array.from({ length: Math.floor(random() * 3) }, ancillary);
      const sent = png({
        width: 1 + Math.floor(random() * 9),
        height: 1 + Math.floor(random() * 5),
        colourType: pick([0, 2, 4, 6]),
        before: before.map((entry) => entry.bytes),
        after: after.map((entry) => entry.bytes),
      });
      // What a picture may keep: one sRGB of a valid intent, before its
      // pixels; another sRGB, or one after them, refuses it.
      const srgbs = [...before, ...after].filter(
        (entry) => entry.type === 'sRGB'
      );
      const valid =
        srgbs.length <= 1 &&
        srgbs.every(
          (entry) =>
            before.includes(entry) &&
            entry.data.length === 1 &&
            entry.data[0] <= 3
        );

      for (const [how, result] of [
        ['stripped', strippedPng(new Uint8Array(sent))],
        ['encoded again', reencodedPng(new Uint8Array(sent), ZLIB)],
      ]) {
        if (!result) {
          refused++;
          assert.ok(!valid, `case ${n} (${how}) refused a picture it may keep`);
          continue;
        }

        kept++;

        const read = decoded(result);

        assert.ok(valid, `case ${n} (${how}) kept a picture it refuses`);
        assert.deepEqual(
          read.chunks,
          ['IHDR', ...(srgbs.length ? ['sRGB'] : []), 'IDAT', 'IEND'],
          `case ${n} (${how})`
        );
        assert.ok(
          read.pixels.equals(decoded(sent).pixels),
          `case ${n} (${how})`
        );
        assert.ok(
          !Buffer.from(result).includes(marker),
          `case ${n} (${how}) kept a marker`
        );
      }
    }

    assert.ok(kept > 1000 && refused > 100, `${kept} kept, ${refused} refused`);
  });

  test('names the pictures a scene drew, as its Pane rows say, each once', () => {
    const scene = SCENES.find((entry) => entry.id === 'wholeBodyCtMpr');
    const folder = `pictures/${SCENES.indexOf(scene) + 1}-wholeBodyCtMpr`;
    const rows = (axial, sagittal) => ({
      'cs.scenario.wholeBodyCtMpr': {
        rows: [
          { name: 'Status', value: 'failed' },
          { name: 'Pane CT axial', value: axial },
          { name: 'Pane CT sagittal', value: sagittal },
        ],
      },
    });

    assert.deepEqual(
      [
        ...drawnPictureNamesOf(
          SCENES,
          rows('match 0.99', 'blank; oblique flat'),
          ['wholeBodyCtMpr']
        ),
      ].sort(),
      [
        `${folder}/wb_ct_axial-drawn.png`,
        `${folder}/wb_ct_axial-expected.png`,
        `${folder}/wb_ct_sagittal-drawn.png`,
        `${folder}/wb_ct_sagittal-expected.png`,
        `${folder}/wb_ct_sagittal-oblique-drawn.png`,
        `${folder}/wb_ct_sagittal-oblique-expected.png`,
      ].sort()
    );
    // A pane with no canvas, no check or words left out drew nothing; a scene
    // that failed before it drew, or another scene, has no picture.
    assert.equal(
      drawnPictureNamesOf(
        SCENES,
        rows('noCanvas', 'no check; oblique noCanvas'),
        ['wholeBodyCtMpr']
      ).size,
      0
    );
    assert.equal(
      drawnPictureNamesOf(SCENES, rows('(left out)', '(left out)'), [
        'wholeBodyCtMpr',
      ]).size,
      0
    );
    assert.equal(
      drawnPictureNamesOf(
        SCENES,
        { 'cs.scenario.wholeBodyCtMpr': { rows: [] } },
        ['wholeBodyCtMpr']
      ).size,
      0
    );
    assert.equal(
      drawnPictureNamesOf(SCENES, rows('match', 'match'), ['wholeBodyPetMpr'])
        .size,
      0
    );
    // An oblique of a pane the scene does not turn is no picture.
    assert.equal(
      drawnPictureNamesOf(SCENES, rows('match; oblique match', 'no check'), [
        'wholeBodyCtMpr',
      ]).size,
      2
    );
  });

  test("refuses what is not a whole PNG of the check's size", () => {
    const idat = (raw) => ({ idat: deflateSync(raw) });
    const structure = [
      ['nothing', Buffer.alloc(0)],
      ['the signature alone', PNG_SIGNATURE],
      ['data after its end', Buffer.concat([PNG, Buffer.from('APPENDED')])],
      [
        'a chunk after its end',
        Buffer.concat([PNG, chunk('tEXt', Buffer.from('a\0b'))]),
      ],
      ['no end', PNG.subarray(0, PNG.length - 12)],
      ['a cut end', PNG.subarray(0, PNG.length - 1)],
      [
        'a wrong CRC',
        (() => {
          const copy = Buffer.from(PNG);

          copy[copy.length - 13] ^= 1;
          return copy;
        })(),
      ],
      ['a width over 200', png({ width: 201, height: 1 })],
      ['a height over 200', png({ width: 1, height: 201 })],
      [
        'no width',
        png({ header: Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 8, 0, 0, 0, 0]) }),
      ],
      [
        '16 bits a channel',
        png({ header: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 16, 0, 0, 0, 0]) }),
      ],
      [
        'an interlace',
        png({ header: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 1]) }),
      ],
      [
        'a colour type of no PNG',
        png({ header: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 5, 0, 0, 0]) }),
      ],
      ['a palette picture with no palette', png({ colourType: 3 })],
      [
        'a palette on grey',
        png({ before: [chunk('PLTE', Buffer.from([0, 0, 0]))] }),
      ],
      [
        'transparency of RGBA',
        png({ colourType: 6, before: [chunk('tRNS', Buffer.from([0, 0]))] }),
      ],
      // A palette's or a key's entries need not be of any pixel.
      [
        'a palette picture, every entry used',
        png({
          width: 2,
          colourType: 3,
          pixels: Buffer.from([0, 1]),
          before: [chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))],
        }),
      ],
      [
        'one pixel of a palette that holds a marker',
        png({
          colourType: 3,
          pixels: Buffer.from([0]),
          before: [
            chunk(
              'PLTE',
              Buffer.concat([
                Buffer.from([255, 255, 255]),
                Buffer.from('EXAMPLEMARKER01'),
              ])
            ),
          ],
        }),
      ],
      [
        'a transparency key of grey',
        png({ before: [chunk('tRNS', Buffer.from([0, 7]))] }),
      ],
      [
        'a transparency key of RGB',
        png({
          colourType: 2,
          before: [chunk('tRNS', Buffer.from('EXAMPL'))],
        }),
      ],
      [
        'a colour chunk twice',
        png({
          before: [
            chunk('sRGB', Buffer.from([0])),
            chunk('sRGB', Buffer.from([0])),
          ],
        }),
      ],
      [
        'a colour chunk after the pixels',
        png({ after: [chunk('sRGB', Buffer.from([0]))] }),
      ],
      [
        'an sRGB of no intent',
        png({ before: [chunk('sRGB', Buffer.from([9]))] }),
      ],
      [
        'a critical chunk of no PNG',
        png({ before: [chunk('ABCD', Buffer.from('x'))] }),
      ],
      [
        'pixels split by another chunk',
        (() => {
          const one = decodedIdat(PNG);

          return Buffer.concat([
            PNG.subarray(0, 33),
            chunk('IDAT', one.subarray(0, 2)),
            chunk('teXt', Buffer.from('a')),
            chunk('IDAT', one.subarray(2)),
            chunk('IEND', Buffer.alloc(0)),
          ]);
        })(),
      ],
      [
        'no pixels',
        Buffer.concat([PNG.subarray(0, 33), chunk('IEND', Buffer.alloc(0))]),
      ],
      [
        'over the size of a picture',
        png({ before: [chunk('teXt', Buffer.alloc(1_500_001))] }),
      ],
    ];
    const pixels = [
      ['pixels that do not inflate', { idat: Buffer.from('not zlib') }],
      [
        "data after the pixels' stream",
        {
          idat: Buffer.concat([
            deflateSync(Buffer.from([0, 1])),
            Buffer.from('EXTRA'),
          ]),
        },
      ],
      [
        "a marker after the stream's checksum",
        {
          idat: Buffer.concat([
            deflateSync(Buffer.from([0, 1])),
            Buffer.from('EXAMPLEMARKER01'),
          ]),
        },
      ],
      [
        'a wrong checksum',
        {
          idat: (() => {
            const stream = deflateSync(Buffer.from([0, 1]));

            stream[stream.length - 1] ^= 1;
            return stream;
          })(),
        },
      ],
      [
        'a stream with a preset dictionary',
        {
          idat: deflateSync(Buffer.from([0, 1]), {
            dictionary: Buffer.from('EXAMPLE'),
          }),
        },
      ],
      ['fewer pixels than the header', idat(Buffer.from([0]))],
      ['more pixels than the header', idat(Buffer.alloc(3))],
      ['a stream of a million zeros', idat(Buffer.alloc(1_000_000))],
      ['a row filter of no type', { filter: 5 }],
      [
        'a palette index outside the palette',
        {
          colourType: 3,
          pixels: Buffer.from([2]),
          before: [chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))],
        },
      ],
    ].map(([what, options]) => [what, png(options)]);

    // The page decodes as the function does: neither keeps any of these, so
    // no zip of the page holds a picture the function refuses.
    for (const [what, bytes] of [...structure, ...pixels]) {
      assert.equal(strippedPng(new Uint8Array(bytes)), undefined, what);
      assert.equal(reencodedPng(new Uint8Array(bytes), ZLIB), undefined, what);
    }
  });

  test("decodes a picture's stream as zlib does: what it takes, zlib takes, with the same bytes", () => {
    const node = (data, size) => {
      try {
        const { buffer, engine } = inflateSync(data, {
          info: true,
          maxOutputLength: size + 1,
        });

        return engine.bytesWritten === data.length && buffer.length === size
          ? new Uint8Array(buffer)
          : undefined;
      } catch {
        return undefined;
      }
    };
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
    const streams = [];

    for (const size of [1, 3, 600, 20_000]) {
      const smooth = Buffer.from(
        Array.from({ length: size }, (_, i) => (i * 7) & 0xff)
      );
      const noisy = Buffer.from(
        Array.from({ length: size }, () => Math.floor(random() * 256))
      );

      for (const data of [smooth, noisy, Buffer.alloc(size)]) {
        for (const options of [
          { level: 0 },
          { level: 1 },
          { level: 9 },
          { strategy: zlibConstants.Z_FIXED },
          { strategy: zlibConstants.Z_HUFFMAN_ONLY },
          { strategy: zlibConstants.Z_RLE },
          { windowBits: 9 },
        ]) {
          const stream = deflateSync(data, options);

          // Every stream zlib writes, as zlib reads it.
          assert.deepEqual(inflateExact(stream, size), new Uint8Array(data));
          streams.push([size, stream]);
        }
      }
    }

    // Changed bits and bytes, cuts, bytes after it, other sizes.
    for (const [size, stream] of streams) {
      for (let k = 0; k < 12; k++) {
        const copy = Buffer.from(stream);
        let bytes = copy;
        let wanted = size;

        if (k % 4 === 0) {
          copy[Math.floor(random() * copy.length)] ^=
            1 << Math.floor(random() * 8);
        } else if (k % 4 === 1) {
          bytes = copy.subarray(0, Math.floor(random() * copy.length));
        } else if (k % 4 === 2) {
          bytes = Buffer.concat([copy, Buffer.from([k])]);
        } else {
          wanted = size + (k % 8 === 3 ? 1 : -1);
        }

        const ours = inflateExact(bytes, wanted);

        assert.deepEqual(ours, node(bytes, wanted), `${size} ${k}`);
      }
    }
  });

  test('reads a zip only in the form the page writes it', async () => {
    const limits = { maxEntries: 16, maxNameBytes: 80 };
    const page = new Uint8Array(
      await (
        await writeZip(
          KEPT.map(({ name, data }) => ({ name, data: new Uint8Array(data) }))
        )
      ).arrayBuffer()
    );

    assert.deepEqual(
      readZipEntries(page, limits)?.map(({ name }) => name),
      KEPT.map(({ name }) => name)
    );
    assert.deepEqual(
      readZipEntries(zipWith(KEPT), limits)?.map(({ name }) => name),
      KEPT.map(({ name }) => name)
    );
    assert.deepEqual(readZipEntries(zipWith([]), limits), []);

    const other = (name) => Buffer.from(name.replace('axial', 'AXIAL'));

    for (const [what, bytes, bounds = limits] of [
      [
        'more entries than its bound',
        zipWith(KEPT),
        { ...limits, maxEntries: 1 },
      ],
      [
        'a name longer than its bound',
        zipWith(KEPT),
        { ...limits, maxNameBytes: 20 },
      ],
      ['a comment', zipWith(KEPT, (zip) => (zip.comment = Buffer.from('x')))],
      [
        'bytes after its end',
        zipWith(KEPT, (zip) => (zip.tail = Buffer.from('x'))),
      ],
      [
        'a gap after an entry',
        zipWith(KEPT, (zip) => (zip.parts[0].gap = Buffer.from('GAP'))),
      ],
      ['two entries of one data', sharedOffsets()],
      [
        'an entry inside another',
        zipWith(KEPT, (zip) => {
          zip.parts[1].offset = 10;
          zip.parts[1].noLocal = true;
        }),
      ],
      [
        'a local name of other bytes',
        zipWith(KEPT, (zip) => (zip.parts[0].name.local = other(KEPT[0].name))),
      ],
      [
        'local flags of their own',
        zipWith(KEPT, (zip) => (zip.parts[0].flags.local = 0)),
      ],
      [
        'a data descriptor',
        zipWith(
          KEPT,
          (zip) => (zip.parts[0].flags = { local: 0x0808, central: 0x0808 })
        ),
      ],
      [
        'encryption',
        zipWith(
          KEPT,
          (zip) => (zip.parts[0].flags = { local: 0x0801, central: 0x0801 })
        ),
      ],
      [
        'a local method of its own',
        zipWith(KEPT, (zip) => (zip.parts[0].method.local = 8)),
      ],
      [
        'a method of no zip',
        zipWith(
          KEPT,
          (zip) => (zip.parts[0].method = { local: 12, central: 12 })
        ),
      ],
      [
        'a local CRC of its own',
        zipWith(KEPT, (zip) => (zip.parts[0].crc.local ^= 1)),
      ],
      [
        'a local size of its own',
        zipWith(KEPT, (zip) => (zip.parts[0].size.local += 1)),
      ],
      [
        'a stored entry of two sizes',
        zipWith(KEPT, (zip) => {
          zip.parts[0].size.local += 1;
          zip.parts[0].size.central += 1;
        }),
      ],
      [
        'a local extra field',
        zipWith(KEPT, (zip) => (zip.parts[0].extra.local = Buffer.alloc(4))),
      ],
      [
        'an extra field',
        zipWith(KEPT, (zip) => (zip.parts[0].extra.central = Buffer.alloc(4))),
      ],
      [
        'zip64',
        zipWith(
          KEPT,
          (zip) => (zip.parts[0].needs = { local: 45, central: 45 })
        ),
      ],
      [
        'a directory away from the end',
        zipWith(KEPT, (zip) => (zip.directorySize = 1)),
      ],
      [
        'a directory at another place',
        zipWith(KEPT, (zip) => (zip.directoryOffset = 0)),
      ],
      ['counts of two disks', zipWith(KEPT, (zip) => (zip.diskCount = 1))],
      ['another disk', zipWith(KEPT, (zip) => (zip.disk = 1))],
      [
        'more entries than the directory',
        zipWith(KEPT, (zip) => (zip.count = 3)),
      ],
      [
        'one name twice',
        zipWith(KEPT, (zip) => (zip.parts[1].name = { ...zip.parts[0].name })),
      ],
      [
        'a name of no UTF-8',
        zipWith(KEPT, (zip) => {
          zip.parts[0].name = {
            local: Buffer.from([0xff, 0xfe]),
            central: Buffer.from([0xff, 0xfe]),
          };
        }),
      ],
      ['no end record', zipWith(KEPT).subarray(0, -1)],
      ['nothing', new Uint8Array()],
    ]) {
      assert.equal(readZipEntries(bytes, bounds), undefined, what);
    }
  });
});

describe('a submission', () => {
  test('is stored under a new ID with the report, its Markdown and the pictures', async () => {
    const id = await stored(post(form({ deviceName: '  OnePlus   15  ' })));
    const today = new Date().toISOString().slice(2, 10).replaceAll('-', '');

    assert.equal(ID.exec(id)[1], today);
    assert.deepEqual(await keys(`${id}/`), [
      `${id}/pictures.zip`,
      `${id}/report.json`,
      `${id}/report.md`,
    ]);

    const { data, metadata } = await store.getWithMetadata(
      `${id}/report.json`,
      { type: 'json' }
    );
    const { received, ...report } = data;

    assert.deepEqual(report, REPORT);
    assert.equal(received.id, id);
    assert.equal(received.day, new Date().toISOString().slice(0, 10));
    assert.equal(received.at, undefined);
    assert.equal(received.deviceName, 'OnePlus 15');
    assert.deepEqual(received.deploy, { context: 'dev', id: 'test-deploy' });
    assert.equal(received.picturesLeftOut, false);
    assert.equal(received.pictures, 'all scenes');
    const total = counts(Object.values(REPORT.results));

    assert.deepEqual(metadata, {
      receivedDay: new Date().toISOString().slice(0, 10),
      passed: total.passed,
      warnings: total.warning,
      failed: total.failed,
      deviceLimits: total.limit,
      skipped: total.skipped,
    });
    const markdown = await store.get(`${id}/report.md`);

    assert.equal(markdown, reportMarkdown(REPORT, { submissionId: id }));
    // The ID is in the stored copy only: the page's copy has none.
    assert.ok(markdown.includes(`| Submission ID | \`${id}\` |`));
    assert.ok(!reportMarkdown(REPORT).includes('Submission ID'));
  });

  test('keeps each picture encoded again, its pixels and colour only, at a fixed date', async () => {
    const id = await stored(post(form()));
    const entries = readZip(
      await store.get(`${id}/pictures.zip`, { type: 'arrayBuffer' })
    );

    assert.deepEqual(
      entries.map(({ name }) => name),
      KEPT.map(({ name }) => name)
    );

    for (const [index, entry] of entries.entries()) {
      const sent = decoded(KEPT[index].data);
      const kept = decoded(entry.data);

      assert.equal(entry.method, 0);
      // 1980-01-01 00:00: the zip says nothing of when or where it was made.
      assert.deepEqual(entry.times, [0, 0]);
      assert.deepEqual(entry.days, [33, 33]);
      assert.ok(kept.pixels.equals(sent.pixels), entry.name);
      assert.deepEqual(
        [kept.width, kept.height, kept.colourType],
        [sent.width, sent.height, sent.colourType]
      );
      // WebKit's colour space stays; its EXIF does not.
      assert.deepEqual(
        kept.chunks,
        sent.chunks.includes('sRGB')
          ? ['IHDR', 'sRGB', 'IDAT', 'IEND']
          : ['IHDR', 'IDAT', 'IEND']
      );
    }

    const bytes = Buffer.from(
      await store.get(`${id}/pictures.zip`, { type: 'arrayBuffer' })
    );

    assert.ok(!bytes.includes(WEBKIT_EXIF));
    assert.ok(!bytes.includes('eXIf'));
  });

  test('takes the sets of the pictures the page could send', async () => {
    const failed = FAILED_SCENE_REPORT;
    const notPassed = NOT_PASSED;

    for (const [set, pictures, words, report] of [
      ['all:partial', zipOf(KEPT.slice(0, 1)), PICTURE_SETS['all:partial']],
      ['not-passed', zipOf(notPassed), PICTURE_SETS['not-passed'], failed],
      [
        'not-passed:partial',
        zipOf(notPassed.slice(0, 1)),
        PICTURE_SETS['not-passed:partial'],
        failed,
      ],
      ['none:unavailable', undefined, PICTURE_SETS['none:unavailable']],
      ['none:zip-failed', undefined, PICTURE_SETS['none:zip-failed']],
    ]) {
      const id = await stored(
        post(form({ pictures, pictureSet: set, ...(report ? { report } : {}) }))
      );
      const { data } = await store.getWithMetadata(`${id}/report.json`, {
        type: 'json',
      });

      assert.equal(data.received.pictures, words, set);
      assert.equal(data.received.picturesLeftOut, !pictures, set);
      assert.deepEqual(
        await keys(`${id}/`),
        [
          ...(pictures ? [`${id}/pictures.zip`] : []),
          `${id}/report.json`,
          `${id}/report.md`,
        ],
        set
      );
    }
  });

  test('keeps no IP address, header, cookie or location', async () => {
    const id = await stored(
      post(form({ deviceName: 'Pixel 7' }), {
        origin: 'https://cornerstonejs.org',
        cookie: 'session=COOKIE-MARKER',
        'user-agent': 'UA-MARKER',
        referer: 'https://cornerstonejs.org/debug?REFERER-MARKER',
        'x-forwarded-for': IP,
        'client-ip': IP,
        'x-nf-client-connection-ip': IP,
        'x-nf-geo': Buffer.from(
          JSON.stringify({ city: 'GEO-MARKER' })
        ).toString('base64'),
      })
    );

    for (const key of await keys(`${id}/`)) {
      const { data, metadata } = await store.getWithMetadata(key, {
        type: 'text',
      });
      const text = `${data}${JSON.stringify(metadata)}`;

      for (const value of PRIVATE) {
        assert.ok(!text.includes(value), `${key} holds ${value}`);
      }
    }

    for (const value of [...PRIVATE, 'Pixel 7', id]) {
      assert.ok(
        !logs.some((line) => line.includes(value)),
        `a log line holds ${value}`
      );
    }
  });

  test('without pictures or a name says so', async () => {
    const id = await stored(
      post(form({ pictures: undefined, pictureSet: 'none:too-large' }))
    );
    const { data, metadata } = await store.getWithMetadata(
      `${id}/report.json`,
      { type: 'json' }
    );

    assert.deepEqual(await keys(`${id}/`), [
      `${id}/report.json`,
      `${id}/report.md`,
    ]);
    assert.equal(data.received.deviceName, null);
    assert.equal(data.received.picturesLeftOut, true);
    assert.equal(data.received.pictures, 'left out: too large');
    assert.equal(metadata.deviceName, undefined);
  });

  test('keeps the device names the page keeps, as the page writes them', async () => {
    for (const [typed, kept] of [
      ['OnePlus 15', 'OnePlus 15'],
      ['iPhone 15 Pro', 'iPhone 15 Pro'],
      ['MacBook Air M3', 'MacBook Air M3'],
      ['Pixel 8 Pro', 'Pixel 8 Pro'],
      ['Galaxy S24+', 'Galaxy S24+'],
      ['MacBook Pro (M4 Max)', 'MacBook Pro (M4 Max)'],
      ['Galaxy Z Fold7', 'Galaxy Z Fold7'],
      ['Xperia 1 VI', 'Xperia 1 VI'],
      ['  Pixel   9  ', 'Pixel 9'],
      ['小米 14 Ultra', '小米 14 Ultra'],
      ['Galaxy A٥٥', 'Galaxy A٥٥'],
      ['Ｐｉｘｅｌ　８', 'Pixel 8'],
      ['X'.repeat(60), 'X'.repeat(60)],
      ['', null],
      ['   ', null],
    ]) {
      const id = await stored(
        post(
          form({
            deviceName: typed,
            pictures: undefined,
            pictureSet: 'none:too-large',
          })
        )
      );
      const { data, metadata } = await store.getWithMetadata(
        `${id}/report.json`,
        { type: 'json' }
      );

      assert.equal(data.received.deviceName, kept, JSON.stringify(typed));
      assert.equal(JSON.stringify(metadata).includes(kept ?? '@@'), false);
      assert.equal(
        (await store.get(`${id}/report.md`)).includes(kept ?? '@@'),
        false
      );
    }
  });

  test('gets another ID when the first one is taken', async (t) => {
    const date = new Date().toISOString().slice(2, 10).replaceAll('-', '');
    const taken = `${date}-000000`;
    const request = post(form());
    const random = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    let first = true;

    await store.set(`${taken}/report.json`, 'an earlier submission');
    // The first ID the function draws (six bytes) is the one taken.
    const drawn = t.mock.method(
      globalThis.crypto,
      'getRandomValues',
      (array) => {
        if (first && array.length === 6) {
          first = false;
          return array.fill(0);
        }

        return random(array);
      }
    );

    const id = await stored(request);
    const draws = drawn.mock.calls.filter(
      ({ arguments: [array] }) => array.length === 6
    );

    assert.equal(draws.length, 2);
    assert.notEqual(id, taken);
    assert.equal(
      await store.get(`${taken}/report.json`),
      'an earlier submission'
    );
    await store.delete(`${taken}/report.json`);
  });

  test('is taken from the docs site, its deploys and a local server', async () => {
    for (const origin of [
      'https://cornerstonejs.org',
      'https://www.cornerstonejs.org',
      'https://cornerstone-3d-docs.netlify.app',
      'https://pr-3276--cornerstone-3d-docs.netlify.app',
      'http://localhost:4081',
    ]) {
      await stored(post(form(), { origin }));
    }

    // A request without an Origin header, as from a script.
    await stored(post(form(), {}));
  });

  test('that the store refuses leaves nothing behind and logs a fixed line', async () => {
    const before = await keys();
    // A port of this test's range that nothing listens on.
    const response = await invoke(
      post(form({ deviceName: 'Galaxy S24+' })),
      CONTEXT,
      'http://localhost:4189'
    );
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.equal(body.error, 'could not store it; try again');
    assert.deepEqual(await keys(), before);
    assert.deepEqual(
      logs.filter((line) => line.startsWith('debug-submit')),
      ['debug-submit failed: the store refused a write']
    );
  });
});

describe('a refused request', () => {
  const big = new Uint8Array(5_000_001);
  const cases = [
    [
      'GET',
      405,
      () => new Request('https://cornerstonejs.org/api/debug-submit'),
    ],
    [
      'PUT',
      405,
      () =>
        new Request('https://cornerstonejs.org/api/debug-submit', {
          method: 'PUT',
          body: form(),
        }),
    ],
    ...[
      'https://evil.example',
      'http://cornerstonejs.org',
      'https://cornerstonejs.org.evil.example',
      'https://cornerstone-3d-docs.netlify.app.evil.example',
      'https://other-site.netlify.app',
      'http://localhost',
      'null',
    ].map((origin) => [`from ${origin}`, 403, () => post(form(), { origin })]),
    [
      'a body over 5 MB',
      413,
      () =>
        post(big, {
          origin: 'https://cornerstonejs.org',
          'content-type': 'multipart/form-data; boundary=x',
        }),
    ],
    [
      'a stream over 5 MB without a length',
      413,
      () =>
        new Request('https://cornerstonejs.org/api/debug-submit', {
          method: 'POST',
          body: new Blob([big]).stream(),
          duplex: 'half',
          headers: { 'content-type': 'multipart/form-data; boundary=x' },
        }),
    ],
    [
      'JSON instead of a form',
      400,
      () =>
        post(JSON.stringify(REPORT), {
          origin: 'https://cornerstonejs.org',
          'content-type': 'application/json',
        }),
    ],
    [
      'the run record and Markdown of an older page',
      400,
      () =>
        post(
          form({
            report: '# Cornerstone3D device check',
            record: { kind: 'cornerstone-debug-run', schema: 1, results: {} },
          })
        ),
      REFRESH_MESSAGE,
    ],
    [
      'no report',
      400,
      () => post(form({ report: undefined })),
      REFRESH_MESSAGE,
    ],
    [
      'a report that is not JSON',
      400,
      () => post(form({ report: '{"kind":' })),
      REFRESH_MESSAGE,
    ],
    [
      'a report of another kind',
      400,
      () =>
        post(form({ report: { ...REPORT, kind: 'cornerstone-debug-run' } })),
      REFRESH_MESSAGE,
    ],
    [
      'a report of version 1',
      400,
      () => post(form({ report: { ...REPORT, version: 1 } })),
      REFRESH_MESSAGE,
    ],
    [
      'a report of version 2',
      400,
      () => post(form({ report: { ...REPORT, version: 2 } })),
      REFRESH_MESSAGE,
    ],
    [
      'a report of version 4',
      400,
      () => post(form({ report: { ...REPORT, version: 4 } })),
      REFRESH_MESSAGE,
    ],
    ...[
      ['a part of another name', (body) => body.append('markdown', '# report')],
      [
        'the report twice',
        (body) =>
          body.append(
            'report',
            new Blob([JSON.stringify(REPORT)]),
            'report.json'
          ),
      ],
      ['the picture set twice', (body) => body.append('pictureSet', 'all')],
      [
        'a device name twice',
        (body) => {
          body.append('deviceName', 'Pixel 8');
          body.append('deviceName', 'Pixel 8');
        },
      ],
      [
        'a device name as a file',
        (body) => body.append('deviceName', new Blob(['Pixel 8']), 'name.txt'),
      ],
    ].map(([what, edit]) => [
      `a form with ${what}`,
      400,
      () => {
        const body = form();

        edit(body);

        return post(body);
      },
      REFRESH_MESSAGE,
    ]),
    [
      'a form without its picture set',
      400,
      () => post(form({ pictureSet: undefined })),
      REFRESH_MESSAGE,
    ],
    ...REPORT_INJECTIONS.map(([what, edit]) => [
      `a report with ${what}`,
      400,
      () => post(form({ report: edit(structuredClone(REPORT)) })),
      NOT_TAKEN,
    ]),
    ...[...REFUSED_NAMES, ...REFUSED_IN_ANY_SCRIPT].map((name) => [
      `the device name ${JSON.stringify(name)}`,
      400,
      () => post(form({ deviceName: name })),
      DEVICE_NAME_REFUSED,
      name,
    ]),
    [
      'pictures that are not a zip',
      400,
      () => post(form({ pictures: new Uint8Array([1, 2, 3, 4, 5]) })),
    ],
    [
      'pictures sent as text',
      400,
      () => post(form({ pictures: 'PK\u0003\u0004' })),
    ],
    [
      'an empty zip of pictures',
      400,
      () => post(form({ pictures: zipOf([]) })),
      'no picture the server takes',
    ],
    ...NOT_TAKEN_FILES.map(([what, file]) => [
      `pictures with ${what}`,
      400,
      // In the place of a kept picture: of its name, else the last.
      () =>
        post(
          form({
            pictures: zipOf([
              ...(KEPT.some((entry) => entry.name === file.name)
                ? KEPT.filter((entry) => entry.name !== file.name)
                : KEPT.slice(0, -1)),
              file,
            ]),
          })
        ),
      'a picture the server does not take',
    ]),
    [
      'the picture of a scene that passed, sent as of those that did not',
      400,
      () =>
        post(
          form({
            report: FAILED_SCENE_REPORT,
            pictureSet: 'not-passed',
            pictures: zipOf([NOT_PASSED[0], { name: DRAWN, data: PNG }]),
          })
        ),
      'a picture the server does not take',
    ],
    [
      'every picture the scenes drew, sent as some missing',
      400,
      () => post(form({ pictureSet: 'all:partial' })),
      'pictures do not match their set',
    ],
    [
      'some pictures the scenes drew, sent as all of them',
      400,
      () => post(form({ pictures: zipOf(KEPT.slice(1)) })),
      'pictures do not match their set',
    ],
    [
      'pictures with a set that this browser had none',
      400,
      () => post(form({ pictureSet: 'none:unavailable' })),
      'pictures do not match their set',
    ],
    [
      'pictures in a zip with a comment',
      400,
      () => post(form({ pictures: zipOf(KEPT, { comment: 'COMMENT' }) })),
      'pictures are not a zip',
    ],
    [
      'pictures in a zip whose two entries share their data',
      400,
      () => post(form({ pictures: sharedOffsets() })),
      'pictures are not a zip',
    ],
    [
      'more files than the set has pictures',
      400,
      () =>
        post(
          form({
            pictures: zipOf(
              Array.from(
                {
                  length:
                    pictureNamesOf(SCENES, scenesOfSet(REPORT, 'all')).size + 1,
                },
                (_, index) => ({
                  name: `${DRAWN}${index}`,
                  data: PNG,
                })
              )
            ),
          })
        ),
      'pictures are not a zip',
    ],
    [
      'pictures with a set that has none',
      400,
      () => post(form({ pictureSet: 'none:too-large' })),
    ],
    [
      'a set of pictures without them',
      400,
      () => post(form({ pictures: undefined, pictureSet: 'all' })),
    ],
    [
      'a set of pictures of no known name',
      400,
      () => post(form({ pictureSet: 'some' })),
    ],
    [
      'a set of pictures a million characters long',
      400,
      () => post(form({ pictureSet: `all${' '.repeat(1_000_000)}` })),
    ],
    [
      'a device name a million characters long',
      400,
      () => post(form({ deviceName: `Pixel ${'8'.repeat(1_000_000)}` })),
      DEVICE_NAME_REFUSED,
    ],
  ];

  for (const [name, status, request, error, secret] of cases) {
    test(`${name}: ${status}, nothing stored`, async () => {
      const before = await keys();
      const response = await invoke(request());
      const body = await response.json();

      assert.equal(response.status, status, JSON.stringify(body));
      assert.equal(typeof body.error, 'string');
      assert.ok(body.error.length > 0 && body.error.length < 60);
      assert.deepEqual(await keys(), before);

      if (error) {
        assert.equal(body.error, error);
      }

      if (status === 405) {
        assert.equal(response.headers.get('allow'), 'POST');
      }

      // A refused value is neither answered nor logged.
      if (secret) {
        assert.ok(!JSON.stringify(body).includes(secret));
        assert.ok(!logs.some((line) => line.includes(secret)));
        assert.equal(checkDeviceName(secret).kind, 'invalid');
      }

      for (const line of logs.filter((entry) =>
        entry.startsWith('debug-submit')
      )) {
        assert.match(line, /^debug-submit refused: \d{3} [^\n]{1,80}$/);
        assert.ok(
          !/Mozilla|example\.|chrome-extension|b5de3c2c6e0a/.test(line)
        );
      }
    });
  }
});

test('the module exports the route, the method, the rate limit and its package', async () => {
  const { config } = await import('./functions/debug-submit.mts');

  assert.deepEqual(config, {
    path: '/api/debug-submit',
    method: 'POST',
    rateLimit: {
      windowLimit: 5,
      windowSize: 60,
      aggregateBy: ['ip', 'domain'],
    },
    includedFiles: ['../../../../node_modules/@netlify/blobs/**'],
  });

  // The deploy ships @netlify/blobs only through this path, relative to the
  // functions folder: it must lead to the package the workspace installed.
  const functions = fileURLToPath(new URL('./functions/', import.meta.url));
  const included = join(
    functions,
    config.includedFiles[0].replace('/**', ''),
    'package.json'
  );
  const { name } = JSON.parse(await readFile(included, 'utf8'));

  assert.equal(name, '@netlify/blobs');
});
