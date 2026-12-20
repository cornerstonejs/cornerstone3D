# Functions of the docs site

`debug-submit.mts` takes the runs that people send from the device check at
`/debug` (a POST to `/api/debug-submit`). Both docs deploy workflows ship this
folder with `--functions`, previews included.

## What one submission holds

Each submission gets an ID such as `261219-K7QX4M` (the UTC date and six
random characters) and up to three files in the site-wide Netlify Blobs store
`debug-submissions`:

- `<ID>/report.json`: the run record of the page, with `received` added by the
  function: the ID, the time, the device name the person typed, the deploy that
  took it (context and ID), and which pictures were sent. Its metadata, shown
  without opening the file: the time, the device name, the model, the browser,
  the GPU, and the numbers of checks passed, with warnings, failed, at a device
  limit and skipped.
- `<ID>/report.md`: the Markdown report as the page shows it.
- `<ID>/pictures.zip`: the pictures of the rendering check's scenes, as
  **Download images** saves them, with `summary.txt` to read first. The page
  keeps a submission under 4 MB: when the pictures of every scene do not fit,
  it sends only the scenes that did not pass, and when those do not fit
  either, none.

The function stores no IP address, request header, cookie or location: it
does not read them. Its log lines give only the ID and the sizes. Netlify
applies the rate limit in its `config` (5 a minute per IP) before the function
runs. Nothing reads submissions back over the web.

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

Delete the files of the ID:

```sh
for file in report.json report.md pictures.zip; do
  npx -y netlify-cli@27.5.2 blobs:delete debug-submissions "261219-K7QX4M/$file" --filter docs --force
done
```

## Retention

`debug-cleanup.mts` deletes submissions more than 90 days old. Netlify runs
it every day at 00:00 UTC (`schedule: '@daily'`), on the published production
deploy only: deploy previews carry it but never run it on schedule. The store
is site-wide, so that run also takes the submissions of previews and those
kept before the job existed. It starts with the first production deploy that
has it, once 6.0 is on `main` and `build-docs.yml` has deployed it.

- **What it deletes:** every file under an ID dated more than 90 days before
  the UTC date of the run, with its metadata: `261219-K7QX4M`, received on
  19 Dec 2026, goes in the run of 20 Mar 2027. It never touches a key that is
  not `<ID>/<file>` with an ID of the function's form and a real date.
- **Failures:** the Blobs client retries a failed request. The job then lists
  the store again and deletes what is still there, in up to three rounds, and
  starts no delete after 20 seconds (Netlify stops a scheduled function at
  30). What is left goes in the next day's run.
- **Log:** one line a run, with counts and no ID, such as
  `debug-cleanup: removed 9 files of 4 submissions older than 90 days; kept 12 files of 5 submissions; left 0 other keys alone`.
  It is an error line when files are still there or the store could not be
  listed.

The device check says "There’s no automatic expiry yet" until a run of the
production deploy is seen here. To check that it ran:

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
with the right ID, files and metadata, no IP address, header or cookie value
is kept, and every refusal stores nothing.
