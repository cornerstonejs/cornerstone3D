import { syntheticCheckCount } from './checks.mjs';
import '../../../tests/vitest-browser/pinchZoom.browser.test.ts';
import { upload } from './upload';
import { onFrame } from '../../../tests/vitest-browser/harness/recordFrame';
import { tests } from './suite.js';
import '../../../tests/vitest-browser/smoothEdges.browser.test.ts';
import '../../../tests/vitest-browser/viewportDisplayExample.browser.test.ts';

const progress = document.getElementById('progress');
const gl = document.createElement('canvas').getContext('webgl2');
const info = gl?.getExtension('WEBGL_debug_renderer_info');
const report = (window.mobileSmoke = {
  version: 'synthetic',
  dpr: devicePixelRatio,
  ua: navigator.userAgent,
  gpu: gl?.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
  touch: navigator.maxTouchPoints,
  shots: {},
  results: [],
  errors: [],
  done: false,
});
gl?.getExtension('WEBGL_lose_context')?.loseContext();
addEventListener('error', (e) =>
  report.errors.push(String(e.message).slice(0, 260))
);
addEventListener('unhandledrejection', (e) =>
  report.errors.push(String(e.reason).slice(0, 260))
);
if (!gl) report.errors.push('WebGL 2 unavailable');
if (tests.length !== syntheticCheckCount)
  report.errors.push('Missing browser checks');
window.shots = {};
onFrame((key, viewport) => {
  const canvas = viewport.getCanvas();
  report.shots[key] = {
    w: canvas.width,
    h: canvas.height,
    plan: viewport.getRenderPlan(),
  };
  window.shots[key] = canvas.toDataURL('image/png').split(',')[1];
});
for (const { name, fn } of tests) {
  report.stage = progress.textContent = name;
  let timer, error;
  const start = performance.now();
  try {
    await Promise.race([
      fn(),
      new Promise((_, fail) => {
        timer = setTimeout(() => fail(Error('test timeout')), 30000);
      }),
    ]);
  } catch (e) {
    error = String(e).slice(0, 260);
    report.errors.push(name + ' ' + error);
  } finally {
    clearTimeout(timer);
  }
  report.results.push({
    name,
    error,
    ms: Math.round(performance.now() - start),
  });
  if (error?.includes('test timeout')) break;
}
report.ms = Math.round(performance.now());
report.done = true;
await upload(report);
progress.textContent =
  report.results.filter((t) => !t.error).length +
  '/' +
  syntheticCheckCount +
  ' passed';
