export type Name = 'displaySet' | 'frameOfReference';

export type Keys = Record<string, 'same' | 'any'>;

export type Value = Name | Keys;

export type Kind = 'measurement' | 'labelmap' | 'contour' | 'surface';

export type ScopeInput = Value | null | { [kind: string]: Value | null };

export type ScopeRules = {
  mergePerKind: boolean;
  builtInPerKind: boolean;
  surfaceThrows: boolean;
  emptyChangesNothing?: boolean;
  strictGrammar?: boolean;
};

export const SURFACE_MESSAGE = "'surface' is not a scope kind in 6.0; hide a mesh in a viewport with `display.setVisible(viewportId, id, false)`";

export const GRAMMAR_MESSAGE = "a scope is a name, an object of keys whose values are 'same' or 'any', or an object that names kinds (measurement, labelmap, contour, default), each with a name, an object of keys or null";

const KIND_NAMES = ['measurement', 'labelmap', 'contour', 'surface', 'default'];

const NAMED_KEYS: Record<Name, Keys> = {
  displaySet: { displaySet: 'same', dimensionGroup: 'same' },
  frameOfReference: { dimensionGroup: 'same' },
};

/**
 * The keys of one value of a kind, a name spelled out.
 */
export function keysOfValue(value: Value): Keys {
  return typeof value === 'string' ? NAMED_KEYS[value] : value;
}

/**
 * Whether a scope is given per kind: an object whose names are kinds, as
 * the two kinds of object share no name.
 */
function isPerKind(input: ScopeInput): input is { [kind: string]: Value | null } {
  return typeof input === 'object' && input !== null && Object.keys(input).some((name) => KIND_NAMES.includes(name));
}

/**
 * The scope of a page and its viewports, as display.setDefaults({ scope })
 * and display.setViewport(viewportId, { scope }) keep it, and the value each
 * viewport resolves for each kind. The rules say which rules of draft 37
 * hold. mergePerKind (M): a scope call changes only the kinds it names, and
 * a viewport falls back per kind; without it a call replaces the whole scope
 * at its level, and a viewport that has a scope replaces the page's as a
 * whole, as draft 36 said. builtInPerKind (A2): measurement's built-in is
 * 'displaySet', labelmap's and contour's is 'frameOfReference'; without it
 * every kind's is 'displaySet'. surfaceThrows (A3): a scope that names
 * surface throws; without it surface is a kind. The two rules of checker S
 * of draft 37 (ATTACK37S_FIX): emptyChangesNothing, a call that names
 * nothing, scope: {}, changes nothing, where draft 37 reads it as an object
 * of keys that lifts every restriction of every kind; strictGrammar, an
 * entry whose value is undefined is not named, and a scope the grammar does
 * not hold throws before anything changes, where draft 37 says nothing and
 * a misspelled kind name sets every kind.
 */
export function createScope(rules: ScopeRules) {
  const kinds: Kind[] = rules.surfaceThrows ? ['measurement', 'labelmap', 'contour'] : ['measurement', 'labelmap', 'contour', 'surface'];
  const pageKinds = new Map<Kind, Value>();
  const viewportKinds = new Map<string, Map<Kind, Value>>();
  let pageWhole: ScopeInput | undefined;
  const viewportWhole = new Map<string, ScopeInput>();

  /**
   * The built-in value of a kind (A2).
   */
  function builtIn(kind: Kind): Value {
    return rules.builtInPerKind && (kind === 'labelmap' || kind === 'contour') ? 'frameOfReference' : 'displaySet';
  }

  /**
   * Throws for a scope that names surface, before anything changes (A3).
   */
  function refuseSurface(input: ScopeInput): void {
    if (rules.surfaceThrows && isPerKind(input) && 'surface' in input) {
      throw new Error(SURFACE_MESSAGE);
    }
  }

  /**
   * The scope as a call gives it. With the grammar of checker S of draft 37
   * an entry whose value is undefined is not named, as JSON leaves it out,
   * so a call and its JSON copy do the same.
   */
  function given(input: ScopeInput): ScopeInput {
    if (!rules.strictGrammar || typeof input !== 'object' || input === null) {
      return input;
    }

    return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as ScopeInput;
  }

  /**
   * Whether a value is an object of keys: every value 'same' or 'any'.
   */
  function isKeys(value: unknown): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((match) => match === 'same' || match === 'any');
  }

  /**
   * Whether a value can be given for one kind: a name, an object of keys, or
   * null.
   */
  function isKindValue(value: unknown): boolean {
    return value === null || (typeof value === 'string' && value in NAMED_KEYS) || isKeys(value);
  }

  /**
   * Throws for a scope that the grammar does not hold, before anything
   * changes: a name that is not one, an object that names kinds and
   * something else, a kind given a value that is not a name, an object of
   * keys or null, and an object of keys with a value that is not 'same' or
   * 'any', which is what a misspelled kind name gives.
   */
  function refuseBadGrammar(input: ScopeInput): void {
    if (!rules.strictGrammar || input === null) {
      return;
    }

    const fine =
      typeof input === 'string'
        ? input in NAMED_KEYS
        : isPerKind(input)
          ? Object.entries(input).every(([name, value]) => KIND_NAMES.includes(name) && isKindValue(value))
          : isKeys(input);

    if (!fine) {
      throw new Error(GRAMMAR_MESSAGE);
    }
  }

  /**
   * Whether a call names nothing: an object with no entry. With
   * emptyChangesNothing such a call changes no kind, as it names none.
   */
  function namesNothing(input: ScopeInput): boolean {
    return Boolean(rules.emptyChangesNothing) && typeof input === 'object' && input !== null && Object.keys(input).length === 0;
  }

  /**
   * Rule M at one level: null resets every kind; a name or an object of
   * keys sets every kind; an object per kind sets each kind it names to
   * exactly its value, a null resetting it, and default stands for every
   * kind it does not name.
   */
  function merge(level: Map<Kind, Value>, input: ScopeInput): void {
    kinds.forEach((kind) => {
      const value = input === null ? null : !isPerKind(input) ? input : kind in input ? input[kind] : 'default' in input ? input.default : undefined;

      if (value === null) {
        level.delete(kind);
      } else if (value !== undefined) {
        level.set(kind, value);
      }
    });
  }

  /**
   * display.setDefaults({ scope }).
   */
  function setDefaults({ scope: input }: { scope: ScopeInput }): void {
    const scope = given(input);

    refuseSurface(scope);
    refuseBadGrammar(scope);

    if (namesNothing(scope)) {
      return;
    }

    if (rules.mergePerKind) {
      merge(pageKinds, scope);
    } else {
      pageWhole = scope === null ? undefined : scope;
    }
  }

  /**
   * display.setViewport(viewportId, { scope }).
   */
  function setViewport(viewportId: string, { scope: input }: { scope: ScopeInput }): void {
    const scope = given(input);

    refuseSurface(scope);
    refuseBadGrammar(scope);

    if (namesNothing(scope)) {
      return;
    }

    if (rules.mergePerKind) {
      if (!viewportKinds.has(viewportId)) {
        viewportKinds.set(viewportId, new Map());
      }

      merge(viewportKinds.get(viewportId), scope);
    } else if (scope === null) {
      viewportWhole.delete(viewportId);
    } else {
      viewportWhole.set(viewportId, scope);
    }
  }

  /**
   * The value of a kind in a whole scope of draft 36: its own, else
   * default, else the built-in.
   */
  function pick(whole: ScopeInput, kind: Kind): Value {
    if (!isPerKind(whole)) {
      return whole as Value;
    }

    return whole[kind] ?? whole.default ?? builtIn(kind);
  }

  /**
   * The value a viewport resolves for a kind: its own, else the page's,
   * else the built-in (M); without M, the viewport's whole scope, else the
   * page's.
   */
  function resolve(viewportId: string, kind: Kind): Value {
    if (rules.mergePerKind) {
      return viewportKinds.get(viewportId)?.get(kind) ?? pageKinds.get(kind) ?? builtIn(kind);
    }

    const whole = viewportWhole.get(viewportId) ?? pageWhole;

    return whole === undefined ? builtIn(kind) : pick(whole, kind);
  }

  /**
   * The keys that a viewport asks of an item of a kind, a name spelled out.
   */
  function keysOf(viewportId: string, kind: Kind): Keys {
    const value = resolve(viewportId, kind);

    return typeof value === 'string' ? NAMED_KEYS[value] : value;
  }

  /**
   * The value that a viewport with no value of its own resolves for a kind:
   * the page's, else the built-in.
   */
  function pageValue(kind: Kind): Value {
    if (rules.mergePerKind) {
      return pageKinds.get(kind) ?? builtIn(kind);
    }

    return pageWhole === undefined ? builtIn(kind) : pick(pageWhole, kind);
  }

  /**
   * The scope that display.getViewport(viewportId) returns, as section 2.7
   * of draft 37 proposes: null when the viewport set no kind, else an object
   * that names every kind, with null for a kind left to the page.
   */
  function getViewport(viewportId: string): Record<string, Value | null> | null {
    if (!rules.mergePerKind) {
      return (viewportWhole.get(viewportId) as Record<string, Value | null>) ?? null;
    }

    const level = viewportKinds.get(viewportId);

    if (!level || level.size === 0) {
      return null;
    }

    return Object.fromEntries(kinds.map((kind) => [kind, level.get(kind) ?? null]));
  }

  return { setDefaults, setViewport, resolve, keysOf, getViewport, pageValue };
}
