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
  'for-humans/index.md': `
    import type { Types as Core } from '@cornerstonejs/core';
    import { segmentation, type LiveSegment } from '@cornerstonejs/tools';
    declare const viewport: Pane, tumor: LiveSegment;
    declare function runModel(
      mask: Uint8Array,
      dimensions: Core.Point3,
      signal: AbortSignal
    ): Promise<Uint8Array>;
  `,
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
    declare function showCounter(imageId?: string, index?: number): void;
  `,
  'for-humans/3-dimension-groups.md': `
    import {
      displaySetRegistry,
      Enums,
      utilities,
      type Types,
    } from '@cornerstonejs/core';
    import { utilities as toolUtilities } from '@cornerstonejs/tools';
    declare const left: Pane, right: Pane;
    declare const imageIds: string[], volume: Types.IDynamicImageVolume;
  `,
  'for-humans/4-view-state.md': `
    import type { Types, VolumeViewport3D } from '@cornerstonejs/core';
    declare const viewport: Pane, left: Pane, right: Pane;
    declare const threeDViewport: VolumeViewport3D;
    declare const reference: Types.ViewReference;
  `,
  'for-humans/5-scope.md': `
    import {
      display,
      init,
      segmentation,
      type Types,
    } from '@cornerstonejs/tools';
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
    declare const organs: LiveSegmentation;
    declare const contours: LiveSegmentation;
    declare const kidney: LiveSegment;
    declare const view: Types.ViewportDisplay;
    declare const viewport: Pane, petViewport: Pane;
    declare const viewerElement: HTMLElement;
  `,
  'for-humans/7-measurements.md': `
    import type { Types as Core } from '@cornerstonejs/core';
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
    declare const FrameOfReferenceUID: string, lengthUID: string;
    declare const panel: HTMLElement;
    declare const pet: Core.IImageVolume, suvbw: number;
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
  'for-humans/10-edit-segments.md': `
    import { eventTarget, type Types as Core } from '@cornerstonejs/core';
    import {
      Enums,
      init,
      segmentation,
      type LiveSegment,
      type Types,
    } from '@cornerstonejs/tools';
    declare const viewport: Pane;
    declare const ct: Core.IImageVolume;
    declare const liver: LiveSegment, spleen: LiveSegment;
    declare const tumor: LiveSegment, data: Uint8Array;
    declare const liverMask: Uint8Array, spleenMask: Uint8Array;
    declare const oneSlice: Uint8Array, imageId: string;
    declare const x: number, y: number, slice: number;
    declare function runModel(
      mask: Uint8Array,
      dimensions: Core.Point3,
      signal: AbortSignal
    ): Promise<Uint8Array>;
    declare function showMessage(text: string): void;
  `,
  'for-humans/11-undo-and-previews.md': `
    import {
      Enums as CoreEnums,
      eventTarget,
      utilities,
      type Types as Core,
    } from '@cornerstonejs/core';
    import {
      annotation,
      segmentation,
      type LiveSegment,
      type Types,
    } from '@cornerstonejs/tools';
    declare const viewport: Pane;
    declare const liver: LiveSegment, tumor: LiveSegment;
    declare const record: Types.Annotation, annotationUID: string;
    declare const representation: Parameters<
      typeof segmentation.addSegmentations
    >[0][number]['representation'];
    declare const undoButton: HTMLButtonElement, redoButton: HTMLButtonElement;
    declare const acceptButton: HTMLButtonElement;
    declare const rejectButton: HTMLButtonElement;
    declare const report: { status: string };
    declare function refreshReport(): void;
    declare function runModel(
      mask: Uint8Array,
      dimensions: Core.Point3,
      signal: AbortSignal
    ): Promise<Uint8Array>;
  `,
  'for-humans/12-loading-and-memory.md': `
    import {
      cache,
      displaySetRegistry,
      Enums,
      imageRetrievalPoolManager,
      utilities,
      type Types,
    } from '@cornerstonejs/core';
    import { createNiftiImageIdsAndCacheMetadata } from '@cornerstonejs/nifti-volume-loader';
    declare const viewport: Pane, volume: Types.IImageVolume;
    declare const derivedImageIds: string[], imageIdsOfMyReport: string[];
    declare const imageIdsOfStudy: string[];
    declare const voxels: Float32Array, url: string;
    declare function computeHistogram(volume: Types.IImageVolume): void;
    declare function useVoxel(values: Float32Array): void;
    declare function showError(error: unknown): void;
    declare function showMessage(text: string): void;
  `,
  'for-humans/13-contours-and-geometry.md': `
    import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
    import { segmentation } from '@cornerstonejs/tools';
    declare const viewport: Pane, dicomSeg: ArrayBuffer;
    declare function keepMask(
      mask: NonNullable<Awaited<ReturnType<typeof polySeg.computeLabelmapData>>>
    ): void;
    declare function loadSegmentation(file: ArrayBuffer): Promise<void>;
    declare function showMessage(text: string): void;
  `,
  'for-humans/14-video-slides-and-cine.md': `
    import {
      Enums as CoreEnums,
      type Types,
      type VideoViewport,
    } from '@cornerstonejs/core';
    import { utilities } from '@cornerstonejs/tools';
    declare const video: VideoViewport, element: HTMLDivElement;
    declare const sliceCounter: HTMLElement;
    declare function measureRoi(): void;
  `,
  '../../how-to-guides/custom-volume-loading-order.md': `
    declare const viewport: Pane;
    declare const ptVolumeId: string, ctVolumeId: string;
    declare const ptImageIds: string[], ctImageIds: string[];
  `,
  '../../how-to-guides/custom-metadata-provider.md': `
    declare function planeOf(
      imageId: string
    ): { pixelSpacing?: [number, number] } | undefined;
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

// The package READMEs. A page that shows calls without their setup gets it here.
const readmes = {
  core: '',
  tools: '',
  dicomImageLoader: '',
  'nifti-volume-loader': '',
  'polymorphic-segmentation': '',
  'labelmap-interpolation': `
    import type { Types } from '@cornerstonejs/core';
    declare const viewport: Types.IViewport;
    declare const acceptButton: HTMLButtonElement;
    declare const rejectButton: HTMLButtonElement;
  `,
};

const coreConcepts = ['volumeLoader'];
for (const name of [
  ...Object.keys(readmes),
  ...Object.keys(humanInputs),
  ...agentGuides,
  ...concepts,
  ...coreConcepts,
]) {
  const section = coreConcepts.includes(name)
    ? 'cornerstone-core'
    : 'cornerstone-tools';
  const human = Object.hasOwn(humanInputs, name);
  const readme = Object.hasOwn(readmes, name);
  const path = readme
    ? resolve('packages', name, 'README.md')
    : human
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
  if (readme) code.push('export {};', readmes[name]);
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
    resolve('packages/codemods/test/editor/after.ts'),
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
