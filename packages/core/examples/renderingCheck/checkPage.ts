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
  claimedByOtherPage,
  clearRun,
  dropRun,
  emptyResult,
  getActive,
  getMark,
  isProtocolKey,
  listen,
  loadResult,
  loadRun,
  newRunId,
  removeMark,
  saveOwnRun,
  saveResult,
  saveRun,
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
import { scenarioUrl } from './urls';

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
  let run: RunState | undefined = loadRun();
  let device: DeviceInfo | undefined = run?.device;
  /**
   * A run this tab held and set aside without letting it go, as `?auto=1`
   * does: a new run that takes its place lets its pictures go.
   */
  let setAside: string | undefined;
  /**
   * Whether this list shows the browser's current run, as stored: another
   * tab may start one. False once the person started again here, until
   * this list starts the new run, and for an address of another run.
   */
  let following = true;

  if (params.get('run') && run?.runId !== params.get('run')) {
    run = undefined;
    following = false;
  }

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
  const newRunButton = element('button', {
    className: 'rc-secondary',
    textContent: 'Start again',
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
    newRunButton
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

  /**
   * The current run as stored now, for a list that follows it: what another
   * list picked or started since shows here too.
   */
  function followRun(): void {
    if (following) {
      run = loadRun();
      device = run?.device ?? device;
    }
  }

  function ensureRun(picked: string[]): RunState {
    let displaced: string | undefined;

    // The current run as stored now: a list that showed an older one goes
    // on with it, with what another list picked.
    followRun();

    if (!run) {
      const earlier = loadRun();

      run = {
        runId: newRunId(),
        createdAt: new Date().toISOString(),
        options: optionsChosen(),
        picked: [],
      };

      // The run of its own this tab set aside, and no other: a run another
      // tab saved may still be shown there.
      if (
        earlier?.runId &&
        earlier.runId !== run.runId &&
        earlier.runId === setAside
      ) {
        displaced = earlier.runId;
      }
    }

    run.options = optionsChosen();
    run.picked = SCENARIOS.map(({ id }) => id).filter(
      (id) => run.picked.includes(id) || picked.includes(id)
    );
    run.device = device;

    const saved = saveRun(run);

    // A run the browser refused to keep is this list's alone.
    following = saved;

    // Only the current run can be downloaded: the pictures of the run of
    // this page it replaces go, once the new run is the one saved. Until
    // then the earlier run is still the current one. Pictures of a run the
    // device check names too, and those of the device check, stay.
    if (saved && displaced && !claimedByOtherPage(displaced, 'check page')) {
      const gone = displaced;

      // Once none of its scenarios runs, in any tab.
      void whenIdle(gone, () => deletePictures(gone)).then((outcome) =>
        outcome === 'unsettled' ? deletePictures(gone) : undefined
      );
    }

    if (saved) {
      setAside = undefined;
    }

    return run;
  }

  /** Opens the first test in the test tab; that tab runs the rest. */
  function start(ids: string[], sameTab = false): void {
    if (!ids.length) {
      return;
    }

    const current = ensureRun(ids);
    const [first, ...queue] = ids;
    const queueOptions = {
      runId: current.runId,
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

  runButton.onclick = () =>
    start(SCENARIOS.map(({ id }) => id).filter((id) => ticks.get(id).checked));
  newRunButton.onclick = () => {
    const gone = run;

    run = undefined;
    following = false;
    downloadNote.replaceChildren();

    if (gone) {
      // The pointer goes at once; the run's results, marks and pictures
      // once none of its scenarios runs, in any tab, and not when the
      // device check names a run of the same ID.
      dropRun(gone.runId);

      const letGo = async (idle: boolean) => {
        if (
          clearRun(
            gone.runId,
            SCENARIOS.map(({ id }) => id),
            'check page',
            idle
          )
        ) {
          await deletePictures(gone.runId);
        }
      };

      // Without locks, as before, but a mark of an attempt that may still
      // run stays.
      void whenIdle(gone.runId, () => letGo(true)).then((outcome) =>
        outcome === 'unsettled' ? letGo(false) : undefined
      );
    }

    refresh();
  };

  function currentReport(): Report | undefined {
    return run
      ? buildReport({ ...run, device: run.device ?? device })
      : undefined;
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

  let noting = false;

  /**
   * Marks a test whose tab stopped answering while it was in front: the
   * last attempt of the run, once no scenario of the run runs in any tab,
   * read again then. Its result is stored only when no later attempt of the
   * scene stored one.
   */
  async function noteSilentTab(): Promise<void> {
    const runId = run?.runId;
    const active = runId ? getActive(runId) : undefined;

    if (
      noting ||
      !runId ||
      active?.runId !== runId ||
      !active.visible ||
      Date.now() - active.heartbeatAt < SILENT_LIMIT_MS ||
      !unanswered(active, loadResult(runId, active.scenarioId))
    ) {
      return;
    }

    const attempt = active.stage.split(':')[0];
    const note = () => {
      const mark = getMark(runId, attempt);

      // It answered meanwhile, or went.
      if (mark?.heartbeatAt !== active.heartbeatAt) {
        return;
      }

      if (unanswered(active, loadResult(runId, active.scenarioId))) {
        const scenario = SCENARIOS.find(({ id }) => id === active.scenarioId);
        const stopped = emptyResult(
          runId,
          active.scenarioId,
          scenario?.title ?? active.scenarioId
        );

        stopped.status = 'stopped';
        stopped.reason = `The test tab stopped answering during "${active.stage.replace(/^\d+:/, '')}" and never came back. It may have crashed or run out of memory.`;
        stopped.startedAt = new Date(active.startedAt).toISOString();
        stopped.durationMs = active.heartbeatAt - active.startedAt;
        saveResult(stopped);
      }

      removeMark(runId, attempt);
    };

    noting = true;

    try {
      if ((await whenIdle(runId, note)) === 'unsettled') {
        note();
      }
    } finally {
      noting = false;
    }
  }

  function refresh(): void {
    followRun();
    void noteSilentTab();

    const report = currentReport();

    SCENARIOS.forEach((scenario) => {
      const result = run ? loadResult(run.runId, scenario.id) : undefined;
      // The scene's last attempt, while it stored no result.
      const active = run ? getActive(run.runId, scenario.id) : undefined;
      const running =
        run &&
        active?.runId === run.runId &&
        typeof active.stage === 'string' &&
        unanswered(active, result);
      const status = running
        ? 'running'
        : (result?.status ??
          (run?.picked.includes(scenario.id) ? 'not run' : ''));

      statusCells.get(scenario.id).replaceChildren(status ? chip(status) : '');
      resultCells.get(scenario.id).textContent = running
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

    const hasResults = !!report?.scenarios.some(isResult);

    downloadButton.disabled = !hasResults || makingZip;
    copyButton.disabled = !hasResults;

    if (report && hasResults) {
      reportText.textContent = summaryText(report);
      mailLink.href = mailtoUrl(report);
      issueLink.href = issueUrl(report);
    } else {
      reportText.textContent = 'No test has run yet.';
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

    // Set aside, so the new run that takes its place lets its pictures go.
    setAside = run?.runId;
    run = undefined;
    following = false;
    autoOption.checked = true;
    start(ids, true);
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
