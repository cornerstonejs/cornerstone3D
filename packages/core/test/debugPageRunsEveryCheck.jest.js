/**
 * The device check at /debug has no time limit for a run: the page of
 * examples/debug/debugPage.ts starts every check that applies, whatever the
 * time spent, and only each check has a limit of its own. The checks here are
 * fakes that move the page's clock, so a run of an hour takes no time.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

const mockChecks = [];

jest.mock('@cornerstonejs/core', () => ({ version: '6.0.0-beta.31' }));
jest.mock('../../../utils/demo/helpers', () => ({
  setTitleAndDescription: () => {},
}));
jest.mock('../examples/debug/cornerstoneChecks', () => ({
  markWords: () => '',
  setCpuAsked: () => {},
  setScenarioRunId: () => {},
}));
jest.mock('../examples/debug/gl', () => ({ releaseProbeGl: () => {} }));
jest.mock('../examples/debug/memoryChecks', () => ({
  startPageMemoryMeasurement: () => {},
}));
jest.mock('../examples/debug/frameRate', () => ({
  sampleFrameBand: async () => '75+',
}));
jest.mock('../examples/debug/checks', () => ({
  CHECKS: mockChecks,
  GROUPS: jest.requireActual('../examples/debug/shared/reportFormat').GROUPS,
  checkById: (id) => mockChecks.find((check) => check.id === id),
  checksOf: ({ phone }) =>
    mockChecks.filter((check) => !(phone && check.notOnPhones)),
}));

const RUN_KEY = 'cs3dDebug:latestRun';
const THIN_CT = 'cs.scenario.thinCtMpr';
const TMTV = 'cs.scenario.tmtv';
const SURFACE = 'cs.surface';

/** The time the page reads, in ms: only the fake checks move it. */
let clock = 0;
/** The checks that started, in order. */
let started = [];
/** How long each fake check takes, in ms; `hangs` never answers. */
let takes = {};
let format;

/** A result every check can have, in the words of the runner for a stop. */
const stopOf = (id) => {
  const { title } = format.CATALOG.find((entry) => entry.id === id);

  return {
    id,
    status: 'failed',
    summary: 'stopped: TimeoutError',
    ms: 0,
    warnings: [`${title} stopped: TimeoutError`],
  };
};
const heavySkip = {
  id: THIN_CT,
  status: 'skipped',
  summary: 'heavy test unchecked',
  ms: 0,
};
const timeSkip = (id, words) => ({
  id,
  status: 'skipped',
  summary: `out of time (${words})`,
  ms: 0,
});
const idsOf = (phone = false) =>
  format.catalogOf({ phone }).map(({ id }) => id);
const savedRun = () => JSON.parse(localStorage.getItem(RUN_KEY));

/** Keeps a run as a page of this version did, with these results. */
function keepRun({ results: given, options, ...rest }) {
  const { ALL_SCENARIOS, CHECK_VERSION, SERIES } = jest.requireActual(
    '../examples/renderingCheck/scenarios'
  );
  const scenes = format.sceneCatalogOf(ALL_SCENARIOS, SERIES);
  // Each result as the page keeps it, its keys in the same order.
  const results = Object.fromEntries(
    Object.entries(given).map(([id, result]) => [
      id,
      { id, ...format.checkResultOf(id, result, scenes) },
    ])
  );

  localStorage.setItem(
    RUN_KEY,
    JSON.stringify({
      kind: 'cornerstone-debug-run',
      schema: 3,
      runId: 'b5de3c2c6e0a',
      startedAt: '2026-12-23T10:00:00.000Z',
      day: '2026-12-23',
      cornerstone: '6.0.0-beta.31',
      checkVersion: CHECK_VERSION,
      options: { heavy: true, phone: false, cpu: false, ...options },
      results,
      spentMs: Object.values(results).reduce((sum, { ms }) => sum + ms, 0),
      reloads: 0,
      interrupted: [],
      wakeLock: 'no (not supported)',
      errors: [],
      ...rest,
    })
  );
}

/** Results of the checks before `id`, which took `ms` together. */
function resultsBefore(id, ms) {
  const ids = idsOf();
  const before = ids.slice(0, ids.indexOf(id));

  return Object.fromEntries(
    before.map((other, index) => [
      other,
      { ...stopOf(other), ms: index === 0 ? ms : 0 },
    ])
  );
}

/** A report as the docs site's function checks it: it throws for another. */
function strictly(report) {
  const { ALL_SCENARIOS, SERIES } = jest.requireActual(
    '../examples/renderingCheck/scenarios'
  );

  return format.cleanReport(
    structuredClone(report),
    'strict',
    format.sceneCatalogOf(ALL_SCENARIOS, SERIES)
  );
}

/** Opens the page at this address, as a new load of the tab. */
async function openPage(search = '') {
  history.replaceState(null, '', `/debug${search}`);
  document.body.innerHTML = '<div id="content"></div>';
  delete document.body.dataset.debugCheck;

  let page;

  jest.isolateModules(() => {
    page = require('../examples/debug/debugPage');
  });

  await page.runDebugPage();
}

/** Lets the page go on until it says it is in this state. */
async function until(state) {
  for (let i = 0; i < 2000; i++) {
    if (document.body.dataset.debugCheck === state) {
      return;
    }

    await jest.advanceTimersByTimeAsync(0);
  }

  throw new Error(`the page is ${document.body.dataset.debugCheck}`);
}

/** Starts the check by hand and waits for its end. */
async function startAndFinish() {
  document.getElementById('dbg-start').click();
  await until('done');
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-23T10:30:00Z') });
  format = jest.requireActual('../examples/debug/shared/reportFormat');
  clock = 0;
  started = [];
  takes = {};
  mockChecks.length = 0;
  mockChecks.push(
    ...format.CATALOG.map((entry) => ({
      ...entry,
      timeoutMs: 5000,
      run: async (context) => {
        started.push(entry.id);

        if (takes[entry.id] === 'hangs') {
          return new Promise(() => {});
        }

        // A check that watches its own limit finds it whole at its start.
        expect(context.timeLeft()).toBe(5000);
        clock += takes[entry.id] ?? 0;

        throw Object.assign(new Error(), { name: 'TimeoutError' });
      },
    }))
  );
  jest.spyOn(performance, 'now').mockImplementation(() => clock);
  Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  sessionStorage.clear();
  // One tab, whose locks are free.
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name, _options, callback) => callback({}),
      query: async () => ({ held: [] }),
    },
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  delete navigator.locks;
  delete Element.prototype.scrollIntoView;
});

describe('a run of the device check', () => {
  it.each(['', '?budget=1', '?budget=20&heavy=1'])(
    'starts the heavy test after 131.38 s of other checks (%s)',
    async (search) => {
      // The submission of 6.0.0-beta.30 that skipped it with 1 min 49 s left.
      takes = { [TMTV]: 68_937, [SURFACE]: 62_443 };
      await openPage(search);
      await startAndFinish();

      expect(started).toEqual(idsOf());

      const run = savedRun();

      expect(run.spentMs).toBe(131_380);
      expect(run.options).toEqual({ heavy: true, phone: false, cpu: false });
      expect(run.results[THIN_CT].summary).toBe('stopped: TimeoutError');
      expect(document.getElementById('dbg-banner').textContent).toContain(
        'Done in 2 min 11 s.'
      );
      expect(document.getElementById('dbg-markdown').value).not.toMatch(
        /out of time|run shortened/
      );
    }
  );

  it('starts every check but the unticked heavy test, an hour in', async () => {
    takes = { 'device.browser': 3_600_000 };
    await openPage('?budget=60&heavy=0');
    await startAndFinish();

    expect(started).toEqual(idsOf().filter((id) => id !== THIN_CT));
    expect(savedRun().results[THIN_CT]).toEqual(heavySkip);
  });

  it('stops only the check that hangs, at its own limit', async () => {
    takes = { 'device.browser': 600_000, 'cs.init': 'hangs' };
    await openPage();
    document.getElementById('dbg-start').click();

    while (!started.includes('cs.init')) {
      await jest.advanceTimersByTimeAsync(0);
    }

    // The page says how far the run is, and that it goes on to the end.
    const ids = idsOf();

    expect(document.getElementById('dbg-now').textContent).toContain(
      `Now: Cornerstone init. ${ids.indexOf('cs.init')} of ${ids.length} checks done in 10 min 0 s. Runs until all are done.`
    );

    await jest.advanceTimersByTimeAsync(6999);
    expect(started.at(-1)).toBe('cs.init');
    await jest.advanceTimersByTimeAsync(1);
    await until('done');

    expect(started).toEqual(ids);
    expect(savedRun().results['cs.init']).toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/^stopped: /),
    });
  });
});

describe('a run that goes on after a reload', () => {
  const goOn = async () => {
    await until('paused');
    document.getElementById('dbg-continue').click();
    await until('done');
  };

  it('starts the checks left, whatever its budget and the time spent', async () => {
    // A page with the limit saved this run while its first check overran.
    keepRun({
      options: { budgetSeconds: 1 },
      results: {
        'device.browser': { ...stopOf('device.browser'), ms: 900_000 },
      },
    });
    await openPage('?budget=1');
    await goOn();

    expect(started).toEqual(idsOf().slice(1));
    expect(savedRun().options).toEqual({
      heavy: true,
      phone: false,
      cpu: false,
    });
    expect(savedRun().results['device.browser'].ms).toBe(900_000);
  });

  it('keeps the time spent past the old limit when the page reloads again', async () => {
    keepRun({
      results: resultsBefore(THIN_CT, 900_000),
      current: { id: THIN_CT, startedAt: '2026-12-23T10:29:59.000Z' },
    });
    await openPage();
    await goOn();

    // The heavy test was running: a device limit, then the check after it.
    expect(started).toEqual(['memory']);
    expect(savedRun().results[THIN_CT].status).toBe('limit');
    expect(savedRun().spentMs).toBe(901_000);
  });

  it('runs only the checks skipped for time, and keeps a crash and every result', async () => {
    // 200 s before TMTV: 40 s left of 240, less than its 45 s. PolySeg fit.
    const before = resultsBefore(TMTV, 200_000);
    const errors = [
      { check: 'page', kind: 'warn', code: 'texture error', count: 1 },
      { check: SURFACE, kind: 'uncaught', code: 'TypeError', count: 1 },
    ];

    keepRun({
      results: {
        ...before,
        [TMTV]: timeSkip(TMTV, 'needs ~45.0 s, 40.0 s left'),
        [SURFACE]: { ...stopOf(SURFACE), ms: 2000 },
        [THIN_CT]: timeSkip(THIN_CT, 'needs ~2 min 0 s, 38.0 s left'),
      },
      errors,
      // The page went in this check: it is recorded, not run once more.
      current: { id: 'memory', startedAt: '2026-12-23T10:29:59.000Z' },
    });
    await openPage();
    await until('paused');

    expect(new Set(Object.keys(savedRun().results))).toEqual(
      new Set([...Object.keys(before), SURFACE, 'memory'])
    );
    expect(savedRun()).toMatchObject({
      spentMs: 203_000,
      reloads: 1,
      interrupted: ['memory'],
      errors,
    });
    expect(savedRun().results.memory.summary).toBe(
      'page reloaded during check'
    );

    // The page goes again, in the first check it went back to.
    takes = { [TMTV]: 'hangs' };
    document.getElementById('dbg-continue').click();

    while (!started.includes(TMTV)) {
      await jest.advanceTimersByTimeAsync(0);
    }

    jest.clearAllTimers();
    await openPage();
    await goOn();

    expect(started).toEqual([TMTV, THIN_CT]);
    expect(savedRun().interrupted).toEqual(['memory', TMTV]);
    expect(savedRun().results[TMTV].status).toBe('limit');
    expect(savedRun().results[SURFACE].ms).toBe(2000);

    // The function takes the finished report as it is.
    const { report } = window.cs3dDebug;

    expect(Object.keys(report.results)).toEqual(idsOf());
    expect(strictly(report)).toEqual(report);
    expect(document.getElementById('dbg-markdown').value).not.toMatch(
      /out of time/
    );
  });
});

describe('a finished run of a page that had a limit', () => {
  it('is shown as it was, with its budget and its skips for time', async () => {
    // As 6.0.0-beta.30 left it: the default limit, 131.38 s spent.
    const results = {
      ...resultsBefore(THIN_CT, 131_380),
      [THIN_CT]: timeSkip(THIN_CT, 'needs ~2 min 0 s, 1 min 49 s left'),
      memory: stopOf('memory'),
    };

    keepRun({
      results,
      cornerstone: '6.0.0-beta.30',
      finishedAt: '2026-12-23T10:03:00.000Z',
    });

    const saved = localStorage.getItem(RUN_KEY);

    await openPage();
    await until('done');

    expect(started).toEqual([]);
    expect(localStorage.getItem(RUN_KEY)).toBe(saved);
    expect(document.getElementById('dbg-markdown').value).toContain(
      'out of time (needs ~2 min 0 s, 1 min 49 s left)'
    );
  });

  it('is shown with the budget of its address', async () => {
    const ids = idsOf();
    const left = (id) =>
      timeSkip(
        id,
        `needs ~${format.duration(format.PAST_TIME_LIMIT.estimatesMs[id])}, 0 ms left`
      );
    const results = Object.fromEntries(ids.map((id) => [id, left(id)]));

    results['device.browser'] = { ...stopOf('device.browser'), ms: 9000 };
    results[THIN_CT] = heavySkip;
    results.memory = stopOf('memory');
    keepRun({
      results,
      options: { heavy: false, budgetSeconds: 5 },
      finishedAt: '2026-12-23T10:03:00.000Z',
    });
    await openPage();
    await until('done');

    expect(started).toEqual([]);
    expect(document.getElementById('dbg-markdown').value).toContain(
      'run shortened to 5 s'
    );
  });
});
