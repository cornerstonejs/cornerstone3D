import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check the examples as a consumer of the packages built by build:esm.
// Keep the Markdown line numbers in diagnostics.
const files = new Map();
let examples = 0;

const migrationDir = resolve('packages/docs/docs/migration-guides/6x');
// Provide only the values each page assumes the viewer has already created.
// The human pages show calls without imports or setup, so each page's
// imports are here too.
const humanInputs = {
  'for-humans/1-display-sets.md': `
    import { displaySetRegistry } from '@cornerstonejs/core';
    import {
      compiledDisplaySetRules,
      createDisplaySetFromGroup,
      registerDisplaySetMetadata,
      splitImageIdsBySplitRules,
      type IDisplaySet,
      type InstanceGroup,
      type NaturalizedInstance,
    } from '@cornerstonejs/metadata';
    declare const viewport: Pane;
    declare const imageIds: string[];
    declare const group: InstanceGroup, splitNumber: number;
    declare const displaySet: IDisplaySet;
    declare function getNaturalizedInstance(
      imageId: string
    ): NaturalizedInstance | undefined;
  `,
  'for-humans/2-planar-viewport.md': `
    import { Enums, setTextureMode } from '@cornerstonejs/core';
    declare const viewport: Pane;
    declare const displaySetId: string, petDisplaySetId: string;
  `,
  'for-humans/3-dimension-groups.md': `
    declare const left: Pane, right: Pane;
  `,
  'for-humans/4-view-state.md': `
    declare const viewport: Pane, left: Pane, right: Pane;
  `,
  'for-humans/5-scope.md': `
    import {
      display,
      init as toolsInit,
      segmentation,
      type Types,
    } from '@cornerstonejs/tools';
    // Bridge the decided 'source' / per-viewport-type defaultRepresentation
    // shape landing in a sibling branch while keeping all other init fields
    // checked against @cornerstonejs/tools.
    type DecidedDefaultRepresentation =
      | 'source'
      | Types.DisplayRepresentation
      | {
          planar?: 'source' | Types.DisplayRepresentation;
          volume3d?: 'source' | Types.DisplayRepresentation;
        };
    type DecidedToolsConfig = Omit<
      NonNullable<Parameters<typeof toolsInit>[0]>,
      'display'
    > & {
      display?: Omit<
        NonNullable<NonNullable<Parameters<typeof toolsInit>[0]>['display']>,
        'defaultRepresentation'
      > & {
        defaultRepresentation?: DecidedDefaultRepresentation;
      };
    };
    declare function init(config?: DecidedToolsConfig): boolean;
    declare module '@cornerstonejs/tools' {
      interface SourceScopeKeys {
        cardiacPhase: 'same';
      }
    }
    declare const view: Types.ViewportDisplay;
    declare const representation: Parameters<
      typeof segmentation.addSegmentations
    >[0][number]['representation'];
    declare function cardiacPhaseOf(place: {
      dimensionGroupNumber?: number;
    }): string | undefined;
  `,
  'for-humans/6-annotations-and-segmentations.md': `
    import { utilities } from '@cornerstonejs/core';
    import {
      annotation,
      hotkeys,
      segmentation,
      type LiveAnnotation,
      type LiveSegment,
      type LiveSegmentation,
      type Types,
    } from '@cornerstonejs/tools';
    declare const lengthUID: string;
    declare const length: LiveAnnotation;
    declare const mask: LiveSegmentation;
    declare const kidney: LiveSegment;
    declare const view: Types.ViewportDisplay;
    declare const viewport: Pane, petViewport: Pane;
    declare const viewerElement: HTMLElement;
  `,
  'for-humans/7-measurements.md': `
    import {
      annotation,
      type LiveAnnotation,
      type LiveSegment,
      type Types,
    } from '@cornerstonejs/tools';
    declare const length: LiveAnnotation;
    declare const kidney: LiveSegment;
    declare const view: Types.ViewportDisplay;
    declare const viewport: Pane;
    declare const FrameOfReferenceUID: string;
  `,
  'for-humans/8-smooth-edges.md': `
    import {
      segmentation,
      type LiveSegmentation,
      type Types,
    } from '@cornerstonejs/tools';
    declare const viewport: Pane;
    declare const view: Types.ViewportDisplay;
    declare const mask: LiveSegmentation;
  `,
  'for-humans/9-polyseg.md': `
    import type { Types } from '@cornerstonejs/core';
    import type { LiveSegmentation } from '@cornerstonejs/tools';
    declare const viewport: Pane;
    declare const threeDViewport: Types.IViewport;
    declare const mask: LiveSegmentation;
  `,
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
