import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check the examples as a consumer of the packages built by build:esm.
// Keep the Markdown line numbers in diagnostics.
const files = new Map();
let examples = 0;

for (const name of ['6-display-layer.md', '7-display-migration.md']) {
  const path = resolve('packages/docs/docs/migration-guides/6x', name);
  let inExample = false;
  const start = examples;
  const code = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith('```')) {
        inExample = line.trim() === '```ts';
        if (inExample) examples++;
        return '';
      }
      return inExample ? line : '';
    });
  if (examples === start) throw new Error('No TypeScript examples in ' + path);
  if (name === '6-display-layer.md') {
    code.push(`
  import type { Types } from '@cornerstonejs/core';
  import type { Types as ToolTypes } from '@cornerstonejs/tools';
  declare const leftViewport: Types.IViewport, rightViewport: Types.IViewport;
  declare const lengthRecord: ToolTypes.Annotation;
  declare const labelmapImageIds: string[], sourceImageIds: string[];
  declare const accepted: boolean;
  declare function smoothMask(mask: Uint8Array, dimensions: Types.Point3, signal: AbortSignal): Promise<Uint8Array>;
`);
  }
  files.set(path + '.ts', code.join('\n'));
}

const options = {
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  module: ts.ModuleKind.Preserve,
  target: ts.ScriptTarget.ES2022,
};
const host = ts.createCompilerHost(options);
const readFile = host.readFile;
host.readFile = (path) => files.get(path) ?? readFile(path);
const targets = resolve('packages/tools/test/types/mixedDisplayTargets.ts');
const program = ts.createProgram(
  [
    resolve('packages/tools/test/types/display.ts'),
    resolve('packages/codemods/test/viewer/after.ts'),
    resolve('packages/tools/test/types/stateImports.ts'),
    targets,
    ...files.keys(),
  ],
  options,
  host
);
const relaxed = ts.createProgram([targets], {
  ...options,
  strictNullChecks: false,
});
const diagnostics = [
  ...ts.getPreEmitDiagnostics(program),
  ...ts.getPreEmitDiagnostics(relaxed),
];
if (diagnostics.length) {
  console.error(
    ts.formatDiagnostics(diagnostics, host).replaceAll('.md.ts', '.md')
  );
  process.exitCode = 1;
} else {
  console.log(
    `Display API and ${examples} guide examples pass strict TypeScript checks.`
  );
}
