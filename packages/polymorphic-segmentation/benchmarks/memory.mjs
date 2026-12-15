import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Collect outside the renderer. A synchronous WASM call blocks page timers.
// Sample only the isolated run's Chrome processes and keep RSS separate from
// WASM capacity and managed heap size. Shared pages can be counted twice.
export async function sampleMemory(browser, page, measure) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const ids = processInfo
    .map((p) => p.id)
    .filter((id) => id > 0)
    .join(',');
  const pageSession = await page.context().newCDPSession(page);
  const samples = [];
  let error;
  const start = performance.now();
  async function sample(phase) {
    if (error) return;
    try {
      const { stdout } = await run('ps', ['-o', 'rss=', '-p', ids]);
      const rss =
        stdout
          .trim()
          .split(/\s+/)
          .reduce((s, x) => s + Number(x), 0) * 1024;
      if (!Number.isFinite(rss) || rss <= 0) throw new Error('No RSS samples');
      samples.push({ ms: Math.round(performance.now() - start), rss, phase });
    } catch (e) {
      error = e.message;
    }
  }
  await pageSession.send('HeapProfiler.collectGarbage');
  await sample('before');
  let pending;
  const timer = setInterval(() => {
    if (!pending)
      pending = sample('run').finally(() => {
        pending = undefined;
      });
  }, 100);
  let result;
  try {
    result = await measure();
  } finally {
    clearInterval(timer);
    await pending;
  }
  await sample('end');
  await pageSession.send('HeapProfiler.collectGarbage');
  await sample('afterGC');
  result.processMemory = {
    samples,
    intervalMs: 100,
    processes: processInfo.length,
    peakBytes: samples.length ? Math.max(...samples.map((s) => s.rss)) : null,
    error,
  };
  return result;
}
