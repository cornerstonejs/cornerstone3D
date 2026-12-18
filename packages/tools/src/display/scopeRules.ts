import { outsideBatch } from '../stateManagement/batch';
import {
  assertId,
  displayChanged,
  targetKey,
} from '../stateManagement/records';
import type {
  DisplayScope,
  FindingTarget,
  RecordConditions,
  ScopeResolver,
  ScopeRules,
  SourceComparator,
  SourceRules,
} from './types';

export type ResolvedScope = {
  annotation: SourceRules;
  segmentation: SourceRules;
  where?: Record<string, string | boolean | number>;
  exclude?: DisplayScope['exclude'];
};
export const defaultScope: ResolvedScope = {
  annotation: { displaySet: 'same', dimensionGroup: 'same' },
  segmentation: { dimensionGroup: 'same' },
};

const recordKinds = ['annotation', 'contour', 'segmentation', 'segment'];
type Definition =
  | ScopeResolver
  | SourceComparator<unknown>
  | RecordConditions<unknown>;
const registrations = new Map<
  string,
  { rule: Definition; reported?: boolean }
>();

// Avoid logging the same broken callback for every record of every frame.
// A repaired rule is still evaluated on the next query.
export function reportScopeError(key: string, error: unknown) {
  const registration = registrations.get(key);
  if (!registration || registration.reported) return;
  registration.reported = true;
  console.error('Cornerstone scope rule failed: ' + key, error);
}
export function clearScopeKeys() {
  registrations.clear();
}
export function scopeResolver(name: string) {
  return registrations.get(name)?.rule;
}

function builtin(name: string) {
  return name === 'displaySet' || name === 'dimensionGroup';
}
function checkObject(value: unknown, label: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected an object for ' + label);
  }
}

export function addScopeKey(name: string, rule: Definition): () => void {
  outsideBatch();
  assertId(name);
  if (builtin(name) || registrations.has(name)) {
    throw new Error('Invalid or duplicate scope key ' + name);
  }
  if (typeof rule !== 'function') {
    checkObject(rule, name);
    const fields = Object.keys(rule).filter((key) => key !== 'validate');
    const supported = 'matches' in rule ? ['matches'] : recordKinds;
    if (
      !fields.length ||
      fields.some((field) => !supported.includes(field)) ||
      Object.values(rule).some((handler) => typeof handler !== 'function')
    ) {
      throw new Error('Invalid scope rule ' + name);
    }
  }
  const registration = {
    rule: typeof rule === 'function' ? rule : { ...rule },
  };
  registrations.set(name, registration);
  displayChanged();
  return () => {
    outsideBatch();
    if (registrations.get(name) !== registration) return;
    registrations.delete(name);
    // Values remain on their panes. An unresolved rule excludes the
    // affected rows until the app replaces the setting or registers it again.
    displayChanged();
  };
}

function validateSource(rules: SourceRules) {
  checkObject(rules, 'source rules');
  for (const [name, value] of Object.entries(rules)) {
    const rule = scopeResolver(name);
    if (builtin(name) || typeof rule === 'function') {
      if (value !== 'same') throw new Error('Expected "same" for ' + name);
    } else if (rule && 'matches' in rule) {
      if (value == null || (rule.validate && rule.validate(value) !== true))
        throw new Error('Invalid scope value for ' + name);
    } else {
      throw new Error('Unknown source scope key ' + name);
    }
  }
}

/** An exception names one annotation, segmentation or segment. */
export function findingKey(target: FindingTarget) {
  checkObject(target, 'excluded finding');
  if (
    Object.keys(target).some(
      (key) =>
        !['annotationUID', 'segmentationId', 'segmentIndex'].includes(key)
    )
  ) {
    throw new Error('Expected an annotation, segmentation or segment target');
  }
  return targetKey(target);
}

/** Resolve a replacement per source category and a patch per record key.
 * The exceptions stay as they are. */
export function resolveRules(
  current: ResolvedScope,
  patch: ScopeRules
): ResolvedScope {
  checkObject(patch, 'scope');
  for (const key of Object.keys(patch)) {
    if (key === 'exclude')
      throw new Error(
        'Change exceptions with scope.exclude(target) or scope.reset(target)'
      );
    if (!['annotation', 'segmentation', 'default', 'where'].includes(key))
      throw new Error('Unknown display scope ' + key);
    if (key !== 'where') validateSource(patch[key]);
  }
  const next: ResolvedScope = {
    annotation: patch.annotation ?? patch.default ?? current.annotation,
    segmentation: patch.segmentation ?? patch.default ?? current.segmentation,
  };
  if (current.exclude) next.exclude = current.exclude;
  if (patch.where === null) return next;
  const conditions = { ...current.where };
  if (patch.where !== undefined) {
    checkObject(patch.where, 'where');
    for (const [name, value] of Object.entries(patch.where)) {
      const rule = scopeResolver(name);
      if (value === null && Object.hasOwn(conditions, name)) {
        delete conditions[name];
        continue;
      }
      if (!rule || typeof rule === 'function' || 'matches' in rule)
        throw new Error('Unknown record scope key ' + name);
      if (value === null) continue;
      if (
        (typeof value !== 'string' &&
          typeof value !== 'number' &&
          typeof value !== 'boolean') ||
        (rule.validate && rule.validate(value) !== true)
      )
        throw new Error('Invalid scope value for ' + name);
      conditions[name] = value;
    }
  }
  if (Object.keys(conditions).length) next.where = conditions;
  return next;
}

/** An initial or saved scope also replaces the list of exceptions. */
export function resolveScope(
  current: ResolvedScope,
  scope: DisplayScope
): ResolvedScope {
  checkObject(scope, 'scope');
  const { exclude, ...rules } = scope;
  const next = resolveRules(current, rules);
  if (exclude === undefined) return next;
  if (!Array.isArray(exclude))
    throw new TypeError('Expected a list of finding targets for exclude');
  const unique = new Map<string, FindingTarget>();
  for (const target of exclude) unique.set(findingKey(target), target);
  if (unique.size) next.exclude = Array.from(unique.values());
  else delete next.exclude;
  return next;
}
