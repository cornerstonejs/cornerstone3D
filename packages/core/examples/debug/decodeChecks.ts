/**
 * Decoding of each transfer syntax the image loader supports, with the same
 * CT image in every syntax: the test images of the image loader in the
 * public repository, pinned to a commit so they never change. Each decode
 * runs in the loader's workers and is compared with the uncompressed image:
 * a lossless syntax must give the same values, a lossy one close values.
 */
import { imageLoader } from '@cornerstonejs/core';
import { ensureCornerstone } from './cornerstoneChecks';
import type { CheckContext, CheckOutcome, Row } from './types';
import { errorText, milliseconds, timeStats, withTimeout } from './util';

/** The image loader's test images at release 5.29.8. */
export const TEST_IMAGES =
  'https://raw.githubusercontent.com/cornerstonejs/cornerstone3D/48fccf0f4e9d234bc4791e904634187f6d8795b3/packages/dicomImageLoader/testImages/';

type Syntax = {
  uid: string;
  name: string;
  /** A name of a few letters for a summary. */
  short?: string;
  /** The file in the test images; the CT image of 512 x 512. */
  file: string;
  lossless: boolean;
  kilobytes: number;
};

const file = (name: string, uid: string) => `CTImage.dcm_${name}_${uid}.dcm`;

export const REFERENCE: Syntax = {
  uid: '1.2.840.10008.1.2.1',
  name: 'Explicit VR Little Endian',
  file: file('LittleEndianExplicitTransferSyntax', '1.2.840.10008.1.2.1'),
  lossless: true,
  kilobytes: 531,
};

/** The syntaxes in groups, one check each, from common to rare. */
export const SYNTAX_GROUPS: Record<string, Syntax[]> = {
  jpeg: [
    {
      uid: '1.2.840.10008.1.2.4.50',
      name: 'JPEG Baseline (8-bit)',
      short: 'JPEG baseline',
      file: file('JPEGProcess1TransferSyntax', '1.2.840.10008.1.2.4.50'),
      lossless: false,
      kilobytes: 70,
    },
    {
      uid: '1.2.840.10008.1.2.4.51',
      name: 'JPEG Extended (12-bit)',
      file: file('JPEGProcess2_4TransferSyntax', '1.2.840.10008.1.2.4.51'),
      lossless: false,
      kilobytes: 84,
    },
    {
      uid: '1.2.840.10008.1.2.4.70',
      name: 'JPEG Lossless, first-order prediction',
      short: 'JPEG lossless',
      file: file('JPEGProcess14SV1TransferSyntax', '1.2.840.10008.1.2.4.70'),
      lossless: true,
      kilobytes: 199,
    },
    {
      uid: '1.2.840.10008.1.2.4.57',
      name: 'JPEG Lossless',
      file: file('JPEGProcess14TransferSyntax', '1.2.840.10008.1.2.4.57'),
      lossless: true,
      kilobytes: 207,
    },
  ],
  jpegls: [
    {
      uid: '1.2.840.10008.1.2.4.80',
      name: 'JPEG-LS Lossless',
      short: 'JPEG-LS',
      file: file('JPEGLSLosslessTransferSyntax', '1.2.840.10008.1.2.4.80'),
      lossless: true,
      kilobytes: 167,
    },
    {
      uid: '1.2.840.10008.1.2.4.81',
      name: 'JPEG-LS Near-lossless',
      file: file('JPEGLSLossyTransferSyntax', '1.2.840.10008.1.2.4.81'),
      lossless: false,
      kilobytes: 127,
    },
  ],
  j2k: [
    {
      uid: '1.2.840.10008.1.2.4.90',
      name: 'JPEG 2000 Lossless',
      short: 'JPEG 2000',
      file: file(
        'JPEG2000LosslessOnlyTransferSyntax',
        '1.2.840.10008.1.2.4.90'
      ),
      lossless: true,
      kilobytes: 174,
    },
    {
      uid: '1.2.840.10008.1.2.4.91',
      name: 'JPEG 2000',
      file: file('JPEG2000TransferSyntax', '1.2.840.10008.1.2.4.91'),
      lossless: false,
      kilobytes: 145,
    },
  ],
  htj2k: [
    {
      uid: '1.2.840.10008.1.2.4.201',
      name: 'HTJ2K Lossless',
      short: 'HTJ2K',
      file: file('HTJ2KLosslessTransferSyntax', '1.2.840.10008.1.2.4.201'),
      lossless: true,
      kilobytes: 184,
    },
  ],
  rle: [
    {
      uid: '1.2.840.10008.1.2.5',
      name: 'RLE Lossless',
      short: 'RLE',
      file: file('RLELosslessTransferSyntax', '1.2.840.10008.1.2.5'),
      lossless: true,
      kilobytes: 244,
    },
  ],
  deflate: [
    {
      uid: '1.2.840.10008.1.2.1.99',
      name: 'Deflated Explicit VR Little Endian',
      file: file(
        'DeflatedExplicitVRLittleEndianTransferSyntax',
        '1.2.840.10008.1.2.1.99'
      ),
      lossless: true,
      kilobytes: 251,
    },
    {
      uid: '1.2.840.10008.1.2.8.1',
      name: 'Deflated Image Frame Compression',
      file: file(
        'DeflatedImageFrameCompressionTransferSyntax',
        '1.2.840.10008.1.2.8.1'
      ),
      lossless: true,
      kilobytes: 254,
    },
  ],
  jpegxl: [
    {
      uid: '1.2.840.10008.1.2.4.110',
      name: 'JPEG XL Lossless',
      short: 'JPEG XL',
      file: file('JPEGXLLosslessTransferSyntax', '1.2.840.10008.1.2.4.110'),
      lossless: true,
      kilobytes: 162,
    },
  ],
  others: [
    {
      uid: '1.2.840.10008.1.2',
      name: 'Implicit VR Little Endian',
      file: file('LittleEndianImplicitTransferSyntax', '1.2.840.10008.1.2'),
      lossless: true,
      kilobytes: 531,
    },
    {
      uid: '1.2.840.10008.1.2.2',
      name: 'Explicit VR Big Endian (retired)',
      file: file('BigEndianExplicitTransferSyntax', '1.2.840.10008.1.2.2'),
      lossless: true,
      kilobytes: 531,
    },
    {
      uid: '1.2.840.10008.1.2.1.98',
      name: 'Encapsulated Uncompressed',
      file: file(
        'EncapsulatedUncompressedExplicitVRLittleEndianTransferSyntax',
        '1.2.840.10008.1.2.1.98'
      ),
      lossless: true,
      kilobytes: 531,
    },
    {
      uid: '1.2.840.10008.1.2.4.53',
      name: 'JPEG Spectral Selection (retired)',
      file: file('JPEGProcess6_8TransferSyntax', '1.2.840.10008.1.2.4.53'),
      lossless: false,
      kilobytes: 83,
    },
    {
      uid: '1.2.840.10008.1.2.4.55',
      name: 'JPEG Full Progression (retired)',
      file: file('JPEGProcess10_12TransferSyntax', '1.2.840.10008.1.2.4.55'),
      lossless: false,
      kilobytes: 80,
    },
  ],
};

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
  const message = String((error as Error)?.message ?? error);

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

async function sha256(pixels: Decoded['pixels']): Promise<string> {
  const view = pixels as unknown as ArrayBufferView;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  );

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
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
      const hash = await sha256(decoded.pixels);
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
        value: `${value}; ${times}; ${syntax.kilobytes} KB; SHA-256 ${hash.slice(0, 12)}`,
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
