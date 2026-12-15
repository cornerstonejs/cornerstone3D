import { renderer } from './check-browser.ts';
import { tests } from './suite.js';
import '../../../tests/vitest-browser/smoothEdges.browser.test.ts';
import '../../../tests/vitest-browser/viewportDisplayExample.browser.test.ts';
const progress = document.getElementById('progress');
const report = (window.mobileSmoke = {
  dpr: devicePixelRatio,
  renderer,
  agent: navigator.userAgent,
  results: [],
  done: false,
});
if (tests.length !== 7) throw Error('Unexpected number of tests');
const pending = new Map();
window.shots = {};
window.keepFrame = (frame) => {
  if (window.frameStage) pending.set(window.frameStage, frame);
};
function saveFrames() {
  window.frameStage = null;
  for (const [key, frame] of pending) {
    const canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    canvas.getContext('2d').putImageData(frame, 0, 0);
    window.shots[key] = canvas.toDataURL('image/png').split(',')[1];
    canvas.width = canvas.height = 0;
  }
  pending.clear();
}
for (const { name, fn } of tests) {
  const start = performance.now();
  progress.textContent = name;
  let timer, error;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('test timeout')), 30000);
      }),
    ]);
  } catch (e) {
    console.error(e);
    error = String(e).slice(0, 130);
  } finally {
    clearTimeout(timer);
  }
  report.results.push({
    name,
    error,
    ms: Math.round(performance.now() - start),
  });
  saveFrames();
  if (error?.includes('test timeout')) break;
}
report.ms = Math.round(performance.now());
report.done = true;
progress.textContent =
  report.results.filter((t) => !t.error).length + '/7 passed';
