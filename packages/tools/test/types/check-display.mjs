import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check the examples as a consumer of the packages built by build:esm.
// Keep the Markdown line numbers in diagnostics.
const files = new Map();
let examples = 0;

const migrationDir = resolve('packages/docs/docs/migration-guides/6x');
// Provide only the values each page assumes the viewer has already created.
const humanInputs = {
  'for-humans/index.md': 'declare const viewport: Pane;',
  'for-humans/1-viewports.md': `
    declare const engine: import('@cornerstonejs/core').RenderingEngine;
    declare const leftElement: HTMLDivElement, rightElement: HTMLDivElement;
    declare const imageIds: string[];
    declare function showSlice(index: number): void;
  `,
  'for-humans/2-rendering.md': `
    declare const fusion: Pane, other: Pane, left: Pane, right: Pane;
    declare const petDisplaySetId: string;
  `,
  'for-humans/3-display.md': `
    declare const petViewport: Pane, ctViewport: Pane;
    declare const threeDViewport: import('@cornerstonejs/core').VolumeViewport3D;
  `,
  'for-humans/4-editing.md': 'declare const left: Pane, right: Pane;',
};
const agentGuides = [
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
for (const name of [
  ...Object.keys(humanInputs),
  ...agentGuides,
  ...concepts,
  ...coreConcepts,
]) {
  const section = coreConcepts.includes(name)
    ? 'cornerstone-core'
    : 'cornerstone-tools';
  const human = Object.hasOwn(humanInputs, name);
  const path = human
    ? resolve(migrationDir, name)
    : agentGuides.includes(name)
      ? resolve(migrationDir, 'for-agents', name)
      : resolve('packages/docs/docs/concepts', section, name + '.md');
  let inExample = false;
  const start = examples;
  const code = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith('```')) {
        // Each human guide pairs 5.x and 6.0. Compile only the current API.
        inExample =
          line.trim() === '```ts' || line.trim() === '```ts title="6.0"';
        if (inExample) examples++;
        return '';
      }
      return inExample ? line : '';
    });
  if (examples === start) throw new Error('No TypeScript examples in ' + path);
  if (human) {
    code.push(
      "export {}; type Pane = import('@cornerstonejs/core').PlanarViewport;",
      humanInputs[name]
    );
  }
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
