/**
 * Decoding of each transfer syntax the image loader supports, with the same
 * CT image in every syntax: the test images of the image loader in the
 * public repository, pinned to a commit so they never change. Each decode
 * runs in the loader's workers and is compared with the uncompressed image:
 * a lossless syntax must give the same values, a lossy one close values.
 */
import { imageLoader } from '@cornerstonejs/core';
import { ensureCornerstone } from './cornerstoneChecks';
import {
  REFERENCE_SYNTAX,
  SYNTAX_GROUPS,
  errorTextOf,
} from './shared/reportFormat';
import type { DecodeSyntax } from './shared/reportFormat';
import type { CheckContext, CheckOutcome, Row } from './types';
import { errorText, milliseconds, timeStats, withTimeout } from './util';

/** The image loader's test images at release 5.29.8. */
export const TEST_IMAGES =
  'https://raw.githubusercontent.com/cornerstonejs/cornerstone3D/48fccf0f4e9d234bc4791e904634187f6d8795b3/packages/dicomImageLoader/testImages/';

type Syntax = DecodeSyntax;

/** The syntaxes and their files are shared with the report, as its rows. */
const REFERENCE = REFERENCE_SYNTAX;

type Decoded = {
  pixels: ArrayLike<number> & { length: number; buffer: ArrayBufferLike };
  wallMs: number;
  decodeMs?: number;
};

const imageIdOf = (syntax: Syntax) => `wadouri:${TEST_IMAGES}${syntax.file}`;

/** The loader rejects a failed download with the request itself. */
function failure(error: unknown): { network: boolean; text: string } {
  if (error instanceof XMLHttpRequest) {
    return { network: true, text: `HTTP ${error.status || 'error'}` };
  }

  // The message is read to tell a download from a decode, and not kept.
  const message = errorTextOf([error]);

  return {
    network: /did not answer|failed to fetch|network/i.test(message),
    text: errorText(error),
  };
}

async function decode(syntax: Syntax, ms = 30000): Promise<Decoded> {
  const started = performance.now();
  const image = (await withTimeout(
    imageLoader.loadImage(imageIdOf(syntax)),
    ms,
    'the download and decode'
  )) as {
    getPixelData: () => Decoded['pixels'];
    decodeTimeInMS?: number;
  };

  return {
    pixels: image.getPixelData(),
    wallMs: performance.now() - started,
    decodeMs: image.decodeTimeInMS,
  };
}

let reference: Decoded | undefined;

async function ensureReference(): Promise<Decoded> {
  await ensureCornerstone();
  reference ??= await decode(REFERENCE);

  return reference;
}

/** How a decoded image compares with the uncompressed one. */
function compare(pixels: Decoded['pixels'], expected: Decoded['pixels']) {
  if (pixels.length !== expected.length) {
    return {
      exact: false,
      correlation: 0,
      meanError: NaN,
      maxError: NaN,
      differ: pixels.length,
    };
  }

  let differ = 0;
  let maxError = 0;
  let errorSum = 0;
  let meanA = 0;
  let meanB = 0;

  for (let i = 0; i < pixels.length; i++) {
    meanA += pixels[i];
    meanB += expected[i];
  }

  meanA /= pixels.length;
  meanB /= pixels.length;

  let covariance = 0;
  let varianceA = 0;
  let varianceB = 0;

  for (let i = 0; i < pixels.length; i++) {
    const error = Math.abs(pixels[i] - expected[i]);

    if (error) {
      differ++;
      maxError = Math.max(maxError, error);
      errorSum += error;
    }

    const da = pixels[i] - meanA;
    const db = expected[i] - meanB;
    covariance += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }

  return {
    exact: differ === 0,
    differ,
    maxError,
    meanError: errorSum / pixels.length,
    correlation:
      varianceA && varianceB
        ? covariance / Math.sqrt(varianceA * varianceB)
        : 0,
  };
}

/** One check of a group of syntaxes. */
export function decodeCheck(group: string) {
  return async (context: CheckContext): Promise<CheckOutcome> => {
    let expected: Decoded;

    try {
      expected = await ensureReference();
    } catch (error) {
      return {
        status: 'skipped',
        summary: `reference failed to load: ${failure(error).text}`,
        rows: [{ name: REFERENCE.name, value: failure(error).text }],
      };
    }

    const rows: Row[] = [];
    const failures: string[] = [];
    // What went wrong with each failure: an error, or how the values differ.
    const reasons: string[] = [];
    let downloaded = 0;

    for (const syntax of SYNTAX_GROUPS[group]) {
      if (context.timeLeft() < 3000) {
        rows.push({
          name: `${syntax.name} (${syntax.uid})`,
          value: 'skipped: time',
        });
        continue;
      }

      context.progress(syntax.name);

      let decoded: Decoded;

      try {
        decoded = await decode(
          syntax,
          Math.min(30000, context.timeLeft() - 1000)
        );
        downloaded++;
      } catch (error) {
        const { network, text } = failure(error);

        rows.push({
          name: `${syntax.name} (${syntax.uid})`,
          ok: network ? undefined : false,
          value: network ? `download failed: ${text}` : `failed: ${text}`,
        });

        if (!network) {
          failures.push(syntax.name);
          reasons.push(`${syntax.name} does not decode: ${text}`);
        }

        continue;
      }

      const result = compare(decoded.pixels, expected.pixels);
      const times = `${decoded.decodeMs !== undefined ? `decode ${milliseconds(decoded.decodeMs)}, ` : ''}total ${milliseconds(decoded.wallMs)}`;
      let ok: boolean;
      let value: string;

      if (result.exact) {
        ok = true;
        value = 'exact match';
      } else if (syntax.lossless) {
        ok = false;
        value = `${result.differ}/${expected.pixels.length} px differ (max ${result.maxError})`;
      } else {
        ok = result.correlation >= 0.98;
        value = `lossy (corr ${result.correlation.toFixed(4)})`;
      }

      if (!ok) {
        failures.push(syntax.name);
        reasons.push(
          syntax.lossless
            ? `${syntax.name} decodes with ${result.differ} of ${expected.pixels.length} values unlike the uncompressed image (largest difference ${result.maxError})`
            : `${syntax.name} decodes with a correlation of ${result.correlation.toFixed(4)} to the uncompressed image, under 0.98`
        );
      }

      rows.push({
        name: `${syntax.name} (${syntax.uid})`,
        ok,
        value: `${value}; ${times}; ${syntax.kilobytes} KB`,
      });
    }

    const judged = rows.filter((row) => row.ok !== undefined).length;

    return {
      status: failures.length ? 'failed' : downloaded ? 'passed' : 'skipped',
      summary: failures.length
        ? `${failures.length} failed: ${failures.join(', ')}`
        : downloaded
          ? `${judged}/${SYNTAX_GROUPS[group].length} ok`
          : 'nothing downloaded',
      rows,
      warnings: reasons.map((reason) => `${reason}.`),
      evidence: rows
        .filter((row) => row.ok === false)
        .map((row) => `${row.name}: ${row.value}`),
    };
  };
}

/** The uncompressed reference: it must load before the others compare. */
export async function checkReferenceImage(): Promise<CheckOutcome> {
  try {
    const decoded = await ensureReference();
    let minimum = Infinity;
    let maximum = -Infinity;

    for (let i = 0; i < decoded.pixels.length; i++) {
      minimum = Math.min(minimum, decoded.pixels[i]);
      maximum = Math.max(maximum, decoded.pixels[i]);
    }

    return {
      status: 'passed',
      summary: `${decoded.pixels.length} px, ${minimum}..${maximum}`,
      rows: [
        {
          name: `${REFERENCE.name} (${REFERENCE.uid})`,
          ok: true,
          value: `${decoded.pixels.length} px (${minimum}..${maximum}); total ${milliseconds(decoded.wallMs)}; ${REFERENCE.kilobytes} KB`,
        },
        { name: 'Source', value: `public test image ${REFERENCE.file}` },
      ],
    };
  } catch (error) {
    return {
      status: 'skipped',
      summary: `download failed: ${failure(error).text}`,
      rows: [{ name: 'Reference image', value: failure(error).text }],
    };
  }
}

/** Decoding again from the downloaded files: the time of the decode alone. */
export async function checkDecodeSpeed(
  context: CheckContext
): Promise<CheckOutcome> {
  const picks = [
    SYNTAX_GROUPS.jpegls[0],
    SYNTAX_GROUPS.htj2k[0],
    SYNTAX_GROUPS.j2k[0],
    SYNTAX_GROUPS.jpeg[2],
    SYNTAX_GROUPS.rle[0],
    SYNTAX_GROUPS.jpeg[0],
    SYNTAX_GROUPS.jpegxl[0],
  ];
  const rows: Row[] = [];

  for (const syntax of picks) {
    if (context.timeLeft() < 2000) {
      rows.push({ name: syntax.name, value: 'skipped: time' });
      continue;
    }

    context.progress(syntax.name);

    try {
      const decodeTimes: number[] = [];
      const wallTimes: number[] = [];

      for (let i = 0; i < 5; i++) {
        const decoded = await decode(syntax, 15000);

        if (decoded.decodeMs !== undefined) {
          decodeTimes.push(decoded.decodeMs);
        }

        wallTimes.push(decoded.wallMs);
      }

      const decodeStats = decodeTimes.length
        ? timeStats(decodeTimes)
        : undefined;
      const wallStats = timeStats(wallTimes.slice(1));
      const per = decodeStats?.median ?? wallStats.median;

      rows.push({
        name: syntax.name,
        value: `${decodeStats ? `decode ${milliseconds(decodeStats.median)}` : 'no decode time'}, total ${milliseconds(wallStats.median)} (median of 5); ${((0.262144 / per) * 1000).toFixed(1)} MP/s`,
      });
    } catch (error) {
      rows.push({
        name: syntax.name,
        value: `not measured: ${failure(error).text}`,
      });
    }
  }

  const measured = rows.filter((row) => /^decode \d/.test(String(row.value)));

  return {
    status: measured.length ? 'passed' : 'skipped',
    summary:
      measured
        .map(
          (row) =>
            `${picks.find((syntax) => syntax.name === row.name)?.short ?? row.name} ${String(row.value).split(',')[0].replace('decode ', '')}`
        )
        .join(', ') || 'not measured (no downloads)',
    rows,
  };
}
