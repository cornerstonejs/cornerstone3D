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

const redirectsContent = `# Netlify redirects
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
