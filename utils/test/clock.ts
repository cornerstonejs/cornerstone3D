// The clock of the browser tests. It runs as the real one, and `pass` leaves out
// the time in which the page only waits: for the next frame of the display, or
// for the 400 ms after which a click cannot be half of a double click any more.
//
// Timers, frames, `Date.now` and `performance.now` all follow this clock. What
// is due earlier still runs earlier, a frame still comes every 16.7 ms, and a
// throttle or a deadline still sees the time that passed. What takes real time
// takes it here too: nothing is left out while a worker has a request, a
// download runs, WebAssembly compiles or a video plays or seeks.
//
// The module changes the globals of the page when a test file imports it. Vitest
// and Jasmine have taken the timers for their own time limits by then. Vitest
// opens a page for each file; Karma runs all files in one, on this clock.

interface Timer {
  due: number;
  /** The time between two calls, for a timer of `setInterval`. */
  every?: number;
  call: () => void;
  native: number;
}

const native = {
  setTimeout: window.setTimeout.bind(window),
  clearTimeout: window.clearTimeout.bind(window),
  clearInterval: window.clearInterval.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  // Safari has no idle callbacks.
  requestIdleCallback: window.requestIdleCallback?.bind(window),
  cancelIdleCallback: window.cancelIdleCallback?.bind(window),
  now: performance.now.bind(performance),
  dateNow: Date.now.bind(Date),
};

/** The time between two frames of a display with 60 Hz. */
const FRAME_MS = 1000 / 60;

/** The time that was left out so far. */
let skipped = 0;
/** Counts what ran, and how much had run at the last frame of the display. */
let work = 0;
let shownWork = -1;
/** What takes real time now: requests, downloads and the like. */
let running = 0;
/** The number of the last frame, and when it was. */
let frameCount = 0;
let lastFrame = 0;
// Far from the numbers of the browser, which other code may still hold.
let nextId = 1e9;

const timers = new Map<number, Timer>();
/** What waits for the next frame, and what the present one still has to run. */
let frames = new Map<number, FrameRequestCallback>();
let present = new Map<number, FrameRequestCallback>();
/** What waits until the page has nothing else to do. */
const idle = new Map<number, { call: () => void; native: number }>();
const videos = new Set<HTMLMediaElement>();

const now = () => native.now() + skipped;

/** Runs a callback as the browser does: an error in it stops nothing else. */
function run(call: () => void) {
  work++;
  try {
    call();
  } catch (error) {
    reportError(error);
  }
}

function runFrame() {
  // What asks for a frame in a frame gets the next one.
  present = frames;
  frames = new Map();
  lastFrame = now();
  frameCount++;
  present.forEach((callback) => run(() => callback(lastFrame)));
}

function runTimer(id: number) {
  const timer = timers.get(id);

  if (!timer) {
    return;
  }
  if (timer.every === undefined) {
    timers.delete(id);
  } else {
    timer.due = Math.max(timer.due + timer.every, now());
    arm(id, timer);
  }
  run(timer.call);
}

/** Lets the browser call a timer, for the time outside of `pass`. */
function arm(id: number, timer: Timer) {
  native.clearTimeout(timer.native);
  timer.native = native.setTimeout(
    () => runTimer(id),
    Math.max(0, timer.due - now())
  );
}

function addTimer(
  handler: TimerHandler,
  delay: number,
  args: unknown[],
  repeats: boolean
) {
  const id = nextId++;
  const wait = Math.max(0, Number(delay) || 0);
  const timer: Timer = {
    due: now() + wait,
    // The browser runs no interval faster than this.
    ...(repeats && { every: Math.max(4, wait) }),
    call: () => (handler as (...args: unknown[]) => void)(...args),
    native: 0,
  };

  timers.set(id, timer);
  arm(id, timer);

  return id;
}

function removeTimer(id: number, clear: (id: number) => void) {
  const timer = timers.get(id);

  if (timer) {
    native.clearTimeout(timer.native);
    timers.delete(id);
  } else {
    clear(id);
  }
}

function runIdle(id: number) {
  const { call, native: nativeId } = idle.get(id);

  idle.delete(id);
  native.cancelIdleCallback(nativeId);
  run(call);
}

/** Counts something as running, until the function that it gives is called. */
function begin() {
  let isRunning = true;

  running++;

  return () => {
    if (isRunning) {
      isRunning = false;
      running--;
      work++;
    }
  };
}

/** Makes a method that gives a promise count as running until that settles. */
function trackMethod(owner: object, name: string) {
  const original = owner[name] as (...args: unknown[]) => Promise<unknown>;

  owner[name] = function (...args: unknown[]) {
    return original.apply(this, args).finally(begin());
  };
}

const isVideoAtWork = (video: HTMLMediaElement) =>
  video.seeking ||
  (!video.paused && !video.ended) ||
  (video.networkState === HTMLMediaElement.NETWORK_LOADING &&
    video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA);

const takesRealTime = () => running > 0 || [...videos].some(isVideoAtWork);

async function displayFrame() {
  const before = work;

  await new Promise((resolve) => native.requestAnimationFrame(resolve));
  shownWork = before;
}

/** Lets everything run that waits for no time: promises, messages, tasks. */
async function tasks() {
  const { port1, port2 } = new MessageChannel();

  for (let count = 0; count < 3; count++) {
    await new Promise((resolve) => {
      port1.onmessage = resolve;
      port2.postMessage(null);
    });
  }
  port1.close();
}

/** When each call of `pass` ends: a test can have several at a time. */
const waits = new Set<{ end: number }>();

/**
 * Lets this many milliseconds pass on the clock of the page. It takes no longer
 * than the real time, or than the frames that a display shows in this time when
 * they come late.
 */
export async function pass(ms: number): Promise<void> {
  const wait = { end: now() + ms };

  waits.add(wait);
  try {
    await passUntil(wait.end, ms);
  } finally {
    waits.delete(wait);
  }
}

async function passUntil(end: number, ms: number) {
  const lastCount = frameCount + Math.floor(ms / FRAME_MS);
  let displayFrames = Math.floor(ms / FRAME_MS);
  let shown: Promise<void> | undefined;
  let checks = 2;

  for (;;) {
    await tasks();

    if (takesRealTime()) {
      if (now() >= end && displayFrames <= 0) {
        return;
      }
      shown ??= displayFrame().then(() => {
        displayFrames--;
        shown = undefined;
      });
      // An answer can come long before the next frame.
      await Promise.race([
        shown,
        new Promise((resolve) => native.setTimeout(resolve, 2)),
      ]);
      continue;
    }

    const frameAt = frames.size
      ? Math.max(now(), lastFrame + FRAME_MS)
      : Infinity;
    const [id, timer] = [...timers].reduce(
      (first, other) => (other[1].due < first[1].due ? other : first),
      [0, { due: Infinity }] as [number, Pick<Timer, 'due'>]
    );
    const next = Math.min(frameAt, timer.due);

    if (idle.size && next > now()) {
      runIdle(idle.keys().next().value);
      continue;
    }
    const firstEnd = Math.min(...[...waits].map((wait) => wait.end));

    if (next <= firstEnd || (frames.size && frameCount < lastCount)) {
      skipped += Math.max(0, next - now());
      if (timer.due <= frameAt) {
        runTimer(id);
      } else {
        runFrame();
      }
      continue;
    }

    skipped += Math.max(0, firstEnd - now());
    if (now() < end) {
      // The test goes on where another call ends.
      continue;
    }
    // The browser reports a new size of an element with a frame of its own. A
    // page that draws in every frame never comes to rest.
    if (work !== shownWork && checks > 0) {
      checks--;
      await displayFrame();
      continue;
    }
    timers.forEach((waiting, waitingId) => arm(waitingId, waiting));

    return;
  }
}

function install() {
  Object.assign(window, {
    setTimeout: (handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      addTimer(handler, delay, args, false),
    setInterval: (handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      addTimer(handler, delay, args, true),
    clearTimeout: (id: number) => removeTimer(id, native.clearTimeout),
    clearInterval: (id: number) => removeTimer(id, native.clearInterval),
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = nextId++;

      if (!frames.size) {
        const own = frames;

        // For the time outside of `pass`, which runs the frame earlier.
        native.requestAnimationFrame(() => own === frames && runFrame());
      }
      frames.set(id, callback);

      return id;
    },
    cancelAnimationFrame: (id: number) => {
      if (!frames.delete(id) && !present.delete(id)) {
        native.cancelAnimationFrame(id);
      }
    },
  });
  performance.now = now;
  Date.now = () => Math.floor(native.dateNow() + skipped);

  trackMethod(window, 'fetch');
  trackMethod(window, 'createImageBitmap');
  for (const name of ['arrayBuffer', 'blob', 'json', 'text']) {
    trackMethod(Response.prototype, name);
  }
  for (const name of ['compile', 'instantiate', 'instantiateStreaming']) {
    trackMethod(WebAssembly, name);
  }

  const { send } = XMLHttpRequest.prototype;

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('loadend', begin(), { once: true });
    send.apply(this, args);
  };

  const { play, load } = HTMLMediaElement.prototype;
  const source = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    'src'
  );

  HTMLMediaElement.prototype.play = function () {
    videos.add(this);
    return play.call(this);
  };
  HTMLMediaElement.prototype.load = function () {
    videos.add(this);
    load.call(this);
  };
  Object.defineProperty(HTMLMediaElement.prototype, 'src', {
    ...source,
    set(value) {
      videos.add(this);
      source.set.call(this, value);
    },
  });

  // A request to a worker has an id, and its answer has the same one.
  const { postMessage, terminate } = Worker.prototype;
  const requests = new WeakMap<Worker, Map<unknown, () => void>>();
  const endAll = (worker: Worker) => {
    requests.get(worker)?.forEach((end) => end());
    requests.delete(worker);
  };

  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.id !== undefined) {
      if (!requests.has(this)) {
        requests.set(this, new Map());
        this.addEventListener('message', ({ data }) => {
          requests.get(this)?.get(data?.id)?.();
          requests.get(this)?.delete(data?.id);
        });
        this.addEventListener('error', () => endAll(this));
      }
      requests.get(this).set(message.id, begin());
    }
    postMessage.call(this, message, ...rest);
  };
  Worker.prototype.terminate = function () {
    endAll(this);
    terminate.call(this);
  };

  if (native.requestIdleCallback) {
    window.requestIdleCallback = (callback, options) => {
      const id = nextId++;

      idle.set(id, {
        call: () => callback({ didTimeout: false, timeRemaining: () => 50 }),
        native: native.requestIdleCallback(() => runIdle(id), options),
      });

      return id;
    };
    window.cancelIdleCallback = (id) => {
      native.cancelIdleCallback(idle.get(id)?.native ?? id);
      idle.delete(id);
    };
  }

  const { scheduler } = window as { scheduler?: object };

  if (scheduler) {
    trackMethod(scheduler, 'postTask');
  }
}

install();
