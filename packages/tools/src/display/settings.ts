import { color as parseColor } from 'd3-color';
import { stage, outsideBatch, type Prepared } from '../stateManagement/batch';
import { deferRegistration } from '../stateManagement/batchScope';
import { finishWaitingInput } from '../eventListeners/pointerState';
import { released } from './lifetime';
import {
  defaultScope,
  findingKey,
  resolveRules,
  resolveScope,
  clearScopeKeys,
  type ResolvedScope,
} from './scopeRules';
export { addScopeKey } from './scopeRules';
import { mountOf } from './mounted';
import { defaultToolStyle } from './defaultToolStyle';
import { utilities, type Types } from '@cornerstonejs/core';
import type { Segment } from '../types/SegmentationStateTypes';
import getDefaultSurfaceStyle from '../tools/displayTools/Surface/surfaceConfig';
import getDefaultContourConfig from '../tools/displayTools/Contour/contourConfig';
import getDefaultLabelmapConfig from '../tools/displayTools/Labelmap/labelmapConfig';
import { SegmentationRepresentations } from '../enums';
import {
  DEFAULT_COLLECTION,
  accessChanged,
  checkWrite,
  allEntries,
  assertId,
  collection,
  displayChanged,
  getEntry,
  isCurrent,
  segmentationEntry,
  lineage,
  onAttach,
  onDetach,
  targetKey,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import type {
  ToolStyleTarget,
  AnnotationDefaults,
  SegmentationDefaults,
  CollectionMode,
  DisplaySettings,
  AnnotationDisplayStyle,
  StyleByRepresentation,
  DisplayTarget,
  FindingTarget,
  ScopeKind,
  DisplaySnapshot,
  DisplayScope,
  ScopeRules,
  SegmentationTarget,
  DefaultRepresentation,
  DisplayRepresentation,
  StyleTarget,
  ViewportScope,
} from './types';

type Viewport = Types.IViewport;
// Internal patches are heterogeneous. Validate each target and renderer
// before storing it. Public setters and snapshots use their specific types.
export type StyleFields = AnnotationDisplayStyle &
  StyleByRepresentation['Labelmap'] &
  StyleByRepresentation['Contour'] &
  StyleByRepresentation['Surface'];
type RepresentationStyles = Partial<
  Record<DisplayRepresentation, StyleFields | null>
>;
type TargetSettings = {
  target: DisplayTarget | ToolStyleTarget;
  visible?: boolean | null;
  style?: StyleFields | null;
  styles?: RepresentationStyles | null;
  representation?: DisplayRepresentation | null;
};
type Patch = DisplaySettings & {
  scope?: DisplayScope;
  styles?: RepresentationStyles;
  overrides?: readonly TargetSettings[];
};
type Settings = DisplaySettings & {
  scope?: ResolvedScope;
  styles?: RepresentationStyles;
  overrides: Map<string, TargetSettings>;
};
let initialScope = defaultScope;
// The application default: one for every viewport, or one per viewport
// type. Undefined draws the source type, as 'source' does.
let initialRepresentation:
  | DisplayRepresentation
  | ReadonlyMap<string, DisplayRepresentation>
  | undefined;
// The viewport types that draw segmentations.
const viewportTypes = ['planar', 'volume3d', 'video'];
const initialCollections = { [DEFAULT_COLLECTION]: 'edit' } as const;
const fresh = (): Settings => ({ overrides: new Map() });

/** Whether a viewport of this type draws a representation. A 3D viewport
 * shows segmentations as surfaces only: it has no slice for contour lines,
 * and a labelmap shows there as a surface made from it. 'source' and no
 * choice pass, since they name no type. */
export function drawsRepresentation(
  viewportType: string | undefined,
  representation: DefaultRepresentation | null | undefined
) {
  return (
    viewportType !== 'volume3d' ||
    (representation !== 'Labelmap' && representation !== 'Contour')
  );
}

/** A choice made for a viewport, or for its type, must be one it draws. */
function checkDrawn(
  viewportType: string | undefined,
  representation: DefaultRepresentation | null | undefined
) {
  if (!drawsRepresentation(viewportType, representation))
    throw new Error(
      'A 3D viewport shows segmentations only as surfaces, not as ' +
        representation
    );
}

/** Initialization is the only point at which an app chooses starting rules. */
export function initializeScope(scope?: DisplayScope) {
  initialScope =
    scope === undefined
      ? defaultScope
      : resolveScope(defaultScope, copy(scope));
}

/** Check an application default and drop 'source', which is the same as
 * none. A missing viewport type draws the source type, and the 3D type
 * takes only a type it draws. The type of `init` already refuses the others
 * for `volume3d`; this check covers JavaScript and saved configuration. */
function applicationRepresentation(
  value: DefaultRepresentation | Partial<Record<string, DefaultRepresentation>>
): DisplayRepresentation | ReadonlyMap<string, DisplayRepresentation> {
  if (value === undefined || value === 'source') return;
  if (typeof value !== 'object' || value === null) {
    checkDefaultRepresentation(value as DefaultRepresentation);
    return value as DisplayRepresentation;
  }
  if (Array.isArray(value))
    throw new Error('Expected a representation or one per viewport type');
  const byType = new Map<string, DisplayRepresentation>();
  for (const [type, choice] of Object.entries(value)) {
    if (!viewportTypes.includes(type))
      throw new Error(
        'Unknown viewport type ' +
          type +
          ' in defaultRepresentation. Use ' +
          viewportTypes.join(', ')
      );
    if (choice === undefined) continue;
    checkDefaultRepresentation(choice);
    checkDrawn(type, choice);
    if (choice !== 'source') byType.set(type, choice);
  }
  return byType;
}

/** The starting rules and the application's default representation. A
 * refused value changes neither. */
export function initializeDisplay(display?: {
  scope?: DisplayScope;
  defaultRepresentation?:
    | DefaultRepresentation
    | Partial<Record<string, DefaultRepresentation>>;
}) {
  const { scope, defaultRepresentation } = display ?? {};
  const representation = applicationRepresentation(defaultRepresentation);
  initializeScope(scope);
  initialRepresentation = representation;
}

let shared = fresh();
const highlights = new WeakMap<Entry, WeakMap<Viewport, StyleFields>>();

/** Animation frames are local to the renderer. They never change a saved
 * presentation, another viewport, or the style a panel is editing. */
export function setHighlight(
  viewport: Viewport,
  target: DisplayTarget,
  style: StyleFields | null
) {
  outsideBatch();
  const entry = getEntry(target);
  if (!entry) return false;
  let panes = highlights.get(entry);
  if (style === null) {
    if (!panes?.delete(viewport)) return false;
  } else {
    if (target.segmentIndex !== undefined) checkSegmentStyle(style);
    checkStyle(style, undefined, target);
    if (!panes) highlights.set(entry, (panes = new WeakMap()));
    panes.set(viewport, copy(style));
  }
  mountOf(viewport)?.refresh?.();
  return true;
}
let locals = new WeakMap<Viewport, Settings>();
const live = new Set<WeakRef<Viewport>>();
function paneDefaults(): Settings {
  return { ...fresh(), scope: copy(initialScope) };
}

function settings(viewport: Viewport, initial?: Settings): Settings {
  let store = locals.get(viewport);
  if (!store) {
    store = initial ?? paneDefaults();
    locals.set(viewport, store);
    live.add(new WeakRef(viewport));
  }
  return store;
}

const eligibilityListeners = new Set<(viewport: Viewport) => boolean>();

export function onEligibilityChanged(
  listener: (viewport: Viewport) => boolean
) {
  eligibilityListeners.add(listener);
}

export function initializePane(viewport: Viewport) {
  if (locals.has(viewport)) return;
  const register = () => {
    if (released(viewport) || locals.has(viewport)) return;
    settings(viewport);
    for (const select of eligibilityListeners) {
      if (select(viewport)) displayChanged(viewport);
    }
  };
  if (!deferRegistration(viewport, register)) register();
}

function eachStore(fn: (store: Settings, viewport?: Viewport) => void) {
  fn(shared);
  for (const ref of live) {
    const viewport = ref.deref();
    const store = viewport && locals.get(viewport);
    if (store) fn(store, viewport);
    else live.delete(ref);
  }
}

// An absent key allows an initial choice. An explicit clear or removal
// leaves an own key with value undefined so a stroke cannot be redirected.
export function needsInitialSelection(viewport: Viewport) {
  return !Object.hasOwn(settings(viewport), 'activeSegmentationId');
}

export function rememberInitialSelection(viewport: Viewport, id: string) {
  if (needsInitialSelection(viewport))
    settings(viewport).activeSegmentationId = id;
}

export function forUnselectedPanes(select: (viewport: Viewport) => void) {
  eachStore((store, viewport) => {
    if (
      viewport &&
      !released(viewport) &&
      !Object.hasOwn(store, 'activeSegmentationId')
    )
      select(viewport);
  });
}

// While Undo can bring a deleted item back, its local choices stay with the
// presentation that made them. A snapshot carries them and a restore replaces
// them, so Undo never revives a choice from a presentation that was replaced.
// An item that reuses the ID has a new lifetime and never receives them.
type Dormant = {
  entry: WeakRef<Entry>;
  override?: TargetSettings;
  exclusion?: { index: number; target: FindingTarget };
};
let dormant = new WeakMap<Settings, Map<string, Dormant>>();
// The same for an item whose ID another one uses at the moment. Undo removes
// that one first.
let covered = new WeakMap<Settings, WeakMap<Entry, Dormant>>();
// The last deleted lifetime of each ID, so a restore can name it again.
let deletedEntries = new Map<string, WeakRef<Entry>>();
const forgotten = new FinalizationRegistry<string>((key) => {
  if (!deletedEntries.get(key)?.deref()) deletedEntries.delete(key);
});

/** A copy of the records whose item can still return. Others are dropped. */
function returning(store: Settings) {
  const records = dormant.get(store);
  const found = new Map<string, Dormant>();
  for (const [key, record] of records ?? []) {
    const entry = record.entry.deref();
    if (entry && !getEntry(entry.target)) found.set(key, record);
    else records.delete(key);
  }
  return found;
}

onAttach((entry) => {
  const { key } = entry;
  if (!deletedEntries.delete(key)) return;
  forgotten.unregister(entry);
  eachStore((store) => {
    const records = dormant.get(store);
    const latest = records?.get(key);
    records?.delete(key);
    const owner = latest?.entry.deref();
    let waiting = covered.get(store);
    if (owner && owner !== entry) {
      if (!waiting) covered.set(store, (waiting = new WeakMap()));
      waiting.set(owner, latest);
    }
    const record = owner === entry ? latest : waiting?.get(entry);
    if (!record) return;
    waiting?.delete(entry);
    if (record.override) store.overrides.set(key, record.override);
    const { exclusion } = record;
    const targets = [...(store.scope?.exclude ?? [])];
    if (exclusion && !targets.some((item) => targetKey(item) === key)) {
      targets.splice(
        Math.min(exclusion.index, targets.length),
        0,
        exclusion.target
      );
      store.scope.exclude = targets;
    }
  });
});

onDetach((entry, remember) => {
  highlights.delete(entry);
  const { key, target } = entry;
  if (remember) {
    deletedEntries.set(key, new WeakRef(entry));
    forgotten.register(entry, key, entry);
  }
  eachStore((store) => {
    const override = store.overrides.get(key);
    store.overrides.delete(key);
    const excluded = store.scope?.exclude;
    const index = excluded?.findIndex((item) => targetKey(item) === key) ?? -1;
    if (remember && (override || index >= 0)) {
      let records = dormant.get(store);
      if (!records) dormant.set(store, (records = new Map()));
      records.set(key, {
        entry: new WeakRef(entry),
        override,
        exclusion: index < 0 ? undefined : { index, target: excluded[index] },
      });
    }
    if (index >= 0) {
      const remaining = excluded.filter((_, i) => i !== index);
      if (remaining.length) store.scope.exclude = remaining;
      else delete store.scope.exclude;
    }
    if (
      target.segmentationId &&
      target.segmentIndex === undefined &&
      store.activeSegmentationId === target.segmentationId
    ) {
      store.activeSegmentationId = undefined;
    }
  });
});

export function releaseSettings(viewport: Viewport) {
  const value = locals.get(viewport);
  locals.delete(viewport);
  if (value) {
    for (const ref of live) {
      if (!ref.deref() || ref.deref() === viewport) live.delete(ref);
    }
  }
}

export function resetSettings() {
  shared = fresh();
  locals = new WeakMap();
  dormant = new WeakMap();
  covered = new WeakMap();
  deletedEntries = new Map();
  clearScopeKeys();
  initialScope = defaultScope;
  initialRepresentation = undefined;
  live.clear();
}

export function collections(
  viewport?: Viewport
): Readonly<Record<string, CollectionMode>> {
  return locals.get(viewport)?.collections ?? initialCollections;
}

export function modeFor(
  viewport: Viewport,
  id: string
): CollectionMode | undefined {
  const map = collections(viewport);
  return Object.hasOwn(map, id) ? map[id] : map['*'];
}

export function editing(viewport: Viewport) {
  return locals.get(viewport)?.editing ?? true;
}

/** Recheck access without depending on a transient render or an eye change. */
export function canContinueEdit(viewport: Viewport | undefined, entry: Entry) {
  return (
    (!viewport ||
      (editing(viewport) &&
        modeFor(viewport, entry.collectionId) === 'edit')) &&
    checkWrite(entry, !!entry.target.annotationUID).allowed
  );
}

export function destination(viewport?: Viewport): string | undefined {
  const map = collections(viewport);
  const explicit = locals.get(viewport)?.drawTo;
  if (explicit)
    return modeFor(viewport, explicit) === 'edit' ? explicit : undefined;
  if (modeFor(viewport, DEFAULT_COLLECTION) === 'edit')
    return DEFAULT_COLLECTION;
  const editable = Object.keys(map).filter(
    (key) => key !== '*' && map[key] === 'edit'
  );
  return editable.length === 1 && map['*'] !== 'edit' ? editable[0] : undefined;
}

export function scopeFor(viewport: Viewport, kind: ScopeKind) {
  return (locals.get(viewport)?.scope ?? initialScope)[kind];
}

/** A detached copy. Reading never selects a mask or notifies. */
export function readScope(viewport: Viewport) {
  const { annotation, segmentation, where, exclude } =
    locals.get(viewport)?.scope ?? initialScope;
  return copy({
    annotation,
    segmentation,
    ...(where && { where }),
    exclude: exclude ?? [],
  }) as ReturnType<ViewportScope['get']>;
}

// Resolve an immutable exclusion list once. No record lookups on the
// normal render path and no per-item subscriptions.
const excludedKeys = new WeakMap<
  NonNullable<DisplayScope['exclude']>,
  Set<string>
>();
function exclusionKeys(targets: NonNullable<DisplayScope['exclude']>) {
  let keys = excludedKeys.get(targets);
  if (!keys)
    excludedKeys.set(targets, (keys = new Set(targets.map(targetKey))));
  return keys;
}
export function isExcluded(viewport: Viewport, entry: Entry) {
  const targets = (locals.get(viewport)?.scope ?? initialScope).exclude;
  return !!targets && exclusionKeys(targets).has(entry.key);
}

export function whereFor(viewport: Viewport) {
  return (locals.get(viewport)?.scope ?? initialScope).where;
}
export function activeId(viewport?: Viewport) {
  return locals.get(viewport)?.activeSegmentationId;
}
export function renderInactive(viewport: Viewport) {
  return locals.get(viewport)?.renderInactiveSegmentations ?? true;
}

/** The item's choice in this viewport, its shared choice, then the
 * viewport's own default, which can be 'source'. A 3D viewport skips a
 * shared choice it does not draw, which is for planar viewports. */
function chosenRepresentation(viewport: Viewport, entry?: Entry) {
  const local = locals.get(viewport);
  const common = shared.overrides.get(entry?.key)?.representation;
  return (
    local?.overrides.get(entry?.key)?.representation ??
    (drawsRepresentation(viewport.type, common) ? common : undefined) ??
    local?.defaultRepresentation
  );
}

function concrete(choice: DefaultRepresentation | undefined) {
  return (choice === 'source' ? undefined : choice) as
    | SegmentationRepresentations
    | undefined;
}

/** A default for the viewport's type is the application's own choice for
 * it. A 3D viewport skips a single default of 'Labelmap' or 'Contour', a
 * preference for planar views, and draws the source type, as if no default
 * was set. */
function applicationDefault(viewport: Viewport) {
  const choice =
    initialRepresentation instanceof Map
      ? initialRepresentation.get(viewport.type)
      : initialRepresentation;
  return drawsRepresentation(viewport.type, choice) ? choice : undefined;
}

/** The representation asked for before the source type applies. A
 * viewport without its own default follows the application's for its
 * type. A 3D viewport skips a shared choice or a single application default
 * of 'Labelmap' or 'Contour', and refuses them for itself, so only
 * 'Surface' is asked for there. Drawing, inspect() and conversions all read
 * this one answer. */
export function preferredRepresentation(viewport: Viewport, entry?: Entry) {
  const choice = chosenRepresentation(viewport, entry);
  return concrete(choice ?? applicationDefault(viewport));
}

/** Seed a legacy import once. Presentation lives only in the override map. */
export function initialEye(entry: Entry, visible: boolean) {
  if (visible == null || shared.overrides.get(entry.key)?.visible != null)
    return;
  patchOverride(shared, { target: entry.target, visible });
}

const eyeListeners = new Set<(entries: Iterable<Entry>) => void>();
export function onSharedEyesChanged(
  listener: (entries: Iterable<Entry>) => void
) {
  eyeListeners.add(listener);
}

export function eye(viewport: Viewport, entry: Entry) {
  return (
    locals.get(viewport)?.overrides.get(entry.key)?.visible ??
    shared.overrides.get(entry.key)?.visible ??
    true
  );
}

export function eyesOpen(viewport: Viewport, entry: Entry) {
  for (let current = entry; current; current = current.parent) {
    if (!eye(viewport, current)) return false;
  }
  return true;
}

function defaultStyle(kind: DisplayRepresentation): StyleFields {
  if (kind === 'Labelmap') return getDefaultLabelmapConfig();
  if (kind === 'Contour') return getDefaultContourConfig();
  if (kind === 'Surface') return getDefaultSurfaceStyle();
  return {};
}

/** Inherited properties stay live. Changing the opacity of one segment
 * should never freeze its outline or the current color of its parent. */
export function styleFor(
  viewport: Viewport,
  entry?: Entry,
  kind?: DisplayRepresentation,
  rendering = true
): StyleFields {
  const result: StyleFields = { ...defaultStyle(kind) };
  function inherit(style?: StyleFields) {
    if (!style) return;
    // Mixed collections may supply dashes and opacity. Each renderer reads its own fields.
    for (const field of Object.keys(style)) {
      if (kind) {
        if (!supported[kind].includes(field)) continue;
      } else if (entry?.target.annotationUID) {
        if (field !== 'color' && segmentationFields.has(field)) continue;
      } else if (
        entry?.target.segmentationId &&
        !segmentationFields.has(field)
      ) {
        continue;
      }
      result[field] = style[field];
    }
  }
  const chain = entry ? lineage(entry).reverse() : [];
  const local = locals.get(viewport);
  if (kind) Object.assign(result, shared.styles?.[kind], local?.styles?.[kind]);
  for (const item of chain) {
    // A stored segment color is more specific than a broad mask default.
    if (item.target.segmentIndex) {
      const stored = (item.data() as Segment | undefined)?.color;
      if (stored) result.color = stored;
    }
    for (const store of [shared, local]) {
      const override = store?.overrides.get(item.key);
      if (!override) continue;
      inherit(override.style);
      if (kind) Object.assign(result, override.styles?.[kind]);
    }
  }
  if (rendering)
    for (const item of chain) inherit(highlights.get(item)?.get(viewport));
  return result;
}

function checkFields(object: object, fields: string[]) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) {
    throw new Error('Expected a settings object');
  }
  for (const key of Object.keys(object)) {
    if (!fields.includes(key))
      throw new Error('Unknown display setting ' + key);
  }
}

function checkRepresentation(value: DisplayRepresentation) {
  if (
    value != null &&
    !Object.values(SegmentationRepresentations).includes(
      value as SegmentationRepresentations
    )
  ) {
    throw new Error('Unknown representation ' + value);
  }
}

/** 'source' is a default only. An item always names a concrete type. */
function checkDefaultRepresentation(value: DefaultRepresentation) {
  if (typeof value !== 'string') throw new Error('Expected a representation');
  if (value !== 'source') checkRepresentation(value);
}

function checkBoolean(value: boolean) {
  if (value != null && typeof value !== 'boolean')
    throw new Error('Expected a boolean');
}

// Settings are plain data. Copy both at entry and exit. Cloning must work
// across windows, including environments without structuredClone.
function copy<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(
    JSON.stringify(value, (_, v) => {
      if (
        typeof v === 'function' ||
        typeof v === 'symbol' ||
        // JSON.stringify silently turns a Map or Set into an empty object.
        // In a source scope that would accidentally remove all constraints.
        (v !== null &&
          typeof v === 'object' &&
          !Array.isArray(v) &&
          Object.prototype.toString.call(v) !== '[object Object]') ||
        (typeof v === 'number' && !Number.isFinite(v))
      ) {
        throw new Error('Display settings must be JSON data');
      }
      return v;
    })
  );
}

const commonFields = [
  'color',
  'renderOutline',
  'outlineWidth',
  'outlineOpacity',
  'renderFill',
  'fillAlpha',
  'renderOutlineInactive',
  'outlineWidthInactive',
  'outlineOpacityInactive',
  'renderFillInactive',
  'fillAlphaInactive',
  'activeSegmentOutlineWidthDelta',
];
const labelmapFields = [...commonFields, 'blendMode', 'smoothEdges'];
const contourFields = [
  ...commonFields,
  'outlineDash',
  'outlineDashInactive',
  'outlineWidthAutoGenerated',
  'outlineDashAutoGenerated',
  'fillAlphaAutoGenerated',
  'renderOnePointAsCrosshairs',
];
const surfaceFields = ['color', 'renderFullSurface'];
const segmentationFields = new Set([
  ...labelmapFields,
  ...contourFields,
  ...surfaceFields,
]);
const supported = {
  Labelmap: labelmapFields,
  Contour: contourFields,
  Surface: surfaceFields,
};

function checkSegmentStyle(style?: StyleFields | null) {
  if (!style) return;
  for (const key of ['smoothEdges', 'blendMode']) {
    if (style[key] !== undefined)
      throw new Error('Set ' + key + ' on the whole labelmap');
  }
}

function checkStyle(
  style: StyleFields,
  kind?: DisplayRepresentation,
  target?: DisplayTarget | ToolStyleTarget
) {
  if (style == null) return;
  if (typeof style !== 'object' || Array.isArray(style))
    throw new Error('Expected a display style');
  for (const [key, value] of Object.entries(style)) {
    assertId(key);
    if (key === 'useSliceRendering')
      throw new Error(
        'useSliceRendering was removed. Labelmap rendering is automatic.'
      );
    if (target?.collectionId && /^(?:color|.*Color)/.test(key))
      throw new Error('Set color on an annotation, segmentation or segment');
    if (/^(?:visibility|locked|readOnly)(?:$|[A-Z])/.test(key))
      throw new Error(
        'Expected a display style without visibility or access settings'
      );
    const annotation =
      target &&
      ('toolName' in target ||
        !!target.annotationUID ||
        (!!target.collectionId && !segmentationFields.has(key)));
    // Custom annotation tools may add fields. Renderer-specific fields
    // always require a matching segmentation or representation.
    if (annotation && key !== 'color' && segmentationFields.has(key))
      throw new Error('Invalid annotation style ' + key);
    if (
      kind
        ? !supported[kind].includes(key)
        : !annotation && !segmentationFields.has(key)
    )
      throw new Error('Invalid ' + (kind ?? 'segmentation') + ' style ' + key);
    if (key === 'color') {
      if (
        !(
          typeof value === 'string' &&
          ((annotation && !target.collectionId) || parseColor(value))
        ) &&
        !(
          Array.isArray(value) &&
          [3, 4].includes(value.length) &&
          value.every(
            (channel) =>
              Number.isFinite(channel) && channel >= 0 && channel <= 255
          )
        )
      )
        throw new Error('Expected CSS color or RGB(A) values');
    } else if (!annotation) {
      if (key.startsWith('render') || key === 'smoothEdges') {
        if (typeof value !== 'boolean')
          throw new Error('Expected a boolean for ' + key);
      } else if (key.startsWith('outlineDash')) {
        if (typeof value !== 'string')
          throw new Error('Expected a dash pattern');
      } else if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('Expected a finite number for ' + key);
      }
    }
  }
}

function mergeStyles(
  previous: RepresentationStyles,
  patch: RepresentationStyles
) {
  if (patch === undefined) return previous;
  if (patch === null) return;
  checkFields(patch, Object.values(SegmentationRepresentations));
  const styles = { ...previous };
  for (const [kind, style] of Object.entries(patch)) {
    checkStyle(style, kind as DisplayRepresentation);
    if (style == null) delete styles[kind];
    else styles[kind] = { ...styles[kind], ...style };
  }
  return Object.keys(styles).length ? styles : undefined;
}

function toolKey(name: string) {
  return 'tool:' + name;
}

function checkTool(target: ToolStyleTarget) {
  checkFields(target, ['toolName']);
  if (target.toolName !== '*') assertId(target.toolName);
}

/** Expand only at read time so patches, reset and serialization keep inheritance live. */
function annotationColors(style: StyleFields) {
  if (style.color !== undefined || style.textBoxColor !== undefined) {
    for (const state of [
      '',
      'Highlighted',
      'Selected',
      'Locked',
      'AutoGenerated',
    ]) {
      const stroke = 'color' + state;
      const text = 'textBoxColor' + state;
      if (style.color !== undefined) style[stroke] ??= style.color;
      style[text] ??= style.textBoxColor ?? style[stroke];
    }
  }
  return style;
}

export function toolStyleFor(viewport: Viewport, name = '*'): StyleFields {
  const result: StyleFields = {};
  for (const store of [shared, locals.get(viewport)]) {
    if (!store?.overrides.size) continue;
    Object.assign(result, store.overrides.get(toolKey('*'))?.style);
    if (name !== '*')
      Object.assign(result, store.overrides.get(toolKey(name))?.style);
  }
  return { ...defaultToolStyle, ...annotationColors(result) };
}

export function annotationStyleFor(viewport: Viewport, entry: Entry) {
  return annotationColors(styleFor(viewport, entry));
}

export const setAnnotationDefaultStyle: AnnotationDefaults = (
  nameOrStyle: string | AnnotationDisplayStyle,
  style?: AnnotationDisplayStyle
) =>
  typeof nameOrStyle === 'string'
    ? setStyle(undefined, { toolName: nameOrStyle }, style)
    : setStyle(undefined, { toolName: '*' }, nameOrStyle);

export function getAnnotationDefaultStyle(
  toolName = '*'
): AnnotationDisplayStyle {
  return getStyle(undefined, { toolName });
}

export function resetAnnotationDefaultStyle(
  toolName: string,
  field?: keyof AnnotationDisplayStyle
) {
  return resetDefaultStyle(undefined, { toolName }, field);
}

export const setSegmentationDefaultStyle: SegmentationDefaults = (
  kind,
  style
) => setStyle(undefined, kind, style);
export function getSegmentationDefaultStyle<R extends DisplayRepresentation>(
  kind: R
): StyleByRepresentation[R] {
  return getStyle(undefined, kind);
}

export function resetSegmentationDefaultStyle<R extends DisplayRepresentation>(
  kind: R,
  field?: keyof StyleByRepresentation[NoInfer<R>] & string
) {
  return resetDefaultStyle(undefined, kind, field);
}

function patchOverride(store: Settings, patch: TargetSettings) {
  checkFields(patch, [
    'target',
    'visible',
    'style',
    'styles',
    'representation',
  ]);
  const { target, style, representation } = patch;
  if ('toolName' in target) {
    checkTool(target);
    if (
      patch.visible !== undefined ||
      representation !== undefined ||
      patch.styles != null
    ) {
      throw new Error('A tool override only accepts style');
    }
  }
  const key =
    'toolName' in target ? toolKey(target.toolName) : targetKey(target);
  checkBoolean(patch.visible);
  checkRepresentation(representation);
  if (
    representation !== undefined &&
    (!target.segmentationId || target.segmentIndex !== undefined)
  ) {
    throw new Error('Choose a representation on a segmentation');
  }
  if (target.annotationUID && patch.styles != null)
    throw new Error('An annotation style does not select a representation');
  if (target.segmentIndex !== undefined) {
    checkSegmentStyle(style);
    checkSegmentStyle(patch.styles?.Labelmap);
  }
  checkStyle(style, undefined, target);
  if (target.collectionId && patch.styles) {
    for (const [kind, value] of Object.entries(patch.styles))
      checkStyle(value, kind as DisplayRepresentation, target);
  }
  const previous = store.overrides.get(key);
  const next = { ...previous, ...patch };
  if (style) next.style = { ...previous?.style, ...style };
  next.styles = mergeStyles(previous?.styles, patch.styles);
  for (const field of [
    'visible',
    'style',
    'styles',
    'representation',
  ] as const) {
    if (next[field] == null) delete next[field];
  }
  if (Object.keys(next).length === 1) store.overrides.delete(key);
  else store.overrides.set(key, next);
}

/** Settings contain plain JSON values. Compare only the records replaced by
 * this patch. Unchanged overrides share their identity, even on a large read. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const fields = Object.keys(a);
  return (
    fields.length === Object.keys(b).length &&
    fields.every(
      (field) => Object.hasOwn(b, field) && sameValue(a[field], b[field])
    )
  );
}

const options = [
  'editing',
  'collections',
  'drawTo',
  'defaultRepresentation',
  'activeSegmentationId',
  'renderInactiveSegmentations',
];
// A saved presentation also holds the scope and local appearance.
const fields = [...options, 'scope', 'styles', 'overrides'];
const lifetimes = new WeakMap<Entry, string>();
function lifetime(entry: Entry) {
  let id = lifetimes.get(entry);
  if (!id) lifetimes.set(entry, (id = utilities.uuidv4()));
  return id;
}

/** Save and validate the same item references. Tool defaults have no lifetime. */
function* snapshotTargets(data: Patch): Iterable<{
  target: DisplayTarget;
  selection?: boolean;
}> {
  for (const target of data.scope?.exclude ?? []) {
    yield { target };
  }
  if (data.activeSegmentationId) {
    yield {
      target: { segmentationId: data.activeSegmentationId },
      selection: true,
    };
  }
  for (const { target } of data.overrides ?? []) {
    if (!('toolName' in target)) yield { target };
  }
}

/** A reset without a target returns to the initial scope. */
type ScopeChange =
  | { kind: 'rules'; rules: ScopeRules }
  | { kind: 'exclude' | 'reset'; target?: FindingTarget };
type Command = {
  viewport?: Viewport;
  action:
    | 'configure'
    | 'restore'
    | 'items'
    | 'resetStyles'
    | 'resetDefaultRepresentation'
    | 'scope';
  input: Patch & Pick<DisplaySnapshot, 'identities'>;
  owner?: Entry;
  reset?: { target: StyleTarget; field?: string; kind?: DisplayRepresentation };
  scope?: ScopeChange;
  clearSelection?: boolean;
};

// A removed row cannot keep a dormant brush target. Opening the eye or
// restoring a single child is independent of this choice.
function excludesSelection(next: Settings) {
  const id = next.activeSegmentationId;
  return (
    !!id &&
    !!next.scope?.exclude?.some(
      (target) =>
        target.segmentationId === id && target.segmentIndex === undefined
    )
  );
}

function applyOptions(next: Settings, input: Patch, viewport?: Viewport) {
  const {
    collections: map,
    drawTo,
    activeSegmentationId,
    defaultRepresentation,
    renderInactiveSegmentations,
    editing,
    scope,
  } = input;
  if (map !== undefined) {
    if (!map || typeof map !== 'object' || Array.isArray(map))
      throw new Error('Expected a collection map');
    for (const [id, mode] of Object.entries(map)) {
      if (id !== '*') assertId(id);
      if (mode !== 'edit' && mode !== 'view')
        throw new Error('Unknown collection mode ' + mode);
    }
    next.collections = map;
  }
  if (scope !== undefined)
    next.scope = resolveScope(next.scope ?? initialScope, scope);
  if (drawTo !== undefined) next.drawTo = assertId(drawTo);
  if (activeSegmentationId !== undefined)
    next.activeSegmentationId = assertId(activeSegmentationId);
  if (defaultRepresentation !== undefined) {
    checkDefaultRepresentation(defaultRepresentation);
    checkDrawn(viewport?.type, defaultRepresentation);
    next.defaultRepresentation = defaultRepresentation;
  }
  if (editing !== undefined) {
    if (typeof editing !== 'boolean') throw new Error('Expected a boolean');
    next.editing = editing;
  }
  if (renderInactiveSegmentations !== undefined) {
    if (typeof renderInactiveSegmentations !== 'boolean')
      throw new Error('Expected a boolean');
    next.renderInactiveSegmentations = renderInactiveSegmentations;
  }
}

// A plan stores changed rows only. A single eye change on a large reading
// must not copy or compare every other override in the map.
function planSettings(viewport: Viewport, commands: readonly Command[]) {
  // Preflight can still fail on this or another pane's saved identities.
  // Publish a new store only after every command has been validated.
  const current = viewport ? locals.get(viewport) : shared;
  const store = current ?? paneDefaults();
  let next: Settings = { ...store, overrides: new Map() };
  const touched = new Set<string>();
  function patch(change: TargetSettings) {
    const target = change?.target;
    if (!target || typeof target !== 'object' || Array.isArray(target))
      throw new Error('Expected an override with a target');
    const key =
      'toolName' in target ? toolKey(target.toolName) : targetKey(target);
    if (!touched.has(key)) {
      touched.add(key);
      const previous = store.overrides.get(key);
      if (previous) next.overrides.set(key, previous);
    }
    patchOverride(next, change);
    checkDrawn(viewport?.type, change.representation);
  }
  // Undefined while the plan leaves the store's dormant choices alone.
  let staged: Map<string, Dormant> | undefined;
  const dormantRecords = () => (staged ??= returning(store));
  function dropExclusion(key: string) {
    const records = dormantRecords();
    const { entry, override, exclusion } =
      records.get(key) ?? ({} as Partial<Dormant>);
    if (!exclusion) return;
    if (override) records.set(key, { entry, override });
    else records.delete(key);
  }
  for (const command of commands) {
    const { action, input, reset, clearSelection } = command;
    if (action === 'restore') {
      next = { ...fresh(), scope: copy(initialScope) };
      staged = new Map();
      for (const key of store.overrides.keys()) touched.add(key);
    }
    if (action === 'scope') {
      const scope = next.scope ?? initialScope;
      const change = command.scope;
      if (change.kind === 'rules') {
        next.scope = resolveRules(scope, change.rules);
      } else if (change.kind === 'reset' && change.target === undefined) {
        next.scope = copy(initialScope);
        for (const key of [...dormantRecords().keys()]) dropExclusion(key);
      } else {
        const { target } = change;
        const key = findingKey(target);
        const list = scope.exclude ?? [];
        const others = list.filter((item) => targetKey(item) !== key);
        // Excluding twice is harmless and keeps the original position.
        const targets =
          change.kind === 'reset'
            ? others
            : others.length < list.length
              ? list
              : [...list, target];
        next.scope = { ...scope };
        if (targets.length) next.scope.exclude = targets;
        else delete next.scope.exclude;
        dropExclusion(key);
      }
      if (excludesSelection(next)) next.activeSegmentationId = undefined;
      continue;
    }
    if (action === 'resetDefaultRepresentation') {
      delete next.defaultRepresentation;
      continue;
    }
    if (action === 'resetStyles') {
      delete next.styles;
      const keys = new Set([
        ...store.overrides.keys(),
        ...next.overrides.keys(),
      ]);
      for (const key of keys) {
        const row = (touched.has(key) ? next : store).overrides.get(key);
        if (row?.style || row?.styles)
          patch({ target: row.target, style: null, styles: null });
      }
      continue;
    }
    if (action !== 'items') {
      if (action === 'configure' && Object.hasOwn(input, 'scope'))
        throw new Error('Change the scope with view.scope.configure(rules)');
      checkFields(
        input,
        action === 'restore' ? [...fields, 'identities'] : options
      );
      applyOptions(next, input, viewport);
      if (
        clearSelection ||
        (action === 'restore' &&
          input.identities?.selection === 'cleared' &&
          !input.activeSegmentationId) ||
        excludesSelection(next)
      ) {
        next.activeSegmentationId = undefined;
      }
    }
    if (reset) {
      const { target, field, kind } = reset;
      if (field !== undefined) assertId(field);
      // Work on the overrides staged so far, never on resolved styles.
      // Inherited values must continue to follow changes at the parent level.
      if (typeof target === 'string') {
        checkRepresentation(target);
        if (field !== undefined && !supported[target].includes(field))
          throw new Error('Invalid ' + target + ' style ' + field);
        const current = next.styles?.[target];
        if (!current) continue;
        const styles = { ...next.styles };
        if (field === undefined) {
          delete styles[target];
        } else {
          const rest = { ...current };
          delete rest[field];
          if (Object.keys(rest).length) styles[target] = rest;
          else delete styles[target];
        }
        next.styles = Object.keys(styles).length ? styles : undefined;
        continue;
      }
      if ('toolName' in target) {
        if (field !== 'color' && segmentationFields.has(field))
          throw new Error('Invalid annotation style ' + field);
      }
      if (kind) checkRepresentation(kind);
      if (kind && target.annotationUID)
        throw new Error('An annotation style does not select a representation');
      if (!field) {
        patch(
          kind
            ? { target, styles: { [kind]: null } }
            : { target, style: null, styles: null }
        );
      } else {
        const key =
          'toolName' in target ? toolKey(target.toolName) : targetKey(target);
        const row = (touched.has(key) ? next : store).overrides.get(key);
        const current = kind ? row?.styles?.[kind] : row?.style;
        if (current && Object.hasOwn(current, field)) {
          const rest = { ...current };
          delete rest[field];
          patch(
            kind
              ? { target, styles: { [kind]: null } }
              : { target, style: null }
          );
          if (Object.keys(rest).length)
            patch(
              kind
                ? { target, styles: { [kind]: rest } }
                : { target, style: rest }
            );
        }
      }
      continue;
    }
    if (input.styles !== undefined)
      next.styles = mergeStyles(next.styles, input.styles);
    if (input.overrides !== undefined) {
      if (!Array.isArray(input.overrides))
        throw new Error('Expected a list of target settings');
      for (const change of input.overrides) patch(change);
    }
    if (action === 'restore' && input.identities) {
      // Missing records with saved lifetimes were deleted. Forget their
      // presentation, including the old active ID, without selecting a peer.
      // A rule saved by ID before loading has no lifetime and stays pending.
      // While Undo can bring the deleted item back, its choices wait for it.
      const token = (target: DisplayTarget) =>
        input.identities[targetKey(target)];
      const deleted = (target: DisplayTarget) =>
        token(target) !== undefined && !getEntry(target);
      const keep = (target: DisplayTarget, part: Omit<Dormant, 'entry'>) => {
        const entry = deletedEntries.get(targetKey(target))?.deref();
        if (!entry || lifetimes.get(entry) !== token(target)) return;
        const records = dormantRecords();
        records.set(entry.key, {
          entry: new WeakRef(entry),
          ...records.get(entry.key),
          ...part,
        });
      };
      if (
        input.activeSegmentationId &&
        deleted({ segmentationId: input.activeSegmentationId })
      ) {
        next.activeSegmentationId = undefined;
      }
      if (next.scope?.exclude) {
        const remaining = next.scope.exclude.filter((target, index) => {
          if (!deleted(target)) return true;
          keep(target, { exclusion: { index, target } });
          return false;
        });
        if (remaining.length) next.scope.exclude = remaining;
        else delete next.scope.exclude;
      }
      for (const [key, row] of next.overrides) {
        if ('toolName' in row.target || !deleted(row.target)) continue;
        next.overrides.delete(key);
        keep(row.target, { override: row });
      }
    }
  }
  // Dormant choices form a set. An equivalent set keeps the stored records.
  let dormantChanged = false;
  if (staged) {
    const before = returning(store);
    dormantChanged =
      before.size !== staged.size ||
      [...staged].some(([key, record]) => {
        const old = before.get(key);
        return (
          !old ||
          old.entry.deref() !== record.entry.deref() ||
          !sameValue(old.override, record.override) ||
          !old.exclusion !== !record.exclusion
        );
      });
    if (!dormantChanged) staged = undefined;
  }
  // Exclusions are a set. Keep the existing order across equivalent layouts.
  const prior = store.scope?.exclude;
  const proposed = next.scope?.exclude;
  if (
    prior &&
    proposed &&
    prior !== proposed &&
    prior.length === proposed.length
  ) {
    const keys = exclusionKeys(prior);
    if (proposed.every((item) => keys.has(targetKey(item)))) {
      next.scope.exclude = prior;
    }
  }
  const changes = [...touched].filter(
    (key) => !sameValue(store.overrides.get(key), next.overrides.get(key))
  );
  const fieldsChanged = fields.filter(
    (field) =>
      field !== 'overrides' &&
      (!sameValue(store[field], next[field]) ||
        (field === 'activeSegmentationId' &&
          Object.hasOwn(store, field) !== Object.hasOwn(next, field)))
  );
  if (!changes.length && !fieldsChanged.length && !dormantChanged) return;
  const eligibility =
    !current ||
    fieldsChanged.some((key) =>
      ['collections', 'scope', 'activeSegmentationId'].includes(key)
    );
  return {
    viewport,
    eligibility,
    access: eligibility || fieldsChanged.includes('editing'),
    apply(eyes: Set<Entry>) {
      if (!current) settings(viewport, store);
      if (commands.some(({ action }) => action === 'restore'))
        covered.delete(store);
      if (staged?.size) dormant.set(store, staged);
      else if (staged) dormant.delete(store);
      for (const key of fieldsChanged) {
        if (!Object.hasOwn(next, key)) delete store[key];
        else store[key] = next[key];
      }
      if (fieldsChanged.includes('collections')) {
        for (const id of Object.keys(next.collections ?? {}))
          if (id !== '*') collection(id);
      }
      for (const key of changes) {
        const row = next.overrides.get(key);
        const old = store.overrides.get(key);
        if (!viewport && old?.visible !== row?.visible) {
          const entry = getEntry((row ?? old).target as DisplayTarget);
          if (entry?.target.annotationUID) eyes.add(entry);
        }
        if (row) store.overrides.set(key, row);
        else store.overrides.delete(key);
      }
    },
  };
}

const changesSelection = ({ viewport, input }: Command) =>
  Object.hasOwn(input, 'activeSegmentationId') &&
  input.activeSegmentationId !== activeId(viewport);

function prepareSettings(commands: readonly Command[]): Prepared {
  // Before planning: the click can change what the plan reads.
  if (commands.some(changesSelection)) finishWaitingInput();

  const byViewport = new Map<Viewport, Command[]>();
  for (const command of commands) {
    const { viewport, owner, input } = command;
    if (owner && !isCurrent(owner))
      return { ok: false, reason: 'noTarget', target: owner.target };
    const id = input.activeSegmentationId;
    if (command.action === 'configure' && id && !segmentationEntry(id))
      return { ok: false, reason: 'noTarget', target: { segmentationId: id } };
    if (viewport && released(viewport)) return { ok: false, reason: 'view' };
    const list = byViewport.get(viewport) ?? [];
    list.push(command);
    byViewport.set(viewport, list);
  }
  const plans = Array.from(byViewport, ([viewport, list]) =>
    planSettings(viewport, list)
  ).filter(Boolean);
  // Planning validates the JSON shape. Check lifetimes before applying any
  // plan so a stale reference refuses the entire batch.
  for (const { action, input, viewport } of commands) {
    if (action !== 'restore' || input.identities === undefined) continue;
    const { identities } = input;
    if (
      !identities ||
      typeof identities !== 'object' ||
      Array.isArray(identities) ||
      Object.values(identities).some((id) => typeof id !== 'string' || !id)
    )
      throw new Error('Expected a map of snapshot identities');
    for (const { target, selection } of snapshotTargets(input)) {
      const entry = getEntry(target);
      const expected = identities[entry?.key ?? targetKey(target)];
      // A pending mask has no lifetime to verify until it loads. A
      // selection may never silently bind a live mask with no saved token.
      if (expected === undefined && (!selection || !entry)) continue;
      if (!expected || (entry && lifetimes.get(entry) !== expected)) {
        return { ok: false, reason: 'noTarget', target, viewport };
      }
    }
  }
  return {
    ok: true,
    commit() {
      if (!plans.length) return false;
      const eyes = new Set<Entry>();
      for (const plan of plans) plan.apply(eyes);
      // Resolve selection against the complete batch before notifying observers.
      for (const plan of plans) {
        if (plan.viewport && plan.eligibility)
          for (const select of eligibilityListeners) select(plan.viewport);
      }
      if (plans.some((plan) => plan.access)) accessChanged();
      if (eyes.size) for (const listener of eyeListeners) listener(eyes);
      if (plans.some((plan) => !plan.viewport)) displayChanged();
      else for (const { viewport } of plans) displayChanged(viewport);
      return true;
    },
  };
}

function change(
  viewport: Viewport,
  action: Command['action'],
  input: Patch,
  owner?: Entry
) {
  if (!input) throw new Error('Expected a settings object');
  return stage(prepareSettings, {
    viewport,
    action,
    input: copy(input),
    owner,
    clearSelection:
      Object.hasOwn(input, 'activeSegmentationId') &&
      input.activeSegmentationId === undefined,
  });
}
export function configure(viewport: Viewport, input: DisplaySettings) {
  return change(viewport, 'configure', input);
}
export function restore(viewport: Viewport, input: DisplaySnapshot) {
  return change(viewport, 'restore', input);
}
/** Change the rules or one exception, staged like every other setting. */
export function changeScope(viewport: Viewport, scope: ScopeChange) {
  return stage(prepareSettings, {
    viewport,
    action: 'scope',
    input: {},
    scope: copy(scope),
  });
}

/** Put the exclusions of deleted items back near their old positions. */
function withExclusions(scope: ResolvedScope, waiting: Dormant[]) {
  const exclusions = waiting
    .flatMap(({ exclusion }) => (exclusion ? [exclusion] : []))
    .sort((a, b) => a.index - b.index);
  if (!scope || !exclusions.length) return scope;
  const targets = [...(scope.exclude ?? [])];
  for (const { index, target } of exclusions)
    targets.splice(Math.min(index, targets.length), 0, target);
  return { ...scope, exclude: targets };
}

/** A restore applies a saved scope over the initial one. Record the initial
 * exceptions and conditions this viewport dropped, so they stay dropped. */
function savedScope(scope: ResolvedScope): DisplayScope {
  if (!scope) return scope;
  const saved: DisplayScope = { ...scope };
  if (initialScope.exclude && !scope.exclude) saved.exclude = [];
  const dropped = Object.keys(initialScope.where ?? {}).filter(
    (key) => !Object.hasOwn(scope.where ?? {}, key)
  );
  if (dropped.length) {
    saved.where = scope.where
      ? {
          ...scope.where,
          ...Object.fromEntries(dropped.map((key) => [key, null])),
        }
      : null;
  }
  return saved;
}

export function snapshot(
  viewport: Viewport,
  mode?: 'effective'
): DisplaySnapshot {
  const store = locals.get(viewport);
  const { overrides, ...own } = store ?? paneDefaults();
  // A deleted item's choices stay in the layout while Undo can bring it back.
  const waiting = store ? [...returning(store).values()] : [];
  const rows = waiting.flatMap(({ override }) => (override ? [override] : []));
  const scope = savedScope(withExclusions(own.scope, waiting));
  function save(data: Patch): DisplaySnapshot {
    const identities: Record<string, string> = {};
    // JSON omits undefined. Preserve a deliberately empty selection without
    // treating a layout saved before its masks loaded as a request to clear.
    // Item keys always have a kind prefix and cannot collide with this token.
    if (Object.hasOwn(own, 'activeSegmentationId') && !own.activeSegmentationId)
      identities.selection = 'cleared';
    for (const { target } of snapshotTargets(data)) {
      const entry = getEntry(target);
      if (entry) identities[entry.key] = lifetime(entry);
    }
    for (const record of waiting) {
      const entry = record.entry.deref();
      if (entry) identities[entry.key] = lifetime(entry);
    }
    return copy(
      Object.keys(identities).length ? { ...data, identities } : data
    ) as DisplaySnapshot;
  }
  if (mode === undefined) {
    const local = [...overrides.values(), ...rows];
    return save(
      local.length ? { ...own, scope, overrides: local } : { ...own, scope }
    );
  }
  if (mode !== 'effective') throw new Error('Unknown display snapshot mode');
  const effective = new Map<string, TargetSettings>();
  // A shared choice that this viewport skips has no effect here.
  for (const [key, value] of shared.overrides)
    effective.set(
      key,
      drawsRepresentation(viewport.type, value.representation)
        ? value
        : { ...value, representation: undefined }
    );
  for (const [key, value] of overrides) {
    const other = effective.get(key);
    effective.set(key, {
      ...other,
      ...value,
      ...(other?.style || value.style
        ? { style: { ...other?.style, ...value.style } }
        : {}),
      styles: mergeStyles(other?.styles, value.styles),
    });
  }
  for (const entry of allEntries()) {
    const value = effective.get(entry.key);
    effective.set(entry.key, {
      ...value,
      target: entry.target,
      visible: eye(viewport, entry),
    });
  }
  return save({
    styles: mergeStyles(shared.styles, own.styles),
    collections: collections(viewport),
    drawTo: own.drawTo,
    scope,
    editing: editing(viewport),
    defaultRepresentation: own.defaultRepresentation,
    activeSegmentationId: activeId(viewport),
    renderInactiveSegmentations: renderInactive(viewport),
    overrides: [...effective.values(), ...rows],
  }) as DisplaySnapshot;
}

export function setVisible(
  viewport: Viewport,
  targets: DisplayTarget | readonly DisplayTarget[],
  visible: boolean | null,
  owner?: Entry
) {
  const list = Array.isArray(targets) ? targets : [targets];
  if (visible === undefined) throw new Error('Expected a visibility choice');
  return change(
    viewport,
    'items',
    {
      overrides: list.map((target) => ({ target, visible })),
    },
    owner
  );
}

export function setStyle(
  viewport: Viewport,
  target: StyleTarget,
  style: StyleFields | null,
  kind?: DisplayRepresentation,
  owner?: Entry
) {
  if (style === undefined) throw new Error('Expected a style');
  if (typeof target === 'string') {
    checkRepresentation(target);
    if (kind !== undefined)
      throw new Error('Specify a representation only once');
    return change(viewport, 'items', { styles: { [target]: style } });
  } else {
    const patch = kind
      ? { target, styles: { [kind]: style } }
      : { target, style };
    return change(viewport, 'items', { overrides: [patch] }, owner);
  }
}

export function getStyle(
  viewport: Viewport,
  target: StyleTarget,
  kind?: DisplayRepresentation
) {
  if (typeof target === 'string') {
    checkRepresentation(target);
    return copy(styleFor(viewport, undefined, target));
  }
  checkRepresentation(kind);
  if ('toolName' in target) {
    checkTool(target);
    if (kind) throw new Error('A tool style does not select a representation');
    return copy(toolStyleFor(viewport, target.toolName));
  }
  if (kind && target.annotationUID)
    throw new Error('An annotation style does not select a representation');
  return copy(styleFor(viewport, getEntry(target), kind, false));
}

export function resetItemStyle(
  viewport: Viewport,
  owner: Entry,
  field?: string,
  kind?: DisplayRepresentation
) {
  return stage(prepareSettings, {
    viewport,
    owner,
    action: 'items',
    input: {},
    reset: { target: owner.target, field, kind },
  });
}

export function resetDefaultStyle(
  viewport: Viewport,
  target: ToolStyleTarget | DisplayRepresentation,
  field?: string
) {
  if (typeof target !== 'string') checkTool(target);
  return stage(prepareSettings, {
    viewport,
    action: 'items',
    input: {},
    reset: { target: copy(target), field },
  });
}

export function resetStyles(viewport: Viewport) {
  return change(viewport, 'resetStyles', {});
}
/** Drop the viewport's own default, so it follows the application default
 * again, as a viewport that never set one. */
export function resetDefaultRepresentation(viewport: Viewport) {
  return change(viewport, 'resetDefaultRepresentation', {});
}
export function setRepresentation(
  viewport: Viewport,
  target: SegmentationTarget,
  representation: DisplayRepresentation | null,
  owner?: Entry
) {
  if (representation === undefined)
    throw new Error('Expected a representation');
  return change(
    viewport,
    'items',
    { overrides: [{ target, representation }] },
    owner
  );
}
