/**
 * The check page: the list of tests, their results as they come back from
 * the test tab, and the report. It loads no image and draws nothing itself,
 * so it keeps working when a test tab runs out of memory.
 */
import { setTitleAndDescription } from '../../../../utils/demo/helpers';
import type { DeviceInfo } from './deviceInfo';
import {
  collectDeviceInfo,
  describeDevice,
  prefersLightRun,
} from './deviceInfo';
import { deletePictures } from './pictures';
import type { ActiveScenario, RunState } from './protocol';
import {
  clearRun,
  emptyResult,
  getActive,
  isFresh,
  isOpening,
  isProtocolKey,
  isUnsaved,
  isoTime,
  listen,
  loadResult,
  loadRun,
  markOpening,
  marksOf,
  mayRun,
  newRunId,
  opensNow,
  removeMark,
  saveOwnRun,
  saveResult,
  saveRun,
  testIsLive,
  whenIdle,
} from './protocol';
import type { Report } from './report';
import {
  buildReport,
  isResult,
  issueUrl,
  mailtoUrl,
  optionWords,
  planWords,
  readReportFile,
  reportZip,
  saveFile,
  scenarioLine,
  summaryText,
} from './report';
import { SCENARIOS, downloadOf, voxelMemoryOf } from './scenarios';
import { newAttempt, scenarioUrl } from './urls';

/** A test tab that has not answered for this long, while shown, stopped. */
const SILENT_LIMIT_MS = 90000;
const TAB_NAME = 'cs3dRenderingCheckTests';

const statusText: Record<string, string> = {
  rendered: 'Rendered',
  partial: 'Partly',
  failed: 'Failed',
  stopped: 'Stopped',
  skipped: 'Skipped',
  running: 'Running',
  'not run': 'Not run',
  'not saved': 'Not saved',
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, properties);
  node.append(...children);
  return node;
}

function chip(status: string): HTMLSpanElement {
  return element('span', {
    className: `rc-chip rc-${status}`,
    textContent: statusText[status] ?? status,
  });
}

export async function runCheckPage(): Promise<void> {
  setTitleAndDescription(
    'Cornerstone3D rendering check',
    'Checks whether this device draws medical images with Cornerstone3D. Each test opens in another tab, loads public test data, checks the pictures by itself and measures speed and memory. Nothing leaves this browser until you download the report and send it.'
  );

  const params = new URLSearchParams(location.search);
  const auto = params.get('auto') === '1';
  const light = prefersLightRun();
  // The browser's current run, as stored: every list shows it, also one
  // that another list started.
  let run: RunState | undefined = loadRun();
  let device: DeviceInfo | undefined = run?.device;
  // Whether a test of the current run may be live, as last read: while one
  // is, Run and Start again are off.
  let live = false;

  const page = element('div', { className: 'rc-page' });
  const deviceBox = element(
    'div',
    { className: 'rc-box' },
    element('h2', { textContent: 'This device' }),
    element('div', { className: 'rc-device', textContent: 'Reading...' })
  );
  const cpuOption = element('input', {
    type: 'checkbox',
    id: 'rc-cpu',
    checked: params.get('cpu') === '1' || !!run?.options.cpu,
  });
  const texture3dOption = element('input', {
    type: 'checkbox',
    id: 'rc-texture3d',
    checked: params.get('textureMode') === '3d' || !!run?.options.texture3d,
  });
  const autoOption = element('input', {
    type: 'checkbox',
    id: 'rc-auto',
    checked: auto || !!run?.options.auto,
  });
  const options = element(
    'div',
    { className: 'rc-box rc-options' },
    element('h2', { textContent: 'Options' }),
    element(
      'label',
      {},
      cpuOption,
      'Draw with the CPU instead of the GPU (to compare)'
    ),
    element(
      'label',
      {},
      texture3dOption,
      'Use 3D textures, as Cornerstone 5.x did for MPR (a harder test of the GPU)'
    ),
    element(
      'label',
      {},
      autoOption,
      'Run every test without asking what I saw'
    ),
    element('p', {
      className: 'rc-small',
      textContent: light
        ? 'This looks like a phone or a metered connection, so the heavy tests are not ticked. Tick them on Wi-Fi.'
        : 'The heavy tests download a lot. Untick them on a phone or a metered connection.',
    })
  );
  const tableBody = element('tbody');
  const table = element(
    'table',
    { className: 'rc-table' },
    element(
      'thead',
      {},
      element(
        'tr',
        {},
        ...['Run', 'Test', 'Download', 'Status', 'Result', ''].map((text) =>
          element('th', { textContent: text })
        )
      )
    ),
    tableBody
  );
  const ticks = new Map<string, HTMLInputElement>();
  const statusCells = new Map<string, HTMLTableCellElement>();
  const resultCells = new Map<string, HTMLTableCellElement>();
  const runButton = element('button', {
    id: 'rc-run',
    textContent: 'Run the ticked tests',
  });
  const runButtons: HTMLButtonElement[] = [runButton];
  const newRunButton = element('button', {
    className: 'rc-secondary',
    id: 'rc-start-again',
    textContent: 'Start again',
  });
  const testsNote = element('p', {
    id: 'rc-tests-note',
    className: 'rc-small rc-note',
  });
  // That the browser refused to store what a test measured.
  const keptNote = element('p', {
    id: 'rc-kept-note',
    className: 'rc-small rc-note',
  });
  const testsBox = element(
    'div',
    { className: 'rc-box' },
    element('h2', { textContent: 'Tests' }),
    element('p', {
      className: 'rc-small',
      textContent:
        'The tests run one after the other in a second tab. After each test that tab shows what it drew next to what it expected and asks what you saw. Keep that tab in front while a test runs: a browser slows down a tab in the background.',
    }),
    table,
    runButton,
    newRunButton,
    testsNote,
    keptNote
  );
  const reportText = element('pre', {
    id: 'rc-summary',
    className: 'rc-small',
  });
  reportText.style.whiteSpace = 'pre-wrap';
  const downloadButton = element('button', {
    id: 'rc-download',
    textContent: 'Download the report (zip)',
  });
  const downloadNote = element('p', {
    id: 'rc-download-note',
    className: 'rc-small rc-note',
  });
  const copyButton = element('button', {
    className: 'rc-secondary',
    textContent: 'Copy the summary',
  });
  const mailLink = element('a', { textContent: 'Email it', href: '#' });
  const issueLink = element('a', {
    textContent: 'Open a GitHub issue',
    href: '#',
    target: '_blank',
    rel: 'noopener',
  });
  const reportBox = element(
    'div',
    { className: 'rc-box' },
    element('h2', { textContent: 'Report' }),
    element('p', {
      className: 'rc-small',
      textContent:
        'The report is one zip file: a summary to read, the facts above with the result and timings of each test, and a picture of every pane as drawn and as expected (public test data only). It holds the name of your GPU and your browser, which can tell devices apart. Nothing is sent by this page: download the zip and attach it to an email or a GitHub issue. The links below fill in the summary; the zip has to be attached by hand.',
    }),
    downloadButton,
    copyButton,
    element('span', {}, ' '),
    mailLink,
    element('span', { textContent: ' | ' }),
    issueLink,
    downloadNote,
    reportText
  );
  const compareInput = element('input', {
    type: 'file',
    multiple: true,
    accept: '.zip,application/zip,.json,application/json',
  });
  const compareOutput = element('div', { className: 'rc-compare' });
  const compareBox = element(
    'div',
    { className: 'rc-box' },
    element('h2', { textContent: 'Compare reports' }),
    element('p', {
      className: 'rc-small',
      textContent:
        'Open two or more reports (their zip files, or the JSON files of older reports) to see them side by side, for example the report of a user next to the report of a machine that renders.',
    }),
    compareInput,
    compareOutput
  );

  page.append(deviceBox, options, testsBox, reportBox, compareBox);
  document.getElementById('content').appendChild(page);

  SCENARIOS.forEach((scenario) => {
    const tick = element('input', {
      type: 'checkbox',
      checked: run
        ? run.picked.includes(scenario.id)
        : !(scenario.optIn || (light && scenario.heavy)),
    });
    const notes = [
      scenario.heavy && 'heavy',
      scenario.optIn && 'runs only when ticked',
    ].filter(Boolean);
    const status = element('td');
    const resultCell = element('td', { className: 'rc-result' });
    const single = element('button', {
      className: 'rc-secondary',
      textContent: 'Run',
    });

    single.onclick = () => start([scenario.id]);
    runButtons.push(single);
    ticks.set(scenario.id, tick);
    statusCells.set(scenario.id, status);
    resultCells.set(scenario.id, resultCell);
    tableBody.appendChild(
      element(
        'tr',
        { id: `rc-row-${scenario.id}` },
        element('td', {}, tick),
        element(
          'td',
          {},
          element('strong', { textContent: scenario.title }),
          element('div', {
            className: 'rc-small',
            textContent: scenario.proves,
          })
        ),
        element('td', {
          className: 'rc-small',
          textContent: scenario.selfTest
            ? 'none'
            : `${downloadOf(scenario)} MB, about ${voxelMemoryOf(scenario)} MB in memory${
                notes.length ? ` (${notes.join(', ')})` : ''
              }`,
        }),
        status,
        resultCell,
        element('td', {}, single)
      )
    );
  });

  function optionsChosen(): RunState['options'] {
    return {
      cpu: cpuOption.checked,
      texture3d: texture3dOption.checked,
      auto: autoOption.checked,
    };
  }

  /** What the list says of its runs: a live test, or a full storage. */
  const LIVE_NOTE =
    'A test of this run is running or waiting for your answer in the test tab. Run and Start again work again once it ends.';
  const QUIET_NOTE =
    'A test of this run stopped answering in its tab, which this browser may only have paused. Start again works once it ends, or once that test is run again.';
  const STORAGE_FULL =
    'This browser’s storage for this site is full, so the test cannot start. Clear this site’s data to fix it.';
  const RESULT_NOT_KEPT =
    'This browser’s storage for this site is full, so what a test measured could not be kept. Clear this site’s data to fix it.';

  /**
   * Whether a test of the current run may be live now: as last read, or by
   * its mark, read now: one opened, or written in the last seconds.
   */
  const testIsLiveNow = () =>
    live || (!!run && marksOf(run.runId).some(({ mark }) => mayRun(mark)));

  /**
   * The run a test starts in: the current run as stored now, with the tests
   * picked here added, or a new run when there is none. Undefined when the
   * browser refused to keep it: then nothing starts, and the list says so.
   */
  function ensureRun(picked: string[]): RunState | undefined {
    const current: RunState = loadRun() ?? {
      runId: newRunId(),
      createdAt: new Date().toISOString(),
      options: optionsChosen(),
      picked: [],
    };

    current.options = optionsChosen();
    current.picked = SCENARIOS.map(({ id }) => id).filter(
      (id) => current.picked.includes(id) || picked.includes(id)
    );
    current.device ??= device;

    if (!saveRun(current)) {
      testsNote.textContent = STORAGE_FULL;
      return undefined;
    }

    run = current;
    testsNote.textContent = '';

    return current;
  }

  /**
   * Opens the first test in the test tab; that tab runs the rest. Nothing
   * starts while a test of the current run may be live: it would take the
   * test tab away from it. The test's mark is written first, as opened, so
   * that every list counts the test as live before its tab has loaded.
   */
  function start(ids: string[], sameTab = false): void {
    const current = ids.length && !testIsLiveNow() ? ensureRun(ids) : undefined;
    const [first, ...queue] = ids;
    const attempt = newAttempt();

    if (!current || !markOpening(current.runId, first, attempt)) {
      if (current) {
        testsNote.textContent = STORAGE_FULL;
      }

      refresh();
      return;
    }

    const queueOptions = {
      runId: current.runId,
      attempt,
      queue,
      auto: current.options.auto,
      cpu: current.options.cpu,
      texture3d: !!current.options.texture3d,
    };

    if (!sameTab) {
      const tab = window.open(
        scenarioUrl(first, { ...queueOptions, returnToList: false }),
        TAB_NAME
      );

      if (tab) {
        refresh();
        return;
      }
    }

    // No second tab (a blocked pop-up, or an automatic run): run the tests
    // here and come back to this list at the end.
    location.href = scenarioUrl(first, { ...queueOptions, returnToList: true });
  }

  /**
   * Whether the tab of a test in front stopped answering: without locks, the
   * one sign that the tab is gone, as the browser pauses no tab in front.
   */
  const silent = (mark: ActiveScenario) =>
    mark.visible === true &&
    typeof mark.heartbeatAt === 'number' &&
    Date.now() - mark.heartbeatAt >= SILENT_LIMIT_MS;
  // The marks (by stage) of tests whose stop the browser refused to store.
  const unkept = new Set<string>();
  /**
   * Whether a test ran from this mark that this page has not settled yet:
   * without locks one that went quiet may only be paused, so Start again
   * waits for it to end or to be settled.
   */
  const unsettled = (mark: ActiveScenario) =>
    !isOpening(mark) &&
    !isUnsaved(mark) &&
    !silent(mark) &&
    !unkept.has(mark.stage);

  /**
   * Lets the current run go, with its results, marks and pictures, holding
   * its turn so that no test of it starts meanwhile, and not when the
   * device check names a run of the same ID. False, and nothing goes, while
   * a test of it may be live: its marks are read again in the turn, as a
   * list may have opened one since. Without locks a test that went silent
   * may only be paused, so every test that ran must have ended or been
   * settled first.
   */
  async function letCurrentRunGo(): Promise<boolean> {
    const gone = loadRun();
    let went = false;

    if (!gone) {
      return true;
    }

    // Once this list holds the turn no more to settle tests, which would
    // look like a live test.
    await noteSilentTabs();

    if (testIsLiveNow() || (await testIsLive(gone.runId))) {
      return false;
    }

    const letGo = async (locked: boolean) => {
      const live = ({ mark }: { mark: ActiveScenario }) =>
        mayRun(mark) || (!locked && unsettled(mark));

      if (marksOf(gone.runId).some(live)) {
        return;
      }

      went = true;

      if (
        clearRun(
          gone.runId,
          SCENARIOS.map(({ id }) => id),
          'check page'
        )
      ) {
        await deletePictures(gone.runId);
      }
    };

    if ((await whenIdle(gone.runId, () => letGo(true))) === 'unsettled') {
      await letGo(false);
    }

    return went;
  }

  runButton.onclick = () =>
    start(SCENARIOS.map(({ id }) => id).filter((id) => ticks.get(id).checked));
  newRunButton.onclick = async () => {
    if (await letCurrentRunGo()) {
      downloadNote.replaceChildren();
    }

    refresh();
  };

  /**
   * What the list shows of a scene of the current run: its stored result,
   * the mark of its last attempt while that stored no result (`running`),
   * and whether the browser refused that attempt's result or stop
   * (`unsaved`).
   */
  function sceneState(scenarioId: string) {
    const result = run ? loadResult(run.runId, scenarioId) : undefined;
    // The scene's last attempt, while it stored no result.
    const active = run ? getActive(run.runId, scenarioId) : undefined;
    const running =
      !!run &&
      active?.runId === run.runId &&
      typeof active.stage === 'string' &&
      unanswered(active, result);
    const unsaved = running && (isUnsaved(active) || unkept.has(active.stage));

    return { result, active, running, unsaved };
  }

  /**
   * The report of the current run. A scene whose last attempt the browser
   * refused to keep shows as not saved: an earlier result of it, which may
   * be of other options, is left out rather than given as that attempt's.
   */
  function currentReport(): Report | undefined {
    if (!run) {
      return undefined;
    }

    const report = buildReport({ ...run, device: run.device ?? device });

    report.scenarios = report.scenarios.map((entry) =>
      sceneState(entry.scenarioId).unsaved
        ? {
            scenarioId: entry.scenarioId,
            title: entry.title,
            status: 'not run' as const,
          }
        : entry
    );

    return report;
  }

  let makingZip = false;
  let zipUrl: string | undefined;

  downloadButton.onclick = async () => {
    const report = currentReport();

    if (!report || makingZip) {
      return;
    }

    makingZip = true;
    downloadButton.disabled = true;
    downloadNote.textContent = 'Making the zip...';

    try {
      const zip = await reportZip(report);
      const megabytes = (zip.blob.size / 1e6).toFixed(1);
      const missing = zip.missing ? `, ${zip.missing} missing` : '';

      if (zipUrl) {
        URL.revokeObjectURL(zipUrl);
      }

      zipUrl = saveFile(zip.blob, zip.name);
      // A browser that blocks the download still lets the user click this.
      const link = element('a', {
        href: zipUrl,
        download: zip.name,
        textContent: zip.name,
      });

      downloadNote.replaceChildren(
        'Saved ',
        link,
        ` (${megabytes} MB, ${zip.pictures} pictures${missing}). Attach this zip to your email or issue. If it is not in your downloads, click its name.`
      );
    } catch (error) {
      downloadNote.textContent = `The zip could not be made: ${(error as Error)?.message ?? error}`;
    } finally {
      makingZip = false;
      refresh();
    }
  };
  copyButton.onclick = async () => {
    const report = currentReport();

    if (!report) {
      return;
    }

    try {
      await navigator.clipboard.writeText(summaryText(report));
      copyButton.textContent = 'Copied';
    } catch {
      // The clipboard needs a secure page and a user gesture: select instead.
      const range = document.createRange();
      range.selectNodeContents(reportText);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      copyButton.textContent = 'Selected: copy it with the keyboard';
    }
  };

  /** Whether a mark's attempt is newer than the scene's stored result. */
  const unanswered = (mark: ActiveScenario, result?: { startedAt?: string }) =>
    !result || !(Date.parse(result.startedAt ?? '') >= mark.startedAt);
  /**
   * Whether a later attempt of a mark's scene stored a result: not the
   * mark's own, of the same start, whose test may wait for its answer.
   */
  const replaced = (mark: ActiveScenario, result?: { startedAt?: string }) =>
    Date.parse(result?.startedAt ?? '') > mark.startedAt;

  // The settling under way, which a second call waits for.
  let noting: Promise<void> | undefined;

  /**
   * Settles each test whose tab is gone, its marks read again then. With
   * locks that is every test of the run once no tab holds the run's turn: a
   * tab that crashed or was closed lets its turn go, and one the browser
   * only paused, in front or not, keeps it. Without locks it is a test whose
   * tab stopped answering while it was in front. A test that stored no
   * result is stored as stopped, unless a later attempt of its scene stored
   * one, and its mark goes; so does the mark of a test that was opened and
   * did not start within its minute, and of a test that a later attempt of
   * its scene replaced. The mark of a test whose result or stop the browser
   * refused stays, the list says so, and a stop is stored once there is
   * room; until a later attempt of its scene stores a result.
   */
  function noteSilentTabs(): Promise<void> {
    const runId = run?.runId;
    // A mark this page may settle: not of a test opened that may still
    // start, nor of one whose result was refused while no later one came,
    // or that its tab wrote in the last seconds.
    const settles = (mark: ActiveScenario) =>
      isUnsaved(mark)
        ? !isFresh(mark) &&
          !unanswered(mark, loadResult(runId ?? '', mark.scenarioId))
        : !opensNow(mark);

    if (noting) {
      return noting;
    }

    if (!runId || !marksOf(runId).some(({ mark }) => settles(mark))) {
      return Promise.resolve();
    }

    // `gone`: whether the tab of a mark is gone, as far as this page knows.
    const note = (gone: (mark: ActiveScenario) => boolean) => {
      for (const { attempt, mark } of marksOf(runId)) {
        const result = loadResult(runId, mark.scenarioId);
        const open = unanswered(mark, result);
        const running = !isOpening(mark) && !isUnsaved(mark);

        // A test that ran is settled once its tab is gone, or once a later
        // attempt of its scene stored a result and its tab went quiet. A
        // quiet test with its own result stored may wait for its answer in
        // a tab the browser only paused: its mark stays.
        if (
          !settles(mark) ||
          (running && !gone(mark) && (!replaced(mark, result) || isFresh(mark)))
        ) {
          continue;
        }

        if (running && open) {
          const scenario = SCENARIOS.find(({ id }) => id === mark.scenarioId);
          const stopped = emptyResult(
            runId,
            mark.scenarioId,
            scenario?.title ?? mark.scenarioId
          );

          stopped.status = 'stopped';
          stopped.reason = `The test tab stopped answering during "${String(mark.stage).replace(/^\d+:/, '')}" and never came back. It may have crashed or run out of memory.`;
          stopped.startedAt = isoTime(mark.startedAt) ?? stopped.startedAt;
          stopped.durationMs = Math.max(0, mark.heartbeatAt - mark.startedAt);

          if (!saveResult(stopped)) {
            unkept.add(mark.stage);
            continue;
          }
        }

        unkept.delete(mark.stage);
        removeMark(runId, attempt);
      }
    };

    noting = whenIdle(runId, () => note(() => true))
      .then((outcome) => {
        if (outcome === 'unsettled') {
          note(silent);
        }
      })
      .finally(() => {
        noting = undefined;
      });

    return noting;
  }

  function refresh(): void {
    run = loadRun();
    device = run?.device ?? device;

    const runId = run?.runId;

    // Run and Start again only while no test of the run may be live, read
    // once this list settled what it could: the turn it holds meanwhile
    // would look like a live test.
    void noteSilentTabs()
      .then(() => (runId ? testIsLive(runId) : false))
      .then((now) => {
        if (run?.runId !== runId) {
          return;
        }

        live = now;

        // Start again waits too for a test that went quiet and that this
        // list could not settle: a browser without locks may only have
        // paused its tab.
        const waits =
          !!runId && marksOf(runId).some(({ mark }) => unsettled(mark));
        const said = live ? LIVE_NOTE : waits ? QUIET_NOTE : '';

        runButtons.forEach((button) => (button.disabled = live));
        newRunButton.disabled = live || waits;

        if (said || [LIVE_NOTE, QUIET_NOTE].includes(testsNote.textContent)) {
          testsNote.textContent = said;
        }
      });

    const report = currentReport();
    let refused = false;

    SCENARIOS.forEach((scenario) => {
      const { result, active, running, unsaved } = sceneState(scenario.id);
      const status = unsaved
        ? 'not saved'
        : running
          ? 'running'
          : (result?.status ??
            (run?.picked.includes(scenario.id) ? 'not run' : ''));

      refused ||= !!unsaved;
      statusCells.get(scenario.id).replaceChildren(status ? chip(status) : '');
      resultCells.get(scenario.id).textContent = unsaved
        ? 'Not kept: this browser’s storage for this site is full.'
        : running
          ? `Now: ${active.stage.replace(/^\d+:/, '')}${
              Date.now() - active.heartbeatAt > 10000
                ? ` (no answer for ${Math.round((Date.now() - active.heartbeatAt) / 1000)} s)`
                : ''
            }`
          : result
            ? scenarioLine(result).replace(
                `${scenario.title}: ${result.status}; `,
                ''
              )
            : '';
    });

    keptNote.textContent = refused ? RESULT_NOT_KEPT : '';

    const hasResults = !!report?.scenarios.some(isResult);

    downloadButton.disabled = !hasResults || makingZip;
    copyButton.disabled = !hasResults;

    if (report && hasResults) {
      reportText.textContent = summaryText(report);
      mailLink.href = mailtoUrl(report);
      issueLink.href = issueUrl(report);
    } else {
      reportText.textContent = refused
        ? 'No result of this run is kept.'
        : 'No test has run yet.';
      mailLink.removeAttribute('href');
      issueLink.removeAttribute('href');
    }

    (
      window as unknown as { renderingCheckReport?: Report }
    ).renderingCheckReport = report;
  }

  listen(() => refresh());
  window.addEventListener('storage', (event) => {
    if (isProtocolKey(event.key)) {
      refresh();
    }
  });
  setInterval(refresh, 2000);
  compareInput.onchange = () =>
    void showComparison(compareInput, compareOutput);
  refresh();

  device = await collectDeviceInfo();
  deviceBox.lastElementChild.textContent = deviceLines(device);

  if (run && !run.device) {
    run.device = device;
    // Only while the pointer names it: not over a run another tab started.
    saveOwnRun(run);
  }

  refresh();

  // `?auto=1` runs the ticked tests (or `?scenarios=a,b`) in this tab, for CI.
  if (auto && !params.get('finished')) {
    const wanted = params.get('scenarios')?.split(',') ?? [];
    const ids = SCENARIOS.map(({ id }) => id).filter((id) =>
      wanted.length ? wanted.includes(id) : ticks.get(id).checked
    );

    autoOption.checked = true;

    // A new run, once the current one is let go.
    if (await letCurrentRunGo()) {
      start(ids, true);
    } else {
      refresh();
    }

    return;
  }

  if (params.get('finished')) {
    document.body.dataset.renderingCheck = 'done';
  }
}

function deviceLines(device: DeviceInfo): string {
  const webgl = device.webgl2;

  return [
    describeDevice(device),
    `${device.hardwareConcurrency ?? '?'} CPU cores, ${device.deviceMemoryGB ?? '?'} GB of memory (as the browser rounds it), ${device.touchPoints} touch points`,
    webgl.available
      ? `WebGL2: texture ${webgl.maxTextureSize}, 3D texture ${webgl.max3DTextureSize}, float filtering ${webgl.floatLinear ? 'yes' : 'no'}, 16-bit textures ${webgl.norm16 ? 'yes' : 'no'}`
      : 'WebGL2 is not available: Cornerstone3D draws with the CPU.',
    device.connection
      ? `Connection: ${device.connection.effectiveType ?? '?'}${device.connection.saveData ? ', save data on' : ''}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Reads report files and shows them side by side, one column each. */
async function showComparison(
  input: HTMLInputElement,
  output: HTMLElement
): Promise<void> {
  const reports: Report[] = [];
  const leftOut: string[] = [];

  for (const file of Array.from(input.files ?? [])) {
    const report = await readReportFile(file);

    if (report) {
      reports.push(report);
    } else {
      leftOut.push(file.name);
    }
  }

  const leftOutNote = element('p', {
    className: 'rc-small rc-note',
    textContent: leftOut.length
      ? `Left out, no rendering check report found in: ${leftOut.join(', ')}.`
      : '',
  });

  if (!reports.length) {
    output.replaceChildren(leftOutNote);
    return;
  }

  const ids = [
    ...new Set(
      reports.flatMap((report) =>
        report.scenarios.map((entry) => entry.scenarioId)
      )
    ),
  ];
  const rows: Array<[string, (report: Report) => string]> = [
    [
      'Device',
      (report) => (report.device ? describeDevice(report.device) : '?'),
    ],
    [
      'Cornerstone',
      (report) => `${report.cornerstoneVersion}, check ${report.checkVersion}`,
    ],
    ['Options', (report) => optionWords(report.options)],
  ];

  ids.forEach((id) => {
    const find = (report: Report) => {
      const entry = report.scenarios.find((item) => item.scenarioId === id);
      return entry && isResult(entry) ? entry : undefined;
    };
    const title =
      reports
        .flatMap((report) => report.scenarios)
        .find((entry) => entry.scenarioId === id)?.title ?? id;

    // The self-test draws no layout: its texture formats say more than
    // timings it does not have.
    if (reports.some((report) => find(report)?.selfTest)) {
      rows.push(
        [`${title}: status`, (report) => find(report)?.status ?? 'not run'],
        [
          `${title}: texture formats`,
          (report) => {
            const cases = (
              find(report)?.selfTest as
                | { cases?: Array<{ dataType: string; textureFormat: string }> }
                | undefined
            )?.cases;
            return (cases ?? [])
              .map(
                ({ dataType, textureFormat }) => `${dataType} ${textureFormat}`
              )
              .join(', ');
          },
        ]
      );
      return;
    }

    rows.push(
      [`${title}: status`, (report) => find(report)?.status ?? 'not run'],
      [
        `${title}: first picture / loaded`,
        (report) => {
          const timings = find(report)?.timings;
          return timings
            ? `${timings.firstPictureMs ?? '?'} / ${timings.loadedMs ?? '?'} ms`
            : '';
        },
      ],
      [
        `${title}: scroll / oblique / MIP turn (median)`,
        (report) => {
          const steps = find(report)?.interactions;
          return steps
            ? [steps.scroll, steps.reformat, steps.rotate]
                .map((stats) => (stats ? `${stats.medianMs}` : '-'))
                .join(' / ') + ' ms'
            : '';
        },
      ],
      [
        `${title}: render plan`,
        (report) => (find(report) ? planWords(find(report)) : ''),
      ],
      [
        `${title}: GPU / JS heap`,
        (report) => {
          const memory = find(report)?.memory as
            | {
                afterLoad?: {
                  gpuLedgerBytes?: number;
                  jsHeapUsedBytes?: number;
                };
              }
            | undefined;
          const after = memory?.afterLoad;
          return after
            ? `${Math.round((after.gpuLedgerBytes ?? 0) / 1e6)} / ${
                after.jsHeapUsedBytes
                  ? Math.round(after.jsHeapUsedBytes / 1e6)
                  : '?'
              } MB`
            : '';
        },
      ]
    );
  });

  const table = element(
    'table',
    { className: 'rc-table' },
    element(
      'tr',
      {},
      element('th', { textContent: '' }),
      ...reports.map((report) =>
        element('th', {
          textContent: `${report.runId} (${report.savedAt.slice(0, 10)})`,
        })
      )
    ),
    ...rows.map(([label, read]) => {
      const values = reports.map(read);
      const differ = new Set(values).size > 1;

      return element(
        'tr',
        {},
        element('td', { textContent: label }),
        ...values.map((value) => {
          const cell = element('td', { textContent: value });

          // A value that differs between the reports is what to look at.
          if (differ) {
            cell.style.background = '#fff6d6';
          }

          return cell;
        })
      );
    })
  );

  output.replaceChildren(table, leftOutNote);
}
