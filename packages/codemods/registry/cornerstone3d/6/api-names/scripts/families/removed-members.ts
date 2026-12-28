import type { Node } from '../lib.ts';
import { declarationNodeOf, unwrap, staticKeyName } from '../lib.ts';
import { pathOf, report } from '../rules.ts';
import type { Rules, Run } from '../rules.ts';
import { constValue } from './display-sets.ts';

const core = '@cornerstonejs/core';
const tools = '@cornerstonejs/tools';
const history = 'HistoryMemo.DefaultHistoryMemo';
const historyNote =
  'Use canUndo and canRedo for availability, observe Enums.Events.UNDO_STATE_CHANGED, and use batch for supported edits. Do not call history internals';
const retiredHistory = [
  'undoAvailable',
  'redoAvailable',
  'initializeGroupItem',
  'pushGrouped',
  'rollbackUnusedGroupItem',
  'isRecordingGrouped',
  'dispatchHistoryEvent',
];
const preview =
  'Use segmentation.getPreview(viewport) for a pending labelmap edit. No segment number is reserved';
const renderer =
  'Use viewport.canvasToWorld, viewport.worldToCanvas or viewport.getRenderer(). Leave engine-specific VTK conversions to the renderer';

export const rules: Rules = {
  exports: [
    ...retiredHistory.flatMap((name) => [
      {
        package: core,
        namespace: 'utilities.' + history,
        name,
        manual: historyNote,
      },
      {
        package: core + '/utilities',
        namespace: history,
        name,
        manual: historyNote,
      },
    ]),
    ...['VideoViewport', 'VolumeViewport3D', 'WSIViewport', 'ECGViewport'].map(
      (namespace) => ({
        package: core,
        namespace,
        name: 'boundsRadius',
        manual:
          'Read the viewport view state and data bounds instead of a shared class radius',
      })
    ),
    {
      package: core,
      namespace: 'VideoViewport',
      name: 'frameRangeExtractor',
      manual:
        'Read frame references from the video viewport and manage the playback range there',
    },
    ...[
      'LabelMapEditWithContourTool',
      'LivewireContourTool',
      'LivewireContourSegmentationTool',
      'PlanarFreehandROITool',
      'PlanarFreehandContourSegmentationTool',
      'SplineROITool',
      'SplineContourSegmentationTool',
    ].flatMap((namespace) =>
      [tools, tools + '/tools'].map((source) => ({
        package: source,
        namespace,
        name: 'PreviewSegmentIndex',
        manual: preview,
      }))
    ),
    {
      package: tools,
      namespace: 'LabelMapEditWithContourTool',
      name: 'annotationsToViewportMap',
      manual:
        "Use context.forViewport(viewport).list('annotation') to query a pane",
    },
  ],
  members: [
    ...[
      'canvasToWorldContextPool',
      'canvasToWorldTiled',
      'getRendererContextPool',
      'getRendererTiled',
      'worldToCanvasContextPool',
      'worldToCanvasTiled',
      'getVtkDisplayCoordsContextPool',
      'getVtkDisplayCoordsTiled',
    ].map((name) => ({
      receiver: 'viewport' as const,
      name,
      manual: renderer,
    })),
    {
      receiver: 'viewport',
      name: 'canvasContext',
      manual: 'Use viewport.getCanvas() for the displayed canvas',
    },
    {
      receiver: 'viewport',
      name: 'useCustomRenderingPipeline',
      manual:
        'Remove the pipeline test. Inspect the render plan of a planar viewport if needed',
    },
    ...['postrender', 'triggerCameraModifiedEventIfNecessary'].map((name) => ({
      receiver: 'viewport' as const,
      name,
      manual:
        'Subscribe to viewport rendering and camera events instead of calling the old hook',
    })),
  ],
};

const toolMembers: Record<string, [RegExp, string]> = {
  editData: [
    /^(Circle|Rectangle|Sphere)ScissorsTool$/,
    'Use tool interaction events. Scissors manage their own edit state',
  ],
  isHandleOutsideImage: [
    /^(Circle|Rectangle|Sphere)ScissorsTool$/,
    'Check bounds in the target grid before writing',
  ],
  onMouseStable: [
    /^RegionSegmentPlusTool$/,
    'Observe interaction events instead of invoking the internal hover callback',
  ],
  fireChangeOnUpdate: [
    /^Spline(ROI|ContourSegmentation)Tool$/,
    'Use annotation events to observe spline changes',
  ],
  annotationCompleted: [
    /^LabelMapEditWithContourTool$/,
    'Subscribe to ANNOTATION_COMPLETED',
  ],
  annotationModified: [
    /^LabelMapEditWithContourTool$/,
    'Subscribe to ANNOTATION_MODIFIED',
  ],
  onSetToolActive: [
    /^LabelMapEditWithContourTool$/,
    'Use the tool group to activate a tool',
  ],
  onSetToolEnabled: [
    /^LabelMapEditWithContourTool$/,
    'Use the tool group to enable a tool',
  ],
};

/** Only refer to a removed tool member when an imported constructor proves
 * its owner. Editors and other application objects also have editData. */
function toolName(node?: Node) {
  if (!node) return;
  let value = unwrap(node);
  if (value.kind() === 'identifier') {
    const local = constValue(value);
    const declared = declarationNodeOf(value)
      ?.parent()
      ?.field('type')
      ?.children()
      .find((n) => n.isNamed());
    if (!local && !declared) return;
    value = local ?? declared;
  }
  const ctor =
    value.kind() === 'new_expression' ? value.field('constructor') : value;
  return pathOf(ctor, tools) ?? pathOf(ctor, tools + '/tools');
}

export function rewrite(run: Run) {
  const source = run.rootNode.text();
  if (
    !source.includes('@cornerstonejs/') ||
    ![...retiredHistory, ...Object.keys(toolMembers), 'registerWorker'].some(
      (key) => source.includes(key)
    )
  )
    return;
  for (const member of run.rootNode.findAll({
    rule: { kind: 'member_expression' },
  })) {
    const key = member.field('property');
    const name = key?.text();
    const obj = member.field('object');
    if (!name || !obj || run.edits.covers(key)) continue;
    if (Object.prototype.hasOwnProperty.call(toolMembers, name)) {
      const [classes, note] = toolMembers[name];
      if (classes.test(toolName(obj) ?? ''))
        report(run, 'manual', name + ': ' + note, key);
    } else if (retiredHistory.includes(name) && obj.kind() === 'identifier') {
      const init = constValue(obj);
      if (
        init &&
        (pathOf(init, core) === 'utilities.' + history ||
          pathOf(init, core + '/utilities') === history)
      )
        report(run, 'manual', name + ': ' + historyNote, key);
    } else if (name === 'registerWorker') {
      const manager = obj.kind() === 'identifier' ? constValue(obj) : obj;
      if (
        manager?.kind() !== 'call_expression' ||
        pathOf(manager.field('function'), core) !== 'getWebWorkerManager'
      )
        continue;
      const options = member
        .parent()
        ?.field('arguments')
        ?.children()
        .filter((n) => n.isNamed())[2];
      const overwrite = options
        ?.children()
        .find(
          (n) =>
            n.kind() === 'pair' && staticKeyName(n.field('key')) === 'overwrite'
        );
      if (overwrite && overwrite.field('value')?.kind() !== 'false')
        report(
          run,
          'review',
          'registerWorker: overwrite terminates the previous worker. Await running tasks before replacement or handle their rejection',
          overwrite
        );
    }
  }
}
