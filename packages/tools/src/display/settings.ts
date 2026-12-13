import { mountOf } from './mounted';
import { defaultToolStyle } from './defaultToolStyle';
import type { Types } from '@cornerstonejs/core';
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
  lineage,
  onAttach,
  onDetach,
  targetKey,
} from './targets';
import type { Entry } from './targets';
import type {
  ToolStyleTarget,
  CollectionMode,
  DisplaySettings,
  DisplayStyle,
  DisplayTarget,
  ScopeKind,
  ScopeResolver,
  TargetSettings,
  DisplayRepresentation,
  RepresentationStyles,
  StyleTarget,
} from './types';

type Viewport = Types.IViewport;
type Settings = Omit<DisplaySettings, 'overrides'> & {
  overrides: Map<string, TargetSettings>;
};
const fresh = (): Settings => ({ overrides: new Map() });
const initial = {
  collections: { [DEFAULT_COLLECTION]: 'edit' as const },
  scope: {
    measurement: ['displaySet', 'dimensionGroup'],
    contour: ['dimensionGroup'],
    labelmap: ['dimensionGroup'],
  },
  renderInactiveSegmentations: true,
};
let shared = fresh();
const highlights = new WeakMap<Entry, WeakMap<Viewport, DisplayStyle>>();

/** Animation frames are local to the renderer. They never change a saved
 * presentation, another viewport, or the style a panel is editing. */
export function setHighlight(
  viewport: Viewport,
  target: DisplayTarget,
  style: DisplayStyle | null
) {
  const entry = getEntry(target);
  if (!entry) return false;
  let panes = highlights.get(entry);
  if (style === null) {
    if (!panes?.delete(viewport)) return false;
  } else {
    checkStyle(style);
    if (!panes) highlights.set(entry, (panes = new WeakMap()));
    panes.set(viewport, copy(style));
  }
  mountOf(viewport)?.refresh?.();
  return true;
}
let locals = new WeakMap<Viewport, Settings>();
const live = new Set<WeakRef<Settings>>();
const keys = new Map<string, { resolver: ScopeResolver }>();

export function addScopeKey(name: string, resolver: ScopeResolver): () => void {
  assertId(name);
  if (
    name === 'displaySet' ||
    name === 'dimensionGroup' ||
    keys.has(name) ||
    typeof resolver !== 'function'
  ) {
    throw new Error('Invalid or duplicate scope key ' + name);
  }
  const registration = { resolver };
  keys.set(name, registration);
  displayChanged();
  return () => {
    if (keys.get(name) === registration) {
      keys.delete(name);
      displayChanged();
    }
  };
}

export function scopeResolver(key: string) {
  return keys.get(key)?.resolver;
}

function settings(viewport?: Viewport): Settings {
  if (!viewport) return shared;
  let store = locals.get(viewport);
  if (!store) {
    store = fresh();
    locals.set(viewport, store);
    live.add(new WeakRef(store));
  }
  return store;
}

function eachStore(fn: (store: Settings) => void) {
  fn(shared);
  for (const ref of live) {
    const store = ref.deref();
    if (store) fn(store);
    else live.delete(ref);
  }
}

// Undo can bring back the original item and its eyes. A new object reusing
// the same ID has no access to this weakly held presentation.
const removed = new WeakMap<Entry, WeakMap<Settings, TargetSettings>>();
onAttach((entry) => {
  const saved = removed.get(entry);
  if (!saved) return;
  eachStore((store) => {
    const override = saved.get(store);
    if (override) store.overrides.set(entry.key, override);
  });
  removed.delete(entry);
});

onDetach((entry, remember) => {
  highlights.delete(entry);
  const { key, target } = entry;
  const saved = remember && new WeakMap<Settings, TargetSettings>();
  if (saved) removed.set(entry, saved);
  eachStore((store) => {
    if (saved && store.overrides.has(key))
      saved.set(store, store.overrides.get(key));
    store.overrides.delete(key);
    if (
      target.segmentationId &&
      target.segmentIndex === undefined &&
      store.activeSegmentationId === target.segmentationId
    ) {
      delete store.activeSegmentationId;
    }
  });
});

export function releaseSettings(viewport: Viewport) {
  const value = locals.get(viewport);
  locals.delete(viewport);
  if (value) {
    for (const ref of live) {
      if (!ref.deref() || ref.deref() === value) live.delete(ref);
    }
  }
}

export function resetSettings() {
  shared = fresh();
  locals = new WeakMap();
  keys.clear();
  live.clear();
}

export function collections(
  viewport?: Viewport
): Readonly<Record<string, CollectionMode>> {
  return (
    locals.get(viewport)?.collections ??
    shared.collections ??
    initial.collections
  );
}

export function modeFor(viewport: Viewport, id: string): CollectionMode {
  const map = collections(viewport);
  return Object.hasOwn(map, id) ? map[id] : (map['*'] ?? 'hidden');
}

/** Recheck access without depending on a transient render or an eye change. */
export function canContinueEdit(viewport: Viewport | undefined, entry: Entry) {
  return (
    (!viewport || modeFor(viewport, entry.collectionId) === 'edit') &&
    checkWrite(entry).allowed
  );
}

export function destination(viewport?: Viewport): string | undefined {
  const map = collections(viewport);
  const explicit = locals.get(viewport)?.drawTo ?? shared.drawTo;
  if (explicit && modeFor(viewport, explicit) === 'edit') return explicit;
  if (modeFor(viewport, DEFAULT_COLLECTION) === 'edit')
    return DEFAULT_COLLECTION;
  const editable = Object.keys(map).filter(
    (key) => key !== '*' && map[key] === 'edit'
  );
  return editable.length === 1 && map['*'] !== 'edit' ? editable[0] : undefined;
}

export function scopeFor(
  viewport: Viewport,
  kind: ScopeKind
): readonly string[] {
  return (
    locals.get(viewport)?.scope?.[kind] ??
    shared.scope?.[kind] ??
    initial.scope[kind]
  );
}

export function activeId(viewport?: Viewport) {
  return (
    locals.get(viewport)?.activeSegmentationId ?? shared.activeSegmentationId
  );
}

export function renderInactive(viewport: Viewport) {
  return (
    locals.get(viewport)?.renderInactiveSegmentations ??
    shared.renderInactiveSegmentations ??
    initial.renderInactiveSegmentations
  );
}

export function preferredRepresentation(viewport: Viewport, entry?: Entry) {
  const local = locals.get(viewport);
  return (local?.overrides.get(entry?.key)?.representation ??
    local?.representation ??
    shared.overrides.get(entry?.key)?.representation ??
    shared.representation) as SegmentationRepresentations;
}

/** Seed a legacy import once. Presentation lives only in the override map. */
export function initialEye(entry: Entry, visible: boolean) {
  if (visible !== false || shared.overrides.get(entry.key)?.visible != null)
    return;
  patchOverride(shared, { target: entry.target, visible: false });
}

const eyeListeners = new Set<() => void>();
export function onSharedEyesChanged(listener: () => void) {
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

function defaultStyle(kind: DisplayRepresentation): DisplayStyle {
  if (kind === 'Labelmap') return getDefaultLabelmapConfig();
  if (kind === 'Contour') return getDefaultContourConfig();
  return {};
}

/** Inherited properties stay live. Changing the opacity of one segment
 * should never freeze its outline or the current color of its parent. */
export function styleFor(
  viewport: Viewport,
  entry?: Entry,
  kind?: DisplayRepresentation,
  rendering = true
): DisplayStyle {
  const result: DisplayStyle = { ...defaultStyle(kind) };
  const chain = entry ? lineage(entry).reverse() : [];
  for (const store of [shared, locals.get(viewport)]) {
    if (!store) continue;
    if (kind) Object.assign(result, store.styles?.[kind]);
    if (!store.overrides.size) continue;
    for (const { key } of chain) {
      const override = store.overrides.get(key);
      if (!override) continue;
      Object.assign(result, override.style, kind && override.styles?.[kind]);
    }
  }
  if (rendering)
    for (const item of chain)
      Object.assign(result, highlights.get(item)?.get(viewport));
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
        (typeof v === 'number' && !Number.isFinite(v))
      ) {
        throw new Error('Display settings must be JSON data');
      }
      return v;
    })
  );
}

function checkStyle(style: DisplayStyle) {
  if (
    style != null &&
    (typeof style !== 'object' ||
      Array.isArray(style) ||
      Object.keys(style).some(
        (key) =>
          /^(?:visibility|locked|readOnly)(?:$|[A-Z])/.test(key) ||
          ['__proto__', 'prototype', 'constructor'].includes(key)
      ))
  ) {
    throw new Error(
      'Expected a display style without visibility or access settings'
    );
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
    checkStyle(style);
    if (style == null) delete styles[kind];
    else styles[kind] = { ...styles[kind], ...style };
  }
  return Object.keys(styles).length ? styles : undefined;
}

function toolKey(name: string, group?: string) {
  return 'tool:' + JSON.stringify([group, name]);
}

function checkTool(target: ToolStyleTarget) {
  checkFields(target, ['toolName', 'toolGroupId']);
  if (target.toolName !== '*') assertId(target.toolName);
  if (target.toolGroupId !== undefined) assertId(target.toolGroupId);
}

/** Tool defaults can be specialized by group and by pane. Target-specific
 * properties are resolved first by the drawing tool. */
export function toolStyleFor(
  viewport: Viewport,
  name = '*',
  group?: string
): DisplayStyle {
  const result: DisplayStyle = { ...defaultToolStyle };
  for (const store of [shared, locals.get(viewport)]) {
    if (!store?.overrides.size) continue;
    const apply = (tool: string, id?: string) => {
      const style = store.overrides.get(toolKey(tool, id))?.style;
      if (style) Object.assign(result, style);
    };
    apply('*');
    if (name !== '*') apply(name);
    if (group) {
      apply('*', group);
      if (name !== '*') apply(name, group);
    }
  }
  return result;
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
    'toolName' in target
      ? toolKey(target.toolName, target.toolGroupId)
      : targetKey(target);
  checkBoolean(patch.visible);
  checkRepresentation(representation);
  if (
    representation &&
    (!target.segmentationId || target.segmentIndex !== undefined)
  ) {
    throw new Error('Choose a representation on a segmentation');
  }
  checkStyle(style);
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

function sameSettings(current: Settings, next: Settings) {
  if (current.overrides.size !== next.overrides.size) return false;
  for (const [id, value] of next.overrides) {
    if (!sameValue(value, current.overrides.get(id))) return false;
  }
  return fields.every(
    (key) => key === 'overrides' || sameValue(current[key], next[key])
  );
}

const fields = [
  'styles',
  'collections',
  'drawTo',
  'scope',
  'representation',
  'activeSegmentationId',
  'renderInactiveSegmentations',
  'overrides',
];

export function configure(
  viewport: Viewport,
  input: DisplaySettings,
  replace = false
) {
  checkFields(input, fields);
  const {
    collections: map,
    drawTo,
    scope,
    styles,
    overrides,
    ...rest
  } = copy(input);
  const store = settings(viewport);
  const next = replace
    ? fresh()
    : { ...store, overrides: new Map(store.overrides) };
  if (styles !== undefined) next.styles = mergeStyles(next.styles, styles);
  if (map != null) {
    if (typeof map !== 'object' || Array.isArray(map))
      throw new Error('Expected a collection map');
    for (const [id, mode] of Object.entries(map)) {
      if (id !== '*') assertId(id);
      if (!['view', 'edit', 'hidden'].includes(mode))
        throw new Error('Unknown collection mode ' + mode);
    }
  }
  if (map !== undefined) next.collections = map;
  if (drawTo != null) assertId(drawTo);
  if (drawTo !== undefined) next.drawTo = drawTo;
  if (scope === null) delete next.scope;
  if (scope != null) {
    checkFields(scope, Object.keys(initial.scope));
    next.scope = { ...next.scope };
    for (const [kind, list] of Object.entries(scope)) {
      if (list === null) {
        delete next.scope[kind];
        continue;
      }
      if (!Array.isArray(list))
        throw new Error('Expected a list of scope keys for ' + kind);
      for (const key of list) {
        if (
          key !== 'displaySet' &&
          key !== 'dimensionGroup' &&
          !keys.has(key)
        ) {
          throw new Error('Unknown scope key ' + key);
        }
      }
      next.scope[kind] = [...new Set(list)];
    }
  }
  if (rest.activeSegmentationId != null) assertId(rest.activeSegmentationId);
  checkBoolean(rest.renderInactiveSegmentations);
  checkRepresentation(rest.representation);
  Object.assign(next, rest);
  if (overrides === null) next.overrides.clear();
  if (overrides != null) {
    if (!Array.isArray(overrides))
      throw new Error('Expected a list of target settings');
    for (const patch of overrides) patchOverride(next, patch);
  }
  for (const key of fields) {
    if (next[key] == null) delete next[key];
  }
  if (sameSettings(store, next)) return;
  // Commit only after validating the entire patch.
  for (const id of Object.keys(map ?? {})) {
    if (id !== '*') collection(id);
  }
  const access = !sameValue(store.collections, next.collections);
  for (const key of fields) delete store[key];
  Object.assign(store, next);
  if (access) accessChanged();
  if (!viewport && (replace || overrides !== undefined)) {
    for (const listener of eyeListeners) listener();
  }
  displayChanged(viewport);
}

export function snapshot(
  viewport: Viewport,
  mode: 'overrides' | 'effective' = 'overrides'
): DisplaySettings {
  const { overrides, ...own } = settings(viewport);
  if (mode === 'overrides') {
    return copy(
      overrides.size ? { ...own, overrides: [...overrides.values()] } : own
    );
  }
  const effective = new Map<string, TargetSettings>();
  for (const [key, value] of shared.overrides) effective.set(key, value);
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
  return copy({
    styles: mergeStyles(shared.styles, own.styles),
    collections: collections(viewport),
    drawTo: destination(viewport),
    scope: {
      measurement: scopeFor(viewport, 'measurement'),
      contour: scopeFor(viewport, 'contour'),
      labelmap: scopeFor(viewport, 'labelmap'),
    },
    representation: preferredRepresentation(viewport),
    activeSegmentationId: activeId(viewport),
    renderInactiveSegmentations: renderInactive(viewport),
    overrides: [...effective.values()],
  });
}

export function setVisible(
  viewport: Viewport,
  targets: DisplayTarget | readonly DisplayTarget[],
  visible: boolean | null
) {
  const list = Array.isArray(targets) ? targets : [targets];
  const store = viewport ? locals.get(viewport) : shared;
  if (
    list.every((target) => {
      const local = store?.overrides.get(targetKey(target))?.visible;
      return visible == null
        ? local == null
        : (local ?? (viewport ? undefined : true)) === visible;
    })
  )
    return;
  configure(viewport, {
    overrides: list.map((target) => ({ target, visible })),
  });
}

export function setStyle(
  viewport: Viewport,
  target: StyleTarget,
  style: DisplayStyle | null,
  kind?: DisplayRepresentation
) {
  if (typeof target === 'string') {
    configure(viewport, { styles: { [target]: style } });
  } else {
    const patch = kind
      ? { target, styles: { [kind]: style } }
      : { target, style };
    configure(viewport, { overrides: [patch] });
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
    return copy(toolStyleFor(viewport, target.toolName, target.toolGroupId));
  }
  return copy(styleFor(viewport, getEntry(target), kind, false));
}

export function resetStyles(viewport: Viewport) {
  const store = settings(viewport);
  const overrides = Array.from(store.overrides.values())
    .filter((item) => item.style || item.styles)
    .map(({ target }) => ({ target, style: null, styles: null }));
  configure(viewport, { styles: null, overrides });
}
