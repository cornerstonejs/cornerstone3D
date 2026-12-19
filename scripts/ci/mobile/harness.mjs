// Node built-ins only. The device runner serves the candidate as static bytes.
// It does not import, install or execute any code from that build on the host.
import { createServer } from 'node:http';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

export const cases = {
  synthetic: 'index.html',
  auto: 'ct/index.html?texture=auto',
  '2d': 'ct/index.html?texture=2d',
  '3d': 'ct/index.html?texture=3d',
  canvas: 'ct/index.html?backend=cpu',
  // The same CT study drawn by released 5.29.5, as a baseline.
  v5: 'v5/ct/index.html',
  // WebGL 2 alone: does the device drop the last vertex of a buffer?
  probe: 'probe/index.html',
};
export function caseUrl(name, tablet) {
  if (!Object.hasOwn(cases, name)) throw Error('Unknown mobile test');
  const page = cases[name];
  return '/' + page + (tablet && page.startsWith('ct/') ? '&panes=4' : '');
}
// The address a device opens. The capture token goes in the query, never in
// a fragment: Safari on BrowserStack's iPhones never ran a page whose
// address had a fragment right after its path.
export function captureUrl(origin, name, tablet, token) {
  const page = caseUrl(name, tablet);
  return origin + page + (page.includes('?') ? '&' : '?') + 'capture=' + token;
}
// The version field that each page writes into its report.
export function reportVersion(name) {
  return { synthetic: 'synthetic', v5: 'v5', probe: 'probe' }[name] ?? 'ct';
}

function assets(root, dir) {
  return readdirSync(join(root, dir))
    .filter((n) => /^[\w.-]+\.(js|css|wasm)$/.test(n))
    .map((n) => dir + '/' + n);
}

export async function serve(root, port = 0) {
  const files = new Map();
  if (
    !lstatSync(root).isDirectory() ||
    !lstatSync(join(root, 'assets')).isDirectory() ||
    !lstatSync(join(root, 'ct')).isDirectory()
  )
    throw Error('Expected a static build');
  // The probe and the 5.29.5 baseline are optional parts of a build.
  const optional = (path) => {
    try {
      return lstatSync(join(root, path)).isDirectory();
    } catch {
      return false;
    }
  };
  let remaining = 128 * 1024 * 1024;
  for (const name of [
    'index.html',
    'ct/index.html',
    'ct.bin',
    'mask.bin',
    ...assets(root, 'assets'),
    ...(optional('probe') ? ['probe/index.html'] : []),
    ...(optional('v5')
      ? ['v5/ct/index.html', ...assets(root, 'v5/assets')]
      : []),
  ]) {
    const path = join(root, name);
    const info = lstatSync(path);
    remaining -= info.size;
    if (!info.isFile() || remaining < 0) throw Error('Invalid mobile asset');
    const mime = {
      html: 'text/html',
      js: 'application/javascript',
      css: 'text/css',
      wasm: 'application/wasm',
      bin: 'application/octet-stream',
    }[name.split('.').at(-1)];
    files.set('/' + name, {
      data: gzipSync(readFileSync(path), { level: 2 }),
      mime,
    });
  }
  const server = createServer((req, res) => {
    if (req.method === 'POST' && server.capture) {
      server.capture(req).then(
        () => res.writeHead(204).end(),
        () => res.writeHead(400).end()
      );
      return;
    }
    // Find the file by its path alone, whatever query or fragment the device
    // sends with it.
    const file = files.get(req.url.split(/[?#]/)[0]);
    if (!file || req.method !== 'GET') {
      server.refused?.(req.method + ' ' + req.url);
      return res.writeHead(404).end();
    }
    res.writeHead(200, {
      'Content-Type': file.mime,
      'Content-Length': file.data.length,
      'Content-Encoding': 'gzip',
      'Cache-Control': 'private,max-age=3600',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    res.end(file.data);
  });
  // Which test pages this build contains.
  server.serves = (name) => files.has(caseUrl(name, false).split('?')[0]);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

export function saveReport(dir, result) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'results.json'), JSON.stringify(result, null, 2));
}

// All device and emulator jobs use this same transport. Accept bounded
// reports and PNGs only. Only the credential-free verification job decodes
// the images, using the independently generated fixture.
export async function runCase(
  server,
  { dir, name, tablet, origin, open, device = {}, timeout = 120000 }
) {
  const token = randomBytes(16).toString('hex');
  const prefix = '/capture/' + token + '/';
  const start = performance.now();
  let report;
  const received = new Set();
  const requests = new Set();
  // What the device asked for that the build does not have. A page that
  // never loads sends no report, so a timeout would otherwise say nothing.
  const refused = [];
  server.refused = (request) => {
    if (refused.length < 8)
      refused.push(request.replaceAll(token, '<token>').slice(0, 160));
  };
  const { promise, resolve, reject } = Promise.withResolvers();
  const finish = (status) => {
    const result = {
      ...report,
      ...device,
      status,
      ...(status !== 'completed' && refused.length ? { refused } : {}),
      sha: process.env.TEST_SHA,
      elapsed: Math.round(performance.now() - start),
    };
    saveReport(dir, result);
    return result;
  };
  let left = 64 * 1024 * 1024;
  server.capture = async (req) => {
    if (!req.url.startsWith(prefix)) throw Error();
    const key = req.url.slice(prefix.length);
    if (!/^[\w-]{1,60}$/.test(key) || requests.has(key) || requests.size > 50)
      throw Error();
    requests.add(key);
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      left -= chunk.length;
      if (left < 0 || size > (key === 'report' ? 131072 : 8 * 1024 * 1024))
        throw Error();
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    if (key === 'report') {
      const incoming = JSON.parse(data.toString());
      if (
        !incoming?.done ||
        !incoming.shots ||
        typeof incoming.shots !== 'object' ||
        !Array.isArray(incoming.errors) ||
        incoming.version !== reportVersion(name)
      )
        throw Error();
      report = incoming;
      finish('receiving');
    } else if (key === 'done') {
      if (!report || !Object.keys(report.shots).every((k) => received.has(k)))
        throw Error();
      resolve();
    } else {
      if (
        !report ||
        !Object.hasOwn(report.shots, key) ||
        data.length < 24 ||
        data.readUInt32BE() !== 0x89504e47 ||
        data.readUInt32BE(16) > 2400 ||
        data.readUInt32BE(20) > 2400
      )
        throw Error();
      writeFileSync(join(dir, key + '.png'), data);
      received.add(key);
    }
  };
  const timer = setTimeout(
    () => reject(new DOMException('Capture timeout', 'TimeoutError')),
    timeout
  );
  try {
    const url = captureUrl(origin, name, tablet, token);
    await Promise.all([promise, open(url)]);
    return finish('completed');
  } catch (e) {
    finish(e.name === 'TimeoutError' ? 'timeout' : 'unavailable');
    throw e;
  } finally {
    clearTimeout(timer);
    delete server.capture;
    delete server.refused;
  }
}
