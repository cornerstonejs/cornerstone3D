/**
 * Sends a finished run to the Cornerstone team in one request to the docs
 * site's function (packages/docs/netlify/functions/debug-submit.mts): the
 * run's cleaned report (`report.ts`), a device name the person typed that
 * passed the page's rules, and the PNG pictures of the rendering check's
 * scenes alone. The function checks each field again, builds the stored
 * Markdown from the report itself, and answers with a submission ID the team
 * can look up.
 *
 * Netlify takes at most 6 MB a request and base64-encodes a binary body on
 * the way in, so a submission stays under 4 MB: when the pictures of every
 * scene do not fit, only the scenes that did not pass are sent, and when
 * those do not fit either, no pictures. The set sent says which, and
 * whether some pictures were missing in this browser; a zip with no
 * picture is never sent.
 */
import type { PictureZip } from './report';
import { scenesOfSet } from './shared/reportFormat';
import type { DebugReport, PictureSet } from './shared/reportFormat';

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

export type SubmitOutcome =
  | { ok: true; id: string; pictures: PictureSet }
  | { ok: false; reason: string };

/**
 * The pictures that fit in `room` bytes, and which they are: of every scene
 * that ran, or of those that did not pass, with `:partial` when some that
 * the report says they drew are missing. A zip of no picture is not sent: of
 * every scene, the set says this browser had none; of those that did not
 * pass, that the pictures of all were too large.
 */
export async function picturesWithin(
  room: number,
  report: DebugReport,
  zipOf: (scenes: string[]) => Promise<PictureZip>
): Promise<{ pictures?: Blob; set: PictureSet }> {
  const scenes = scenesOfSet(report, 'all');

  if (!scenes.length) {
    return { set: 'none:no-scenes' };
  }

  try {
    const all = await zipOf(scenes);

    if (!all.files) {
      return { set: 'none:unavailable' };
    }

    if (all.blob.size <= room) {
      return { pictures: all.blob, set: all.missing ? 'all:partial' : 'all' };
    }

    const notPassed = scenesOfSet(report, 'not-passed');

    if (notPassed.length && notPassed.length < scenes.length) {
      const some = await zipOf(notPassed);

      if (some.files && some.blob.size <= room) {
        return {
          pictures: some.blob,
          set: some.missing ? 'not-passed:partial' : 'not-passed',
        };
      }
    }

    return { set: 'none:too-large' };
  } catch {
    return { set: 'none:zip-failed' };
  }
}

/**
 * Sends the run; never throws. `deviceName` is a name that passed the
 * page's rules, or undefined. `zipOf` builds the pictures zip of the given
 * scenes.
 */
export async function submitRun({
  report,
  deviceName,
  zipOf,
}: {
  report: DebugReport;
  deviceName?: string;
  zipOf: (scenes: string[]) => Promise<PictureZip>;
}): Promise<SubmitOutcome> {
  const json = new Blob([JSON.stringify(report)], {
    type: 'application/json',
  });
  const room =
    SUBMIT_LIMIT -
    FORM_OVERHEAD -
    json.size -
    new Blob([deviceName ?? '']).size;
  const { pictures, set } = await picturesWithin(room, report, zipOf);
  const form = new FormData();

  form.append('report', json, 'report.json');
  form.append('pictureSet', set);

  if (deviceName) {
    form.append('deviceName', deviceName);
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
