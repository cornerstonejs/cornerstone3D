import type { Codemod, SgRoot } from 'codemod:ast-grep';
import type TSX from 'codemod:ast-grep/langs/tsx';
import { useMetricAtom } from 'codemod:metrics';
import {
  CORE_PACKAGE,
  CoreImports,
  EditSet,
  HeldMetric,
  analysed,
  bracketKey,
  coreImportOf,
  declarationNodeOf,
  definitionAt,
  enclosingFunction,
  importSource,
  isCoreEnum,
  isCoreExport,
  isCoreNamespace,
  isStableBinding,
  keptValue,
  mergedOperands,
  methodCall,
  referencesOf as declarationReferences,
  site,
  stableBinding,
  staticKeyName,
  unwrap,
  writtenValues,
} from './lib.ts';
import type { Node } from './lib.ts';

/** Sites that the reader changes. */
const manual = new HeldMetric(useMetricAtom('cornerstone3d-6-manual'));

/** Rewrites at a decision of the migration guide. */
const review = new HeldMetric(useMetricAtom('cornerstone3d-6-review'));

/** The legacy classes and the class that types the same viewport in 6.0. */
const LEGACY_CLASS_TYPE: Record<string, string> = {
  StackViewport: 'PlanarViewport',
  VolumeViewport: 'PlanarViewport',
  BaseVolumeViewport: 'PlanarViewport',
  Viewport: 'BaseViewport',
};

/** The class names that 6.0 renames, deprecated aliases and the legacy 3D name. */
const RENAMED_CLASS: Record<string, string> = {
  LegacyVolumeViewport3D: 'VolumeViewport3D',
  GenericVolumeViewport3D: 'VolumeViewport3D',
  VideoGenericViewport: 'VideoViewport',
  WSIGenericViewport: 'WSIViewport',
  ECGGenericViewport: 'ECGViewport',
};

/** The removed `Types` interfaces and the class that replaces each. */
const TYPES_TO_CLASS: Record<string, string> = {
  IStackViewport: 'PlanarViewport',
  IVolumeViewport: 'PlanarViewport',
  IBaseVolumeViewport: 'PlanarViewport',
  IVideoViewport: 'VideoViewport',
  IWSIViewport: 'WSIViewport',
  IECGViewport: 'ECGViewport',
};

/** The `Types` names that keep the namespace and change their name. */
const TYPES_RENAMED: Record<string, string> = {
  IGenericViewport: 'IViewport',
};

/** The removed `Types` names that need the application. */
const TYPES_REPORTED = new Set([
  'ViewportProperties',
  'StackViewportProperties',
  'VolumeViewportProperties',
  'VideoViewportProperties',
  'WSIViewportProperties',
  'ECGViewportProperties',
  'IVolumeInput',
  'VolumeInputCallback',
  'SetAspectRatioOptions',
  'ImageSetOptions',
]);

/** The legacy classes that an `instanceof` test told a stack from a volume with. */
const LEGACY_PLANAR_CLASSES = new Set([
  'StackViewport',
  'VolumeViewport',
  'BaseVolumeViewport',
]);

/** The text of such a test, word for word in the guide. */
const MODE_TEST =
  'a 6.0 planar viewport draws the images or their volume as it decides, and the picture is the same, so it has no public stack or volume mode; delete the test where both branches work on a planar viewport, test viewport.type === Enums.ViewportType.PLANAR for the family, or read viewport.getRenderPlan() where the application shows how the viewport draws';

/**
 * The names that typed a 3D viewport in 5.x as well as a volume viewport:
 * `IBaseVolumeViewport` and `BaseVolumeViewport` by their class, and
 * `IVolumeViewport` by a cast that applications wrote for a 3D viewport.
 */
const VOLUME_OR_3D = new Set([
  'IVolumeViewport',
  'IBaseVolumeViewport',
  'BaseVolumeViewport',
]);

/** The names that type a 3D viewport only: the 6.0 class and its 5.x names. */
const THREE_D_CLASSES = new Set([
  'VolumeViewport3D',
  ...Object.keys(RENAMED_CLASS).filter(
    (name) => RENAMED_CLASS[name] === 'VolumeViewport3D'
  ),
]);

/** The kinds of a function that a name can call. */
const CALLABLE_KINDS = ['arrow_function', 'function_expression', 'function'];

/** A viewport type of 3D, as code names it. */
const THREE_D_TYPE = /\bVOLUME_3D(_NEXT)?\b|['"]volume3d(Next)?['"]/;

/** A planar viewport type, as code names it after the viewport types step. */
const PLANAR_TYPE =
  /\b(PLANAR(_NEXT)?|STACK|ORTHOGRAPHIC)\b|['"](planar(Next)?|stack|orthographic)['"]/;

/** The calls that give a typed rendering engine. */
const ENGINE_FACTORIES = new Set(['getRenderingEngine', 'RenderingEngine']);

/** The operators of an equality test. */
const EQUALITY = new Set(['===', '==', '!==', '!=']);

/** The statements that end a `case` without falling through. */
const CASE_ENDS = new Set([
  'break_statement',
  'return_statement',
  'throw_statement',
  'continue_statement',
]);

/**
 * The engine method that takes a viewport input object, and the one that
 * takes an array literal of them.
 */
const INPUT_METHOD: Record<string, string> = {
  object: 'enableElement',
  array: 'setViewports',
};

/**
 * What a test of the viewport type tells about the family of a node;
 * `mixed` when the viewport inputs of its id give a 3D type with another, or
 * a type that only the running code resolves; `unlinked` when they give a 3D
 * type and none of them is shown on the engine of the `getViewport` call;
 * `parameter` when the file passes a 3D viewport and another viewport to the
 * parameter that the node types.
 */
type Decision =
  | '3d'
  | 'planar'
  | 'ambiguous'
  | 'mixed'
  | 'unlinked'
  | 'parameter'
  | undefined;

/**
 * The state of one run of the transform on a file.
 */
interface Run {
  root: SgRoot<TSX>;
  rootNode: Node;
  imports: CoreImports;
  edits: EditSet;
}

/**
 * The viewport service returns a general viewport. A helper accepting a
 * stack or volume can become planar here or in a relative import. Report
 * calls that pass the unrefined result. Only the app knows whether to
 * narrow the argument or to support other viewport kinds in the helper.
 */
function reviewViewportArguments(run: Run) {
  if (
    !run.edits
      .all()
      .some((edit) => edit.insertedText.includes('PlanarViewport'))
  )
    return;
  for (const node of run.rootNode.findAll({
    rule: { kind: 'variable_declarator' },
  })) {
    const name = node.field('name');
    const value = node.field('value');
    if (
      name?.kind() !== 'identifier' ||
      !value ||
      node.field('type') ||
      value.kind() !== 'call_expression' ||
      value.field('type_arguments') ||
      methodCall(value)?.method !== 'getCornerstoneViewport' ||
      !isStableBinding(name)
    )
      continue;
    for (const arg of declarationReferences(name)) {
      const args = arg.parent();
      if (args?.kind() !== 'arguments') continue;
      const call = args.parent();
      const fn = call?.field('function');
      if (fn?.kind() !== 'identifier') continue;
      // An adapter capability check can itself be the narrowing step.
      const member = call.parent();
      const predicate = /^(?:is|has|can|supports|assert)[A-Z]/;
      if (
        predicate.test(fn.text()) ||
        (member?.kind() === 'member_expression' &&
          predicate.test(member.field('property')?.text() ?? ''))
      )
        continue;
      const decl = declarationNodeOf(fn);
      const statement = decl
        ?.ancestors()
        .find((n) => n.kind() === 'import_statement');
      const imported = statement && importSource(statement)?.startsWith('.');
      const i = args
        .children()
        .filter((n) => n.isNamed() && n.kind() !== 'comment')
        .findIndex((n) => n.id() === arg.id());
      const parameter = decl
        ?.parent()
        ?.field('parameters')
        ?.children()
        .filter((n) => n.isNamed() && n.kind() !== 'comment')[i];
      if (
        !imported &&
        !parameter
          ?.field('type')
          ?.text()
          .match(/\bI(?:Stack|BaseVolume|Volume)Viewport\b/)
      )
        continue;
      review.increment(
        site(
          run.root,
          `${fn.text()}: check the viewport parameter. If it became PlanarViewport, narrow ${name.text()} with instanceof PlanarViewport or handle the other viewport kinds in the helper`,
          arg
        )
      );
    }
  }
}

/**
 * Tells whether a node lies inside an import statement.
 */
function inImport(node: Node): boolean {
  return node
    .ancestors()
    .some((ancestor) => ancestor.kind() === 'import_statement');
}

/**
 * Tells whether an expression is a rendering engine with a type, so that a
 * call of `getViewport` on it takes a type argument.
 */
function isTypedEngine(node: Node): boolean {
  const inner = unwrap(node);

  if (inner.kind() === 'call_expression' || inner.kind() === 'new_expression') {
    const callee = inner.field(
      inner.kind() === 'call_expression' ? 'function' : 'constructor'
    );

    return Boolean(
      callee && ENGINE_FACTORIES.has(callee.text().split('.').pop() ?? '')
    );
  }

  if (inner.kind() !== 'identifier') {
    return false;
  }

  const definition = definitionAt(inner);
  const target = definition?.node;

  if (!target || definition.kind !== 'local') {
    return false;
  }

  const holder = target.kind() === 'identifier' ? target.parent() : target;
  const annotation = holder
    ?.children()
    .find((child) => child.kind() === 'type_annotation');

  if (annotation) {
    return /RenderingEngine\b/.test(annotation.text());
  }

  if (holder?.kind() === 'variable_declarator') {
    const value = holder.field('value');

    return Boolean(value && isTypedEngine(value));
  }

  return false;
}

/**
 * Returns the key of the binding that a name refers to, when that binding
 * holds one value for its whole scope, or undefined.
 */
function bindingKey(node: Node | null | undefined): string | undefined {
  const inner = node ? unwrap(node) : undefined;
  const kind = inner?.kind() ?? '';
  const binding =
    kind === 'identifier' || kind === 'shorthand_property_identifier'
      ? stableBinding(inner)
      : undefined;

  return binding ? `binding:${binding.range().start.index}` : undefined;
}

/**
 * Returns what identifies the value of a viewport id: the text of a string,
 * or the binding of a name that holds one value; undefined otherwise.
 */
function viewportIdKey(node: Node): string | undefined {
  const inner = unwrap(node);

  return inner.kind() === 'string'
    ? `string:${inner.text().slice(1, -1)}`
    : bindingKey(inner);
}

/**
 * Returns the bindings of the viewport that a type node types: the name that
 * its cast casts, or the name that an annotated declaration starts with.
 * Each binding holds one value for its whole scope.
 */
function receiversOf(typeNode: Node): Set<string> {
  const receivers = new Set<string>();
  const holder = typeNode
    .ancestors()
    .find((ancestor) =>
      ['as_expression', 'type_assertion', 'variable_declarator'].includes(
        ancestor.kind()
      )
    );
  const named = holder?.children().filter((child) => child.isNamed()) ?? [];
  const expression =
    holder?.kind() === 'as_expression'
      ? named[0]
      : holder?.kind() === 'type_assertion'
        ? named[named.length - 1]
        : holder?.field('value');
  const key = bindingKey(expression);

  if (key) {
    receivers.add(key);
  }

  return receivers;
}

/**
 * Returns the expression whose `type` a `const` holds: `<viewport>` for
 * `const type = viewport.type`, `const { type } = viewport` or
 * `const { type: viewportType } = viewport`, or undefined.
 */
function typeSourceOf(identifier: Node): Node | undefined {
  const declaration = stableBinding(identifier);
  const parent = declaration?.parent();

  if (
    parent?.kind() === 'variable_declarator' &&
    parent.field('name')?.id() === declaration.id()
  ) {
    const value = parent.field('value');
    const inner = value ? unwrap(value) : undefined;

    return inner?.kind() === 'member_expression' &&
      inner.field('property')?.text() === 'type'
      ? inner.field('object')
      : undefined;
  }

  const key =
    declaration?.kind() === 'shorthand_property_identifier_pattern'
      ? declaration.text()
      : parent?.kind() === 'pair_pattern' &&
          parent.field('value')?.id() === declaration.id()
        ? staticKeyName(parent.field('key'))
        : undefined;
  const pattern =
    declaration?.kind() === 'shorthand_property_identifier_pattern'
      ? parent
      : parent?.parent();
  const declarator = pattern?.parent();

  return key === 'type' &&
    pattern?.kind() === 'object_pattern' &&
    declarator?.kind() === 'variable_declarator' &&
    declarator.field('name')?.id() === pattern.id()
    ? (declarator.field('value') ?? undefined)
    : undefined;
}

/**
 * Tells whether a tested value is the type of the viewport that a type node
 * types: `<receiver>.type`, or a `const` that holds it, where the receiver
 * is the binding of the viewport. Any other value, such as a parameter
 * `type` or the type of another object, tells nothing about the viewport.
 */
function isTiedValue(value: Node, receivers: Set<string>): boolean {
  const inner = unwrap(value);
  const source =
    inner.kind() === 'member_expression' &&
    inner.field('property')?.text() === 'type'
      ? inner.field('object')
      : inner.kind() === 'identifier'
        ? typeSourceOf(inner)
        : undefined;
  const key = bindingKey(source);

  return Boolean(key && receivers.has(key));
}

/**
 * Returns the family that a viewport type names, by its text.
 */
function familyOfTypeText(text: string): '3d' | 'planar' | undefined {
  if (THREE_D_TYPE.test(text)) {
    return '3d';
  }

  return PLANAR_TYPE.test(text) ? 'planar' : undefined;
}

/**
 * Returns what a condition tells about the family of a node that runs when
 * the condition is `positive`: a 3D or a planar family when the node runs
 * only when the tested type equals it, planar when it runs only when the
 * type is not 3D. A condition that names a 3D type and decides nothing (a
 * negation, `||`, a value other than the type of the viewport) is
 * `ambiguous`; one that names planar types only adds nothing to the default,
 * planar, and is undefined like one that names no type.
 */
function decidedFamily(
  condition: Node,
  positive: boolean,
  receivers: Set<string>
): Decision {
  if (!familyOfTypeText(condition.text())) {
    return undefined;
  }

  const undecided: Decision = THREE_D_TYPE.test(condition.text())
    ? 'ambiguous'
    : undefined;
  const inner = unwrap(condition);
  const operator = inner.field('operator')?.text() ?? '';

  if (inner.kind() !== 'binary_expression') {
    return undecided;
  }

  if (operator === '&&' && positive) {
    const decisions = new Set(
      [inner.field('left'), inner.field('right')]
        .map((side) => decidedFamily(side, true, receivers))
        .filter(Boolean)
    );

    return decisions.size === 1 ? [...decisions][0] : undecided;
  }

  if (!EQUALITY.has(operator)) {
    return undecided;
  }

  const left = inner.field('left');
  const right = inner.field('right');
  const leftFamily = familyOfTypeText(left.text());
  const typeSide = leftFamily ? left : right;
  const value = leftFamily ? right : left;
  const family = familyOfTypeText(typeSide.text());

  if (
    !family ||
    familyOfTypeText(value.text()) ||
    !isTiedValue(value, receivers)
  ) {
    return undecided;
  }

  if (operator.startsWith('!') !== positive) {
    return family;
  }

  return family === '3d' ? 'planar' : undecided;
}

/**
 * Returns what a `case` tells about the family of the nodes in its body. A
 * case that the case before it falls into decides nothing, and is ambiguous
 * when it names a 3D type.
 */
function caseFamily(caseNode: Node, receivers: Set<string>): Decision {
  const value = caseNode.field('value');
  const family = value ? familyOfTypeText(value.text()) : undefined;

  if (!family) {
    return undefined;
  }

  const previous = caseNode.prev();
  const previousLast = previous
    ?.children()
    .filter((child) => child.isNamed() && child.kind() !== 'comment')
    .pop();
  const discriminant = caseNode.parent()?.parent()?.field('value');
  const fallsIn =
    previous?.kind() === 'switch_case' &&
    !CASE_ENDS.has(previousLast?.kind() ?? '');

  if (fallsIn || !discriminant || !isTiedValue(discriminant, receivers)) {
    return family === '3d' ? 'ambiguous' : undefined;
  }

  return family;
}

/**
 * Returns what a type node shows by itself about the family of the viewport
 * that it types. The type of a type predicate (`viewport is
 * Types.IVolumeViewport`) holds when the body of its function says so, so a
 * body that names a 3D type leaves it 'ambiguous'. A cast of an object
 * literal (`{ ...base, type } as Types.IVolumeViewport`) has the family of
 * the last `type` entry of the object when nothing after it can replace it
 * and its value is resolved without running code; an object that names a 3D
 * type otherwise is 'ambiguous'. Undefined for any other node.
 */
function ownFamily(typeNode: Node): Decision {
  const predicate = typeNode
    .ancestors()
    .find((ancestor) => ancestor.kind() === 'type_predicate');

  if (predicate) {
    const body = enclosingFunction(predicate)?.field('body');
    const inSignature =
      body &&
      !predicate.ancestors().some((ancestor) => ancestor.id() === body.id());

    return inSignature && THREE_D_TYPE.test(body.text())
      ? 'ambiguous'
      : undefined;
  }

  const parent = typeNode.parent();
  const cast =
    parent?.kind() === 'type_arguments' &&
    parent.parent()?.kind() === 'type_assertion'
      ? parent.parent()
      : parent;

  if (cast?.kind() !== 'as_expression' && cast?.kind() !== 'type_assertion') {
    return undefined;
  }

  const named = cast.children().filter((child) => child.isNamed());
  const expression =
    cast.kind() === 'as_expression' ? named[0] : named[named.length - 1];
  const value = expression ? unwrap(expression) : undefined;

  if (value?.kind() !== 'object') {
    return undefined;
  }

  const entries = inputEntries(value);
  const family =
    entries.type && entries.typeFinal
      ? staticTypeFamily(entries.type)
      : undefined;

  if (family === '3d' || family === 'planar') {
    return family;
  }

  return THREE_D_TYPE.test(value.text()) ? 'ambiguous' : undefined;
}

/**
 * Returns the family that the file shows for a type node: the family that
 * the node shows by itself (`ownFamily`), or '3d' or 'planar' when an
 * enclosing `if`, `else` or `case` of the same function runs only for that
 * family of the viewport it types, or when the viewport inputs of the file
 * with the id of the `getViewport` call that the type casts all have one
 * family; 'mixed' or 'unlinked' when those inputs do not show it
 * (`inputFamily`); 'ambiguous' when the node itself or an enclosing test
 * names a 3D type and decides nothing, or when the test decides outside the
 * function of the node, where the viewport can be another by the time the
 * function runs; undefined otherwise.
 */
function familyEvidence(run: Run, typeNode: Node): Decision {
  const own = ownFamily(typeNode);

  if (own === '3d' || own === 'planar') {
    return own;
  }

  const receivers = receiversOf(typeNode);
  const fn = enclosingFunction(typeNode);
  let child = typeNode;
  let ambiguous = false;
  let outside = false;

  for (const ancestor of typeNode.ancestors()) {
    const inConsequence =
      ancestor.kind() === 'if_statement' &&
      ancestor.field('consequence')?.id() === child.id();
    const inAlternative =
      ancestor.kind() === 'if_statement' &&
      ancestor.field('alternative')?.id() === child.id();
    const condition =
      inConsequence || inAlternative
        ? ancestor.field('condition')
        : ancestor.kind() === 'switch_case'
          ? ancestor.field('value')
          : undefined;
    const decision =
      inConsequence || inAlternative
        ? decidedFamily(condition, inConsequence, receivers)
        : ancestor.kind() === 'switch_case'
          ? caseFamily(ancestor, receivers)
          : undefined;

    if (!outside && (decision === '3d' || decision === 'planar')) {
      return decision;
    }

    ambiguous ||=
      decision === 'ambiguous' ||
      Boolean(decision && condition && THREE_D_TYPE.test(condition.text()));
    outside ||= ancestor.id() === fn?.id();
    child = ancestor;
  }

  return (
    inputFamily(run, typeNode) ??
    parameterFamily(run, typeNode) ??
    (ambiguous || own === 'ambiguous' ? 'ambiguous' : undefined)
  );
}

/**
 * Returns the type node that a value has where the file gives it one: the
 * type of a cast, the type argument of a `getViewport<T>` call, or the
 * annotation or the start value of the `const` that a name holds.
 */
function valueTypeNode(value: Node, followName = true): Node | undefined {
  const kind = value.kind();
  const named = value.children().filter((child) => child.isNamed());

  if (kind === 'parenthesized_expression' || kind === 'non_null_expression') {
    return named[0] ? valueTypeNode(named[0], followName) : undefined;
  }

  if (kind === 'as_expression') {
    return named[named.length - 1];
  }

  if (kind === 'type_assertion') {
    return named[0]?.children().find((child) => child.isNamed());
  }

  if (kind === 'call_expression') {
    return methodCall(value)?.method === 'getViewport'
      ? value
          .field('type_arguments')
          ?.children()
          .find((child) => child.isNamed())
      : undefined;
  }

  const declaration =
    kind === 'identifier' && followName ? stableBinding(value) : undefined;
  const holder = declaration?.parent();

  if (
    holder?.kind() !== 'variable_declarator' ||
    holder.field('name')?.id() !== declaration.id()
  ) {
    return undefined;
  }

  const annotation = holder
    .children()
    .find((child) => child.kind() === 'type_annotation');
  const start = holder.field('value');

  return (
    annotation?.children().find((child) => child.isNamed()) ??
    (start ? valueTypeNode(start, false) : undefined)
  );
}

/**
 * Tells whether the type node of a value types a 3D viewport: a 3D class by
 * its name, or a name that typed a 3D viewport as well as a volume viewport
 * in 5.x where the file shows a 3D viewport (`familyEvidence`).
 */
function typesThreeD(run: Run, typeNode: Node): boolean {
  const name = typeNode.text().split('.').pop() ?? '';

  return (
    THREE_D_CLASSES.has(name) ||
    (VOLUME_OR_3D.has(name) && familyEvidence(run, typeNode) === '3d')
  );
}

/**
 * Returns the family of a parameter that a type node types, by the calls of
 * its function in the file: '3d' when each call passes a viewport that the
 * file types as 3D, 'parameter' when a call passes one and another call
 * passes another value, and undefined when no call passes a 3D viewport, or
 * the node types no parameter of a function that a name calls.
 */
function parameterFamily(run: Run, typeNode: Node): Decision {
  const annotation = typeNode.parent();
  const parameter =
    annotation?.kind() === 'type_annotation' ? annotation.parent() : undefined;
  const list = parameter?.parent();
  const fn = list?.parent();

  if (
    !parameter ||
    !['required_parameter', 'optional_parameter'].includes(parameter.kind()) ||
    list?.kind() !== 'formal_parameters' ||
    !fn
  ) {
    return undefined;
  }

  const index = list
    .children()
    .filter((child) => child.isNamed() && child.kind() !== 'comment')
    .findIndex((child) => child.id() === parameter.id());
  const nameNode =
    fn.kind() === 'function_declaration'
      ? fn.field('name')
      : CALLABLE_KINDS.includes(fn.kind()) &&
          fn.parent()?.kind() === 'variable_declarator'
        ? fn.parent()?.field('name')
        : undefined;

  if (!nameNode || nameNode.kind() !== 'identifier' || index < 0) {
    return undefined;
  }

  const families = declarationReferences(nameNode).flatMap((reference) => {
    const call = reference.parent();

    if (
      call?.kind() !== 'call_expression' ||
      call.field('function')?.id() !== reference.id()
    ) {
      return [];
    }

    const argument = call
      .field('arguments')
      ?.children()
      .filter((child) => child.isNamed() && child.kind() !== 'comment')[index];
    const argumentType = argument ? valueTypeNode(argument) : undefined;

    return [argumentType && typesThreeD(run, argumentType) ? '3d' : 'other'];
  });

  if (!families.includes('3d')) {
    return undefined;
  }

  return families.every((family) => family === '3d') ? '3d' : 'parameter';
}

/**
 * Returns the family that a viewport type value names when it is resolved
 * without running code: a member of the core `Enums.ViewportType`, or a
 * string. Returns 'other' for another resolved type, and undefined for any
 * other expression, such as a condition, a name or a call.
 */
function staticTypeFamily(value: Node): '3d' | 'planar' | 'other' | undefined {
  const inner = unwrap(value);

  if (inner.kind() === 'string') {
    return familyOfTypeText(inner.text()) ?? 'other';
  }

  const object =
    inner.kind() === 'member_expression' ? inner.field('object') : undefined;

  if (!object || !isCoreEnum(object, 'ViewportType')) {
    return undefined;
  }

  return familyOfTypeText(inner.field('property')?.text() ?? '') ?? 'other';
}

/**
 * Returns the last `viewportId` and `type` entries of an object literal (the
 * value of a pair, a shorthand name, or a method of that name), and whether
 * each holds the final value: a spread, a key computed from code or a
 * method of a computed name after it can replace it. A missing type is not
 * final when such an entry exists, as it can give the type.
 */
function inputEntries(objectNode: Node): {
  id?: Node;
  type?: Node;
  idFinal: boolean;
  typeFinal: boolean;
  open: boolean;
} {
  const entries = objectNode
    .children()
    .filter((child) => child.isNamed() && child.kind() !== 'comment');
  let id: Node | undefined;
  let type: Node | undefined;
  let idIndex = -1;
  let typeIndex = -1;
  let openIndex = -1;

  entries.forEach((entry, index) => {
    const kind = entry.kind();
    const name =
      kind === 'pair'
        ? staticKeyName(entry.field('key'))
        : kind === 'shorthand_property_identifier'
          ? entry.text()
          : kind === 'method_definition'
            ? staticKeyName(entry.field('name'))
            : undefined;
    const value = kind === 'pair' ? (entry.field('value') ?? entry) : entry;

    if (name === undefined) {
      openIndex = index;
    } else if (name === 'viewportId') {
      id = value;
      idIndex = index;
    } else if (name === 'type') {
      type = value;
      typeIndex = index;
    }
  });

  return {
    id,
    type,
    idFinal: idIndex > openIndex,
    typeFinal: typeIndex > openIndex,
    open: openIndex >= 0,
  };
}

/**
 * Returns what identifies the rendering engine that an expression gives:
 * `engine:` with the id of `new RenderingEngine(id)` or
 * `getRenderingEngine(id)` of the core, when the id is a string or a name
 * that holds one value, also through a name whose every value is such an
 * engine; `binding:` with the declaration of another name that holds one
 * value for its whole scope. Undefined when the engine is not known.
 */
function engineKey(
  node: Node | null | undefined,
  depth = 0
): string | undefined {
  const inner = node ? unwrap(node) : undefined;
  const kind = inner?.kind() ?? '';

  if (!inner || depth > 4) {
    return undefined;
  }

  if (kind === 'new_expression' || kind === 'call_expression') {
    const callee = inner.field(
      kind === 'new_expression' ? 'constructor' : 'function'
    );
    const factory =
      kind === 'new_expression' ? 'RenderingEngine' : 'getRenderingEngine';
    const [engineId] =
      inner
        .field('arguments')
        ?.children()
        .filter((child) => child.isNamed() && child.kind() !== 'comment') ?? [];
    const key =
      callee && engineId && isCoreExport(callee, factory)
        ? viewportIdKey(engineId)
        : undefined;

    return key ? `engine:${key}` : undefined;
  }

  const declaration =
    kind === 'identifier' ? declarationNodeOf(inner) : undefined;
  const values = declaration ? writtenValues(declaration) : undefined;

  if (!values) {
    return undefined;
  }

  if (isStableBinding(declaration)) {
    return (
      (values[0] && engineKey(values[0], depth + 1)) ??
      `binding:${declaration.range().start.index}`
    );
  }

  const keys = new Set(values.map((value) => engineKey(value, depth + 1)));

  return keys.size === 1 ? [...keys][0] : undefined;
}

/**
 * Tells whether two engine keys name two engines: both are engines of a
 * string id, and the ids differ.
 */
function isOtherEngine(key: string | undefined, other: string): boolean {
  return Boolean(
    key?.startsWith('engine:string:') &&
      other.startsWith('engine:string:') &&
      key !== other
  );
}

/**
 * Returns the engines, by `engineKey`, that a viewport input object is given
 * to, and whether every use of it is known: the object is the argument of
 * `enableElement` on an engine, or an entry of an array literal that is the
 * argument of `setViewports`, directly or through a `const` that holds it.
 */
function inputEngines(objectNode: Node): {
  engines: Set<string | undefined>;
  complete: boolean;
} {
  const outer = keptValue(objectNode);
  const holder = outer.parent()?.kind() === 'array' ? outer.parent() : outer;
  const method = INPUT_METHOD[holder.kind()] ?? INPUT_METHOD.object;
  const value = keptValue(holder);
  const declarator = value.parent();
  const name =
    declarator?.kind() === 'variable_declarator' &&
    declarator.field('value')?.id() === value.id()
      ? declarator.field('name')
      : undefined;
  const engines = new Set<string | undefined>();

  if (name && (name.kind() !== 'identifier' || !isStableBinding(name))) {
    return { engines, complete: false };
  }

  const uses = name
    ? declarationReferences(name).map((reference) => keptValue(reference))
    : [value];
  let complete = true;

  for (const use of uses) {
    const args = use.parent();
    const callNode = args?.kind() === 'arguments' ? args.parent() : undefined;
    const call = callNode ? methodCall(callNode) : undefined;

    if (call?.method === method && call.args[0]?.id() === use.id()) {
      engines.add(engineKey(call.object));
    } else {
      complete = false;
    }
  }

  return { engines, complete };
}

/**
 * Returns the family of the viewport inputs of the file with the id of the
 * `getViewport` call that a type node casts, when they all give one type
 * that is resolved without running code. An input given to an engine of
 * another string id than the engine of the call does not count. Returns
 * `mixed` when one gives a 3D type and another gives another type, or when
 * one gives a type that only the running code resolves: such as
 * `flag ? VOLUME_3D : PLANAR`, a type that a spread, a computed key or a
 * method after it can replace, or the type of an input whose id they can
 * replace. Returns `unlinked` when they give a 3D type and none of them is
 * given to the engine of the call: the same id can name a planar viewport
 * there.
 */
function inputFamily(run: Run, typeNode: Node): Decision {
  const holder = typeNode
    .ancestors()
    .find((ancestor) =>
      ['as_expression', 'type_assertion', 'variable_declarator'].includes(
        ancestor.kind()
      )
    );
  const expression =
    holder?.kind() === 'variable_declarator'
      ? holder.field('value')
      : holder
          ?.children()
          .filter((node) => node.isNamed())
          .find((node) => node.kind() === 'call_expression');
  const call = expression ? methodCall(unwrap(expression)) : undefined;

  if (!call || call.method !== 'getViewport' || call.args.length !== 1) {
    return undefined;
  }

  const id = viewportIdKey(call.args[0]);
  const engine = engineKey(call.object);
  const families = new Set<string>();
  let shownOnEngine = false;

  if (!id) {
    return undefined;
  }

  for (const objectNode of run.rootNode.findAll({ rule: { kind: 'object' } })) {
    const entries = inputEntries(objectNode);

    if (
      !entries.id ||
      viewportIdKey(entries.id) !== id ||
      (!entries.type && !entries.open)
    ) {
      continue;
    }

    const { engines, complete } = inputEngines(objectNode);
    const linked = Boolean(engine && engines.has(engine));

    if (
      engine &&
      !linked &&
      complete &&
      engines.size > 0 &&
      [...engines].every((key) => isOtherEngine(key, engine))
    ) {
      continue;
    }

    const family =
      entries.idFinal && entries.typeFinal
        ? (staticTypeFamily(entries.type) ?? 'dynamic')
        : 'dynamic';

    families.add(family);
    shownOnEngine ||= family === '3d' && linked;
  }

  if (families.has('dynamic') || (families.has('3d') && families.size > 1)) {
    return 'mixed';
  }

  if (families.has('3d')) {
    return shownOnEngine ? '3d' : 'unlinked';
  }

  return families.size === 1 && families.has('planar') ? 'planar' : undefined;
}

/**
 * Returns the 6.0 class of a legacy type name at a type node: the 3D class
 * for a name that also typed a 3D viewport when the file shows a 3D viewport,
 * the planar class otherwise. Returns undefined, and reports the site, when
 * a test of a 3D type around the node does not show the family: the type
 * stays for the reader.
 */
function classFor(
  run: Run,
  typeNode: Node,
  name: string,
  planarClass: string,
  label: string
): string | undefined {
  if (!VOLUME_OR_3D.has(name)) {
    return planarClass;
  }

  const family = familyEvidence(run, typeNode);

  if (
    family === 'ambiguous' ||
    family === 'mixed' ||
    family === 'unlinked' ||
    family === 'parameter'
  ) {
    const reason =
      family === 'mixed'
        ? 'the inputs of this viewport id do not give one static type'
        : family === 'unlinked'
          ? 'the 3D input of this viewport id is not tied to the engine of this call'
          : family === 'parameter'
            ? 'the file passes a 3D viewport to this parameter and another value too: type it PlanarViewport | VolumeViewport3D, or split the function'
            : 'a test of a 3D type here does not show the family';

    manual.increment(site(run.root, `${label}: ${reason}`, typeNode));

    return undefined;
  }

  return family === '3d' ? 'VolumeViewport3D' : planarClass;
}

/**
 * Replaces a type node with a class name. When the type is the cast of a
 * `getViewport` call on a typed engine, the cast becomes the type argument
 * of the call.
 */
function replaceType(run: Run, typeNode: Node, className: string): boolean {
  const parent = typeNode.parent();
  const cast =
    parent?.kind() === 'type_arguments' &&
    parent.parent()?.kind() === 'type_assertion'
      ? parent.parent()
      : parent;

  if (
    cast &&
    (cast.kind() === 'as_expression' || cast.kind() === 'type_assertion')
  ) {
    const named = cast.children().filter((child) => child.isNamed());
    const expression =
      cast.kind() === 'as_expression' ? named[0] : named[named.length - 1];
    const callNode = expression ? unwrap(expression) : undefined;
    const call = callNode ? methodCall(callNode) : undefined;

    if (
      call &&
      call.method === 'getViewport' &&
      !callNode.field('type_arguments') &&
      isTypedEngine(call.object)
    ) {
      return run.edits.add(
        cast.replace(
          `${call.object.text()}.getViewport<${className}>${call.argsNode.text()}`
        )
      );
    }
  }

  return run.edits.add(typeNode.replace(className));
}

/**
 * Returns the identifiers, type identifiers and shorthand properties of the
 * file that refer to an import specifier.
 */
function referencesOf(run: Run, specifier: Node, local: string): Node[] {
  return run.rootNode
    .findAll({
      rule: {
        any: [
          { kind: 'identifier' },
          { kind: 'type_identifier' },
          { kind: 'shorthand_property_identifier' },
        ],
        regex: `^${local}$`,
      },
    })
    .filter(
      (node) =>
        !inImport(node) && coreImportOf(node)?.specifier.id() === specifier.id()
    );
}

/**
 * Tells whether a reference is the right side of `instanceof`.
 */
function instanceofOf(node: Node): Node | undefined {
  const parent = node.parent();

  if (
    parent?.kind() === 'binary_expression' &&
    parent.field('operator')?.text() === 'instanceof' &&
    parent.field('right')?.id() === node.id()
  ) {
    return parent;
  }

  return undefined;
}

/**
 * Reports `value instanceof LegacyClass`. A test of `StackViewport`,
 * `VolumeViewport` or `BaseVolumeViewport` told a stack from a volume in
 * 5.x; a 6.0 planar viewport decides by itself whether it draws the images
 * or their volume, and has no public mode to test in its place (ticket
 * #98). The test stays, and so does the import of the class. Gives false.
 */
function rewriteInstanceof(run: Run, binary: Node, name: string): boolean {
  manual.increment(
    site(
      run.root,
      LEGACY_PLANAR_CLASSES.has(name)
        ? `instanceof ${name}: ${MODE_TEST}`
        : `instanceof ${name}`,
      binary
    )
  );

  return false;
}

/**
 * Rewrites the references of a named import of a legacy class: a type
 * becomes the 6.0 class, `instanceof` the test of the mode. The import goes
 * when no reference is left.
 */
function rewriteLegacyClass(
  run: Run,
  specifier: Node,
  name: string,
  local: string
): void {
  const references = referencesOf(run, specifier, local);
  let left = 0;

  for (const reference of references) {
    const binary = instanceofOf(reference);

    if (binary) {
      left += rewriteInstanceof(run, binary, name) ? 0 : 1;
      continue;
    }

    if (reference.kind() === 'type_identifier') {
      const chosen = classFor(
        run,
        reference,
        name,
        LEGACY_CLASS_TYPE[name],
        name
      );
      const className = chosen
        ? run.imports.ensure(chosen, { type: true })
        : undefined;

      left += className && replaceType(run, reference, className) ? 0 : 1;
      continue;
    }

    manual.increment(site(run.root, name, reference));
    left += 1;
  }

  if (!left) {
    run.imports.remove(name);
  }
}

/**
 * Renames a class that 6.0 names differently, in the import and in every
 * reference. A shorthand property and an export keep their public key.
 */
function renameClass(
  run: Run,
  specifier: Node,
  name: string,
  local: string
): void {
  const references = referencesOf(run, specifier, local);
  const newLocal = run.imports.rename(name, RENAMED_CLASS[name]);

  if (!newLocal || newLocal === local) {
    return;
  }

  for (const reference of references) {
    const parent = reference.parent();

    if (reference.kind() === 'shorthand_property_identifier') {
      run.edits.add(reference.replace(`${local}: ${newLocal}`));
    } else if (
      parent?.kind() === 'export_specifier' &&
      !parent.field('alias')
    ) {
      run.edits.add(parent.replace(`${newLocal} as ${local}`));
    } else {
      run.edits.add(reference.replace(newLocal));
    }
  }
}

/**
 * Rewrites the re-exports of the core: a renamed class keeps its public name
 * through `as`, and a removed class is reported, as 6.0 has no export of
 * that name.
 */
function rewriteReExports(run: Run): void {
  const statements = run.rootNode
    .children()
    .filter(
      (child) =>
        child.kind() === 'export_statement' &&
        importSource(child) === CORE_PACKAGE
    );

  for (const statement of statements) {
    for (const specifier of statement.findAll({
      rule: { kind: 'export_specifier' },
    })) {
      const nameNode = specifier.field('name');
      const name = nameNode?.text() ?? '';

      if (LEGACY_CLASS_TYPE[name]) {
        manual.increment(site(run.root, name, specifier));
      } else if (RENAMED_CLASS[name]) {
        run.edits.add(
          specifier.field('alias')
            ? nameNode.replace(RENAMED_CLASS[name])
            : specifier.replace(`${RENAMED_CLASS[name]} as ${name}`)
        );
      }
    }
  }
}

/**
 * Returns the parts of a nested type such as `Types.IStackViewport` or
 * `cs.Types.IStackViewport` when its namespace is the core `Types`, or the
 * core namespace itself.
 */
function coreNestedType(
  node: Node
): { namespace: 'Types' | 'core'; name: string; nameNode: Node } | undefined {
  const named = node.children().filter((child) => child.isNamed());
  const module = named[0];
  const nameNode = named[named.length - 1];

  if (!module || !nameNode || nameNode.kind() !== 'type_identifier') {
    return undefined;
  }

  if (module.kind() === 'identifier') {
    if (coreImportOf(module)?.name === 'Types') {
      return { namespace: 'Types', name: nameNode.text(), nameNode };
    }

    if (isCoreNamespace(module)) {
      return { namespace: 'core', name: nameNode.text(), nameNode };
    }

    return undefined;
  }

  if (module.kind() === 'nested_identifier') {
    const parts = module.children().filter((child) => child.isNamed());

    if (
      parts.length === 2 &&
      parts[0].kind() === 'identifier' &&
      parts[1].text() === 'Types' &&
      isCoreNamespace(parts[0])
    ) {
      return { namespace: 'Types', name: nameNode.text(), nameNode };
    }
  }

  return undefined;
}

/**
 * Rewrites the nested types of the core: the removed `Types` interfaces, the
 * renamed ones, and the classes read through the core namespace. Return
 * exactly the replaced types. A larger cast edit can keep other Types
 * references in the arguments of getViewport.
 */
function rewriteNestedTypes(run: Run): Set<number> {
  const replaced = new Set<number>();

  for (const node of run.rootNode.findAll({
    rule: { kind: 'nested_type_identifier' },
  })) {
    const nested = coreNestedType(node);

    if (!nested) {
      continue;
    }

    const { namespace, name, nameNode } = nested;

    if (namespace === 'Types' && TYPES_TO_CLASS[name]) {
      const chosen = classFor(
        run,
        node,
        name,
        TYPES_TO_CLASS[name],
        `Types.${name}`
      );
      const className = chosen
        ? run.imports.ensure(chosen, { type: true })
        : undefined;

      if (className && replaceType(run, node, className)) {
        replaced.add(node.id());
      } else if (chosen) {
        manual.increment(site(run.root, `Types.${name}`, node));
      }
    } else if (namespace === 'Types' && TYPES_RENAMED[name]) {
      run.edits.add(nameNode.replace(TYPES_RENAMED[name]));
    } else if (namespace === 'Types' && TYPES_REPORTED.has(name)) {
      manual.increment(site(run.root, `Types.${name}`, node));
    } else if (namespace === 'core' && LEGACY_CLASS_TYPE[name]) {
      const chosen = classFor(run, node, name, LEGACY_CLASS_TYPE[name], name);
      const module = node
        .children()
        .find((child) => child.isNamed())
        .text();

      if (chosen) {
        replaceType(run, node, `${module}.${chosen}`);
      }
    } else if (namespace === 'core' && RENAMED_CLASS[name]) {
      run.edits.add(nameNode.replace(RENAMED_CLASS[name]));
    }
  }

  return replaced;
}

/**
 * Rewrites the classes read as values through the core namespace:
 * `value instanceof cs.StackViewport` and `cs.GenericVolumeViewport3D`.
 */
function rewriteNamespaceValues(run: Run): void {
  if (!run.imports.namespace) {
    return;
  }

  for (const node of run.rootNode.findAll({
    rule: { kind: 'member_expression' },
  })) {
    const name = node.field('property')?.text() ?? '';
    const object = node.field('object');

    if (
      (!LEGACY_CLASS_TYPE[name] && !RENAMED_CLASS[name]) ||
      object?.kind() !== 'identifier' ||
      !isCoreNamespace(object)
    ) {
      continue;
    }

    if (RENAMED_CLASS[name]) {
      run.edits.add(node.field('property').replace(RENAMED_CLASS[name]));
      continue;
    }

    const binary = instanceofOf(node);

    if (binary) {
      rewriteInstanceof(run, binary, name);
    } else {
      manual.increment(site(run.root, name, node));
    }
  }
}

/**
 * Reports a bracket access with a string key to a removed or renamed class
 * on the core namespace, such as `cs['StackViewport']`.
 */
function reportBracketClasses(run: Run): void {
  for (const node of run.rootNode.findAll({
    rule: { kind: 'subscript_expression' },
  })) {
    const name = bracketKey(node) ?? '';
    const object = node.field('object');

    if (
      (LEGACY_CLASS_TYPE[name] || RENAMED_CLASS[name]) &&
      object?.kind() === 'identifier' &&
      isCoreNamespace(object)
    ) {
      manual.increment(site(run.root, name, node));
    }
  }
}

/**
 * Reports the removed and renamed `Types` names that a file imports or
 * re-exports from the subpath `@cornerstonejs/core/types`
 * (`import { IStackViewport } from '@cornerstonejs/core/types'`). The
 * rewrites read `Types.X` of the core only, so each name is left to the
 * reader, by its `Types` name. The step `api-names` reports
 * `IGenericViewport`, which a 6.0 beta also exported.
 */
function reportTypesSubpath(run: Run): void {
  const typesPath = `${CORE_PACKAGE}/types`;

  for (const statement of run.rootNode.findAll({
    rule: { any: [{ kind: 'import_statement' }, { kind: 'export_statement' }] },
  })) {
    const source = importSource(statement);

    if (source !== typesPath && !source?.startsWith(`${typesPath}/`)) {
      continue;
    }

    for (const specifier of statement.findAll({
      rule: {
        any: [{ kind: 'import_specifier' }, { kind: 'export_specifier' }],
      },
    })) {
      const name = specifier.field('name')?.text() ?? '';

      if (TYPES_TO_CLASS[name] || TYPES_REPORTED.has(name)) {
        manual.increment(site(run.root, `Types.${name}`, specifier));
      }
    }
  }
}

/**
 * Reports two operands that the renames make the same expression: in a
 * chain of `||` or of `&&`, as `case` labels of one `switch`, or as entries
 * of a list used with `includes`. An `instanceof VolumeViewport3D` beside an
 * `instanceof GenericVolumeViewport3D` told a legacy viewport from a next
 * one in 5.x, and the two are one test in 6.0.
 */
function reportMergedOperands(run: Run): void {
  for (const merged of mergedOperands(run.rootNode, run.edits.all())) {
    const name = merged.inserted.find((text) =>
      /^[A-Za-z_$][\w$]*$/.test(text)
    );

    if (name) {
      review.increment(site(run.root, `${name}: ${merged.note}`, merged.node));
    }
  }
}

/**
 * Rewrites the classes and the TypeScript types that Cornerstone3D 6.0
 * removes or renames: the legacy viewport classes become `PlanarViewport` in
 * a type and a test of the content mode after `instanceof`, the deprecated
 * class aliases get their plain names, `Types.IStackViewport` and its kin
 * become the class of their family, and a cast of `getViewport` becomes its
 * type argument. The renamed classes go first, so that a legacy class that
 * becomes the 3D class takes the import that the rename made. Two operands
 * that the renames make the same are reported for review.
 */
const codemod: Codemod<TSX> = (root) => {
  const rootNode = root.root();
  const run: Run = {
    root,
    rootNode,
    imports: new CoreImports(rootNode),
    edits: new EditSet(),
  };
  const specifiers = rootNode
    .findAll({ rule: { kind: 'import_specifier' } })
    .filter((specifier) => {
      const statement = specifier
        .ancestors()
        .find((ancestor) => ancestor.kind() === 'import_statement');

      return (
        statement?.field('source')?.text().slice(1, -1) ===
        '@cornerstonejs/core'
      );
    });

  const named = specifiers.map((specifier) => {
    const name = specifier.field('name')?.text() ?? '';

    return {
      specifier,
      name,
      local: specifier.field('alias')?.text() ?? name,
    };
  });

  for (const { specifier, name, local } of named) {
    if (RENAMED_CLASS[name]) {
      renameClass(run, specifier, name, local);
    }
  }

  for (const { specifier, name, local } of named) {
    if (LEGACY_CLASS_TYPE[name]) {
      rewriteLegacyClass(run, specifier, name, local);
    }
  }

  const replaced = rewriteNestedTypes(run);
  for (const { specifier, name, local } of named) {
    if (name === 'Types' && replaced.size) {
      const uses = referencesOf(run, specifier, local);
      if (uses.length && uses.every((use) => replaced.has(use.parent().id()))) {
        run.imports.remove(name, local);
      }
    }
  }

  rewriteNamespaceValues(run);
  rewriteReExports(run);
  reportBracketClasses(run);
  reportTypesSubpath(run);
  reportMergedOperands(run);
  reviewViewportArguments(run);

  const importEdits = run.imports.edits();

  if (!run.edits.all().length && !importEdits.length) {
    return null;
  }

  return rootNode.commitEdits([...run.edits.all(), ...importEdits]);
};

export default analysed(codemod, manual, review);
