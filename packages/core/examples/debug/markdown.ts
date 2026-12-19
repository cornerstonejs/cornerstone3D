/**
 * The report of a run in Markdown that pastes into a GitHub issue. A paste
 * can be cut short (a chat app cut one at about 11,000 characters), so the
 * top holds what matters most: the host in short; every check that failed,
 * warned or met a device limit, with the evidence of what went wrong; and the
 * first errors the page saw. One section per group with every row follows,
 * then every error. Values that a chat app or GitHub turns into links
 * (versions, addresses, the user agent) are in code spans.
 */
import { version } from '@cornerstonejs/core';
import { describeBrowser } from '../renderingCheck/deviceInfo';
import { CHECKS, GROUPS, checksOf } from './checks';
import type { CheckResult, PageError, Row, RunRecord, Table } from './types';
import { code, megabytes } from './util';

/** GitHub refuses an issue body or comment longer than this. */
export const GITHUB_LIMIT = 65536;

/**
 * The top of a report (the table of the host and the run, what went wrong,
 * the first errors) fits in this many characters, so a paste cut at 8,000
 * still holds it. Evidence is shortened until it fits.
 */
export const TOP_BUDGET = 7600;

const MARK = { true: '✓', false: '✗' } as const;

/**
 * What GitHub or a chat app may turn into a link or a mention: addresses,
 * dotted versions (`159.0.0.0`), host names, `@name`, `#123`, hashes; and
 * lists of numbers in brackets, which read better as code.
 */
const RISKY = new RegExp(
  [
    String.raw`https?:\/\/[^\s)\]'"]+`,
    String.raw`[\w.+-]+@[\w-]+\.[\w.-]+`,
    String.raw`@[\w.-]+`,
    String.raw`#\d+`,
    String.raw`\b\d+(?:\.\d+){2,}[\w.+-]*`,
    String.raw`\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|app|dev|ai|co|edu|gov|info|cloud|page|site|xyz|me|us|uk|de)\b(?:\/[^\s)]*)?`,
    String.raw`\[[^\]\n]*\]`,
    // A hash GitHub could take for a commit and link.
    String.raw`(?<![.\w])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}(?![\w.+-])`,
  ].join('|'),
  'gi'
);

/** Plain text of a report line: backslashes and tags escaped. */
const escapePlain = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/</g, '&lt;');

/** Plain text of a table cell: backslashes, tags and pipes escaped. */
const escapeCell = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/</g, '&lt;').replace(/\|/g, '\\|');

/**
 * Text with every value that could turn into a link put in a code span. In a
 * table cell, pipes are escaped; a value with a pipe stays plain text there,
 * since a code span keeps its backslashes as written.
 */
export function safe(value: unknown, inTable = false): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const plain = inTable ? escapeCell : escapePlain;
  const span = (inner: string, asCode: string) =>
    inTable && inner.includes('|') ? plain(inner) : asCode;

  // Code spans already in the text stay as they are.
  return text
    .split(/(`+[^`]*`+)/)
    .map((part, index) => {
      if (index % 2) {
        return span(part.replace(/^`+ ?| ?`+$/g, ''), part);
      }

      let out = '';
      let last = 0;

      for (const match of part.matchAll(RISKY)) {
        out +=
          plain(part.slice(last, match.index)) + span(match[0], code(match[0]));
        last = (match.index ?? 0) + match[0].length;
      }

      return out + plain(part.slice(last));
    })
    .join('');
}

/** A cell of a table: one line, safe, pipes escaped. */
function cell(value: unknown): string {
  return safe(value, true);
}

/** Text cut to a length, before it is made safe, so no code span is cut. */
function clip(text: string, length: number): string {
  return text.length <= length
    ? text
    : `${text.slice(0, length - 1).trimEnd()}…`;
}

function mark(row: Row): string {
  if (row.warn) {
    return '⚠';
  }

  return row.ok === undefined ? '' : MARK[String(row.ok) as 'true' | 'false'];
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
      (row) => `| ${cell(row.name)} | ${mark(row)} | ${cell(row.value)} |`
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

/** Parts that are known, joined; the unknown ones are left out. */
const known = (...parts: unknown[]) =>
  parts
    .filter((part) => part !== undefined && part !== null && part !== '')
    .join('; ');

/**
 * The host in a few rows, from the facts the checks kept: what a reader needs
 * to know which device, browser and GPU the report is about. Every fact is
 * in full in its check's section further down.
 */
function hostRows(record: RunRecord): Array<[string, string]> {
  const factsOf = (id: string) => record.results[id]?.facts ?? {};
  const browser = factsOf('device.browser');
  const screen = factsOf('device.screen');
  const network = factsOf('device.network');
  const webgl = factsOf('webgl.contexts');
  const limits = factsOf('webgl.limits');
  const precision = factsOf('webgl.precision');
  const math = factsOf('quirks.shaderMath');
  const formats = factsOf('textures.2d');
  const gpu = factsOf('webgpu');
  const angle = webgl.angle as { backend?: string } | undefined;
  const userAgent = String(browser.userAgent ?? navigator.userAgent);
  const mobile =
    browser.mobile === true
      ? 'mobile'
      : browser.mobile === false
        ? 'not mobile'
        : undefined;

  return (
    [
      [
        'Device',
        known(
          browser.model ? code(browser.model) : undefined,
          browser.formFactors
            ? `form factor ${browser.formFactors}`
            : undefined,
          mobile,
          browser.architecture
            ? `${code(browser.architecture)}${browser.bitness ? ` ${browser.bitness}-bit` : ''}${browser.wow64 ? ', WoW64' : ''}`
            : undefined,
          browser.cores ? `${browser.cores} cores` : undefined,
          browser.deviceMemoryGB
            ? `${browser.deviceMemoryGB} GB memory`
            : undefined,
          browser.heapLimitBytes
            ? `JS heap limit ${megabytes(browser.heapLimitBytes as number)}`
            : undefined,
          browser.battery ? `battery ${browser.battery}` : undefined
        ),
      ],
      [
        'System',
        known(
          browser.platform
            ? `${browser.platform}${browser.platformVersion ? ` ${code(browser.platformVersion)}` : ''}`
            : undefined,
          browser.legacyPlatform ? code(browser.legacyPlatform) : undefined
        ),
      ],
      [
        'Browser',
        known(
          describeBrowser(userAgent),
          browser.fullVersions ? code(browser.fullVersions) : undefined
        ),
      ],
      ['User agent', code(userAgent)],
      [
        'GPU',
        known(
          webgl.unmaskedRenderer
            ? code(webgl.unmaskedRenderer)
            : webgl.renderer
              ? code(webgl.renderer)
              : webgl.webgl2 === false
                ? 'no WebGL2'
                : undefined,
          webgl.unmaskedVendor
            ? `vendor ${code(webgl.unmaskedVendor)}`
            : undefined,
          angle ? `ANGLE on ${angle.backend}` : undefined,
          webgl.software ? 'software rasterizer' : undefined
        ),
      ],
      [
        'WebGL',
        known(
          webgl.version ? code(webgl.version) : undefined,
          webgl.glsl ? code(webgl.glsl) : undefined,
          limits.maxTextureSize
            ? `texture ${limits.maxTextureSize}, 3D ${limits.max3DTextureSize}`
            : undefined,
          precision.fragmentHighPrecision !== undefined
            ? `fragment highp ${precision.fragmentHighPrecision} bits reported${math.highBits ? `, ${math.highBits} measured` : ''}`
            : undefined,
          formats.integerOutputWithoutHighp
            ? `an integer output without highp ${formats.integerOutputWithoutHighp}`
            : undefined
        ),
      ],
      [
        'WebGPU',
        gpu.adapter
          ? known(
              code(gpu.adapter),
              gpu.fallback ? 'fallback adapter' : undefined
            )
          : (record.results.webgpu?.summary ?? ''),
      ],
      [
        'Screen',
        screen.screen
          ? known(
              `${screen.screen} at ${screen.devicePixelRatio}x`,
              screen.window ? `window ${screen.window}` : undefined,
              screen.gamut,
              screen.hdr === undefined
                ? undefined
                : screen.hdr
                  ? 'HDR'
                  : 'no HDR',
              `${screen.touchPoints} touch point${screen.touchPoints === 1 ? '' : 's'}`
            )
          : '',
      ],
      [
        'Network',
        known(
          network.type,
          network.effectiveType,
          network.downlink !== undefined
            ? `${network.downlink} Mbit/s`
            : undefined,
          network.rtt !== undefined ? `${network.rtt} ms` : undefined,
          network.quotaBytes
            ? `storage quota ${megabytes(network.quotaBytes as number)}`
            : undefined
        ),
      ],
    ] as Array<[string, string]>
  ).filter(([, value]) => value);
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
    return `before reload: ${first}; after reload: ${after[0]}`;
  }

  return [
    after.length ? `before reload 1: ${first}` : first,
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

const ERROR_KIND: Record<PageError['kind'], string> = {
  error: '`console.error`',
  warn: '`console.warn`',
  uncaught: 'uncaught error',
  rejection: 'unhandled rejection',
  context: 'WebGL context',
};

/** Which errors come first near the top: the gravest kinds. */
const ERROR_ORDER: PageError['kind'][] = [
  'context',
  'uncaught',
  'rejection',
  'error',
  'warn',
];

/** How long the parts of what went wrong may be, at one level of detail. */
type Detail = {
  message: number;
  line: number;
  errors: number;
  errorText: number;
};

/** From the most detail to the least; the first that fits the budget wins. */
const DETAILS: Detail[] = [
  { message: 320, line: 260, errors: 6, errorText: 200 },
  { message: 220, line: 200, errors: 5, errorText: 160 },
  { message: 160, line: 160, errors: 4, errorText: 130 },
  { message: 120, line: 130, errors: 3, errorText: 110 },
  { message: 90, line: 110, errors: 3, errorText: 90 },
  { message: 70, line: 90, errors: 2, errorText: 80 },
];

/** Evidence lines a check shows at most, room allowing. */
const MAX_EVIDENCE = 4;

/**
 * What went wrong in a check: the lines its probe wrote, or else the rows
 * that failed with their values.
 */
function evidenceOf(result: CheckResult): string[] {
  if (result.evidence?.length) {
    return result.evidence;
  }

  return (result.rows ?? [])
    .filter((row) => row.ok === false || row.warn)
    .map((row) => `${row.name}: ${row.value}`);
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
    CHECKS.find((check) => check.id === id)?.title ??
    (id === 'page' ? 'before the run' : id);
  const errors = record.errors ?? [];
  const errorCount = errors.reduce((sum, entry) => sum + entry.count, 0);
  const address = page.split('?')[0];
  const lines: string[] = [
    `# Cornerstone3D device check, ${started.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    '| | |',
    '|---|---|',
    `| Page | ${cell(code(address))} |`,
    `| Cornerstone3D | ${cell(code(version))} |`,
    ...hostRows(record).map(([name, value]) => `| ${name} | ${cell(value)} |`),
    `| Run | ${cell(code(record.runId))}; ${duration(spent)}${record.finishedAt ? '' : '; incomplete'}${record.reloads ? `; ${record.reloads} reload${record.reloads === 1 ? '' : 's'}` : ''} |`,
    `| Result | ${total.passed} passed, ${total.warning} warnings, ${total.failed} failed, ${total.skipped} skipped${total.limit ? `, ${total.limit} at a device limit` : ''} (${checks.length} total); ${errorCount ? `${errorCount} errors or warnings seen (${errors.length} different)` : 'no errors or warnings seen'} |`,
    `| Options | heavy test ${record.options.heavy ? 'on' : 'off'}${leftOut.length ? `; omitted on phone: ${cell(leftOut.map((check) => check.title).join(', '))}` : ''}${new URLSearchParams(page.split('?')[1] ?? '').get('cpu') === '1' ? '; CPU forced (?cpu=1)' : ''}; screen kept on: ${cell(wakeLockWords(record))} |`,
    '',
    'No IP, location, or personal data collected. Values come from the browser.',
    '',
    '## Summary',
    '',
  ];
  const failed = results.filter((result) => result.status === 'failed');
  const warned = results.filter((result) => result.status === 'warning');
  const limited = results.filter((result) => result.status === 'limit');
  const skipped = results.filter((result) => result.status === 'skipped');
  // The first errors, the gravest kinds first, each text once.
  const firstErrors = [...errors]
    .sort((a, b) => ERROR_ORDER.indexOf(a.kind) - ERROR_ORDER.indexOf(b.kind))
    .filter(
      (entry, index, sorted) =>
        sorted.findIndex(
          (other) => other.kind === entry.kind && other.text === entry.text
        ) === index
    );
  const entries = (
    [
      ['Failed', '✗', failed],
      ['Warnings', '⚠', warned],
      // A stop during the heavy test: what the device allows, not a failure.
      ['Device limits', '⚠', limited],
    ] as Array<[string, string, CheckResult[]]>
  ).flatMap(([heading, symbol, list]) =>
    list.map((result) => ({
      heading,
      symbol,
      result,
      evidence: evidenceOf(result),
    }))
  );
  // What went wrong, with `shown` evidence lines for each check.
  const render = (detail: Detail, shown: number[]) => {
    const block: string[] = [];

    entries.forEach((entry, index) => {
      if (index === 0 || entries[index - 1].heading !== entry.heading) {
        if (index) {
          block.push('');
        }

        block.push(`**${entry.heading}**`, '');
      }

      const { result } = entry;
      const message = result.warnings?.length
        ? result.warnings.join(' ')
        : result.summary;

      block.push(
        `- ${entry.symbol} **${cell(titleOf(result.id))}**: ${safe(clip(message, detail.message))}`,
        ...entry.evidence
          .slice(0, shown[index])
          .map((line) => `  - ${safe(clip(line, detail.line))}`)
      );
    });

    if (entries.length) {
      block.push('');
    }

    if (firstErrors.length) {
      const listed = firstErrors.slice(0, detail.errors);

      block.push(
        `**Errors the page saw** (${listed.length} of ${errors.length}${errors.length > listed.length ? '; all at the end' : ''})`,
        '',
        ...listed.map(
          (entry) =>
            `- ${ERROR_KIND[entry.kind]} in ${safe(titleOf(entry.check))}${entry.count > 1 ? `, ${entry.count} times` : ''}: ${code(clip(entry.text, detail.errorText))}`
        ),
        ''
      );
    }

    return block;
  };
  const size = (block: string[]) => block.join('\n').length + 1;
  /**
   * The most that fits in `room`: every check with its first evidence line,
   * then a second line for each check, a third, and so on while they fit.
   */
  const whatWentWrong = (detail: Detail, room: number) => {
    const shown = entries.map((entry) => Math.min(1, entry.evidence.length));
    let block = render(detail, shown);

    if (size(block) > room) {
      return undefined;
    }

    for (let line = 2; line <= MAX_EVIDENCE; line++) {
      for (const [index, entry] of entries.entries()) {
        if (entry.evidence.length < line) {
          continue;
        }

        shown[index] = line;
        const more = render(detail, shown);

        if (size(more) > room) {
          shown[index] = line - 1;

          return { block, lines: shown.reduce((sum, count) => sum + count) };
        }

        block = more;
      }
    }

    return { block, lines: shown.reduce((sum, count) => sum + count, 0) };
  };

  if (!failed.length && !warned.length && !limited.length) {
    lines.push('All checks that ran passed.', '');
  }

  // As much detail as fits: the top must survive a paste cut at 8,000.
  // The level that shows the most evidence lines; of those, the most detail.
  const room = TOP_BUDGET - lines.join('\n').length;
  const fits = DETAILS.map((detail) => whatWentWrong(detail, room)).filter(
    Boolean
  );
  const top = fits.length
    ? fits.reduce((best, next) => (next.lines > best.lines ? next : best))
    : whatWentWrong(DETAILS[DETAILS.length - 1], Infinity);

  lines.push(...top.block);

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

  if (skipped.length) {
    lines.push(
      '',
      '**Skipped**',
      '',
      ...skipped.map(
        (result) => `- ${safe(titleOf(result.id))}: ${safe(result.summary)}`
      )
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
        `${STATUS_MARK[result.status]}${STATUS_WORD[result.status]}, ${duration(result.ms)}: ${safe(result.summary)}${result.wasHidden ? ' (tab was hidden; timings unreliable)' : ''}`
      );

      if (result.rows?.length) {
        lines.push('', ...rowsTable(result.rows));
      }

      for (const entry of result.tables ?? []) {
        lines.push('', ...table(entry));
      }

      for (const note of result.notes ?? []) {
        lines.push('', `_${safe(note)}_`);
      }
    }
  }

  lines.push('', '## Errors the page saw', '');

  if (errors.length) {
    lines.push(
      '| Check | Kind | Times | Text |',
      '|---|---|---:|---|',
      ...errors.map(
        (entry) =>
          `| ${cell(titleOf(entry.check))} | ${cell(ERROR_KIND[entry.kind])} | ${entry.count} | ${cell(code(entry.text))} |`
      )
    );
  } else {
    lines.push(
      'None: no console error or warning, uncaught error, rejection or unasked loss of a WebGL context.'
    );
  }

  lines.push(
    '',
    '---',
    `Generated by ${code(address)} from browser data and measurements.`,
    ''
  );

  return lines.join('\n');
}
