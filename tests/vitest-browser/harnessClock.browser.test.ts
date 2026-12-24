import { expect, test } from 'vitest';
import { wait } from './harness/wait';

// The clock that the other tests let run ahead (utils/test/clock.ts). A clock
// that is wrong would let a test pass that waits to see that nothing happens.

/** The real time, which the clock does not change. */
const realTime = () => new Date().getTime();

test('timers and frames run in their order, each at its time', async () => {
  const start = performance.now();
  const seen: [string, number][] = [];
  const see = (name: string) =>
    seen.push([name, Math.round((performance.now() - start) / 10) * 10]);
  const interval = setInterval(() => see('interval'), 200);
  const real = realTime();

  setTimeout(() => see('late'), 900);
  setTimeout(() => {
    see('early');
    setTimeout(() => see('after early'), 50);
    requestAnimationFrame(() => see('frame'));
  }, 100);
  clearTimeout(setTimeout(() => see('cleared'), 10));
  cancelAnimationFrame(requestAnimationFrame(() => see('cancelled')));

  await wait(700);
  clearInterval(interval);
  expect(seen.map(([name]) => name)).toEqual([
    'early',
    'frame',
    'after early',
    'interval',
    'interval',
    'interval',
  ]);
  seen
    .filter(([name]) => name !== 'frame')
    .forEach(([, time], index) =>
      expect(Math.abs(time - [100, 150, 200, 400, 600][index])).toBeLessThan(20)
    );
  expect(performance.now() - start).toBeGreaterThanOrEqual(700);
  await wait(250);
  expect(seen.at(-1)[0]).toBe('late');
  expect(realTime() - real).toBeLessThan(500);
});

test('a page that draws in every frame gets the frames of the time', async () => {
  let frames = 0;
  const draw = () => {
    frames++;
    handle = requestAnimationFrame(draw);
  };
  let handle = requestAnimationFrame(draw);

  await wait(500);
  cancelAnimationFrame(handle);
  expect(frames).toBeGreaterThanOrEqual(28);
  expect(frames).toBeLessThanOrEqual(33);
});

test('a worker takes its real time, and nothing runs ahead of it', async () => {
  const source = `onmessage = ({ data }) =>
    setTimeout(() => postMessage({ id: data.id }), 300);`;
  const worker = new Worker(URL.createObjectURL(new Blob([source])));
  const seen: string[] = [];

  worker.addEventListener('message', () => seen.push('answer'));
  worker.postMessage({ id: 1 });
  setTimeout(() => seen.push('timer'), 2000);
  await wait(3000);
  worker.terminate();
  expect(seen).toEqual(['answer', 'timer']);
});

test('waits at the same time end in their order', async () => {
  const seen: string[] = [];
  const long = wait(400).then(() => seen.push('long'));

  setTimeout(() => seen.push('timer'), 300);
  await wait(200);
  seen.push('short');
  await long;
  expect(seen).toEqual(['short', 'timer', 'long']);
});

test('an idle callback runs once, and one that is cancelled holds up nothing', async () => {
  const seen: string[] = [];
  const real = realTime();

  requestIdleCallback(() => seen.push('idle'));
  cancelIdleCallback(requestIdleCallback(() => seen.push('cancelled')));
  await wait(5000);
  expect(seen).toEqual(['idle']);
  expect(realTime() - real).toBeLessThan(1000);
});
