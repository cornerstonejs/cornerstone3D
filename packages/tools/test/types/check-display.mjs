import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check the examples as a consumer of the packages built by build:esm.
// Keep the Markdown line numbers in diagnostics.
const guide = resolve(
  'packages/docs/docs/migration-guides/6x/6-display-layer.md'
);
const filename = guide + '.ts';
let typescript = false;
let examples = 0;
const code = readFileSync(guide, 'utf8')
  .split(/\r?\n/)
  .map((line) => {
    if (line.startsWith('```')) {
      typescript = line.trim() === '```ts';
      if (typescript) examples++;
      return '';
    }
    return typescript ? line : '';
  });
if (!examples) throw new Error('No TypeScript examples in the display guide');
code.push(`
  import type { Types } from '@cornerstonejs/core';
  import type { Types as ToolTypes } from '@cornerstonejs/tools';
  declare const leftViewport: Types.IViewport, rightViewport: Types.IViewport;
  declare const lengthRecord: ToolTypes.Annotation;
  declare const labelmapImageIds: string[], sourceImageIds: string[];
  declare const accepted: boolean;
  declare function smoothMask(mask: Uint8Array, dimensions: Types.Point3, signal: AbortSignal): Promise<Uint8Array>;
`);

const options = {
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  module: ts.ModuleKind.Preserve,
  target: ts.ScriptTarget.ES2022,
};
const host = ts.createCompilerHost(options);
const readFile = host.readFile;
host.readFile = (path) =>
  path === filename ? code.join('\n') : readFile(path);
const targets = resolve('packages/tools/test/types/mixedDisplayTargets.ts');
const program = ts.createProgram(
  [resolve('packages/tools/test/types/display.ts'), targets, filename],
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
    ts
      .formatDiagnostics(diagnostics, host)
      .replaceAll('6-display-layer.md.ts', '6-display-layer.md')
  );
  process.exitCode = 1;
} else {
  console.log(
    `Display API and ${examples} guide examples pass strict TypeScript checks.`
  );
}
