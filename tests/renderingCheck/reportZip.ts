/**
 * Reads the zip that the rendering check page saves, with readers of its own
 * rather than the page's code, and lists what is wrong with it:
 * - every entry: its local header agrees with the central directory, its
 *   data is stored or inflates, and its size and CRC-32 are right;
 * - report.json parses, is a rendering check report of schema 2 and holds
 *   no picture itself;
 * - every picture that report.json names is in the zip, in the folder of its
 *   test, and is a whole PNG; the zip holds nothing that it does not name;
 * - summary.txt says what report.json says.
 */
import { crc32, inflateRawSync, inflateSync } from 'node:zlib';

export type PictureCheck = {
  verdict: string;
  correlation?: number;
  labelmapDice?: number;
  drawnFile?: string;
  expectedFile?: string;
  thumbnail?: string;
  expected?: string;
};

export type ScenarioEntry = {
  scenarioId: string;
  title: string;
  status: string;
  reason?: string;
  panes?: Array<{
    id: string;
    label: string;
    check?: PictureCheck;
    obliqueCheck?: PictureCheck;
  }>;
  timings?: { firstPictureMs?: number; loadedMs?: number };
  events?: { contextLost: number };
  errors?: string[];
  /** The places of a DICOM SEG, for the test that loads one. */
  segPlaces?: { right: number; total: number };
  answer?: { saw: string };
};

export type Report = {
  kind: string;
  schema: number;
  checkVersion: number;
  cornerstoneVersion: string;
  runId: string;
  options: { auto: boolean };
  device?: {
    webgl2?: {
      available?: boolean;
      renderer?: string;
      unmaskedRenderer?: string;
      maxTextureSize?: number;
      max3DTextureSize?: number;
    };
  };
  scenarios: ScenarioEntry[];
};

export type CheckedZip = {
  report?: Report;
  summary: string;
  files: string[];
  pictures: number;
  problems: string[];
};

const REPORT_FILE = 'report.json';
const SUMMARY_FILE = 'summary.txt';
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
/** Channels of each PNG colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** The entries of a zip, each checked against its central directory record. */
function readEntries(zip: Buffer, problems: string[]): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let end = zip.length - 22;

  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) {
    end--;
  }

  if (end < 0) {
    problems.push('the zip has no end of central directory');
    return entries;
  }

  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);

  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) {
      problems.push(`central directory record ${index} is broken`);
      return entries;
    }

    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const localAt = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);

    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);

    const localNameLength = zip.readUInt16LE(localAt + 26);

    if (
      zip.readUInt32LE(localAt) !== 0x04034b50 ||
      zip.readUInt16LE(localAt + 8) !== method ||
      zip.readUInt32LE(localAt + 14) !== crc ||
      zip.readUInt32LE(localAt + 18) !== packedSize ||
      zip.readUInt32LE(localAt + 22) !== size ||
      zip.toString('utf8', localAt + 30, localAt + 30 + localNameLength) !==
        name
    ) {
      problems.push(`${name}: its local header differs from the directory`);
      continue;
    }

    const start =
      localAt + 30 + localNameLength + zip.readUInt16LE(localAt + 28);
    const packed = zip.subarray(start, start + packedSize);
    let content: Buffer;

    try {
      content = method === 8 ? inflateRawSync(packed) : packed;
    } catch (error) {
      problems.push(`${name}: does not inflate (${(error as Error).message})`);
      continue;
    }

    if (method !== 0 && method !== 8) {
      problems.push(`${name}: compression method ${method}`);
    } else if (content.length !== size || crc32(content) >>> 0 !== crc) {
      problems.push(`${name}: its size or CRC-32 is wrong`);
    }

    if (entries.has(name)) {
      problems.push(`${name}: twice in the zip`);
    }

    entries.set(name, content);
  }

  return entries;
}

/** What is wrong with a PNG file, or nothing. */
function pngProblem(bytes: Buffer): string | undefined {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'no PNG signature';
  }

  let offset = 8;
  let header: { width: number; height: number; colorType: number } | undefined;
  const data: Buffer[] = [];

  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);

    if (
      crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0 !==
      bytes.readUInt32BE(offset + 8 + length)
    ) {
      return `the CRC of its ${type} chunk is wrong`;
    }

    if (type === 'IHDR') {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        colorType: body[9],
      };
    } else if (type === 'IDAT') {
      data.push(body);
    } else if (type === 'IEND') {
      if (!header?.width || !header.height) {
        return 'no image header';
      }

      // Each row: a filter byte, then 8-bit samples of every channel.
      const rowBytes = 1 + header.width * (CHANNELS[header.colorType] ?? 0);
      const pixels = inflateSync(Buffer.concat(data));

      return pixels.length === header.height * rowBytes
        ? undefined
        : `its image data holds ${pixels.length} bytes, not ${header.height * rowBytes}`;
    }

    offset += 12 + length;
  }

  return 'no IEND chunk';
}

/** The lines of a test in the summary: its heading and the indented lines. */
function testBlock(summary: string[], heading: string): string[] | undefined {
  const start = summary.indexOf(heading);

  if (start === -1) {
    return undefined;
  }

  const block: string[] = [];

  for (const line of summary.slice(start + 1)) {
    if (!line.startsWith('   ')) {
      break;
    }

    block.push(line.trim());
  }

  return block;
}

const seconds = (ms?: number) =>
  ms === undefined ? '?' : `${(ms / 1000).toFixed(1)} s`;

/** A picture check as the summary words it: verdict, then correlation. */
const checkWords = (check: PictureCheck) =>
  `${check.verdict}${check.correlation === undefined ? '' : ` ${check.correlation}`}`;

/**
 * Checks the zip of a run.
 *
 * @param zip - the bytes of the file that "Download the report" saved
 * @param order - the ids of the page's tests in the order of its list, which
 *   numbers the tests in the summary and in the picture folders
 */
export function checkReportZip(zip: Buffer, order: string[]): CheckedZip {
  const problems: string[] = [];
  const entries = readEntries(zip, problems);
  const files = [...entries.keys()];
  const reportBytes = entries.get(REPORT_FILE);
  const summaryBytes = entries.get(SUMMARY_FILE);
  let report: Report;

  try {
    report = JSON.parse(reportBytes?.toString('utf8') ?? '');
  } catch {
    problems.push(`${REPORT_FILE} is missing or does not parse`);
    return { summary: '', files, pictures: 0, problems };
  }

  if (report.kind !== 'cornerstone-rendering-check' || report.schema !== 2) {
    problems.push(`${REPORT_FILE} is not a rendering check report of schema 2`);
  }

  if (reportBytes.includes('data:image')) {
    problems.push(`${REPORT_FILE} holds a picture itself`);
  }

  const named = new Set<string>([REPORT_FILE, SUMMARY_FILE]);

  for (const entry of report.scenarios) {
    const folder = `pictures/${order.indexOf(entry.scenarioId) + 1}-${entry.scenarioId}/`;

    for (const pane of entry.panes ?? []) {
      for (const check of [pane.check, pane.obliqueCheck].filter(Boolean)) {
        for (const file of [check.drawnFile, check.expectedFile]) {
          if (!file) {
            problems.push(
              `${entry.scenarioId} ${pane.id}: a check names no picture`
            );
            continue;
          }

          const bytes = entries.get(file);
          const problem = bytes ? pngProblem(bytes) : 'not in the zip';

          named.add(file);

          if (problem) {
            problems.push(`${file}: ${problem}`);
          }

          if (!file.startsWith(folder)) {
            problems.push(`${file}: not in the folder ${folder}`);
          }
        }
      }
    }
  }

  const unnamed = files.filter((name) => !named.has(name));

  if (unnamed.length) {
    problems.push(
      `files that ${REPORT_FILE} does not name: ${unnamed.join(', ')}`
    );
  }

  const summary = summaryBytes?.toString('utf8') ?? '';
  const lines = summary.split('\n');
  const expectLine = (where: string[], text: string, what: string) => {
    if (!where.some((line) => line.startsWith(text))) {
      problems.push(`${SUMMARY_FILE} does not give ${what}: "${text}"`);
    }
  };
  const webgl = report.device?.webgl2;
  const ran = report.scenarios.filter((entry) => entry.status !== 'not run');

  if (!summaryBytes) {
    problems.push(`${SUMMARY_FILE} is missing`);
  }

  expectLine(
    lines,
    `Cornerstone3D ${report.cornerstoneVersion}, check ${report.checkVersion}, run ${report.runId},`,
    'the run'
  );
  if (webgl?.available) {
    expectLine(
      lines,
      `- WebGL2: ${webgl.unmaskedRenderer || webgl.renderer}`,
      'the GPU'
    );
    expectLine(
      lines,
      `- Limits: texture ${webgl.maxTextureSize}, 3D texture ${webgl.max3DTextureSize},`,
      'the GPU limits'
    );
  }
  expectLine(
    lines,
    `Tests: ${report.scenarios.length} picked, ${ran.length} ran`,
    'the number of tests'
  );

  for (const entry of report.scenarios) {
    const number = order.indexOf(entry.scenarioId) + 1;
    const block = testBlock(
      lines,
      `${number}. ${entry.title}: ${entry.status}`
    );

    if (!block) {
      problems.push(
        `${SUMMARY_FILE} does not give ${entry.scenarioId} as ${entry.status}`
      );
      continue;
    }

    if (entry.status === 'not run') {
      continue;
    }

    const panes = entry.panes ?? [];
    const pictures = panes
      .flatMap((pane) => [pane.check, pane.obliqueCheck])
      .flatMap((check) => [check?.drawnFile, check?.expectedFile])
      .filter(Boolean).length;
    const label = `${entry.scenarioId}'s`;

    panes.forEach((pane) => {
      const line = block.find((text) => text.startsWith(`- ${pane.label}: `));

      if (
        !pane.check ||
        line?.indexOf(`- ${pane.label}: ${checkWords(pane.check)}`) !== 0
      ) {
        problems.push(
          `${SUMMARY_FILE} does not give the verdict of ${pane.id}`
        );
      } else if (
        pane.obliqueCheck &&
        !line.includes(
          `after the oblique turn: ${checkWords(pane.obliqueCheck)}`
        )
      ) {
        problems.push(
          `${SUMMARY_FILE} does not give the oblique verdict of ${pane.id}`
        );
      }
    });

    if (panes.length) {
      expectLine(
        block,
        `First picture ${seconds(entry.timings?.firstPictureMs)}, loaded ${seconds(entry.timings?.loadedMs)},`,
        `${label} timings`
      );
      expectLine(
        block,
        `Pictures: ${pictures} files in pictures/${number}-${entry.scenarioId}/`,
        `${label} pictures`
      );
      expectLine(
        block,
        `Context lost ${entry.events?.contextLost} times`,
        `${label} context loss`
      );
    }

    if (entry.segPlaces) {
      expectLine(
        block,
        `SEG places: ${entry.segPlaces.right} of ${entry.segPlaces.total} right`,
        `${label} DICOM SEG places`
      );
    }

    expectLine(
      block,
      entry.errors?.length ? `Errors: ${entry.errors.length}` : 'Errors: none',
      `${label} errors`
    );
    expectLine(
      block,
      report.options.auto && !entry.answer
        ? 'The user saw: not asked'
        : 'The user saw:',
      `${label} answer`
    );
  }

  return { report, summary, files, pictures: named.size - 2, problems };
}
