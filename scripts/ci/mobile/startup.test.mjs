import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { syntheticCheckCount } from './checks.mjs';
import { reportVersion, runCase, serve } from './harness.mjs';
import { pageVersion, startupReporter, startupScript } from './startup.mjs';

// A static build with the files that serve() needs.
function build(t) {
  const root = mkdtempSync(join(tmpdir(), 'cs3d-startup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const p of ['ct', 'assets']) mkdirSync(join(root, p));
  for (const p of ['index.html', 'ct/index.html', 'ct.bin', 'mask.bin'])
    writeFileSync(join(root, p), p);
  return root;
}

// A test page as the startup reporter sees it in a browser: the events it
// listens to, its address with the capture token, and fetch to the runner.
// `posts` lists what the reporter sent.
function openPage(url, version) {
  const listeners = {};
  const posts = [];
  class ErrorEvent {
    constructor(init) {
      Object.assign(this, init);
    }
  }
  class HTMLScriptElement {
    constructor(src) {
      this.src = src;
    }
  }
  const location = new URL(url);
  const page = {
    location,
    URLSearchParams,
    ErrorEvent,
    HTMLScriptElement,
    document: { currentScript: { dataset: { version } } },
    addEventListener: (type, listener) =>
      (listeners[type] ??= []).push(listener),
    fetch: (path, init) => {
      posts.push(path);
      return fetch(new URL(path, location), init);
    },
  };
  page.window = page;
  runInNewContext(startupScript, page);
  const dispatch = (type, event) =>
    listeners[type]?.forEach((listener) => listener(event));
  return {
    posts,
    // A module throws while it runs, as the 5.29.5 bundle did on every phone.
    throws: (message) =>
      dispatch(
        'error',
        new ErrorEvent({
          target: page,
          message,
          filename: location.origin + '/assets/index.js',
          lineno: 1,
          colno: 42,
        })
      ),
    scriptFails: (path) =>
      dispatch('error', {
        target: new HTMLScriptElement(location.origin + path),
      }),
    rejects: (reason) => dispatch('unhandledrejection', { reason }),
    imageFails: () => dispatch('error', { target: { tagName: 'IMG' } }),
    // The page's own reporter starts, as each page's script does first.
    reporterStarts: () => {
      page.mobileSmoke = { version };
    },
  };
}

const tokenOf = (url) => new URL(url).searchParams.get('capture');
const post = (origin, url, key, body) =>
  fetch(origin + '/capture/' + tokenOf(url) + '/' + key, {
    method: 'POST',
    body,
  });
const verifier = fileURLToPath(new URL('./verify.mjs', import.meta.url));
const verify = (root, dirs) => {
  const summary = join(root, 'summary-' + dirs.length + '.md');
  const { status } = spawnSync(process.execPath, [verifier, root, ...dirs], {
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    encoding: 'utf8',
  });
  return { status, summary: readFileSync(summary, 'utf8') };
};

test('the build puts the startup reporter into each page, with the version of its report', () => {
  const root = join(tmpdir(), 'mobile');
  const page = join(root, 'ct', 'index.html');
  assert.deepEqual(
    startupReporter(root).transformIndexHtml('<p>CT</p>', { filename: page }),
    [
      {
        tag: 'script',
        attrs: { 'data-version': 'ct' },
        children: startupScript,
        injectTo: 'body',
      },
    ]
  );
  // The 5.29.5 baseline is the same CT page, served under /v5/.
  const [baseline] = startupReporter(root, 'v5/').transformIndexHtml('', {
    filename: page,
  });
  assert.equal(baseline.attrs['data-version'], 'v5');
  assert.deepEqual(
    ['index.html', 'ct/index.html', 'probe/index.html', 'v5/ct/index.html'].map(
      pageVersion
    ),
    ['synthetic', 'ct', 'probe', 'v5']
  );
  assert.throws(() => pageVersion('other/index.html'), /Not a test page/);
  assert.doesNotMatch(startupScript, /<\/script/i);
});

test('a page that fails while it loads reports the error once, at once, and only a required page fails the run', async (t) => {
  const root = build(t);
  const server = await serve(root);
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const captures = join(root, 'captures');
  const thrown =
    'Uncaught TypeError: Class extends value undefined is not a constructor or null';
  const failures = {
    // A required page whose import throws, then rejects a promise too.
    auto: [
      (page) => {
        page.throws(thrown);
        page.rejects(Error('a later rejection'));
      },
      thrown + ' at ' + origin + '/assets/index.js:1:42',
    ],
    // Two advisory pages: a rejected promise, and a missing script.
    v5: [
      (page) => page.rejects(Error('Importing a module script failed.')),
      'Unhandled rejection: Importing a module script failed.',
    ],
    probe: [
      (page) => {
        page.scriptFails('/assets/index-DnFyG4yq.js');
        page.throws('Uncaught SyntaxError: after the missing script');
      },
      'A script did not load: ' + origin + '/assets/index-DnFyG4yq.js',
    ],
  };
  for (const [name, [fail, message]] of Object.entries(failures)) {
    let page, url;
    // At once: well before the two minutes a silent page waits.
    const result = await runCase(server, {
      name,
      dir: join(captures, name),
      origin,
      timeout: 5000,
      open: async (address) => {
        url = address;
        page = openPage(url, reportVersion(name));
        fail(page);
      },
    });
    assert.equal(result.status, 'completed', name);
    assert.equal(result.stage, 'load', name);
    assert.equal(result.version, reportVersion(name), name);
    assert.deepEqual(result.errors, [message], name);
    const prefix = '/capture/' + tokenOf(url) + '/';
    assert.deepEqual(page.posts, [prefix + 'report', prefix + 'done'], name);
  }
  // A required page that starts and passes, with its own reporter.
  const synthetic = await runCase(server, {
    name: 'synthetic',
    dir: join(captures, 'synthetic'),
    origin,
    open: async (url) => {
      const page = openPage(url, 'synthetic');
      page.reporterStarts();
      page.throws('Uncaught Error: the page reports this one itself');
      const results = Array.from({ length: syntheticCheckCount }, (_, i) => ({
        name: 'check ' + i,
        ms: 1,
      }));
      const report = { version: 'synthetic', done: true, shots: {} };
      await post(
        origin,
        url,
        'report',
        JSON.stringify({ ...report, errors: [], results })
      );
      await post(origin, url, 'done', '');
      assert.deepEqual(page.posts, []);
    },
  });
  assert.equal(synthetic.stage, undefined);

  const all = verify(
    root,
    ['auto', 'synthetic', 'v5', 'probe'].map((name) => join(captures, name))
  );
  assert.equal(all.status, 1);
  const row = (name) =>
    all.summary.split('\n').find((line) => line.includes('/' + name + ' |'));
  assert.match(row('auto'), /\| FAIL \| did not start: Uncaught TypeError/);
  assert.equal(all.summary.split(thrown).length, 2);
  assert.match(row('synthetic'), /\| pass \|/);
  assert.match(row('v5'), /\| fails \(advisory\) \| did not start: Unhandled/);
  assert.match(
    row('probe'),
    /\| fails \(advisory\) \| did not start: A script/
  );
  // The advisory pages alone never fail the run.
  const advisory = verify(
    root,
    ['synthetic', 'v5', 'probe'].map((name) => join(captures, name))
  );
  assert.equal(advisory.status, 0);
});

test('the reporter leaves a started page, an image and a page without a token alone, and a silent page still times out', async (t) => {
  const root = build(t);
  const server = await serve(root);
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  let page;
  await assert.rejects(
    runCase(server, {
      name: 'auto',
      dir: join(root, 'silent'),
      origin,
      timeout: 350,
      open: async (url) => {
        page = openPage(url, 'ct');
        page.imageFails();
      },
    }),
    { name: 'TimeoutError' }
  );
  assert.deepEqual(page.posts, []);
  assert.equal(
    JSON.parse(readFileSync(join(root, 'silent', 'results.json'))).status,
    'timeout'
  );
  const started = openPage(origin + '/index.html?capture=' + 'a'.repeat(32));
  started.reporterStarts();
  started.throws('Uncaught Error: reported by the page');
  started.rejects(Error('reported by the page'));
  for (const address of [
    origin + '/index.html',
    origin + '/index.html?capture=not-a-token',
  ]) {
    const unknown = openPage(address, 'synthetic');
    unknown.throws('Uncaught Error: nowhere to report');
    assert.deepEqual(unknown.posts, []);
  }
  assert.deepEqual(started.posts, []);
});

test('the reported message has no address query, no token and a bounded length', async (t) => {
  const root = build(t);
  const server = await serve(root);
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const result = await runCase(server, {
    name: 'auto',
    dir: join(root, 'long'),
    origin,
    timeout: 5000,
    open: async (url) => {
      const page = openPage(url, 'ct');
      page.throws(
        'Uncaught Error: ' + url + ' ' + tokenOf(url) + 'x'.repeat(400)
      );
    },
  });
  const [message] = result.errors;
  assert.equal(message.length, 260);
  assert.ok(
    message.startsWith('Uncaught Error: ' + origin + '/ct/index.html <token>')
  );
  assert.doesNotMatch(message, /capture=|[0-9a-f]{32}/);
});
