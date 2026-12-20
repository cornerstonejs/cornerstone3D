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
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { getStore } from '@netlify/blobs';
import { BlobsServer } from '@netlify/blobs/server';
import {
  DEVICE_NAME_REFUSED,
  checkDeviceName,
} from '../../core/examples/debug/shared/deviceName.ts';
import {
  ALL_SCENARIOS,
  SERIES,
} from '../../core/examples/renderingCheck/scenarios.ts';
import {
  CheckError,
  FRESH_RUN,
  REFRESH_MESSAGE,
  ReportRefused,
  catalogOf,
  checkResultOf,
  cleanReport,
  counts,
  sceneCatalogOf,
  errorCode,
  errorSource,
  errorTextOf,
  errorWords,
  isCheckErrorWords,
  reportMarkdown,
  stackFrames,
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
 * The results of a run on a phone with the heavy test, shortened: most
 * checks ran out of time, a few say what a run says, and the heavy test met
 * a limit of the device in the one reload.
 */
const DETAILED = {
  'device.browser': {
    status: 'passed',
    ms: 3,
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
      '2D formats that read wrong every way, so Cornerstone draws them wrong: R16F (half float data).',
    ],
    evidence: [
      'R16F (half): sampling wrong, stored values right; read [0] for [0.5]',
    ],
  },
  'quirks.nanInf': {
    status: 'warning',
    ms: 1,
    summary: '0/0 NaN; textures keep NaN unclear',
  },
  'cs.scenario.wholeBodyCtMpr': {
    status: 'passed',
    ms: 20000,
    summary: 'rendered; first picture 2100 ms, loaded 3000 ms',
    rows: [
      { name: 'Status', ok: true, value: 'rendered' },
      { name: 'Pane CT axial', ok: true, value: 'match 0.989' },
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

/** The results of every check of the run: those above, else out of time. */
function runResults(options = OPTIONS, detailed = DETAILED) {
  return Object.fromEntries(
    catalogOf(options).map((entry) => [
      entry.id,
      detailed[entry.id] ??
        (entry.heavy && !options.heavy
          ? { status: 'skipped', ms: 0, summary: 'heavy test unchecked' }
          : {
              status: 'skipped',
              ms: 0,
              summary: 'out of time (needs ~2.0 s, 1.2 s left)',
            }),
    ])
  );
}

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
    'a check that always runs out of time',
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

/** A whole PNG of a grey pixel. */
function png() {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);

    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(typed));

    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);

  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 128]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PNG = png();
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

/** What the zip of a stored submission must hold, and nothing else. */
const KEPT = [
  { name: DRAWN, data: PNG },
  { name: EXPECTED, data: PNG },
];
/** The page's zip, with entries a stored zip never keeps. */
const ZIP = zipOf(
  [
    ...KEPT,
    { name: 'summary.txt', data: Buffer.from('text the page wrote') },
    { name: 'report.json', data: Buffer.from('{"userAgent":"UA-MARKER"}') },
    { name: '../outside.png', data: PNG },
    { name: 'pictures/7-tmtv/t_mip-drawn.png', data: PNG },
    { name: 'pictures/10-wholeBodyCtMpr/x-drawn.png.txt', data: PNG },
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_sagittal-drawn.png',
      data: Buffer.from('not a png'),
    },
    {
      name: 'pictures/10-wholeBodyCtMpr/wb_ct_coronal-drawn.png',
      data: PNG,
      deflate: true,
    },
  ],
  { comment: 'COMMENT-MARKER' }
);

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

  test('come only from a frame of the page’s own scripts, past the hook', () => {
    for (const stack of [v8, webkit]) {
      // The hook alone, or a caller that names no script: not read.
      assert.equal(errorSource(PAGE, [stack(BUNDLE)], 1), 'unknown');
      assert.equal(errorSource(PAGE, [''], 1), 'unknown');
      assert.equal(errorSource(PAGE, [undefined, null, {}], 0), 'unknown');
      // A caller of the page's own bundle, an inline script, or WebAssembly.
      assert.equal(errorSource(PAGE, [stack(BUNDLE, BUNDLE)], 1), 'page');
      assert.equal(
        errorSource(PAGE, [stack(BUNDLE, `${PAGE}/debug`)], 1),
        'page'
      );
      assert.equal(
        errorSource(PAGE, [stack(BUNDLE, 'wasm://wasm/00a1b2c3', BUNDLE)], 1),
        'page'
      );
      // An extension's or another site's frame anywhere: theirs.
      for (const other of [
        'chrome-extension://abcdefghijklmnop/content.js',
        'moz-extension://0123/x.js',
        'safari-web-extension://4567/y.js',
        'https://cdn.example.com/lib.js',
        'http://cornerstonejs.org/live-examples/debug.js',
      ]) {
        assert.equal(errorSource(PAGE, [stack(BUNDLE, other)], 1), 'other');
        assert.equal(
          errorSource(PAGE, [stack(BUNDLE, BUNDLE, other)], 1),
          'other'
        );
      }
    }

    // An uncaught error's file, with or without a stack.
    assert.equal(errorSource(PAGE, [BUNDLE, '']), 'page');
    assert.equal(errorSource(PAGE, ['', '']), 'unknown');
    assert.equal(
      errorSource(PAGE, ['', v8('chrome-extension://abc/x.js')]),
      'other'
    );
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

    assert.equal(stackFrames(trap), '');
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
    assert.equal(
      errorTextOf(['shader failed', new TypeError('bad')]),
      'shader failed TypeError: bad'
    );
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
    // A message that only mentions a worker, a texture or WebGL.
    for (const text of [
      'background worker started',
      'service worker registered',
      'texture cache warmed up',
      'WebGL2 context created',
      'shader cache hit',
      'framebuffer ready',
    ]) {
      assert.equal(errorCode('warn', text, 'page'), undefined, text);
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
      'unknown',
    ]) {
      assert.equal(line(renderer), renderer);
    }
  });

  test('takes the heap limit and the texture memory in whole MB only', () => {
    const browser = (value, heapLimitMB) =>
      withResult('device.browser', {
        rows: DETAILED['device.browser'].rows.map((row) =>
          row.name === 'JS heap limit' ? { ...row, value } : row
        ),
        facts: { ...DETAILED['device.browser'].facts, heapLimitMB },
      });
    const settings = (value) =>
      withResult('cs.init', {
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

    assert.deepEqual(kept, {
      ...result,
      ms: 3,
      evidence: [],
      rows: [...result.rows, { name: 'System', value: '(left out)' }],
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

  test('keeps only the named PNG pictures of the scenes that ran, at a fixed date', async () => {
    const id = await stored(post(form()));
    const entries = readZip(
      await store.get(`${id}/pictures.zip`, { type: 'arrayBuffer' })
    );

    assert.deepEqual(
      entries.map(({ name }) => name),
      KEPT.map(({ name }) => name)
    );

    for (const entry of entries) {
      assert.equal(entry.method, 0);
      // 1980-01-01 00:00: the zip says nothing of when or where it was made.
      assert.deepEqual(entry.times, [0, 0]);
      assert.deepEqual(entry.days, [33, 33]);
      assert.deepEqual(new Uint8Array(entry.data), new Uint8Array(PNG));
    }

    const bytes = Buffer.from(
      await store.get(`${id}/pictures.zip`, { type: 'arrayBuffer' })
    );

    for (const marker of ['COMMENT-MARKER', 'UA-MARKER', 'text the page']) {
      assert.ok(!bytes.includes(marker), `the zip holds ${marker}`);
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
      'pictures with none of the pictures the server takes',
      400,
      () =>
        post(
          form({
            pictures: zipOf([
              { name: 'summary.txt', data: Buffer.from('x') },
              { name: 'pictures/7-tmtv/t_mip-drawn.png', data: PNG },
            ]),
          })
        ),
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
