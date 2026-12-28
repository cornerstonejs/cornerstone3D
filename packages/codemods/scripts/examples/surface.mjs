const tools = '@cornerstonejs/tools';
const core = '@cornerstonejs/core';

function only(items) {
  return items?.length === 1 ? items[0] : undefined;
}

function member(node, key) {
  return node?.type === 'MemberExpression' &&
    !node.computed &&
    node.property.name === key
    ? node.object
    : undefined;
}

function imported(scope, node, module, name) {
  const binding = node?.type === 'Identifier' && scope.getBinding(node.name);
  return (
    binding?.path?.isImportSpecifier() &&
    binding.path.parent.source.value === module &&
    binding.path.node.imported.name === name
  );
}

function field(object, key) {
  const props = object?.properties;
  if (
    !props?.every(
      (p) =>
        p.type === 'ObjectProperty' &&
        !p.computed &&
        p.key.type === 'Identifier'
    )
  )
    return;
  return only(props.filter((p) => p.key.name === key))?.value;
}

function constant(scope, id) {
  if (id?.type !== 'Identifier') return;
  const binding = scope.getBinding(id.name);
  return binding?.constant && binding.kind === 'const' ? binding : undefined;
}

function representation(scope, object, type) {
  const enums = member(
    member(field(object, 'type'), type),
    'SegmentationRepresentations'
  );
  if (
    object?.properties?.length === 2 &&
    imported(scope, enums, tools, 'Enums')
  ) {
    return constant(scope, field(object, 'segmentationId'));
  }
}

// Only remove an anatomy mount that is used exclusively to set a preset
// and immediately hidden. Otherwise dropping it could remove visible data.
function hiddenAnatomy(mount, engine, target) {
  const [declaration, preset, hide] = mount
    .getStatementParent()
    .getAllNextSiblings();
  const actor = only(declaration?.node.declarations);
  const value =
    actor?.init?.type === 'TSAsExpression'
      ? actor.init.expression
      : actor?.init;
  const getDefault = member(value, 'actor');
  const getViewport = member(getDefault?.callee, 'getDefaultActor');
  const receiver = member(getViewport?.callee, 'getViewport');
  const apply = preset?.node.expression;
  const visibility = hide?.node.expression;
  const settings = apply?.arguments?.[1];
  const find = member(settings?.callee, 'find');
  const predicate = only(settings?.arguments);
  const binding = constant(mount.scope, actor?.id);
  if (
    !binding ||
    binding.references !== 2 ||
    getDefault?.arguments?.length !== 0 ||
    receiver?.name !== engine ||
    only(getViewport?.arguments)?.name !== target ||
    !imported(
      mount.scope,
      member(apply?.callee, 'applyPreset'),
      core,
      'utilities'
    ) ||
    apply.arguments.length !== 2 ||
    apply.arguments[0].name !== actor.id.name ||
    !imported(
      mount.scope,
      member(find, 'VIEWPORT_PRESETS'),
      core,
      'CONSTANTS'
    ) ||
    predicate?.type !== 'ArrowFunctionExpression' ||
    predicate.body.operator !== '===' ||
    member(predicate.body.left, 'name')?.name !==
      only(predicate.params)?.name ||
    predicate.body.right.type !== 'StringLiteral' ||
    member(visibility?.callee, 'setVisibility')?.name !== actor.id.name ||
    only(visibility?.arguments)?.value !== false
  )
    return;
  return [declaration, hide];
}

/** Recognize a single labelmap shared by all planar views and a separate
 * surface-only view. Leave partial maps, styling and unknown engines manual. */
export function surfaceConversion(doc) {
  const { calls, code } = doc;
  const segmentationCall = (name) =>
    only(
      calls.filter((call) =>
        imported(
          call.scope,
          member(call.node.callee, name),
          tools,
          'segmentation'
        )
      )
    );
  const surface = segmentationCall('addSegmentationRepresentations');
  const map = segmentationCall('addLabelmapRepresentationToViewportMap');
  const add = segmentationCall('addSegmentations');
  const mount = only(
    calls.filter((p) =>
      p.get('callee').referencesImport(core, 'setVolumesForViewports')
    )
  );
  if (
    !surface ||
    !map ||
    !add ||
    !mount ||
    !surface.parentPath.isExpressionStatement() ||
    !mount.parentPath.isAwaitExpression() ||
    !mount.parentPath.parentPath.isExpressionStatement() ||
    !add.parentPath.isAwaitExpression() ||
    !add.parentPath.parentPath.isExpressionStatement() ||
    !map.parentPath.isAwaitExpression() ||
    !map.parentPath.parentPath.isExpressionStatement() ||
    surface.node.arguments.length !== 2 ||
    mount.node.arguments.length !== 3 ||
    map.scope !== add.scope ||
    map.scope !== mount.scope ||
    mount.node.start >= add.node.start ||
    add.node.start >= map.node.start
  )
    return;
  const { scope } = mount;
  const [target, types] = surface.node.arguments;
  const [engine, volumes, ids] = mount.node.arguments;
  const mask = representation(surface.scope, only(types.elements), 'Surface');
  const data = only(only(add.node.arguments)?.elements);
  const labelmap = field(data, 'representation');
  if (
    !mask ||
    mask.path.node.init?.type !== 'StringLiteral' ||
    constant(scope, field(data, 'segmentationId')) !== mask ||
    !imported(
      scope,
      member(
        member(field(labelmap, 'type'), 'Labelmap'),
        'SegmentationRepresentations'
      ),
      tools,
      'Enums'
    ) ||
    constant(scope, field(field(labelmap, 'data'), 'volumeId')) !== mask ||
    only(volumes.elements)?.properties?.length !== 1 ||
    !field(only(volumes.elements), 'volumeId') ||
    engine.type !== 'Identifier'
  )
    return;

  const binding = scope.getBinding(engine.name);
  const assignment = only(binding?.constantViolations);
  const creation = assignment?.node.right ?? binding?.path.node.init;
  if (
    !binding ||
    binding.constantViolations.length > 1 ||
    creation?.start >= mount.node.start ||
    (assignment && (binding.path.node.init || assignment.scope !== scope)) ||
    creation?.type !== 'NewExpression' ||
    !imported(scope, creation.callee, core, 'RenderingEngine') ||
    surface.scope.getBinding(engine.name) !== binding
  )
    return;
  const setup = only(
    calls.filter(
      (p) =>
        p.scope === scope &&
        member(p.node.callee, 'setViewports')?.name === engine.name
    )
  );
  const inputs = constant(scope, only(setup?.node.arguments));
  const views = inputs?.path.node.init?.elements;
  if (
    setup?.node.start >= mount.node.start ||
    inputs?.references !== 1 ||
    !views?.length ||
    ids.elements?.length !== views.length ||
    !views.every((v) => field(v, 'viewportId'))
  )
    return;

  const planar = new Set();
  const all = new Set();
  const literals = new Set();
  for (const view of views) {
    const id = constant(scope, field(view, 'viewportId'));
    const type = field(view, 'type');
    const kind = type?.property?.name;
    const base = member(type, kind);
    const source = constant(scope, base)?.path.node;
    if (
      !id ||
      id.path.node.init?.type !== 'StringLiteral' ||
      !(
        (base?.name === 'ViewportType' &&
          source?.id.type === 'ObjectPattern' &&
          source.id.properties.some(
            (p) => p.key?.name === 'ViewportType' && p.value?.name === base.name
          ) &&
          imported(scope, source.init, core, 'Enums')) ||
        imported(scope, member(base, 'ViewportType'), core, 'Enums')
      )
    )
      return;
    if (kind === 'PLANAR') planar.add(id);
    else if (kind !== 'VOLUME_3D' || constant(surface.scope, target) !== id)
      return;
    literals.add(id.path.node.init.value);
    all.add(id);
  }
  if (
    literals.size !== views.length ||
    planar.size !== views.length - 1 ||
    !planar.size ||
    !ids.elements.every((id) => all.delete(constant(scope, id)))
  )
    return;
  const mapping = only(map.node.arguments);
  let alias;
  for (const prop of mapping?.properties ?? []) {
    if (!prop.computed || !planar.delete(constant(scope, prop.key))) return;
    const ref = constant(scope, only(prop.value?.elements));
    if (
      !ref ||
      (alias && alias !== ref) ||
      representation(scope, ref.path.node.init, 'Labelmap') !== mask
    )
      return;
    alias = ref;
  }
  if (
    planar.size ||
    !alias ||
    alias.path.parent.end > map.node.start ||
    alias.references !== mapping.properties.length ||
    alias.path.parent.declarations.length !== 1
  )
    return;
  const hidden = hiddenAnatomy(mount, engine.name, target.name);
  if (!hidden) return;
  // A later actor read or visibility toggle needs the volume to remain.
  // The only other uses of this ID may be attaching the tool group and
  // defining the viewport itself.
  const targetBinding = constant(scope, target);
  if (
    !targetBinding ||
    targetBinding.referencePaths.some((path) => {
      const parent = path.parent;
      return (
        path.node !== target &&
        !ids.elements.includes(path.node) &&
        !views.some((view) => field(view, 'viewportId') === path.node) &&
        !(
          member(parent.callee, 'addViewport') &&
          parent.arguments[0] === path.node
        ) &&
        !(
          path.node.start >= hidden[0].node.start &&
          path.node.end <= hidden[0].node.end
        )
      );
    })
  )
    return;

  return () => {
    const visible = ids.elements.filter((id) => id.name !== target.name);
    code.overwrite(
      ids.start,
      ids.end,
      '[' + visible.map((id) => id.name).join(', ') + ']'
    );
    const [start, end] = hidden;
    const comment = start.node.leadingComments?.at(-1);
    const from =
      comment?.value.trim() === 'set the anatomy at first invisible'
        ? comment.start
        : start.node.start;
    code.overwrite(
      from,
      end.node.end,
      '/* Fit the 3D camera to the converted surface. */'
    );
    const lead = alias.path.parent.leadingComments?.at(-1);
    const begin =
      lead?.value.trim() ===
      'Add the segmentation representation to the viewports'
        ? lead.start
        : alias.path.parent.start;
    const gap = doc.source.slice(
      alias.path.parent.end,
      map.parentPath.parent.start
    );
    code.remove(begin, alias.path.parent.end);
    code.overwrite(
      gap.trim() ? map.parentPath.parent.start : alias.path.parent.end,
      map.parentPath.parent.end,
      '/* Compatible planar viewports display the labelmap automatically. */'
    );
    const api = surface.node.callee.object.name;
    code.overwrite(
      surface.node.start,
      surface.node.end,
      `${api}.get(${mask.identifier.name})?.display.forViewport(${engine.name}.getViewport(${target.name})).setRepresentation('Surface')`
    );
    doc.mask = mask.identifier.name;
    doc.map = map.parentPath.parent;
    const button = surface.findParent((path) => path.isJSXOpeningElement());
    if (
      button?.node.name.name === 'button' &&
      button.node.attributes.every(
        (a) => a.type === 'JSXAttribute' && a.name.name !== 'disabled'
      )
    ) {
      doc.button = button.node.name;
    }
  };
}
