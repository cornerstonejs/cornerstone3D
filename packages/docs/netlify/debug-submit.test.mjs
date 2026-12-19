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
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { getStore } from '@netlify/blobs';
import { BlobsServer } from '@netlify/blobs/server';

const STORE = 'debug-submissions';
const ID = /^(\d{6})-[0-9A-HJKMNP-TV-Z]{6}$/;
const BLOBS = { siteID: 'test-site', token: 'test-token' };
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

const RECORD = {
  kind: 'cornerstone-debug-run',
  schema: 1,
  runId: 'test-run',
  startedAt: '2026-12-19T10:00:00.000Z',
  options: { heavy: false, phone: true },
  results: {
    'device.browser': {
      id: 'device.browser',
      status: 'passed',
      summary: 'Chrome 147, CPH2747',
      ms: 3,
      rows: [
        { name: 'Browser', value: 'Chrome 147' },
        { name: 'Model', value: 'CPH2747' },
      ],
      facts: { model: 'CPH2747' },
    },
    'webgl.contexts': {
      id: 'webgl.contexts',
      status: 'passed',
      summary: 'WebGL2',
      ms: 5,
      facts: {
        unmaskedRenderer: 'ANGLE (Qualcomm, Adreno (TM) 840, OpenGL ES 3.2)',
      },
    },
    'textures.2d': { id: 'textures.2d', status: 'failed', summary: '', ms: 1 },
    'quirks.nanInf': {
      id: 'quirks.nanInf',
      status: 'warning',
      summary: '',
      ms: 1,
    },
    'cs.scenario.thinCtMpr': {
      id: 'cs.scenario.thinCtMpr',
      status: 'limit',
      summary: '',
      ms: 1,
    },
    'cs.scenario.tmtv': {
      id: 'cs.scenario.tmtv',
      status: 'skipped',
      summary: '',
      ms: 0,
    },
  },
  spentMs: 1000,
  reloads: 0,
  interrupted: [],
  finishedAt: '2026-12-19T10:04:00.000Z',
};
const REPORT =
  '# Cornerstone3D device check\n\n| | |\n|---|---|\n| Result | ✓ 2 passed, ✗ 1 failed, ⚠ 1 warning |\n';

/** A zip of one stored file, like the pictures zip of the page. */
function tinyZip() {
  const name = Buffer.from('summary.txt');
  const data = Buffer.from('the pictures would be here\n');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  const end = Buffer.alloc(22);

  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);

  return new Uint8Array(Buffer.concat([local, name, data, central, name, end]));
}

const ZIP = tinyZip();

/** The form the page sends; a field set to undefined is left out. */
function form(fields = {}) {
  const { record, report, deviceName, pictures, pictureSet } = {
    record: RECORD,
    report: REPORT,
    pictures: ZIP,
    pictureSet: 'all',
    ...fields,
  };
  const body = new FormData();
  const json = typeof record === 'string' ? record : JSON.stringify(record);

  if (record !== undefined) {
    body.append(
      'record',
      new Blob([json], { type: 'application/json' }),
      'record.json'
    );
  }

  if (report !== undefined) {
    body.append(
      'report',
      new Blob([report], { type: 'text/markdown' }),
      'report.md'
    );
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

let server;
let directory;
let store;
let invoke;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'debug-submit-blobs-'));
  server = new BlobsServer({
    directory,
    token: BLOBS.token,
    port: Number(process.env.DEBUG_SUBMIT_BLOBS_PORT) || undefined,
  });

  const { port } = await server.start();
  const url = `http://localhost:${port}`;

  // As `netlify dev` hands a function its local Blobs server.
  process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(
    JSON.stringify({
      deployID: '0',
      edgeURL: url,
      uncachedEdgeURL: url,
      primaryRegion: 'dev',
      ...BLOBS,
    })
  ).toString('base64');
  store = getStore({
    name: STORE,
    edgeURL: url,
    uncachedEdgeURL: url,
    consistency: 'strong',
    ...BLOBS,
  });

  if (process.env.DEBUG_SUBMIT_INVOKE) {
    const way = await import(process.env.DEBUG_SUBMIT_INVOKE);

    invoke = (request, context = CONTEXT) =>
      way.invoke(request, context, { url, ...BLOBS });
  } else {
    const { default: submit } = await import('./functions/debug-submit.mts');

    invoke = (request, context = CONTEXT) => submit(request, context);
  }
});

after(async () => {
  await server?.stop();
  await rm(directory, { recursive: true, force: true });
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

describe('a submission', () => {
  test('is stored under a new ID with the record, the report and the pictures', async () => {
    const id = await stored(post(form({ deviceName: '  OnePlus 15  ' })));
    const today = new Date().toISOString().slice(2, 10).replaceAll('-', '');

    assert.equal(ID.exec(id)[1], today);
    assert.deepEqual(await keys(`${id}/`), [
      `${id}/pictures.zip`,
      `${id}/report.json`,
      `${id}/report.md`,
    ]);

    const { data, metadata } = await store.getWithMetadata(
      `${id}/report.json`,
      {
        type: 'json',
      }
    );
    const { received, ...record } = data;

    assert.deepEqual(record, RECORD);
    assert.equal(received.id, id);
    assert.ok(Date.now() - Date.parse(received.at) < 60_000);
    assert.equal(received.deviceName, 'OnePlus 15');
    assert.deepEqual(received.deploy, { context: 'dev', id: 'test-deploy' });
    assert.equal(received.picturesLeftOut, false);
    assert.equal(received.pictures, 'all scenes');
    assert.deepEqual(metadata, {
      receivedAt: received.at,
      deviceName: 'OnePlus 15',
      model: 'CPH2747',
      browser: 'Chrome 147',
      gpu: 'ANGLE (Qualcomm, Adreno (TM) 840, OpenGL ES 3.2)',
      passed: 2,
      warnings: 1,
      failed: 1,
      deviceLimits: 1,
      skipped: 1,
    });
    assert.equal(await store.get(`${id}/report.md`), REPORT);
    assert.deepEqual(
      new Uint8Array(
        await store.get(`${id}/pictures.zip`, { type: 'arrayBuffer' })
      ),
      ZIP
    );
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
  });

  test('without pictures or a name says so', async () => {
    const id = await stored(
      post(form({ pictures: undefined, pictureSet: 'none:too-large' }))
    );
    const { data, metadata } = await store.getWithMetadata(
      `${id}/report.json`,
      {
        type: 'json',
      }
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

  test('cleans the device name and cuts it to 100 characters', async () => {
    const id = await stored(
      post(
        form({
          deviceName: `\u202EOne\u0007Plus\n\t15 ${'x'.repeat(150)}`,
        })
      )
    );
    const { data } = await store.getWithMetadata(`${id}/report.json`, {
      type: 'json',
    });

    assert.equal(data.received.deviceName, `OnePlus 15 ${'x'.repeat(89)}`);
    assert.equal([...data.received.deviceName].length, 100);
  });

  test('keeps the metadata under Netlify’s 2 KB with long values', async () => {
    const results = structuredClone(RECORD.results);

    results['device.browser'].facts.model = 'M'.repeat(500);
    results['device.browser'].rows[0].value = 'B'.repeat(500);
    results['webgl.contexts'].facts.unmaskedRenderer = 'G'.repeat(2000);

    const id = await stored(
      post(
        form({ record: { ...RECORD, results }, deviceName: '📱'.repeat(100) })
      )
    );
    const { metadata } = await store.getWithMetadata(`${id}/report.json`);

    assert.equal(metadata.deviceName, '📱'.repeat(100));
    assert.equal(metadata.model.length, 80);
    assert.equal(metadata.gpu.length, 200);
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
        post(JSON.stringify(RECORD), {
          origin: 'https://cornerstonejs.org',
          'content-type': 'application/json',
        }),
    ],
    ['no record', 400, () => post(form({ record: undefined }))],
    [
      'a record that is not JSON',
      400,
      () => post(form({ record: '{"kind":' })),
    ],
    [
      'a record of another kind',
      400,
      () =>
        post(
          form({ record: { ...RECORD, kind: 'cornerstone-rendering-check' } })
        ),
    ],
    [
      'a record of schema 2',
      400,
      () => post(form({ record: { ...RECORD, schema: 2 } })),
    ],
    [
      'a record without results',
      400,
      () => post(form({ record: { ...RECORD, results: [] } })),
    ],
    ['no report', 400, () => post(form({ report: undefined }))],
    [
      'a report over 500 KB',
      400,
      () => post(form({ report: 'x'.repeat(500_001) })),
    ],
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
  ];

  for (const [name, status, request] of cases) {
    test(`${name}: ${status}, nothing stored`, async () => {
      const before = await keys();
      const response = await invoke(request());
      const body = await response.json();

      assert.equal(response.status, status, JSON.stringify(body));
      assert.equal(typeof body.error, 'string');
      assert.ok(body.error.length > 0 && body.error.length < 60);
      assert.deepEqual(await keys(), before);

      if (status === 405) {
        assert.equal(response.headers.get('allow'), 'POST');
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
