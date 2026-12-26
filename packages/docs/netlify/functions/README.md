# Functions of the docs site

`debug-submit.mts` takes the runs that people send from the device check at
`/debug` (a POST to `/api/debug-submit`). Both docs deploy workflows ship this
folder with `--functions`, previews included.

## What one submission holds

The page sends the report of a run in the format that the page and the
function share, version 3
(`packages/core/examples/debug/shared/reportFormat.ts`). Every text of a
report is one the page writes: for each check, the format gives the labels
of its rows and the exact form of each value, summary, warning and line of
evidence, of fixed words and typed values (numbers, GL names, error names,
the names of formats, panes and checks). Each measurement has the precision
and range its check writes, wherever it appears, with or without its fact;
only the values a GL read gave are kept exact. The function checks every
field against it, and the run as a whole, with one rule for every form of a
result:

- each result is of one kind by its status and the form of its words, never
  by words left out: a skip of the runner or of the check, a stop, a reload,
  a device limit, a scene, or a result the check measured; each kind holds
  only the fields, rows and lines it writes, and has the status it gives (a
  scene's from its own Status row; a measured result's one its check gives,
  with a warning exactly when it did not pass);
- every check of the run has a result, each row once and each row of a
  table once; a value a check shows again of its facts or its rows (the
  device, its GPU and limits, the heap, a count of rows) is that value, and
  a device limit names the device as the facts do;
- a run has no time limit, so a check may start whatever the time spent
  before it. Pages up to 6.0.0-beta.31 had one: a run with a budget or a skip
  for time is one of theirs, and is still taken when each of its checks
  started only as that limit let it, with the runner's rounding, and each
  skip for time names the check's estimate and the time left then
  (`PAST_TIME_LIMIT`);
- an error is of a check that ran (or of the page around the checks), of a
  kind and code the page records during it;
- the version is the one Cornerstone's init found.

It refuses a report of
another version, or a form with a part of another name or a part twice,
before it stores anything, with "Refresh the page and run the check again."
Each submission gets an ID such as `261219-K7QX4M` (the UTC date and
six random characters) and up to three files in the site-wide Netlify Blobs
store `debug-submissions`:

- `<ID>/report.json`: the report the function accepted, with `received`
  added by the function: the ID, the UTC day, the device name the person typed
  (only when it passes the rules of `shared/deviceName.ts`, which the page
  applies first), the deploy that took it (context and ID), and which
  pictures were sent. Its metadata, shown without opening the file: the UTC
  day it came and the numbers of checks passed, with warnings, failed, at a
  device limit and skipped.
- `<ID>/report.md`: the Markdown of that report, which the function builds
  with the page's code, with a Submission ID row that the page's copy does
  not have. No Markdown the page sends is kept.
- `<ID>/pictures.zip`: the PNG pictures of the rendering check's scenes,
  which the function rebuilds from the page's zip
  (`packages/core/examples/debug/shared/pictureFiles.ts`). The page's zip
  must be in the form the page writes, read within bounds: no more files
  than the set has pictures, each stored and named exactly as a picture
  the report says a scene of the set drew (the drawn and expected picture
  of each pane whose `Pane <label>` row has the verdict of a drawn picture,
  and of the oblique plane of the pane the scene turns), with no comment,
  gap or second name; all of them, unless the set says some were missing,
  and then not all. Each picture must be a whole PNG of at most 200 pixels
  a side, 8 bits a channel and 1.5 MB, in full colour or grey with no
  palette or transparency key; the function decodes its pixels within
  those bounds, with the decoder the page uses (`inflateExact`), as one
  zlib stream with nothing after it, and encodes them again with its
  header, its pixels, its end and, when it had one, an sRGB chunk of one
  of the four rendering intents: no gamma, chromaticities, text, EXIF, ICC
  profile, time or other chunk. Any other file refuses the submission.
  Each picture is dated 1980-01-01. The page keeps in both its zips only
  the pictures the report says the scenes drew that decode whole, rebuilt
  the same way, and counts each other picture the report names once as
  missing: gone from the browser, stored without its pictures, of a scene
  whose result the browser lost, or not decoding whole. It sends the
  pictures of every scene that ran, or, when they do not fit in 4 MB, only
  those of the scenes that did not pass; `received.pictures` says which,
  and whether some pictures were missing in the browser. When no picture
  is left to send, the page sends none and says why: too large, none in
  the browser, no scene ran, or the zip could not be built. A zip with no
  picture is refused.

The function stores no IP address, request header, cookie or location: it
does not read them. Its log lines give fixed reasons only, never a value of a
report, a device name or an ID. Netlify applies the rate limit in its
`config` (5 a minute per IP) before the function runs. Nothing reads
submissions back over the web.

## Finding one

Only members of the OHIF team on Netlify can read them.

- **Netlify UI:** project `cornerstone-3d-docs` > Data & storage > Blobs >
  store `debug-submissions` > the ID's folder > Download.
- **CLI**, from the repository root. `--filter docs` takes the site from
  `packages/docs/.netlify/state.json`; `NETLIFY_SITE_ID` overrides it.

```sh
npx -y netlify-cli@27.5.2 login
npx -y netlify-cli@27.5.2 blobs:list debug-submissions --filter docs --prefix 261219-K7QX4M/
npx -y netlify-cli@27.5.2 blobs:get debug-submissions 261219-K7QX4M/report.json --filter docs -O report.json
npx -y netlify-cli@27.5.2 blobs:get debug-submissions 261219-K7QX4M/pictures.zip --filter docs -O pictures.zip
```

## Deleting one

List the files under the ID, with the slash so that no other ID matches,
delete each file the list shows by its exact key, then list again: the second
list must be empty.

```sh
ID=261219-K7QX4M
npx -y netlify-cli@27.5.2 blobs:list debug-submissions --filter docs --prefix "$ID/"
for file in report.json report.md pictures.zip; do
  npx -y netlify-cli@27.5.2 blobs:delete debug-submissions "$ID/$file" --filter docs --force
done
npx -y netlify-cli@27.5.2 blobs:list debug-submissions --filter docs --prefix "$ID/"
```

The function writes those three files. If the first list shows another file,
delete it the same way. A name under the ID that is not plain (only dots, or
a `%`, `\`, `?`, `#`, space or control character) could address another key
once it is put into a URL: look at it in the Netlify UI before deleting
anything. The daily cleanup leaves such keys alone too, and counts them.

If the submission has a review entry (next section), delete it too:

```sh
npx -y netlify-cli@27.5.2 blobs:delete debug-reviews "$ID" --filter docs --force
```

## Marking one reviewed

A second store, `debug-reviews`, records which submissions the team has
looked at. The function never reads or writes it, and the daily cleanup does
not touch it. Its key is the submission ID, and its value is JSON:

```json
{
  "id": "261219-K7QX4M",
  "reviewed": "2026-12-21",
  "verdict": "green",
  "cornerstone": "6.0.0-beta.22",
  "device": "Chrome 159 · Android 14 · SM-S921B · Samsung · Vulkan (ANGLE)",
  "summary": "All 53 checks passed.",
  "followUp": null
}
```

- `verdict`: `green` when every check that ran passed, `yellow` for warnings
  or device limits only, `red` when a check failed or the page reloaded.
- `device`: the browser, system, model code and GPU line the page recorded.
  Never the device name the person typed.
- `followUp`: what is left to do, such as a bug number or a rerun, or `null`.

The new submissions are the IDs in `debug-submissions` with no entry in
`debug-reviews`. Compare the two lists, read each new report, then write its
entry:

```sh
npx -y netlify-cli@27.5.2 blobs:list debug-submissions --filter docs --json
npx -y netlify-cli@27.5.2 blobs:list debug-reviews --filter docs --json
npx -y netlify-cli@27.5.2 blobs:set debug-reviews 261219-K7QX4M --input review.json --filter docs
```

## Retention

`debug-cleanup.mts` deletes submissions more than 90 days old; it does not
touch `debug-reviews`, so the review entries of removed submissions stay until
someone deletes them. Netlify runs it every day at 00:00 UTC
(`schedule: '@daily'`), on the published production deploy only: deploy
previews carry it but never run it on schedule. The store
is site-wide, so that run also takes the submissions of previews and those
kept before the job existed. It starts with the first production deploy that
has it, once 6.0 is on `main` and `build-docs.yml` has deployed it.

- **What it deletes:** every file under an ID dated more than 90 days before
  the UTC date of the run, with its metadata: `261219-K7QX4M`, received on
  19 Dec 2026, goes in the run of 20 Mar 2027. It never touches a key that is
  not `<ID>/<file>` with an ID of the function's form and a real date. Under
  the ID it deletes only plain names (letters, digits, `_`, `.` and `-`, not
  only dots); it counts any other key there for a look by hand.
- **Failures:** the Blobs client retries a failed request. The job then lists
  the store again and deletes what is still there, in up to three rounds, and
  starts no delete after 20 seconds (Netlify stops a scheduled function at
  30). What is left goes in the next day's run.
- **Log:** one line a run, with counts and no ID, such as
  `debug-cleanup: removed 9 files of 4 submissions older than 90 days; kept 12 files of 5 submissions; left 0 other keys alone`.
  It is an error line when files are still there, the store could not be
  listed, or a key under an ID has a name that is not plain.

The device check's privacy section says "Deletion: there’s no automatic
expiry yet" until a run of the production deploy is seen here. To check that
it ran:

- **Netlify UI:** project `cornerstone-3d-docs` > Cloud compute > Functions >
  `debug-cleanup`: a **Scheduled** badge with the next run, and a log, kept
  for at least a day, with one `debug-cleanup:` line after each 00:00 UTC.
  **Run now** runs it at once; on a deploy preview it runs that preview's code
  against the same store.
- **CLI**, the log of the last day:

  ```sh
  npx -y netlify-cli@27.5.2 logs --filter docs --source functions --function debug-cleanup --since 24h
  ```

- **The store:** `blobs:list debug-submissions --filter docs` lists no ID
  dated more than 90 days ago.
- **Tests**, from the repository root, run the job with a simulated clock
  against a local Blobs server:

  ```sh
  node --test packages/docs/netlify/debug-cleanup.test.mjs
  ```

## Tests

From the repository root, with Node 24 and the workspace installed:

```sh
node --test packages/docs/netlify/debug-submit.test.mjs
```

It runs the function against a local Blobs server: a submission is stored
with the right ID, files and metadata, its zip holds only the pictures it
may, encoded again, device names follow the page's rules, no IP address,
header, cookie or refused value is kept or logged, and every refusal stores
nothing.
