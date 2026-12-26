const fs = require('fs');
const path = require('path');
const {
  examplesByCategory,
} = require('../../../utils/ExampleRunner/example-info.json');

// Build path where the _redirects file should be placed
const buildDir = path.resolve(__dirname, '../build');
const redirectsPath = path.join(buildDir, '_redirects');

// Keep published example links working when a catalog entry is renamed.
const exampleRedirects = Object.values(examplesByCategory)
  .flatMap((examples) => Object.entries(examples))
  .filter(([, example]) => example.previousId)
  .map(
    ([id, { previousId }]) =>
      `/live-examples/${previousId}.html /live-examples/${id}.html 301`
  )
  .join('\n');

// The two guide landing pages keep their public URLs. Move the old
// references and raw Markdown links with them, including links from PRs.
const migration = '/docs/migration-guides/6x';
const markdown = '/docs/llm/migration-guides/6x';
const references = [
  ['1-next-viewports-only', 'next-viewports-only'],
  ['2-rendering-changes', 'rendering-changes'],
  ['3-api-map', 'api-map'],
  ['4-upgrade-step-by-step', 'upgrade-step-by-step'],
  ['5-two-viewport-example', 'two-viewport-example'],
  ['6-display-layer', 'viewport-display'],
  ['7-display-migration', 'display-migration'],
];
const migrationRedirects = [
  ...references.flatMap(([file, route]) => [
    `${migration}/${route} ${migration}/for-agents/${route}/ 301`,
    `${markdown}/${file}.md ${markdown}/for-agents/${file}.md 301`,
  ]),
  ...['for-agents', 'for-humans'].map(
    (folder) => `${markdown}/${folder}.md ${markdown}/${folder}/index.md 301`
  ),
  `${markdown}/diagrams/* ${markdown}/for-humans/diagrams/:splat 301`,
].join('\n');

// The stack and volume tutorials became one tutorial that renders a series.
const tutorials = '/docs/tutorials';
const tutorialMarkdown = '/docs/llm/tutorials';
const tutorialRedirects = ['basic-stack', 'basic-volume']
  .flatMap((page) => [
    `${tutorials}/${page} ${tutorials}/render-a-series/ 301`,
    `${tutorialMarkdown}/${page}.md ${tutorialMarkdown}/render-a-series.md 301`,
  ])
  .join('\n');

// Two short concept pages are gone: old address, old file, new address, new file.
const conceptRedirects = [
  [
    'concepts/design-considerations',
    'concepts/designConsiderations',
    'concepts/',
    'concepts',
  ],
  [
    'concepts/progressive-loading/static-wado',
    'concepts/progressive-loading/static-wado',
    'concepts/progressive-loading/encoding/',
    'concepts/progressive-loading/encoding',
  ],
]
  .flatMap(([page, file, newPage, newFile]) => [
    `/docs/${page} /docs/${newPage} 301`,
    `/docs/llm/${file}.md /docs/llm/${newFile}.md 301`,
  ])
  .join('\n');

// A short address of the rendering check, easy to dictate to someone testing
// a phone. Netlify passes the query string on, so `/check?scenario=ctMpr&cpu=1`
// opens that test drawn on the CPU. A 302, so that browsers do not keep the
// target for good and the address can point elsewhere later.
const shortRedirects = '/check /live-examples/renderingCheck.html 302';

// The device check is a live example served at /debug by a rewrite, so the
// address stays. Its page loads its scripts by relative paths, which from
// /debug would point at the site root, so the page gets a base address.
const debugPage = 'live-examples/debug.html';
const debugRewrite = `/debug /${debugPage} 200`;

function addBaseToDebugPage() {
  const file = path.join(buildDir, debugPage);

  if (!fs.existsSync(file)) {
    console.warn(`${debugPage} is missing: /debug will not load.`);
    return;
  }

  const html = fs.readFileSync(file, 'utf8');

  if (!html.includes('<base ')) {
    fs.writeFileSync(
      file,
      html.replace('<head>', '<head>\n    <base href="/live-examples/" />')
    );
  }
}

const redirectsContent = `# Netlify redirects
# Migration guide links
${migrationRedirects}
# Tutorials
${tutorialRedirects}
# Concepts
${conceptRedirects}
# Live examples
${exampleRedirects}
# Short addresses
${shortRedirects}
# The device check
${debugRewrite}
# SPA rules for our docs
/coverage    /coverage/index.html    200
/coverage/*  /coverage/:splat  200
/*    /index.html   200
`;

// Ensure the build directory exists
if (!fs.existsSync(buildDir)) {
  console.error(
    'Build directory does not exist. Make sure the Docusaurus build has completed.'
  );
  process.exit(1);
}

// Write the _redirects file
fs.writeFileSync(redirectsPath, redirectsContent);
addBaseToDebugPage();

console.log('_redirects file generated successfully in', redirectsPath);
