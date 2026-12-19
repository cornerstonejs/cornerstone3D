/**
 * Sends a finished run to the Cornerstone team in one request to the docs
 * site's function (packages/docs/netlify/functions/debug-submit.mts): the run
 * record, the Markdown report, the device name the person may type, and the
 * pictures of the rendering check's scenes. The answer is a submission ID the
 * team can look up.
 *
 * Netlify takes at most 6 MB a request and base64-encodes a binary body on
 * the way in, so a submission stays under 4 MB: when the pictures of every
 * scene do not fit, only the scenes that did not pass are sent, and when
 * those do not fit either, no pictures.
 */
import type { CheckStatus, PictureSet, RunRecord } from './types';

/** Root-relative, so the page's base address (/live-examples/) does not apply. */
const SUBMIT_URL = '/api/debug-submit';
/** The most a submission sends, in bytes. */
export const SUBMIT_LIMIT = 4_000_000;
/** Room for the form's own lines around the parts. */
const FORM_OVERHEAD = 2000;
/** A slow phone connection sends 4 MB in about a minute. */
const ANSWER_WITHIN_MS = 120_000;
/** An ID as the function makes it: the UTC date and six characters. */
const ID = /^\d{6}-[0-9A-HJKMNP-TV-Z]{6}$/;
const SCENE = 'cs.scenario.';
const NOT_PASSED: CheckStatus[] = ['failed', 'warning', 'limit'];

export type SubmitOutcome =
  | { ok: true; id: string; pictures: PictureSet }
  | { ok: false; reason: string };

/** The scenes of the run that drew pictures, or those with these statuses. */
function scenesOf(record: RunRecord, statuses?: CheckStatus[]): string[] {
  return Object.values(record.results)
    .filter(
      (result) =>
        result.id.startsWith(SCENE) &&
        result.status !== 'skipped' &&
        (!statuses || statuses.includes(result.status))
    )
    .map((result) => result.id.slice(SCENE.length));
}

/** The pictures that fit in `room` bytes, and which they are. */
async function picturesWithin(
  room: number,
  record: RunRecord,
  zipOf: (scenes: string[]) => Promise<Blob>
): Promise<{ pictures?: Blob; set: PictureSet }> {
  const scenes = scenesOf(record);

  if (!scenes.length) {
    return { set: 'none:no-scenes' };
  }

  try {
    const all = await zipOf(scenes);

    if (all.size <= room) {
      return { pictures: all, set: 'all' };
    }

    const notPassed = scenesOf(record, NOT_PASSED);

    if (notPassed.length && notPassed.length < scenes.length) {
      const some = await zipOf(notPassed);

      if (some.size <= room) {
        return { pictures: some, set: 'not-passed' };
      }
    }

    return { set: 'none:too-large' };
  } catch {
    return { set: 'none:zip-failed' };
  }
}

/**
 * Sends the run; never throws. `zipOf` builds the pictures zip of the given
 * scenes.
 */
export async function submitRun({
  record,
  markdown,
  deviceName,
  zipOf,
}: {
  record: RunRecord;
  markdown: string;
  deviceName: string;
  zipOf: (scenes: string[]) => Promise<Blob>;
}): Promise<SubmitOutcome> {
  const json = new Blob([JSON.stringify(record)], { type: 'application/json' });
  const report = new Blob([markdown], { type: 'text/markdown' });
  const name = deviceName.trim();
  const room =
    SUBMIT_LIMIT -
    FORM_OVERHEAD -
    json.size -
    report.size -
    new Blob([name]).size;
  const { pictures, set } = await picturesWithin(room, record, zipOf);
  const form = new FormData();

  form.append('record', json, 'record.json');
  form.append('report', report, 'report.md');
  form.append('pictureSet', set);

  if (name) {
    form.append('deviceName', name);
  }

  if (pictures) {
    form.append('pictures', pictures, 'pictures.zip');
  }

  let response: Response;

  try {
    response = await fetch(SUBMIT_URL, {
      method: 'POST',
      body: form,
      // The function reads neither: they are not sent.
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout?.(ANSWER_WITHIN_MS),
    });
  } catch (error) {
    return {
      ok: false,
      reason:
        (error as Error)?.name === 'TimeoutError'
          ? 'no answer within 2 minutes'
          : 'no connection',
    };
  }

  if (response.status === 429) {
    return { ok: false, reason: 'too many tries; wait a minute' };
  }

  // JSON from the function; another server may answer with a page.
  const body = await response.json().catch(() => undefined);

  if (
    response.status === 201 &&
    typeof body?.id === 'string' &&
    ID.test(body.id)
  ) {
    return { ok: true, id: body.id, pictures: set };
  }

  const words =
    typeof body?.error === 'string' && body.error.length < 80
      ? `: ${body.error}`
      : '';

  return {
    ok: false,
    reason: `the server said no (${response.status}${words})`,
  };
}
