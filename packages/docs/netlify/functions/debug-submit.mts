/**
 * Takes one finished run of the device check at /debug and keeps it for the
 * Cornerstone team: the run record, the Markdown report, the pictures zip
 * when the page sends one, and a device name the person may type. Each
 * submission gets an ID such as `261219-K7QX4M` (the UTC date and six random
 * characters), which the page shows so the person can name it in an issue.
 * Nothing reads submissions back over the web: the team finds them in the
 * Netlify UI or with the CLI (see README.md next to this file).
 *
 * The function reads no IP address, header value, cookie or location, so it
 * stores none. Netlify applies the rate limit of `config` before the function
 * runs.
 */
import { getStore } from '@netlify/blobs';

/** A site-wide store: every deploy of the site, previews too, writes here. */
const STORE = 'debug-submissions';
/** The page keeps a submission under about 4 MB; Netlify refuses over 6 MB. */
const MAX_BODY_BYTES = 5_000_000;
/** The largest real report is about 51,000 characters. */
const MAX_REPORT_BYTES = 500_000;
const MAX_NAME_LENGTH = 100;
/** Crockford's base32: no I, L, O or U, so an ID reads back without doubt. */
const ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ID_TRIES = 5;
/** The first bytes of a zip file, `PK\x03\x04`. */
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
/** The pages that may send: the docs site, its deploys, a local server. */
const ALLOWED_ORIGINS = [
  /^https:\/\/(www\.)?cornerstonejs\.org$/,
  /^https:\/\/([a-z0-9-]+--)?cornerstone-3d-docs\.netlify\.app$/,
  /^http:\/\/localhost:\d{1,5}$/,
];
/** What the page says it did with the pictures, as the team reads it. */
const PICTURE_SETS: Record<string, string> = {
  all: 'all scenes',
  'not-passed': 'only the scenes that did not pass: all of them were too large',
  'none:too-large': 'left out: too large',
  'none:no-scenes': 'none: no scene ran',
  'none:zip-failed': 'left out: the page could not build them',
};

export const config = {
  path: '/api/debug-submit',
  method: 'POST',
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
  // The docs deploy packs functions with packages/docs as their base and
  // follows imports only inside it, while the workspace keeps @netlify/blobs
  // in the root node_modules: named here, relative to this folder, it ships.
  includedFiles: ['../../../../node_modules/@netlify/blobs/**'],
};

/** The part of Netlify's context this function reads: the deploy that ran it. */
type DeployContext = { deploy?: { context?: string; id?: string } };

type Facts = Record<string, unknown>;
type Result = { status?: unknown; facts?: Facts; rows?: unknown };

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

function refuse(status: number, error: string): Response {
  console.log(`debug-submit refused: ${status} ${error}`);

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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A record of the device check: the page writes these fields first. */
function isRun(record: unknown): record is { results: Record<string, Result> } {
  return (
    isObject(record) &&
    record.kind === 'cornerstone-debug-run' &&
    record.schema === 1 &&
    isObject(record.results)
  );
}

/**
 * The name the person typed: whitespace made single spaces, control and
 * direction characters removed, at most 100 characters.
 */
function cleanName(value: string | undefined): string | undefined {
  const name = Array.from(
    (value ?? '')
      .replace(/\s+/g, ' ')
      .replace(/[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '')
      .trim()
  )
    .slice(0, MAX_NAME_LENGTH)
    .join('')
    .trim();

  return name || undefined;
}

/** Text cut to at most `bytes` bytes of UTF-8, whole characters only. */
function clip(value: unknown, bytes: number): string | undefined {
  if (typeof value !== 'string' || !value) {
    return undefined;
  }

  const encoder = new TextEncoder();
  let text = '';

  for (const character of value) {
    if (encoder.encode(text + character).length > bytes) {
      break;
    }

    text += character;
  }

  return text;
}

/** The value of a row of a check, such as the browser in "Chrome 147". */
function rowValue(result: Result | undefined, name: string): unknown {
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  const row = rows.find((entry) => isObject(entry) && entry.name === name);

  return isObject(row) ? row.value : undefined;
}

/**
 * What the Netlify UI and the CLI show of a submission without opening it.
 * Netlify keeps up to 2 KB of metadata a blob: every text is cut short.
 */
function metadataOf(
  results: Record<string, Result>,
  receivedAt: string,
  deviceName: string | undefined
) {
  const browser = results['device.browser'];
  const webgl = results['webgl.contexts']?.facts ?? {};
  const count = (status: string) =>
    Object.values(results).filter(
      (result) => isObject(result) && result.status === status
    ).length;

  return {
    receivedAt,
    deviceName: clip(deviceName, 400),
    model: clip(browser?.facts?.model, 80),
    browser: clip(rowValue(browser, 'Browser'), 80),
    gpu: clip(webgl.unmaskedRenderer ?? webgl.renderer, 200),
    passed: count('passed'),
    warnings: count('warning'),
    failed: count('failed'),
    deviceLimits: count('limit'),
    skipped: count('skipped'),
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

  let record: unknown;

  try {
    record = JSON.parse((await textOf(form.get('record'))) ?? '');
  } catch {
    record = undefined;
  }

  if (!isRun(record)) {
    return refuse(400, 'not a device check run');
  }

  const report = await textOf(form.get('report'));

  if (typeof report !== 'string' || !report) {
    return refuse(400, 'no report');
  }

  if (new TextEncoder().encode(report).length > MAX_REPORT_BYTES) {
    return refuse(400, 'report too large');
  }

  const picturesField = form.get('pictures');
  let pictures: ArrayBuffer | undefined;

  if (picturesField !== null) {
    pictures =
      typeof picturesField === 'string'
        ? undefined
        : await picturesField.arrayBuffer();
    const start = new Uint8Array(pictures ?? new ArrayBuffer(0), 0);

    if (!ZIP_SIGNATURE.every((byte, index) => start[index] === byte)) {
      return refuse(400, 'pictures are not a zip');
    }
  }

  const deviceName = cleanName(await textOf(form.get('deviceName')));
  const pictureSet = (await textOf(form.get('pictureSet'))) ?? '';
  const store = getStore(STORE);
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  try {
    for (let attempt = 0; attempt < ID_TRIES; attempt++) {
      const now = new Date();
      const id = newId(now);
      const receivedAt = now.toISOString();
      const json = JSON.stringify({
        ...record,
        received: {
          id,
          at: receivedAt,
          deviceName: deviceName ?? null,
          deploy: {
            context: context?.deploy?.context ?? null,
            id: context?.deploy?.id ?? null,
          },
          picturesLeftOut: !pictures,
          pictures:
            PICTURE_SETS[pictureSet] ?? (pictures ? 'sent' : 'left out'),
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
        metadata: metadataOf(record.results, receivedAt, deviceName),
      });

      try {
        await store.set(`${id}/report.md`, report);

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

      console.log(
        `debug-submit ${id}: record ${bytes(json)} B, report ${bytes(report)} B, pictures ${pictures?.byteLength ?? 0} B`
      );

      return answer(201, { id });
    }
  } catch (error) {
    console.log(
      `debug-submit failed: ${error instanceof Error ? error.message : 'unknown error'}`
    );

    return answer(500, { error: 'could not store it; try again' });
  }

  return refuse(500, 'no free ID; try again');
}
