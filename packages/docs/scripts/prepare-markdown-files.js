/**
 * Script to copy and prepare markdown files for static hosting
 * This script copies all markdown files from the docs directory (excluding api and assets)
 * to a llm directory where they can be accessed directly without Docusaurus rendering
 */

const fs = require('fs');
const path = require('path');
const { glob } = require('glob');

// Base docs directory
const baseDocsDir = path.join(__dirname, '../docs');
// Output directory for LLM markdown files
const outputDir = path.join(__dirname, '../build/docs/llm');

// Create the output directory structure
function createDirectoryIfNotExists(directoryPath) {
  if (!fs.existsSync(directoryPath)) {
    fs.mkdirSync(directoryPath, { recursive: true });
  }
}

// The images that a page shows, by their relative links. The rendered site
// bundles these under other names, so a raw page needs the originals.
function copyImages(filePath, content) {
  const links = content.matchAll(/!\[[^\]]*\]\((\.[^)\s]+)/g);
  for (const [, link] of links) {
    const source = path.resolve(path.dirname(filePath), link);
    const target = path.join(outputDir, path.relative(baseDocsDir, source));
    createDirectoryIfNotExists(path.dirname(target));
    fs.copyFileSync(source, target);
  }
}

// Process a markdown file
function processMarkdownFile(filePath) {
  try {
    // Read the content of the markdown file
    const content = fs.readFileSync(filePath, 'utf8');

    // Get the relative path from baseDocsDir
    const relativePath = path.relative(baseDocsDir, filePath);

    // Determine the output directory
    const outputFilePath = path.join(outputDir, relativePath);
    const outputFileDir = path.dirname(outputFilePath);

    // Create the directory if it doesn't exist
    createDirectoryIfNotExists(outputFileDir);

    // Only Docusaurus knows `pathname://`. The path behind it is on this site.
    fs.writeFileSync(
      outputFilePath,
      content.replaceAll('](pathname:///', '](/')
    );
    copyImages(filePath, content);

    console.log(`Processed: ${relativePath}`);
  } catch (error) {
    console.error(`Error processing file ${filePath}:`, error);
  }
}

// Main function
async function prepareMarkdownFiles() {
  // Create the base output directory
  createDirectoryIfNotExists(outputDir);

  // Older links name the diagrams of the guides without their pages, so
  // copy all of them and not only the ones that a page shows.
  const diagrams = await glob('migration-guides/**/diagrams/*.svg', {
    cwd: baseDocsDir,
  });
  for (const relativePath of diagrams) {
    const target = path.join(outputDir, relativePath);
    createDirectoryIfNotExists(path.dirname(target));
    fs.copyFileSync(path.join(baseDocsDir, relativePath), target);
  }

  // Find all markdown files in the docs directory
  const markdownFiles = await glob(`${baseDocsDir}/**/*.md`, {
    ignore: [`${baseDocsDir}/api/**/*.md`, `${baseDocsDir}/assets/**/*.md`],
  });

  console.log(`Found ${markdownFiles.length} markdown files to process.`);

  // Process each markdown file
  markdownFiles.forEach(processMarkdownFile);

  console.log('Markdown file preparation complete.');
}

// Run the script
prepareMarkdownFiles();
