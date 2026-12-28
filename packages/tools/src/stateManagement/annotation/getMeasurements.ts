import type { Types } from '@cornerstonejs/core';
import { state } from '../../store/state';
import getToolGroupForViewport from '../../store/ToolGroupManager/getToolGroupForViewport';
import { released } from '../../display/lifetime';
import { isCurrent, type Entry } from '../records';
import { geometryOf, isOutdated, isTargetId } from './resultFreshness';
import type { Annotation, CachedStats } from '../../types/AnnotationTypes';
import type {
  MeasurementResult,
  MeasurementValues,
} from '../../types/MeasurementResultTypes';

type ReadMeasurement = (stats: CachedStats) => MeasurementValues | undefined;
type ToolClass = (new (props: object) => unknown) & {
  toolName?: string;
  readMeasurement?: ReadMeasurement;
};
/** The target selection of a tool, without its cache initialization. */
type MeasuringTool = {
  getMeasurementTargets(viewport: Types.IViewport, data?: unknown): string[];
  getTargetVolume(viewport: Types.IViewport, annotation?: Annotation): unknown;
};

const none: readonly MeasurementResult[] = Object.freeze([]);
const defaultTools = new WeakMap<ToolClass, MeasuringTool>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The options of a read: none, or the viewport object. */
export function viewportOption(options: unknown): Types.IViewport | undefined {
  if (options === undefined) return;
  if (
    !isRecord(options) ||
    Object.keys(options).some((key) => key !== 'viewport') ||
    !isRecord(options.viewport)
  ) {
    throw new TypeError('Pass no options, or { viewport } with the viewport');
  }
  return options.viewport as unknown as Types.IViewport;
}

/** The class that reads the results: the annotation's tool, or the parent of
 * a tool instance added with addToolInstance. */
function readerOf(Tool: ToolClass) {
  for (let C = Tool; typeof C === 'function'; C = Object.getPrototypeOf(C)) {
    const read = Object.hasOwn(C, 'readMeasurement') && C.readMeasurement;
    if (typeof read === 'function') {
      return { toolName: C.toolName, read: read.bind(C) as ReadMeasurement };
    }
  }
}

/** The start and end threshold tools keep one result for the volume they
 * measure. Other tools keep one result per target. */
function isVolumeWide(annotation: Annotation) {
  const stats = annotation.data?.cachedStats as Record<string, unknown>;
  return Array.isArray(stats?.projectionPoints);
}

function storedResults(annotation: Annotation): [string, CachedStats][] {
  const stats = annotation.data?.cachedStats as Record<string, unknown>;
  if (!isRecord(stats)) return [];
  if (isVolumeWide(annotation)) {
    const { volumeId } = annotation.metadata ?? {};
    return volumeId && isRecord(stats.statistics)
      ? [['volumeId:' + volumeId, stats.statistics as CachedStats]]
      : [];
  }
  return Object.entries(stats).filter(
    (item): item is [string, CachedStats] =>
      isTargetId(item[0]) && isRecord(item[1])
  );
}

/** The tool of the viewport's tool group applies its configured filters. A
 * viewport whose group lacks the tool uses the tool's defaults. */
function measuringTool(
  viewport: Types.IViewport,
  toolName: string,
  Tool: ToolClass
): MeasuringTool {
  const group = getToolGroupForViewport(
    viewport.id,
    viewport.renderingEngineId
  );
  if (group?.hasTool(toolName))
    return group.getToolInstance(toolName) as MeasuringTool;
  let tool = defaultTools.get(Tool);
  // A custom tool may have no constructor of its own with default props.
  if (!tool) defaultTools.set(Tool, (tool = new Tool({}) as MeasuringTool));
  return tool;
}

function copy(value: unknown): unknown {
  if (Array.isArray(value) || ArrayBuffer.isView(value))
    return Object.freeze(
      Array.from(value as unknown as ArrayLike<unknown>, copy)
    );
  if (isRecord(value))
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, copy(item)])
      )
    );
  return value;
}

/**
 * The current results of a live annotation. A result is left out while it is
 * incomplete, and when it was measured with other handles. A read never
 * calculates, renders, seeds a target or changes state.
 */
export function getMeasurements(
  entry: Entry,
  options?: { viewport: Types.IViewport }
): readonly MeasurementResult[] {
  const viewport = viewportOption(options);
  if (!isCurrent(entry)) return none;
  const annotation = entry.data() as Annotation;
  const toolName = annotation?.metadata?.toolName;
  const Tool = state.tools[toolName]?.toolClass as unknown as ToolClass;
  const reader = Tool && readerOf(Tool);
  if (!reader) return none;
  let stored = storedResults(annotation);
  if (viewport && stored.length) {
    if (released(viewport)) return none;
    const tool = measuringTool(viewport, toolName, Tool);
    if (isVolumeWide(annotation)) {
      if (!tool.getTargetVolume(viewport, annotation)) return none;
    } else {
      const targets = new Set(
        tool.getMeasurementTargets(viewport, annotation.data)
      );
      stored = stored.filter(([targetId]) => targets.has(targetId));
    }
  }
  const geometry = geometryOf(annotation);
  const results: MeasurementResult[] = [];
  for (const [targetId, stats] of stored) {
    // Without a record of its handles, a result is current once the tool
    // has recalculated the annotation.
    const outdated = isOutdated(annotation, stats, geometry);
    if (outdated ?? annotation.invalidated) continue;
    const values = reader.read(stats);
    if (!isRecord(values)) continue;
    const result: Record<string, unknown> = {
      toolName: reader.toolName,
      targetId,
    };
    for (const [key, value] of Object.entries(values)) {
      if (!(key in result)) result[key] = copy(value);
    }
    results.push(Object.freeze(result) as MeasurementResult);
  }
  return results.length ? Object.freeze(results) : none;
}
