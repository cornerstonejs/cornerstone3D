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

## Tests

From the repository root, with Node 24 and the workspace installed:

```sh
node --test packages/docs/netlify/debug-submit.test.mjs
```

It runs the function against a local Blobs server: a submission is stored
with the right ID, files and metadata, no IP address, header or cookie value
is kept, and every refusal stores nothing.
