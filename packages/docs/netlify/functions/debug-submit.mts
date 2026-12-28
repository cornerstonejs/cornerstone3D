/**
 * Takes one finished run of the device check at /debug and keeps it for the
 * Cornerstone team. The page sends its report in the format both share
 * (packages/core/examples/debug/shared/reportFormat.ts), version 3: every
 * text of it in a form its check writes, of fixed words and typed values.
 * This function checks every field of it against that format and keeps:
 *
 * - the report it accepted, with what it adds under `received`;
 * - the Markdown of that report, which it builds itself, with the submission
 *   ID: no Markdown of the page is kept;
 * - the pictures of the rendering check's scenes: each file of the page's
 *   zip must be a picture the report says a scene of the set the page names
 *   drew, by its exact name, all of them unless the set says some were
 *   missing, and a whole PNG of the check's size in full colour or grey,
 *   whose pixels it decodes within fixed bounds, as the page does, and
 *   encodes again, so the stored zip holds the pixels and that they are sRGB
 *   and nothing else;
 * - a device name the person may type, checked against the page's rules
 *   again (packages/core/examples/debug/shared/deviceName.ts).
 *
 * A report of another version, or a form with a part of another name or a
 * part twice, is refused before anything is stored; so is a report that
 * holds words a page of an earlier version wrote and this version no longer
 * takes, which is asked to refresh in the same words. Each
 * submission gets an ID such as `261219-K7QX4M` (the UTC date and six random
 * characters), which the page shows so the person can name it in an issue.
 * Nothing reads submissions back over the web: the team finds them in the
 * Netlify UI or with the CLI (see README.md next to this file).
 *
 * The function reads no IP address, header value, cookie or location, so it
 * stores none, and its log lines give fixed reasons only. Netlify applies
 * the rate limit of `config` before the function runs.
 */
import { deflateSync } from 'node:zlib';
import { getStore } from '@netlify/blobs';
import {
  DEVICE_NAME_REFUSED,
  checkDeviceName,
} from '../../../core/examples/debug/shared/deviceName.ts';
import {
  MAX_PICTURES,
  MAX_PICTURE_BYTES,
  drawnPictureNamesOf,
  reencodedPng,
} from '../../../core/examples/debug/shared/pictureFiles.ts';
import type { Zlib } from '../../../core/examples/debug/shared/pictureFiles.ts';
import {
  EARLIER_PAGE,
  PICTURE_SETS,
  REFRESH_MESSAGE,
  ReportRefused,
  cleanReport,
  counts,
  isPictureSetOf,
  reportMarkdown,
  sceneCatalogOf,
  scenesOfSet,
} from '../../../core/examples/debug/shared/reportFormat.ts';
import type {
  DebugReport,
  PictureSet,
} from '../../../core/examples/debug/shared/reportFormat.ts';
import {
  ALL_SCENARIOS,
  SERIES,
} from '../../../core/examples/renderingCheck/scenarios.ts';
import {
  FIXED_ZIP_DATE,
  crc32,
  readZipEntries,
  writeZip,
} from '../../../core/examples/renderingCheck/zip.ts';

/** A site-wide store: every deploy of the site, previews too, writes here. */
const STORE = 'debug-submissions';
/** The page keeps a submission under about 4 MB; Netlify refuses over 6 MB. */
const MAX_BODY_BYTES = 5_000_000;
/** The largest real report is about 60,000 characters. */
const MAX_REPORT_BYTES = 500_000;
/** Crockford's base32: no I, L, O or U, so an ID reads back without doubt. */
const ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ID_TRIES = 5;
/** The pages that may send: the docs site, its deploys, a local server. */
const ALLOWED_ORIGINS = [
  /^https:\/\/(www\.)?cornerstonejs\.org$/,
  /^https:\/\/([a-z0-9-]+--)?cornerstone-3d-docs\.netlify\.app$/,
  /^http:\/\/localhost:\d{1,5}$/,
];
/** What a report that breaks the format gets; the log says what broke. */
const NOT_TAKEN = 'the report holds a value the server does not take';
/** The scenes of the rendering check, which the report's words name. */
const SCENES = sceneCatalogOf(ALL_SCENARIOS, SERIES);
/** The parts of the form, each at most once: report and set always. */
const PARTS: Record<string, { file: boolean; required: boolean }> = {
  report: { file: true, required: true },
  pictureSet: { file: false, required: true },
  deviceName: { file: false, required: false },
  pictures: { file: true, required: false },
};
/**
 * Node's deflate, to encode a picture's pixels again. They are decoded as
 * the page decodes them (`pictureFiles.ts`), so a picture the page keeps is
 * one this takes.
 */
const ZLIB: Zlib = {
  deflate: (data) => new Uint8Array(deflateSync(data, { level: 9 })),
};

export const config = {
  path: '/api/debug-submit',
  method: 'POST',
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
  // The docs deploy packs functions with packages/docs as their base and
  // follows imports only inside it, while the workspace keeps @netlify/blobs
  // in the root node_modules: named here, relative to this folder, it ships.
  // The page's modules above are bundled into the function.
  includedFiles: ['../../../../node_modules/@netlify/blobs/**'],
};

/** The part of Netlify's context this function reads: the deploy that ran it. */
type DeployContext = { deploy?: { context?: string; id?: string } };

function answer(status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(status === 405 ? { allow: 'POST' } : {}),
    },
  });
}

/** Refuses with `error`; the log line gives `reason`, a fixed text too. */
function refuse(status: number, error: string, reason = error): Response {
  console.log(`debug-submit refused: ${status} ${reason}`);

  return answer(status, { error });
}

/** The body, or undefined when it is larger than `limit` bytes. */
async function readBody(
  request: Request,
  limit: number
): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get('content-length')) > limit) {
    return undefined;
  }

  const chunks: Uint8Array[] = [];
  let size = 0;

  if (request.body) {
    const reader = request.body.getReader();

    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      size += value.byteLength;

      if (size > limit) {
        await reader.cancel();
        return undefined;
      }

      chunks.push(value);
    }
  }

  const body = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}

/** A form field as text, whether the page sent it as a string or a file. */
async function textOf(value: FormDataEntryValue | null) {
  if (value === null) {
    return undefined;
  }

  return typeof value === 'string' ? value : value.text();
}

/**
 * The pictures to keep, each encoded again (`reencodedPng`); `refused` when
 * the zip holds anything else: a file of another name than a picture of a
 * scene of the set, a packed or broken file, or one that is not a whole PNG
 * of the check's size. Undefined when the bytes are not a zip in the form
 * the page writes, read within the bounds of the set's pictures.
 */
function picturesOf(
  bytes: Uint8Array,
  names: Set<string>
): Array<{ name: string; data: Uint8Array }> | 'refused' | undefined {
  const entries = readZipEntries(bytes, {
    maxEntries: Math.min(names.size, MAX_PICTURES),
    maxNameBytes: Math.max(0, ...[...names].map((name) => name.length)),
  });

  if (!entries) {
    return undefined;
  }

  // Every file first by its name and size, so a bad one costs no decoding.
  if (
    entries.some(
      (entry) =>
        !names.has(entry.name) ||
        entry.method !== 0 ||
        entry.packed.length !== entry.size ||
        entry.size > MAX_PICTURE_BYTES
    ) ||
    entries.some((entry) => crc32(entry.packed) !== entry.crc)
  ) {
    return 'refused';
  }

  const kept: Array<{ name: string; data: Uint8Array }> = [];

  for (const entry of entries) {
    const data = reencodedPng(entry.packed, ZLIB);

    if (!data) {
      return 'refused';
    }

    kept.push({ name: entry.name, data });
  }

  return kept;
}

/**
 * What the Netlify UI and the CLI show of a submission without opening it:
 * the UTC day it came and its counts of results, nothing of the device.
 */
function metadataOf(report: DebugReport, day: string) {
  const total = counts(Object.values(report.results));

  return {
    receivedDay: day,
    passed: total.passed,
    warnings: total.warning,
    failed: total.failed,
    deviceLimits: total.limit,
    skipped: total.skipped,
  };
}

/** A new ID: the UTC date and six random characters, `261219-K7QX4M`. */
function newId(now: Date): string {
  const date = now.toISOString().slice(2, 10).replaceAll('-', '');
  // 32 divides 256, so each character is equally likely.
  const random = crypto.getRandomValues(new Uint8Array(6));

  return `${date}-${Array.from(random, (byte) => ID_ALPHABET[byte % 32]).join('')}`;
}

export default async function debugSubmit(
  request: Request,
  context: DeployContext
): Promise<Response> {
  if (request.method !== 'POST') {
    return refuse(405, 'only POST');
  }

  const origin = request.headers.get('origin');

  if (origin !== null && !ALLOWED_ORIGINS.some((rule) => rule.test(origin))) {
    return refuse(403, 'not from the device check page');
  }

  const type = request.headers.get('content-type') ?? '';
  const body = await readBody(request, MAX_BODY_BYTES);

  if (!body) {
    return refuse(413, 'too large');
  }

  if (!type.toLowerCase().startsWith('multipart/form-data')) {
    return refuse(400, 'not a form');
  }

  let form: FormData;

  try {
    form = await new Response(body, {
      headers: { 'content-type': type },
    }).formData();
  } catch {
    return refuse(400, 'not a form');
  }

  // Only the parts this page sends, each once: an older page sent a run
  // record and its Markdown, which are refused unread.
  const names = [...form.keys()];

  if (
    names.some((name) => !Object.hasOwn(PARTS, name)) ||
    new Set(names).size !== names.length ||
    Object.entries(PARTS).some(
      ([name, part]) =>
        (part.required && !form.has(name)) ||
        (form.has(name) && (typeof form.get(name) === 'string') === part.file)
    )
  ) {
    return refuse(400, REFRESH_MESSAGE, 'not the parts of a version 3 form');
  }

  const text = await textOf(form.get('report'));

  if (typeof text !== 'string') {
    return refuse(400, REFRESH_MESSAGE, 'not a report of version 3');
  }

  if (new TextEncoder().encode(text).length > MAX_REPORT_BYTES) {
    return refuse(400, 'report too large');
  }

  let report: DebugReport;

  try {
    report = cleanReport(JSON.parse(text), 'strict', SCENES);
  } catch (error) {
    // The reasons are fixed words; a value of the report is never logged.
    const reason = error instanceof ReportRefused ? error.message : 'not JSON';

    // A page opened before the site was updated, whose words this version
    // no longer takes, is asked to refresh as a page of another version.
    return reason === REFRESH_MESSAGE || reason === 'not JSON'
      ? refuse(400, REFRESH_MESSAGE, `not a report of version 3 (${reason})`)
      : reason === EARLIER_PAGE
        ? refuse(400, REFRESH_MESSAGE, reason)
        : refuse(400, NOT_TAKEN, reason);
  }

  const deviceField = form.get('deviceName');
  const name =
    typeof deviceField === 'string' || deviceField === null
      ? checkDeviceName(deviceField ?? undefined)
      : ({ kind: 'invalid' } as const);

  if (name.kind === 'invalid') {
    // Neither echoed nor logged.
    return refuse(400, DEVICE_NAME_REFUSED, 'a device name the rules refuse');
  }

  // A string field of a known name, its length checked before it is looked up.
  const setField = form.get('pictureSet');
  const pictureSet =
    typeof setField === 'string' && setField.length <= 40 ? setField : '';

  if (!Object.hasOwn(PICTURE_SETS, pictureSet)) {
    return refuse(400, 'unknown picture set');
  }

  if (!isPictureSetOf(report, pictureSet as PictureSet)) {
    return refuse(400, 'pictures do not match their set');
  }

  // The names of the pictures the set may hold, exactly: those the report
  // says its scenes drew.
  const pictureNames = drawnPictureNamesOf(
    SCENES,
    report.results,
    scenesOfSet(report, pictureSet as PictureSet)
  );
  const sendsPictures = pictureNames.size > 0;
  const picturesField = form.get('pictures');
  let pictures: ArrayBuffer | undefined;

  if (sendsPictures !== (picturesField !== null)) {
    return refuse(400, 'pictures do not match their set');
  }

  if (picturesField !== null) {
    const kept =
      typeof picturesField === 'string'
        ? undefined
        : picturesOf(
            new Uint8Array(await picturesField.arrayBuffer()),
            pictureNames
          );

    if (!kept) {
      return refuse(400, 'pictures are not a zip');
    }

    if (kept === 'refused') {
      return refuse(400, 'a picture the server does not take');
    }

    if (!kept.length) {
      return refuse(400, 'no picture the server takes');
    }

    // Every picture the scenes drew, unless the set says some were missing.
    if (
      (kept.length === pictureNames.size) ===
      (pictureSet as string).endsWith(':partial')
    ) {
      return refuse(400, 'pictures do not match their set');
    }

    pictures = await (await writeZip(kept, FIXED_ZIP_DATE)).arrayBuffer();
  }

  const store = getStore(STORE);

  try {
    for (let attempt = 0; attempt < ID_TRIES; attempt++) {
      const now = new Date();
      const id = newId(now);
      // The UTC day only: a time to the second would say more than a
      // maintainer needs to find a submission, which its ID does.
      const day = now.toISOString().slice(0, 10);
      const json = JSON.stringify({
        ...report,
        received: {
          id,
          day,
          deviceName: name.kind === 'valid' ? name.name : null,
          deploy: {
            context: context?.deploy?.context ?? null,
            id: context?.deploy?.id ?? null,
          },
          picturesLeftOut: !pictures,
          pictures: PICTURE_SETS[pictureSet as PictureSet],
        },
      });
      // An ID taken already gets another. The read skips the edge cache, so
      // it sees a submission written a moment ago.
      const taken = await store.getMetadata(`${id}/report.json`, {
        consistency: 'strong',
      });

      if (taken) {
        continue;
      }

      await store.set(`${id}/report.json`, json, {
        metadata: metadataOf(report, day),
      });

      try {
        // With the ID, so the file read alone matches its pictures.
        await store.set(
          `${id}/report.md`,
          reportMarkdown(report, { submissionId: id })
        );

        if (pictures) {
          await store.set(`${id}/pictures.zip`, pictures);
        }
      } catch (error) {
        // No half submission stays behind.
        await Promise.allSettled([
          store.delete(`${id}/report.json`),
          store.delete(`${id}/report.md`),
        ]);
        throw error;
      }

      return answer(201, { id });
    }
  } catch {
    // The error's own message can hold the store's addresses: not logged.
    console.log('debug-submit failed: the store refused a write');

    return answer(500, { error: 'could not store it; try again' });
  }

  return refuse(500, 'no free ID; try again');
}
