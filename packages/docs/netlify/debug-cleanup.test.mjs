/**
 * Tests of the daily cleanup of device check submissions
 * (functions/debug-cleanup.mts), against a local Netlify Blobs server, with
 * a simulated clock.
 *
 * Run from the repository root with Node 24, after `pnpm install`:
 *
 *   node --test packages/docs/netlify/debug-cleanup.test.mjs
 *
 * `DEBUG_CLEANUP_INVOKE=<module>` runs the same tests through another way of
 * calling the function, such as its deploy bundle. That module exports
 * `invoke(request, blobs)`, where `request` is what Netlify sends on a
 * schedule and `blobs` the local server's address, token and site; it
 * resolves when the run ends.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The Blobs client waits 5 seconds before each of its own retries of a
// failed request, and 1 ms when NODE_ENV is `test`. It reads it as it loads.
process.env.NODE_ENV = 'test';

const { getStore } = await import('@netlify/blobs');
const { BlobsServer } = await import('@netlify/blobs/server');

const STORE = 'debug-submissions';
const BLOBS = { siteID: 'test-site', token: 'test-token' };
const DAY_MS = 86_400_000;
/** Something like an ID, anywhere in a text. */
const ANY_ID = /\d{6}-[0-9A-Za-z]{5,7}/;
/** Five seconds after the daily run starts. */
const RUN = '2027-03-20T00:00:05.000Z';
const NEXT_RUN = '2027-03-21T00:00:05.000Z';
const METADATA = { receivedAt: '2026-12-19T10:00:00.000Z', passed: 54 };

let server;
let directory;
let store;
let invoke;
let blobsOrigin;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'debug-cleanup-blobs-'));
  server = new BlobsServer({
    directory,
    token: BLOBS.token,
    port: Number(process.env.DEBUG_CLEANUP_BLOBS_PORT) || undefined,
  });

  const { port } = await server.start();
  const url = `http://localhost:${port}`;

  blobsOrigin = new URL(url).origin;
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

  if (process.env.DEBUG_CLEANUP_INVOKE) {
    const way = await import(process.env.DEBUG_CLEANUP_INVOKE);

    invoke = (request) => way.invoke(request, { url, ...BLOBS });
  } else {
    const { default: cleanup } = await import('./functions/debug-cleanup.mts');

    invoke = (request) => cleanup(request);
  }
});

after(async () => {
  await server?.stop();
  await rm(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const { key } of (await store.list()).blobs) {
    await store.delete(key);
  }
});

const keys = async () =>
  (await store.list()).blobs.map(({ key }) => key).sort();

/** The files a submission of debug-submit.mts has. */
const filesOf = (id, pictures = true) =>
  [
    `${id}/report.json`,
    `${id}/report.md`,
    ...(pictures ? [`${id}/pictures.zip`] : []),
  ].sort();

/** A submission as debug-submit.mts stores it. */
async function submit(id, pictures = true) {
  await store.set(`${id}/report.json`, JSON.stringify({ received: { id } }), {
    metadata: METADATA,
  });
  await store.set(`${id}/report.md`, `# Report ${id}\n`);

  if (pictures) {
    await store.set(`${id}/pictures.zip`, new Uint8Array([80, 75, 3, 4]));
  }
}

/** Days from the UTC date of an ID to that of `time`. */
const daysBetween = (id, time) =>
  (Date.parse(time.slice(0, 10)) -
    Date.UTC(
      2000 + Number(id.slice(0, 2)),
      id.slice(2, 4) - 1,
      id.slice(4, 6)
    )) /
  DAY_MS;

/** What Netlify sends to a scheduled function. */
const scheduled = () =>
  new Request('https://cornerstonejs.org/.netlify/functions/debug-cleanup', {
    method: 'POST',
    body: JSON.stringify({ next_run: NEXT_RUN }),
    headers: { 'user-agent': 'Netlify Clockwork', 'x-nf-event': 'schedule' },
  });

/**
 * Runs the cleanup once with the clock at `time`, and returns its log lines.
 * `fake(url, init, fetch)` may answer a request of the function in place of
 * the store. Every run logs one line of counts, never an ID, and sends
 * requests to the store only.
 */
async function runAt(t, time, fake) {
  const lines = [];
  const origins = new Set();
  const realFetch = globalThis.fetch;

  t.mock.method(console, 'log', (line) => lines.push({ level: 'log', line }));
  t.mock.method(console, 'error', (line) =>
    lines.push({ level: 'error', line })
  );
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);

    origins.add(url.origin);

    return fake ? fake(url, init, realFetch) : realFetch(input, init);
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(time) });

  try {
    await invoke(scheduled());
  } finally {
    t.mock.timers.reset();
    t.mock.restoreAll();
  }

  assert.deepEqual([...origins], [blobsOrigin]);
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0].line, /^debug-cleanup: /);
  assert.doesNotMatch(lines[0].line, ANY_ID);

  return lines;
}

const isDelete = (init) => init?.method?.toUpperCase() === 'DELETE';
/** A list names the site and the store, and no key: `/<site>/site:<store>`. */
const isList = (url, init) =>
  !isDelete(init) && url.pathname.split('/').length === 3;

test('the ages of the test submissions on the day of the run', () => {
  assert.equal(daysBetween('261221', RUN), 89);
  assert.equal(daysBetween('261220', RUN), 90);
  assert.equal(daysBetween('261219', RUN), 91);
  assert.equal(daysBetween('260320', RUN), 365);
});

test('an empty store: the run deletes nothing', async (t) => {
  assert.deepEqual(await runAt(t, RUN), [
    {
      level: 'log',
      line: 'debug-cleanup: removed 0 files of 0 submissions older than 90 days; kept 0 files of 0 submissions; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(await keys(), []);
});

test('submissions 91 and 365 days old go, with or without pictures; 89 and 90 days old stay', async (t) => {
  const kept = [
    '261221-089P00',
    '261221-089N00',
    '261220-090P00',
    '261220-090N00',
  ];
  const old = [
    '261219-091P00',
    '261219-091N00',
    '260320-365P00',
    '260320-365N00',
  ];
  const pictures = (id) => id.endsWith('P00');

  for (const id of [...kept, ...old]) {
    await submit(id, pictures(id));
  }

  assert.deepEqual(await runAt(t, RUN), [
    {
      level: 'log',
      line: 'debug-cleanup: removed 10 files of 4 submissions older than 90 days; kept 10 files of 4 submissions; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(
    await keys(),
    kept.flatMap((id) => filesOf(id, pictures(id))).sort()
  );

  for (const id of old) {
    assert.equal(await store.getMetadata(`${id}/report.json`), null);
  }

  for (const id of kept) {
    const { data, metadata } = await store.getWithMetadata(
      `${id}/report.json`,
      { type: 'json' }
    );

    assert.deepEqual(data, { received: { id } });
    assert.deepEqual(metadata, METADATA);
    assert.equal(await store.get(`${id}/report.md`), `# Report ${id}\n`);
  }
});

test('the UTC date of the run counts: a submission goes at 00:00 UTC of its 91st day', async (t) => {
  const id = '261219-0000T0';

  await submit(id);
  await runAt(t, '2027-03-19T23:59:59.999Z');
  assert.deepEqual(await keys(), filesOf(id));
  await runAt(t, '2027-03-20T00:00:00.000Z');
  assert.deepEqual(await keys(), []);
});

test('a key that is not a file under a well-formed ID is left alone', async (t) => {
  const other = [
    'notes.txt',
    'backup/250101-A0000A/report.json',
    '250102-A0000B',
    '250103_A0000C/report.json',
    '20250104-A0000D/report.json',
    '250105-A0000/report.json',
    '250106-A0000FF/report.json',
    '250107-A0000I/report.json',
    '250108-a0000h/report.json',
    '251309-A0000J/report.json',
    '250230-A0000K/report.json',
    '250100-A0000M/report.json',
    '270229-A0000N/report.json',
  ];
  // Every file under an old ID goes, whatever its name.
  const old = '260101-A0000P';

  for (const key of other) {
    await store.set(key, `kept ${key}`, { metadata: { key } });
  }

  await submit(old);
  await store.set(`${old}/notes/extra.txt`, 'a file the function never writes');

  assert.deepEqual(await runAt(t, RUN), [
    {
      level: 'log',
      line: 'debug-cleanup: removed 4 files of 1 submission older than 90 days; kept 0 files of 0 submissions; left 13 other keys alone',
    },
  ]);
  assert.deepEqual(await keys(), [...other].sort());

  for (const key of other) {
    const { data, metadata } = await store.getWithMetadata(key);

    assert.equal(data, `kept ${key}`);
    assert.deepEqual(metadata, { key });
  }
});

test('a key under an old ID with a name that is not plain gets no delete, only a count for a look', async (t) => {
  const old = '260101-A0000Q';
  // The Blobs client puts a key into a URL as it is. There each of these
  // could address another key, so the run must send no delete for them.
  const unusual = [
    `${old}/`,
    `${old}/.`,
    `${old}/..`,
    `${old}/...`,
    `${old}/../260101-A0000R/report.json`,
    `${old}/./report.json`,
    `${old}//report.json`,
    `${old}/report.json/`,
    `${old}/%2e%2e/report.json`,
    `${old}/report%2Ejson`,
    `${old}/a\\b`,
    `${old}/report.json?x=1`,
    `${old}/report.json#x`,
    `${old}/report json`,
    `${old}/report\u0000.json`,
    `${old}/r\u00e9port.json`,
    `${old}/${'a'.repeat(201)}`,
  ];
  const deletes = [];

  await submit(old);

  const lines = await runAt(t, RUN, async (url, init, fetch) => {
    if (isDelete(init)) {
      deletes.push(url.pathname);
    }

    const response = await fetch(url, init);

    if (!isList(url, init)) {
      return response;
    }

    // Each list shows the unusual keys too, as a store holding them would.
    const body = await response.json();

    body.blobs.push(...unusual.map((key) => ({ key, etag: '"0"' })));

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  assert.deepEqual(
    deletes.map((path) => path.slice(path.indexOf(`/${old}/`) + 1)).sort(),
    filesOf(old)
  );
  assert.deepEqual(lines, [
    {
      level: 'error',
      line: `debug-cleanup: removed 3 files of 1 submission older than 90 days; kept 0 files of 0 submissions; left 0 other keys alone; left ${unusual.length} keys under submission IDs with a name that is not plain, for a look by hand`,
    },
  ]);
  assert.deepEqual(await keys(), []);
});

test('a delete that fails is tried again in the next round', async (t) => {
  const id = '261219-A00001';
  // The client tries each request six times; all six fail once.
  let failures = 6;

  await submit(id);

  const lines = await runAt(t, RUN, (url, init, fetch) => {
    if (
      isDelete(init) &&
      url.pathname.endsWith(`/${id}/report.md`) &&
      failures > 0
    ) {
      failures--;

      return Promise.resolve(new Response('', { status: 500 }));
    }

    return fetch(url, init);
  });

  assert.equal(failures, 0);
  assert.deepEqual(lines, [
    {
      level: 'log',
      line: 'debug-cleanup: removed 3 files of 1 submission older than 90 days in 2 rounds; 1 delete failed (HTTP 500: 1); kept 0 files of 0 submissions; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(await keys(), []);
});

test('a delete that answers but leaves the file is found by the next list and done again', async (t) => {
  const id = '261219-A00002';
  let skipped = false;

  await submit(id);

  const lines = await runAt(t, RUN, (url, init, fetch) => {
    if (
      isDelete(init) &&
      url.pathname.endsWith(`/${id}/pictures.zip`) &&
      !skipped
    ) {
      skipped = true;

      return Promise.resolve(new Response(null, { status: 204 }));
    }

    return fetch(url, init);
  });

  assert.ok(skipped);
  assert.deepEqual(lines, [
    {
      level: 'log',
      line: 'debug-cleanup: removed 3 files of 1 submission older than 90 days in 2 rounds; kept 0 files of 0 submissions; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(await keys(), []);
});

test('a file that cannot be deleted is reported, and the next run takes it', async (t) => {
  const id = '261219-A00003';
  const newer = '261221-A00004';

  await submit(id);
  await submit(newer, false);

  const lines = await runAt(t, RUN, (url, init, fetch) =>
    isDelete(init) && url.pathname.endsWith(`/${id}/report.json`)
      ? Promise.resolve(new Response('', { status: 503 }))
      : fetch(url, init)
  );

  assert.deepEqual(lines, [
    {
      level: 'error',
      line: 'debug-cleanup: removed 2 files of 1 submission older than 90 days in 3 rounds; 1 file of 1 submission still there; the next run tries again; 3 deletes failed (HTTP 503: 3); kept 2 files of 1 submission; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(
    await keys(),
    [`${id}/report.json`, ...filesOf(newer, false)].sort()
  );

  assert.deepEqual(await runAt(t, NEXT_RUN), [
    {
      level: 'log',
      line: 'debug-cleanup: removed 1 file of 1 submission older than 90 days; kept 2 files of 1 submission; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(await keys(), filesOf(newer, false));
});

test('no delete starts after 20 seconds, and the next run goes on', async (t) => {
  const ids = [
    '261219-A00005',
    '261219-A00006',
    '261219-A00007',
    '261219-A00008',
  ];
  let ticked = false;

  for (const id of ids) {
    await submit(id);
  }

  // The first delete takes the clock 20 seconds on.
  const [{ level, line }] = await runAt(t, RUN, (url, init, fetch) => {
    if (isDelete(init) && !ticked) {
      ticked = true;
      t.mock.timers.tick(20_000);
    }

    return fetch(url, init);
  });
  const left = await keys();

  assert.ok(left.length > 0 && left.length < 12, `${left.length} files left`);
  assert.equal(level, 'error');
  assert.match(
    line,
    /^debug-cleanup: removed \d+ files of [1-4] submissions? older than 90 days; \d+ files? of [1-4] submissions? still there at the time limit; the next run goes on; kept 0 files of 0 submissions; left 0 other keys alone$/
  );

  await runAt(t, NEXT_RUN);
  assert.deepEqual(await keys(), []);
});

test('a store that cannot be listed: the run deletes nothing', async (t) => {
  const id = '261219-A00009';

  await submit(id);

  const lines = await runAt(t, RUN, (url, init, fetch) =>
    isList(url, init)
      ? Promise.resolve(new Response('', { status: 500 }))
      : fetch(url, init)
  );

  assert.deepEqual(lines, [
    {
      level: 'error',
      line: 'debug-cleanup: could not list the store (HTTP 500); deleted nothing',
    },
  ]);
  assert.deepEqual(await keys(), filesOf(id));
});

test('a store that cannot be listed again after deleting: the run says it could not check', async (t) => {
  const id = '261219-A0000A';
  let lists = 0;

  await submit(id);

  const lines = await runAt(t, RUN, (url, init, fetch) => {
    if (isList(url, init) && ++lists > 1) {
      return Promise.resolve(new Response('', { status: 500 }));
    }

    return fetch(url, init);
  });

  assert.deepEqual(lines, [
    {
      level: 'error',
      line: 'debug-cleanup: deleted up to 3 files of 1 submission older than 90 days, but could not list the store again to check (HTTP 500); kept 0 files of 0 submissions; left 0 other keys alone',
    },
  ]);
  assert.deepEqual(await keys(), []);
});

test('the module exports a daily schedule and its package', async () => {
  const { config } = await import('./functions/debug-cleanup.mts');

  assert.deepEqual(config, {
    schedule: '@daily',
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
