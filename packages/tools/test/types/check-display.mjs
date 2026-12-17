import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check the examples as a consumer of the packages built by build:esm.
// Keep the Markdown line numbers in diagnostics.
const files = new Map();
let examples = 0;

const guides = [
  '5-two-viewport-example.md',
  '6-display-layer.md',
  '7-display-migration.md',
];
const concepts = [
  'stateManagement',
  'annotation/index',
  'annotation/annotationGroups',
  'annotation/annotationManager',
  'annotation/config',
  'annotation/locking',
  'annotation/state',
  'annotation/visibility',
  'segmentation/index',
  'segmentation/active',
  'segmentation/config',
  'segmentation/contour',
  'segmentation/locking',
  'segmentation/state',
];

const coreConcepts = ['volumeLoader'];
for (const name of [...guides, ...concepts, ...coreConcepts]) {
  const section = coreConcepts.includes(name)
    ? 'cornerstone-core'
    : 'cornerstone-tools';
  const path = guides.includes(name)
    ? resolve('packages/docs/docs/migration-guides/6x', name)
    : resolve('packages/docs/docs/concepts', section, name + '.md');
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
  if (name === '5-two-viewport-example.md') {
    code.push(`
  import type { Types } from '@cornerstonejs/core';
  declare const leftViewport: Types.IViewport, rightViewport: Types.IViewport;
`);
  }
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
  if (concepts.includes(name)) {
    // Supply only the data and viewport instances assumed by these examples.
    code.push(`
  import type { Types } from '@cornerstonejs/core';
  import type { Types as ToolTypes } from '@cornerstonejs/tools';
  declare const viewport: Types.IViewport, volumeViewport3D: Types.IViewport;
  declare const leftViewport: Types.IViewport, rightViewport: Types.IViewport;
  declare const uid1: string, uid2: string, uid3: string, annotationUID: string;
  declare const probeUID: string, FrameOfReferenceUID: string, sourceVolumeId: string;
  declare const segmentationId: string, segmentIndex: number;
  declare const contourSets: Types.ContourSetData[];
`);
    if (name === 'annotation/state') {
      code.push(
        'declare const record: ToolTypes.Annotation, records: ToolTypes.Annotation[];'
      );
    }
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
    ...['display-data-moves', 'display-overlap'].map((name) =>
      resolve(
        'packages/codemods/registry/cornerstone3d/6/api-names/tests/typescript',
        name,
        'expected.ts'
      )
    ),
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
