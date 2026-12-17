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

const redirectsContent = `# Netlify redirects
# Migration guide links
${migrationRedirects}
# Live examples
${exampleRedirects}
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

console.log('_redirects file generated successfully in', redirectsPath);
