// Time that a test lets pass without waiting for it. The timers and frames of
// the library run in their order, each at its time.

let isVirtual = false;

/** Starts virtual time for the rest of the file. What a test awaits without
 * `pass` takes its real time. */
export async function startVirtualTime() {
  if (isVirtual) return;
  // The library asks for one frame at a time, and may wait for a real one.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  jest.useFakeTimers({ advanceTimers: true });
  isVirtual = true;
}

/** Lets this many milliseconds pass. */
export const pass = (ms) =>
  isVirtual
    ? jest.advanceTimersByTimeAsync(ms)
    : new Promise((resolve) => setTimeout(resolve, ms));

/** Lets two frames pass: one draws the image, the next the annotations. */
export const drawn = () => pass(40);

/** Lets time pass until a promise settles. */
export async function passUntil(promise) {
  let isDone = false;
  const done = () => (isDone = true);
  promise.then(done, done);
  while (!isDone) await pass(1);
  return promise;
}
