import {
  cache,
  Enums,
  imageLoader,
  imageRetrievalPoolManager,
} from '@cornerstonejs/core';
import createImage from '../imageLoader/createImage';
import { getOptions, setOptions } from '../imageLoader/internal/options';
import loadImage from '../imageLoader/wadors/loadImage';
import type { CornerstoneWadoRsLoaderOptions } from '../imageLoader/wadors/loadImage';

// The downloads are the subject, so the frame is not decoded.
jest.mock('../imageLoader/createImage', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const { Interaction, Prefetch } = Enums.RequestType;
const HTJ2K = '1.2.840.10008.1.2.4.202';
const limits = { ...imageRetrievalPoolManager.maxNumRequests };
const hooks = { ...getOptions() };

/** A request that the loader sent. It is open until the test ends it. */
interface Download {
  url: string;
  isOpen: boolean;
  /** Gives the headers and the first part of the body. */
  sendPart: () => void;
  /** Gives the rest of the body. */
  complete: () => void;
  /** Answers with an HTTP error. */
  refuse: (status: number) => void;
  /** Loses the connection. */
  breakOff: () => void;
}

let downloads: Download[];

/** What the server answers, in the two parts in which it arrives. */
let answer: { contentType: string; parts: Uint8Array[] };

const wholeBody = () =>
  Uint8Array.from(answer.parts.flatMap((part) => Array.from(part)));

const openDownloads = () => downloads.filter(({ isOpen }) => isOpen);

/** The errors that a browser reports when a listener throws. */
let reported: unknown[];

/** An XMLHttpRequest with the states and events that the standard gives it. */
class TestXhr implements Download {
  url: string;
  isOpen = false;
  readyState = 0;
  status = 0;
  responseType = '';
  response: ArrayBuffer | null = null;
  onloadstart?: (event: Event) => void;
  onreadystatechange?: (event: Event) => void;
  onprogress?: (event: Event) => void;
  onerror?: (event: Event) => void;
  onabort?: (event: Event) => void;
  onloadend?: (event: Event) => void;

  private listeners: [type: string, listener: (event: Event) => void][] = [];

  open(_method: string, url: string) {
    this.url = url;
    if (this.readyState !== 1) {
      this.readyState = 1;
      this.fire('readystatechange');
    }
  }
  addEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.push([type, listener]);
  }
  setRequestHeader(_name: string, value: string) {
    if (/[\r\n]/.test(value)) {
      throw new SyntaxError('not a header value');
    }
  }
  getResponseHeader() {
    return answer.contentType;
  }
  send() {
    if (this.readyState !== 1) {
      throw new Error('not open');
    }
    this.isOpen = true;
    downloads.push(this);
    this.fire('loadstart');
  }
  abort() {
    if (this.isOpen) {
      this.end('abort');
    }
    // One that is complete goes back to the start, and no event tells it.
    if (this.readyState === 4) {
      this.readyState = 0;
      this.status = 0;
      this.response = null;
    }
  }

  sendPart() {
    this.readyState = 3;
    this.fire('readystatechange');
    this.fire('progress');
  }
  complete() {
    this.response = wholeBody().buffer;
    this.end('load', 200);
  }
  refuse(status: number) {
    this.end('load', status);
  }
  breakOff() {
    this.end('error');
  }

  private end(type: string, status = 0) {
    this.isOpen = false;
    this.status = status;
    this.readyState = 4;
    for (const name of ['readystatechange', type, 'loadend']) {
      this.fire(name);
      // A listener aborted it or sent it again.
      if (this.readyState !== 4) {
        return;
      }
    }
  }
  /** The application adds its listeners before the loader sets its handlers. */
  private fire(type: string) {
    const event = new Event(type, { cancelable: true });
    let isStopped = false;

    Object.defineProperty(event, 'target', { value: this });
    event.stopImmediatePropagation = () => {
      isStopped = true;
    };
    for (const listener of [
      ...this.listeners.flatMap(([name, own]) => (name === type ? [own] : [])),
      this[`on${type}`],
    ]) {
      try {
        if (!isStopped) {
          listener?.(event);
        }
      } catch (error) {
        reported.push(error);
      }
    }
  }
}

/** A `fetch` whose headers and body come when the test sends them. */
function testFetch(url: string, { headers }: { headers: object }) {
  type Piece = { done: boolean; value?: Uint8Array };
  const pieces: Piece[] = [];
  let failure: Error;
  let wake: () => void = () => undefined;
  const changed = async (isThere: () => boolean) => {
    while (!isThere() && !failure) {
      await new Promise<void>((resolve) => (wake = resolve));
    }
    if (!isThere()) {
      throw failure;
    }
  };
  const isRange = 'Range' in headers;
  let status = 0;

  const send = (done: boolean, ...values: Uint8Array[]) => {
    status ||= isRange ? 206 : 200;
    values.forEach((value) => pieces.push({ done: false, value }));
    if (done) {
      download.isOpen = false;
      pieces.push({ done: true });
    }
    wake();
  };
  let rest = [...answer.parts];
  const download: Download = {
    url,
    isOpen: true,
    sendPart: () => {
      send(false, rest[0]);
      rest = rest.slice(1);
    },
    complete: () => send(true, ...rest),
    refuse: (error) => {
      status = error;
      send(true);
    },
    breakOff: () => {
      download.isOpen = false;
      failure = new Error('connection lost');
      wake();
    },
  };

  downloads.push(download);

  return changed(() => status > 0).then(() => ({
    status,
    headers: {
      // Without a length, only the end of the body tells that it is complete.
      get: (name: string) =>
        name === 'content-type' ? answer.contentType : null,
    },
    arrayBuffer: async () => {
      await changed(() => pieces.at(-1).done);
      return wholeBody().buffer;
    },
    body: {
      getReader: () => ({
        read: async () => {
          await changed(() => pieces.length > 0);
          return pieces.shift();
        },
      }),
    },
  }));
}

/** The kinds of request that the loader makes, by the options that ask for them. */
const KINDS = {
  XHR: undefined,
  stream: { streaming: true, initialChunkSize: 100, chunkSize: 100 },
  'byte range': { rangeIndex: -1 },
};
type Kind = keyof typeof KINDS;
const everyKind = Object.keys(KINDS) as Kind[];
let server = 'server';
const imageIdOf = (name: string) => `wadors:https://${server}/${name}/frames/1`;
const nameOf = ({ url }: Download) => url.split('/')[3];
const names = () => downloads.map(nameOf);

/** Asks for an image as a background load does. */
function load(name: string, kind: Kind, options: Record<string, unknown> = {}) {
  const { promise } = loadImage(imageIdOf(name), {
    requestType: Prefetch,
    retrieveOptions: KINDS[kind],
    ...options,
  } as CornerstoneWadoRsLoaderOptions);
  const result = { state: 'waiting', error: undefined };

  promise.then(
    () => (result.state = 'loaded'),
    (error) => Object.assign(result, { state: 'failed', error })
  );

  return result;
}

/** Lets what follows an answer run: the hooks, the decode, the next request. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve));
  }
}

const setLimit = (limit: number, type = Prefetch) =>
  imageRetrievalPoolManager.setMaxSimultaneousRequests(type, limit);

const originalFetch = globalThis.fetch;
const OriginalXhr = globalThis.XMLHttpRequest;

beforeEach(() => {
  downloads = [];
  reported = [];
  answer = {
    contentType: `application/octet-stream; transfer-syntax=${HTJ2K}`,
    parts: [new Uint8Array(500), new Uint8Array(500)],
  };
  globalThis.fetch = testFetch as unknown as typeof fetch;
  globalThis.XMLHttpRequest = TestXhr as unknown as typeof XMLHttpRequest;
  (createImage as jest.Mock).mockImplementation(async (imageId) => ({
    imageId,
    sizeInBytes: 1,
    voxelManager: {},
  }));
});

afterEach(async () => {
  // A test that failed can leave some open or waiting.
  Object.keys(limits).forEach((type) =>
    imageRetrievalPoolManager.clearRequestStack(type)
  );
  openDownloads().forEach((download) => download.complete());
  await settle();
  Object.assign(imageRetrievalPoolManager.maxNumRequests, limits);
  Object.keys(getOptions()).forEach((hook) => delete getOptions()[hook]);
  setOptions(hooks);
  imageLoader.unregisterAllImageLoaders();
  cache.purgeCache();
  globalThis.fetch = originalFetch;
  globalThis.XMLHttpRequest = OriginalXhr;
  jest.resetAllMocks();
});

describe.each(everyKind)('the limit of the retrieval pool, %s', (kind) => {
  // All of them were sent at once, whatever the limit.
  it('is never passed, and every image is downloaded once', async () => {
    setLimit(3);
    const series = Array.from({ length: 12 }, (_, i) => `slice-${i}`);
    const results = series.map((name) => load(name, kind));
    let most = 0;

    await settle();
    // The last one that was sent ends first, so they end in another order.
    for (let i = 0; i < series.length; i++) {
      most = Math.max(most, openDownloads().length);
      openDownloads().at(-1).complete();
      await settle();
    }

    expect(most).toBe(3);
    expect(names()).toEqual(series);
    expect(results.map(({ state }) => state)).toEqual(
      series.map(() => 'loaded')
    );
  });

  it('counts a download until its last byte', async () => {
    setLimit(1);
    load('first', kind);
    load('second', kind);
    await settle();

    downloads[0].sendPart();
    await settle();
    expect(names()).toEqual(['first']);

    downloads[0].complete();
    await settle();
    expect(names()).toEqual(['first', 'second']);
  });

  // The pool of the decode workers counts it.
  it('does not count the decode', async () => {
    (createImage as jest.Mock).mockReturnValue(new Promise(() => undefined));
    setLimit(1);
    const first = load('first', kind);
    load('second', kind);
    await settle();

    downloads[0].complete();
    await settle();

    expect(first.state).toBe('waiting');
    expect(names()).toEqual(['first', 'second']);
  });
});

type Hook = (...args: never[]) => unknown;

/** Runs when the response is complete, before the loader sees it. */
const onComplete =
  (react: (xhr: TestXhr, event: Event) => void) => (xhr: TestXhr) =>
    xhr.addEventListener('readystatechange', (event) => {
      if (xhr.readyState === 4) {
        react(xhr, event);
      }
    });

/** An application answers a refused request with a new token. */
const sendAgain = (xhr: TestXhr) => {
  if (xhr.status === 401) {
    xhr.open('get', xhr.url);
    xhr.send();
  }
};

describe('a request that the application sends again', () => {
  it.each([
    [
      'in its hook',
      {
        onreadystatechange: ({ target }: { target: TestXhr }) =>
          sendAgain(target),
      },
    ],
    ['in its own listener', { beforeSend: onComplete(sendAgain) }],
  ])('keeps its place and gives the image: %s', async (_, hooks) => {
    setLimit(1);
    failOnce(hooks);
    const first = load('first', 'XHR');
    load('second', 'XHR');
    await settle();

    downloads[0].refuse(401);
    await settle();
    expect(first.state).toBe('waiting');
    expect(names()).toEqual(['first', 'first']);

    downloads[1].complete();
    await settle();
    expect(first.state).toBe('loaded');
    expect(names()).toEqual(['first', 'first', 'second']);
  });
});

/** A way in which a request can end without an image. */
type Failure = [
  what: string,
  kinds: Kind[],
  how: {
    /** Fail once, so for the request that has to end. */
    hooks?: Record<string, Hook>;
    decode?: () => Promise<never>;
    options?: Record<string, unknown>;
    /** What happens to the download. Without it, none is started. */
    download?: (download: Download) => void;
  },
];
const throws = () => {
  throw new Error('failed on purpose');
};
const rejects = async () => throws();
const complete = (download: Download) => download.complete();
const refuse = (download: Download) => download.refuse(500);

const failures: Failure[] = [
  ['the server answers with an error', everyKind, { download: refuse }],
  [
    'the connection is lost before the answer',
    everyKind,
    { download: (download) => download.breakOff() },
  ],
  [
    'the connection is lost half way',
    everyKind,
    {
      download: (download) => {
        download.sendPart();
        download.breakOff();
      },
    },
  ],
  [
    'the application aborts it',
    ['XHR'],
    { download: (download) => (download as TestXhr).abort() },
  ],
  [
    'a hook aborts it when it is complete',
    ['XHR'],
    {
      hooks: {
        onreadystatechange: ({ target }: { target: TestXhr }) => target.abort(),
      },
      download: refuse,
    },
  ],
  [
    'a listener of the application aborts it when it is complete',
    ['XHR'],
    {
      hooks: { beforeSend: onComplete((xhr) => xhr.abort()) },
      download: refuse,
    },
  ],
  [
    'the frame cannot be decoded',
    everyKind,
    { decode: rejects, download: complete },
  ],
  ['beforeSend throws', everyKind, { hooks: { beforeSend: throws } }],
  ['beforeSend rejects', everyKind, { hooks: { beforeSend: rejects } }],
  [
    'the browser refuses a header',
    ['XHR'],
    { hooks: { beforeSend: () => ({ Token: 'a\nb' }) } },
  ],
  ['open throws', ['XHR'], { hooks: { open: throws } }],
  ['open does not open it', ['XHR'], { hooks: { open: () => undefined } }],
  [
    'an option that is a function throws',
    ['stream', 'byte range'],
    { options: { chunkSize: throws } },
  ],
  [
    'errorInterceptor throws',
    everyKind,
    { hooks: { errorInterceptor: throws }, download: refuse },
  ],
  [
    'onreadystatechange throws',
    ['XHR'],
    { hooks: { onreadystatechange: throws }, download: refuse },
  ],
  [
    'beforeProcessing throws',
    ['XHR'],
    { hooks: { beforeProcessing: throws }, download: complete },
  ],
  [
    'beforeProcessing rejects',
    ['XHR'],
    { hooks: { beforeProcessing: rejects }, download: complete },
  ],
];

/** Lets hooks of the application do something else at their first call. */
function failOnce(broken: Record<string, Hook> = {}) {
  Object.entries(broken).forEach(([name, hook]) =>
    setOptions({
      [name]: jest.fn(getOptions()[name]).mockImplementationOnce(hook),
    })
  );
}

// A place that is lost stops all downloads once it is the last one, and a place
// that is given back twice lets too many run.
describe('a download that ends without an image gives back one place', () => {
  it.each(
    failures.flatMap(([what, kinds, how]) =>
      kinds.map((kind) => [what, kind, how] as const)
    )
  )('when %s: %s', async (_, kind, { hooks, decode, options, download }) => {
    setLimit(1);
    failOnce(hooks);
    if (decode) {
      const createOthers = (createImage as jest.Mock).getMockImplementation();
      (createImage as jest.Mock).mockImplementation((imageId) =>
        imageId === imageIdOf('failed') ? decode() : createOthers(imageId)
      );
    }
    const failed = load('failed', kind, {
      retrieveOptions: { ...KINDS[kind], ...options },
    });
    const next = ['a', 'b', 'c'].map((name) => load(name, kind));
    await settle();

    if (download) {
      expect(names()).toEqual(['failed']);
      download(downloads[0]);
      await settle();
    }

    expect(failed).toEqual({ state: 'failed', error: expect.anything() });
    for (const name of ['a', 'b', 'c']) {
      expect(openDownloads().map(nameOf)).toEqual([name]);
      openDownloads()[0].complete();
      await settle();
    }
    expect(next.map(({ state }) => state)).toEqual(next.map(() => 'loaded'));
  });

  it('when onreadystatechange throws, and the image still loads', async () => {
    setLimit(1);
    failOnce({ onreadystatechange: throws });
    const first = load('first', 'XHR');
    load('second', 'XHR');
    await settle();

    downloads[0].complete();
    await settle();

    expect(first.state).toBe('loaded');
    expect(names()).toEqual(['first', 'second']);
    // The browser still reports it, as for any listener.
    expect(reported).toHaveLength(1);
  });

  it('when a listener keeps the response from the loader, which loads', async () => {
    setLimit(1);
    failOnce({
      beforeSend: onComplete((_, event) => event.stopImmediatePropagation()),
    });
    const first = load('first', 'XHR');
    load('second', 'XHR');
    await settle();

    downloads[0].complete();
    await settle();

    expect(first.state).toBe('loaded');
    expect(names()).toEqual(['first', 'second']);
  });

  // The frame is there and does not decode, so nobody reads the stream to its
  // end, and the server still sends what follows the frame.
  it('with its last byte, when the loader gave up before', async () => {
    const bytes = (text: string) => new TextEncoder().encode(text);

    answer = {
      contentType: 'multipart/related; boundary=part',
      parts: [bytes('--part\r\n\r\nframe\r\n--part--'), bytes('\r\n')],
    };
    setLimit(1);
    (createImage as jest.Mock).mockImplementationOnce(rejects);
    const first = load('first', 'stream', {
      retrieveOptions: { streaming: true, initialChunkSize: 1 },
    });
    load('second', 'stream');
    await settle();

    downloads[0].sendPart();
    await settle();
    expect(first.state).toBe('failed');
    expect(names()).toEqual(['first']);

    downloads[0].complete();
    await settle();
    expect(names()).toEqual(['first', 'second']);
  });

  // A request has no time limit by default, so only the application knows when
  // to give up. An XMLHttpRequest that times out ends like one that is aborted.
  it('when a server never answers, once the application gives up', async () => {
    let request: TestXhr;

    setLimit(1);
    setOptions({
      beforeSend: (xhr) => {
        request ??= xhr as unknown as TestXhr;
      },
    });
    const silent = load('silent', 'XHR');
    load('next', 'XHR');
    await settle();
    expect(names()).toEqual(['silent']);

    request.abort();
    await settle();
    expect(silent.state).toBe('failed');
    expect(names()).toEqual(['silent', 'next']);
  });
});

// Nothing ends a download that a server never answers. As many of them as the
// limit allows stopped all others of their type, until the page was loaded again.
describe('a download that gets no data for a minute', () => {
  const pass = (seconds: number) =>
    jest.advanceTimersByTimeAsync(seconds * 1000);
  const loadAll = (names: string[], kind: Kind = 'XHR') =>
    names.map((name) => load(name, kind));
  const states = (results: { state: string }[]) =>
    results.map(({ state }) => state);

  let tests = 0;

  beforeEach(() => {
    jest.useFakeTimers();
    // The time starts again in each test, and the loader remembers when a server
    // sent data last.
    server = `server-${tests++}`;
    setLimit(2);
  });

  afterEach(async () => {
    imageRetrievalPoolManager.clearRequestStack(Prefetch);
    openDownloads().forEach((download) => download.complete());
    await pass(61);
    jest.useRealTimers();
    server = 'server';
  });

  it.each([
    ['from the start', 'XHR'],
    ['from the start', 'stream'],
    ['from the start', 'byte range'],
    ['in the middle of the body', 'XHR'],
    ['in the middle of the body', 'stream'],
  ] as const)(
    'lets the next one go, and still gives its image: silent %s, %s',
    async (since, kind) => {
      const silent = loadAll(['silent-0', 'silent-1'], kind);
      const next = loadAll(['a', 'b', 'c'], kind);

      await pass(50);
      if (since !== 'from the start') {
        // The data of one counts for both.
        downloads[1].sendPart();
        await pass(50);
      }
      await pass(9);
      expect(names()).toEqual(['silent-0', 'silent-1']);
      await pass(2);
      expect(names()).toEqual(['silent-0', 'silent-1', 'a', 'b']);

      // They have no place to give back when they end after all.
      downloads.slice(0, 2).forEach((download) => download.complete());
      await pass(1);
      expect(states(silent)).toEqual(['loaded', 'loaded']);
      expect(names()).toHaveLength(4);

      while (openDownloads().length) {
        openDownloads()[0].complete();
        await pass(1);
      }
      expect(states(next)).toEqual(['loaded', 'loaded', 'loaded']);
      expect(jest.getTimerCount()).toBe(0);
    }
  );

  // On a slow line nothing ends for minutes. With HTTP/2 about a hundred share
  // one connection, and the server can send one after the other.
  it.each(['XHR', 'stream'] as const)(
    'keeps its place while others from its server get data: %s',
    async (kind) => {
      setLimit(10);
      loadAll(
        Array.from({ length: 11 }, (_, i) => `slice-${i}`),
        kind
      );

      for (let i = 0; i < 10; i++) {
        await pass(50);
        downloads[i].sendPart();
      }
      await pass(50);

      expect(downloads).toHaveLength(10);
      expect(openDownloads()).toHaveLength(10);
    }
  );

  // Only downloads that were sent to the same server can be in line behind the
  // one that gets data.
  it.each([
    ['another server sends data', () => 'other', undefined],
    [
      'its hook does not finish, and its server sends data to others',
      () => server,
      (_: unknown, imageId: string) =>
        /silent/.test(imageId) ? new Promise(() => undefined) : undefined,
    ],
  ])('lets the next one go when %s', async (_, sender, beforeSend) => {
    if (beforeSend) {
      setOptions({ beforeSend } as never);
    }
    loadAll(['silent-0', 'silent-1', 'next']);
    loadImage(`wadors:https://${sender()}/shown/frames/1`, {
      requestType: Interaction,
    });
    await pass(0);
    const shown = downloads.at(-1);

    for (let i = 0; i < 5; i++) {
      await pass(11);
      shown.sendPart();
    }
    expect(names()).not.toContain('next');
    await pass(6);
    expect(names()).toContain('next');
  });

  it('has the whole minute after a slow hook', async () => {
    setOptions({
      beforeSend: ((_: unknown, imageId: string) =>
        /silent/.test(imageId)
          ? new Promise((resolve) => setTimeout(resolve, 50000))
          : undefined) as never,
    });
    loadAll(['silent-0', 'silent-1', 'next']);

    await pass(109);
    expect(names()).toEqual(['silent-0', 'silent-1']);
    await pass(2);
    expect(names()).toEqual(['silent-0', 'silent-1', 'next']);
  });

  it('has the whole minute when the application sends it again', async () => {
    setLimit(1);
    failOnce({ beforeSend: onComplete(sendAgain) });
    loadAll(['silent', 'next']);

    await pass(50);
    downloads[0].refuse(401);
    await pass(59);
    expect(names()).toEqual(['silent', 'silent']);
    await pass(2);
    expect(names()).toEqual(['silent', 'silent', 'next']);
  });

  // `fetch` gives the body of a byte range as a whole, so the loader cannot tell
  // a slow line from a silent server before one is complete.
  it('can be a healthy byte range, whose bytes are not seen before its end', async () => {
    loadAll(['a', 'b', 'c', 'd'], 'byte range');

    for (let i = 0; i < 5; i++) {
      await pass(10);
      openDownloads().forEach((download) => download.sendPart());
    }
    // One that is complete counts for the others.
    downloads[0].complete();
    await pass(59);
    expect(names()).toEqual(['a', 'b', 'c']);

    downloads[1].sendPart();
    await pass(2);
    expect(names()).toEqual(['a', 'b', 'c', 'd']);
  });
});

/** Asks for an image through the cache, where consumers share one request. */
function loadAndCache(name: string, options: Record<string, unknown> = {}) {
  const image = imageLoader.loadAndCacheImage(imageIdOf(name), {
    requestType: Prefetch,
    ...options,
  } as never);

  image.catch(() => undefined);
  return image;
}

describe('an image whose request is removed while it waits', () => {
  beforeEach(() => {
    imageLoader.registerImageLoader('wadors', loadImage as never);
  });

  // Applications clear the pool when a study closes. The load never ended: it
  // stayed in the cache, and each later load of the image waited for it.
  it.each([
    [
      'clearRequestStack',
      () => imageRetrievalPoolManager.clearRequestStack(Prefetch),
    ],
    [
      'filterRequests',
      () => imageRetrievalPoolManager.filterRequests(() => false),
    ],
  ])(
    'fails, and is downloaded when it is asked for again: %s',
    async (_, remove) => {
      setLimit(1);
      const first = loadAndCache('first');
      const second = loadAndCache('second');
      await settle();

      remove();

      await expect(second).rejects.toMatchObject({
        name: 'AbortError',
        message: expect.stringContaining(imageIdOf('second')),
      });
      downloads[0].complete();
      expect(await first).toMatchObject({ imageId: imageIdOf('first') });
      expect(names()).toEqual(['first']);

      const again = loadAndCache('second');
      await settle();
      expect(names()).toEqual(['first', 'second']);
      downloads[1].complete();
      expect(await again).toMatchObject({ imageId: imageIdOf('second') });
    }
  );
});

describe('an image whose load is cancelled while its download runs', () => {
  beforeEach(() => {
    imageLoader.registerImageLoader('wadors', loadImage as never);
  });

  it.each([
    [
      'cancelLoadImage',
      () => imageLoader.cancelLoadImage(imageIdOf('cancelled')),
    ],
    ['cancelLoadAll', () => imageLoader.cancelLoadAll()],
    [
      'removeImageLoadObject',
      () => cache.removeImageLoadObject(imageIdOf('cancelled')),
    ],
    ['purgeCache', () => cache.purgeCache()],
  ])('gives back its place at the end of it: %s', async (_, cancel) => {
    setLimit(1);
    loadAndCache('cancelled');
    loadAndCache('next');
    await settle();

    // The loader has no way to end the download.
    cancel();
    await settle();
    expect(names()).toEqual(['cancelled']);

    downloads[0].complete();
    await settle();
    expect(names()).toEqual(['cancelled', 'next']);
  });
});

describe('an image that the user asks for while its request waits', () => {
  const series = Array.from({ length: 8 }, (_, i) => `slice-${i}`);

  beforeEach(() => {
    imageLoader.registerImageLoader('wadors', loadImage as never);
    setLimit(2);
  });

  it.each([
    ['of type interaction', { requestType: Interaction, priority: 5 }],
    // As in the loader, where a request without a type is one of the user.
    ['without a type', { requestType: undefined }],
  ])(
    'passes the background load, and is downloaded once: a request %s',
    async (_, options) => {
      const loads = series.map((name) => loadAndCache(name));
      await settle();
      expect(names()).toEqual(['slice-0', 'slice-1']);

      const shown = loadAndCache('slice-6', options);
      await settle();
      expect(names()).toEqual(['slice-0', 'slice-1', 'slice-6']);

      downloads[2].complete();
      const image = await shown;
      expect(image).toBe(await loads[6]);

      while (openDownloads().length) {
        openDownloads()[0].complete();
        await settle();
      }
      await Promise.all(loads);
      expect(names()).toEqual([
        'slice-0',
        'slice-1',
        'slice-6',
        ...['slice-2', 'slice-3', 'slice-4', 'slice-5', 'slice-7'],
      ]);
    }
  );

  // The requests of the user have an order among each other.
  it('takes the priority of the request of the user', async () => {
    imageRetrievalPoolManager.setMaxSimultaneousRequests(Interaction, 1);
    const ask = (name: string, priority: number) =>
      loadAndCache(name, { requestType: Interaction, priority });

    ask('shown', 5);
    ask('next', 5);
    series.forEach((name) => loadAndCache(name));
    ask('slice-6', 0);
    ask('slice-7', 7);
    await settle();
    expect(names()).toEqual(['shown', 'slice-0', 'slice-1']);

    for (const name of ['shown', 'slice-6', 'next', 'slice-7']) {
      downloads.find((download) => nameOf(download) === name).complete();
      await settle();
    }
    expect(names().slice(3)).toEqual(['slice-6', 'next', 'slice-7']);
  });

  it.each([
    ['another background load asks for it', { requestType: Prefetch }],
    ['nobody says who asks', undefined],
  ])('stays in line when %s', async (_, options) => {
    series.forEach((name) => loadAndCache(name));
    if (options) {
      loadAndCache('slice-6', options);
    } else {
      imageLoader
        .loadAndCacheImage(imageIdOf('slice-6'))
        .catch(() => undefined);
    }
    await settle();

    expect(names()).toEqual(['slice-0', 'slice-1']);
  });

  it('is not asked for again when it runs or is loaded', async () => {
    series.forEach((name) => loadAndCache(name));
    await settle();
    const urgent = { requestType: Interaction, priority: 5 };

    const running = loadAndCache('slice-0', urgent);
    await settle();
    expect(names()).toEqual(['slice-0', 'slice-1']);

    downloads[0].complete();
    await running;
    await loadAndCache('slice-0', urgent);
    await settle();
    expect(names()).toEqual(['slice-0', 'slice-1', 'slice-2']);
  });

  // A progressive load asks for a reduced image first. The full one that the
  // user wants comes after it, so the reduced one has to pass too.
  it('passes with the reduced image that comes before it', async () => {
    const reduced = {
      retrieveOptions: {
        framesPath: '/reduced/',
        imageQualityStatus: Enums.ImageQualityStatus.LOSSY,
      },
    };
    series.forEach((name) => loadAndCache(name, reduced));
    await settle();

    const shown = loadAndCache('slice-6', {
      requestType: Interaction,
      priority: 5,
    });
    await settle();
    expect(downloads.map(({ url }) => url).slice(2)).toEqual([
      'https://server/slice-6/reduced/1',
    ]);

    downloads[2].complete();
    await settle();
    expect(downloads.map(({ url }) => url).slice(3)).toEqual([
      'https://server/slice-6/frames/1',
    ]);
    downloads[3].complete();
    expect(await shown).toMatchObject({
      imageQualityStatus: Enums.ImageQualityStatus.FULL_RESOLUTION,
    });
  });

  // A closed study leaves its requests in the queue, and the same image waits
  // twice when the study is opened again.
  it('comes when it left the cache and was asked for again', async () => {
    series.forEach((name) => loadAndCache(name));
    cache.purgeCache();
    series.forEach((name) => loadAndCache(name));
    await settle();

    const shown = loadAndCache('slice-6', {
      requestType: Interaction,
      priority: 5,
    });
    await settle();
    openDownloads()
      .filter((download) => nameOf(download) === 'slice-6')
      .forEach((download) => download.complete());

    expect(await shown).toBe(cache.getImage(imageIdOf('slice-6')));
  });
});
