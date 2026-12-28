import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { cases, reportVersion } from './harness.mjs';

// The startup reporter that every test page carries inline (startup.js).
export const startupScript = readFileSync(
  new URL('./startup.js', import.meta.url),
  'utf8'
);

// The version that the page at this path of a build writes into its report,
// as the runner expects it for the page's cases.
export function pageVersion(page) {
  const name = Object.keys(cases).find(
    (key) => cases[key].split('?')[0] === page
  );
  if (!name) throw Error('Not a test page: ' + page);
  return reportVersion(name);
}

// A Vite plugin that puts the startup reporter into each page of a build.
// Module scripts run only after the whole page is parsed, so the reporter at
// the end of the page still listens before any of them runs, and it stays
// clear of a charset declaration near the start. `prefix` is where the build
// is served: 'v5/' for the 5.29.5 baseline.
export function startupReporter(root, prefix = '') {
  return {
    name: 'startup-reporter',
    transformIndexHtml(html, { filename }) {
      const page = prefix + relative(root, filename).split(sep).join('/');
      return [
        {
          tag: 'script',
          attrs: { 'data-version': pageVersion(page) },
          children: startupScript,
          injectTo: 'body',
        },
      ];
    },
  };
}
