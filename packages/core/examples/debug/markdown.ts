/**
 * The report of a run in Markdown that pastes into a GitHub issue: a title
 * with the date, a table of the run, the failures and warnings first, then
 * one section per group with a table of flags. Long lists fold away.
 */
import { version } from '@cornerstonejs/core';
import { describeBrowser } from '../renderingCheck/deviceInfo';
import { CHECKS, GROUPS, checksOf } from './checks';
import type { CheckResult, Row, RunRecord, Table } from './types';

/** GitHub refuses an issue body or comment longer than this. */
export const GITHUB_LIMIT = 65536;

const MARK = { true: '✓', false: '✗' } as const;

/** A cell of a table: no pipes, no line breaks, no HTML. */
function cell(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .trim();
}

function mark(ok?: boolean): string {
  return ok === undefined ? '' : MARK[String(ok) as 'true' | 'false'];
}

export function duration(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }

  const seconds = Math.round(ms / 1000);

  return seconds < 60
    ? `${(ms / 1000).toFixed(1)} s`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function rowsTable(rows: Row[]): string[] {
  return [
    '| Flag | | Value |',
    '|---|:-:|---|',
    ...rows.map(
      (row) => `| ${cell(row.name)} | ${mark(row.ok)} | ${cell(row.value)} |`
    ),
  ];
}

function table(entry: Table): string[] {
  const rows = entry.rows as Array<Row | Array<string | number>>;
  const lines =
    rows.length && !Array.isArray(rows[0])
      ? rowsTable(rows as Row[])
      : [
          `| ${(entry.header ?? ['Name', 'Value']).map(cell).join(' | ')} |`,
          `|${(entry.header ?? ['Name', 'Value']).map(() => '---').join('|')}|`,
          ...(rows as Array<Array<string | number>>).map(
            (values) => `| ${values.map(cell).join(' | ')} |`
          ),
        ];

  if (!rows.length) {
    lines.splice(0, lines.length, '_None._');
  }

  return entry.fold
    ? [
        '<details>',
        `<summary>${cell(entry.title)}</summary>`,
        '',
        ...lines,
        '',
        '</details>',
      ]
    : [`**${cell(entry.title)}**`, '', ...lines];
}

const STATUS_MARK: Record<string, string> = {
  passed: '✓ ',
  warning: '⚠ ',
  failed: '✗ ',
  skipped: '',
  limit: '⚠ ',
};

const STATUS_WORD: Record<string, string> = {
  passed: 'passed',
  warning: 'warning',
  failed: 'failed',
  skipped: 'skipped',
  limit: 'device limit',
};

/** The device in one line, from the facts the checks kept. */
export function deviceLine(results: Record<string, CheckResult>): string {
  const browser = results['device.browser']?.facts ?? {};
  const screen = results['device.screen']?.facts ?? {};
  const webgl = results['webgl.contexts']?.facts ?? {};
  const system = [browser.platform, browser.platformVersion]
    .filter(Boolean)
    .join(' ');

  return [
    browser.model,
    system,
    describeBrowser(String(browser.userAgent ?? navigator.userAgent)),
    webgl.unmasked ??
      webgl.renderer ??
      (webgl.webgl2 === false ? 'no WebGL2' : undefined),
    screen.screen && `${screen.screen} at ${screen.devicePixelRatio}x`,
  ]
    .filter(Boolean)
    .join('; ');
}

/**
 * Whether the screen was kept on, as the browser answered each page load: a
 * reload is a new page, which asks again.
 */
function wakeLockWords(record: RunRecord): string {
  const first = record.wakeLock ?? 'not asked';
  const after = (record.wakeLockAfterReloads ?? []).map(
    (answer) => answer ?? 'not asked'
  );

  if (after.length === 1) {
    return `before the reload: ${first}; after the reload: ${after[0]}`;
  }

  return [
    after.length ? `before the first reload: ${first}` : first,
    ...after.map((answer, index) => `after reload ${index + 1}: ${answer}`),
  ].join('; ');
}

export function counts(results: CheckResult[]) {
  return {
    passed: results.filter((result) => result.status === 'passed').length,
    warning: results.filter((result) => result.status === 'warning').length,
    failed: results.filter((result) => result.status === 'failed').length,
    skipped: results.filter((result) => result.status === 'skipped').length,
    limit: results.filter((result) => result.status === 'limit').length,
  };
}

export function buildMarkdown(record: RunRecord, page = location.href): string {
  const started = new Date(record.startedAt);
  // The checks of this run: a phone leaves some out, and they are not listed.
  const checks = checksOf(record.options);
  const leftOut = CHECKS.filter((check) => !checks.includes(check));
  const results = checks
    .map((check) => record.results[check.id])
    .filter(Boolean);
  const total = counts(results);
  const spent = results.reduce((sum, result) => sum + result.ms, 0);
  const titleOf = (id: string) =>
    CHECKS.find((check) => check.id === id)?.title ?? id;
  const lines: string[] = [
    `# Cornerstone3D device check, ${started.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    '| | |',
    '|---|---|',
    `| Page | ${cell(page.split('?')[0])} |`,
    `| Cornerstone3D | ${cell(version)} |`,
    `| Device | ${cell(deviceLine(record.results))} |`,
    `| Run | ${cell(record.runId)}; ${duration(spent)} of checks${record.finishedAt ? '' : '; not finished'}${record.reloads ? `; the page reloaded ${record.reloads} times` : ''} |`,
    `| Result | ${total.passed} passed, ${total.warning} warnings, ${total.failed} failed, ${total.skipped} skipped${total.limit ? `, ${total.limit} at a device limit` : ''}, of ${checks.length} checks |`,
    `| Options | heavy test ${record.options.heavy ? 'on' : 'off'}${leftOut.length ? `; left out because this device is a phone: ${cell(leftOut.map((check) => check.title).join(', '))}` : ''}${new URLSearchParams(page.split('?')[1] ?? '').get('cpu') === '1' ? '; CPU backend forced (?cpu=1)' : ''}; screen kept on: ${cell(wakeLockWords(record))} |`,
    '',
    'No IP address, location or personal data is collected. The device facts above come from the browser.',
    '',
    '## Summary',
    '',
  ];
  const failed = results.filter((result) => result.status === 'failed');
  const warned = results.filter((result) => result.status === 'warning');
  const limited = results.filter((result) => result.status === 'limit');
  const skipped = results.filter((result) => result.status === 'skipped');
  const warningLines = (result: CheckResult, symbol: string) =>
    result.warnings?.length
      ? result.warnings.map((warning) => `- ${symbol} ${cell(warning)}`)
      : [`- ${symbol} ${cell(titleOf(result.id))}: ${cell(result.summary)}`];

  if (!failed.length && !warned.length && !limited.length) {
    lines.push('Every check that ran passed.', '');
  }

  if (failed.length) {
    lines.push(
      '**Failed**',
      '',
      ...failed.flatMap((result) => warningLines(result, '✗')),
      ''
    );
  }

  if (warned.length) {
    lines.push(
      '**Warnings**',
      '',
      ...warned.flatMap((result) => warningLines(result, '⚠')),
      ''
    );
  }

  // A stop during the heavy test: what the device allows, not a failure.
  if (limited.length) {
    lines.push(
      '**Device limits**',
      '',
      ...limited.flatMap((result) => warningLines(result, '⚠')),
      ''
    );
  }

  if (skipped.length) {
    lines.push(
      '**Skipped**',
      '',
      ...skipped.map(
        (result) => `- ${cell(titleOf(result.id))}: ${cell(result.summary)}`
      ),
      ''
    );
  }

  // The column of device limits only in a report that has one.
  const limitColumn = limited.length > 0;

  lines.push(
    `| Group | Passed | Warnings | Failed | Skipped |${limitColumn ? ' Device limits |' : ''} Time |`,
    `|---|---:|---:|---:|---:|${limitColumn ? '---:|' : ''}---:|`
  );

  for (const group of GROUPS) {
    const inGroup = checks
      .filter((check) => check.group === group)
      .map((check) => record.results[check.id])
      .filter(Boolean);
    const groupCounts = counts(inGroup);

    lines.push(
      `| ${group} | ${groupCounts.passed} | ${groupCounts.warning} | ${groupCounts.failed} | ${groupCounts.skipped} |${limitColumn ? ` ${groupCounts.limit} |` : ''} ${duration(inGroup.reduce((sum, result) => sum + result.ms, 0))} |`
    );
  }

  for (const group of GROUPS) {
    lines.push('', `## ${group}`);

    for (const check of checks.filter((item) => item.group === group)) {
      const result = record.results[check.id];

      lines.push('', `### ${check.title}`, '');

      if (!result) {
        lines.push('_Not run._');
        continue;
      }

      lines.push(
        `${STATUS_MARK[result.status]}${STATUS_WORD[result.status]}, ${duration(result.ms)}: ${cell(result.summary)}${result.wasHidden ? ' (the page was hidden for a while: times do not count)' : ''}`
      );

      if (result.rows?.length) {
        lines.push('', ...rowsTable(result.rows));
      }

      for (const entry of result.tables ?? []) {
        lines.push('', ...table(entry));
      }

      for (const note of result.notes ?? []) {
        lines.push('', `_${cell(note)}_`);
      }
    }
  }

  lines.push(
    '',
    '---',
    `Made by ${cell(page.split('?')[0])}. Every value is what this browser reported or what the page measured.`,
    ''
  );

  return lines.join('\n');
}
