const core = '@cornerstonejs/core';
const tools = '@cornerstonejs/tools';
const nifti = '@cornerstonejs/nifti-volume-loader';
const oldDicom = 'https://d3t6nz73ql33tx.cloudfront.net/dicomweb';
const oldNifti =
  'https://ohif-assets.s3.us-east-2.amazonaws.com/nifti/CTACardio.nii.gz';

function unique(list) {
  return list.length === 1 ? list[0] : undefined;
}

function method(call, name) {
  const fn = call.node.callee;
  return (
    fn.type === 'MemberExpression' && !fn.computed && fn.property.name === name
  );
}

function importedMethod(call, module, object, name) {
  return (
    method(call, name) &&
    call.get('callee.object').referencesImport(module, object)
  );
}

function indentation(doc, node) {
  return doc.source
    .slice(doc.source.lastIndexOf('\n', node.start - 1) + 1, node.start)
    .match(/^\s*/)[0];
}

// The Vite example imports both components but comments out the second.
// Preserve its default viewer and expose the other without source editing.
export function migrateSelector(doc) {
  if (!doc.file.endsWith('/main.tsx')) return;
  for (const element of doc.elements) {
    const children = element.node.children.filter(
      (child) => child.type !== 'JSXText' || child.value.trim()
    );
    const [app, comment] = children;
    if (
      children.length !== 2 ||
      app.type !== 'JSXElement' ||
      !app.openingElement.selfClosing ||
      app.openingElement.attributes.length ||
      app.openingElement.name.name !== 'App' ||
      comment.type !== 'JSXExpressionContainer' ||
      !/^\{\s*\/\*\s*<Nifti\s*\/>\s*\*\/\s*\}$/.test(
        doc.source.slice(comment.start, comment.end)
      ) ||
      !/^\.\/Nifti(\.tsx)?$/.test(
        element.scope.getBinding('Nifti')?.path.parent.source?.value
      ) ||
      !/^\.\/App(\.tsx)?$/.test(
        element.scope.getBinding('App')?.path.parent.source?.value
      )
    )
      continue;
    doc.code.overwrite(
      app.start,
      comment.end,
      '{new URLSearchParams(window.location.search).has("nifti") ? <Nifti /> : <App />}'
    );
  }
}

// A single 3D NIfTI stack used to open the first time point. Give this
// instance one display set for the lifetime of the effect, including failure.
function niftiStack(doc, calls, release) {
  const load = unique(
    calls.filter((call) =>
      call
        .get('callee')
        .referencesImport(nifti, 'createNiftiImageIdsAndCacheMetadata')
    )
  );
  const mount = unique(calls.filter((call) => method(call, 'setStack')));
  const ids = load?.parentPath.parentPath;
  if (
    !mount ||
    !load?.parentPath.isAwaitExpression() ||
    !ids.isVariableDeclarator() ||
    mount.node.arguments.length !== 1 ||
    mount.node.arguments[0].name !== ids.node.id.name ||
    !mount.parentPath.isExpressionStatement() ||
    mount.scope.getBinding(ids.node.id.name)?.references !== 1
  )
    return;
  const viewport = mount.node.callee.object.name;
  const registry = doc.insertImport('displaySetRegistry', core);
  const utilities = doc.insertImport('utilities', core);
  const id = mount.scope.generateUidIdentifier('displaySetId').name;
  const indent = indentation(doc, mount.node);
  doc.code.overwrite(
    mount.node.start,
    mount.node.end,
    [
      `const ${id} = ${utilities}.uuidv4();`,
      `${registry}.add(${id}, { imageIds: ${utilities}.splitImageIdsBy4DTags(${ids.node.id.name}).imageIdGroups[0] });`,
      `${release}.push(() => ${registry}.remove(${id}));`,
      `await ${viewport}.setDisplaySets({ displaySetId: ${id} })`,
    ].join('\n' + indent)
  );
  doc.nifti = true;
}

// Restrict lifetime changes to the unowned setup pattern in the examples.
// An effect with teardown, extra work or a different ref stays in control.
function viewerSetup(doc) {
  if (!doc.file.endsWith('.tsx')) return;
  const { calls } = doc;
  const effect = unique(
    calls.filter((call) =>
      call.get('callee').referencesImport('react', 'useEffect')
    )
  );
  const callback = effect?.get('arguments.0');
  if (
    !effect?.parentPath.isExpressionStatement() ||
    !effect.parentPath.parentPath.isBlockStatement() ||
    !callback?.isArrowFunctionExpression() ||
    !callback.get('body').isBlockStatement()
  )
    return;
  const body = callback.get('body.body');
  const [declaration, invoke] = body;
  if (
    body.length !== 2 ||
    !declaration.isVariableDeclaration() ||
    declaration.node.declarations.length !== 1
  )
    return;
  const setup = declaration.get('declarations.0.init');
  if (
    !setup.isArrowFunctionExpression() ||
    !setup.node.async ||
    setup.node.params.length ||
    !setup.get('body').isBlockStatement() ||
    !invoke.isExpressionStatement() ||
    invoke.node.expression.callee?.name !== setup.parent.id.name ||
    invoke.node.expression.arguments.length ||
    callback.scope.getBinding(setup.parent.id.name)?.references !== 1
  )
    return;
  const statements = setup.get('body.body');
  const [guard, start] = statements;
  const running = guard?.node.test?.object?.name;
  const ref = running && setup.scope.getBinding(running)?.path;
  if (
    !ref?.isVariableDeclarator() ||
    !ref.get('init').isCallExpression() ||
    !ref.get('init.callee').referencesImport('react', 'useRef') ||
    ref.node.init.arguments[0]?.value !== false ||
    guard.node.consequent?.body?.length !== 1 ||
    guard.node.consequent.body[0].type !== 'ReturnStatement' ||
    guard.node.alternate ||
    guard.node.test.property?.name !== 'current' ||
    start?.node.expression?.left?.object?.name !== running ||
    start.node.expression.left.property?.name !== 'current' ||
    start.node.expression.right?.value !== true
  )
    return;
  const local = calls.filter((call) => call.scope === setup.scope);
  const init = local.find((call) =>
    call.get('callee').referencesImport(core, 'init')
  );
  const engine = unique(
    statements
      .map((path) => ({
        path,
        value: path.node.declarations?.[0]?.init ?? path.node.expression?.right,
        id: path.node.declarations?.[0]?.id ?? path.node.expression?.left,
      }))
      .filter(
        ({ value }) =>
          value?.type === 'NewExpression' &&
          setup.scope.getBinding(value.callee.name)?.path.parent.source
            ?.value === core &&
          setup.scope.getBinding(value.callee.name).path.node.imported?.name ===
            'RenderingEngine'
      )
  );
  const mount = unique(
    local.filter(
      (call) =>
        method(call, 'setStack') ||
        method(call, 'setVolumes') ||
        call.get('callee').referencesImport(core, 'setVolumesForViewports')
    )
  );
  const render = statements.at(-1)?.node.expression;
  if (
    !init?.parentPath.isAwaitExpression() ||
    !engine?.id?.name ||
    !mount ||
    render?.callee?.property?.name !== 'render' ||
    render.type !== 'CallExpression' ||
    render.arguments.length
  )
    return;
  if (method(mount, 'setStack') || method(mount, 'setVolumes')) {
    const viewport = mount.node.callee.object.name;
    const lookup = viewport && setup.scope.getBinding(viewport)?.path.node.init;
    if (
      lookup?.callee?.object?.name !== engine.id.name ||
      lookup.callee.property?.name !== 'getViewport' ||
      mount.parent !== statements.at(-2).node ||
      !mount.parentPath.isExpressionStatement() ||
      ![engine.id.name, viewport].includes(render.callee.object?.name)
    )
      return;
  }
  return {
    local,
    effect,
    setup,
    statements,
    guard,
    running,
    declaration,
    invoke,
    engine,
    mount,
  };
}

export function migrateViewer(doc) {
  const context = viewerSetup(doc);
  if (!context) return;
  const {
    local,
    effect,
    setup,
    statements,
    guard,
    running,
    declaration,
    invoke,
    engine,
    mount,
  } = context;
  const { code } = doc;
  const disposed = setup.scope.generateUidIdentifier('disposed').name;
  const releases = setup.scope.generateUidIdentifier('releases').name;
  if (method(mount, 'setStack')) {
    niftiStack(doc, local, releases);
    if (!doc.nifti) return;
  } else {
    const volume = unique(
      local.filter((call) =>
        importedMethod(call, core, 'volumeLoader', 'createAndCacheVolume')
      )
    );
    const id = volume?.node.arguments[0]?.name;
    const single = method(mount, 'setVolumes');
    const list = mount.node.arguments[single ? 0 : 1]?.elements;
    const props = list?.[0]?.properties;
    if (
      !id ||
      !volume.parentPath.isAwaitExpression() ||
      volume.node.start >= mount.node.start ||
      !setup.scope.getBinding(id)?.constant ||
      list?.length !== 1 ||
      props?.length !== 1 ||
      props[0].computed ||
      props[0].key?.name !== 'volumeId' ||
      props[0].value?.name !== id ||
      (single ? mount.node.arguments.length !== 1 : !doc.mask)
    )
      return;
    doc.volume = volume;
    doc.local = local;
    const registry = doc.insertImport('displaySetRegistry', core);
    const statement = mount.getStatementParent().node;
    const indent = indentation(doc, statement);
    code.prependLeft(
      statement.start,
      `${releases}.push(() => ${registry}.remove(${id}));\n${indent}${single ? 'await ' : ''}`
    );
  }

  // The original demos guard setup with useRef but never release it. React
  // can unmount during initialization, metadata fetch or display-set mount.
  const outer = indentation(doc, declaration.node);
  const inner = indentation(doc, guard.node);
  code.prependLeft(
    declaration.node.start,
    `let ${disposed} = false;\n${outer}const ${releases}: Array<() => void> = [];\n${outer}`
  );
  for (const path of statements) {
    const stmt = path.node;
    const awaited =
      stmt.expression?.type === 'AwaitExpression' ||
      stmt.declarations?.[0]?.init?.type === 'AwaitExpression';
    if (stmt !== doc.map && (awaited || stmt === mount.parent))
      code.appendLeft(stmt.end, `\n${inner}if (${disposed}) return;`);
    if (path === engine.path)
      code.appendLeft(
        stmt.end,
        `\n${inner}${releases}.push(() => ${engine.id.name}.destroy());`
      );
  }
  for (const call of local) {
    const stmt = call.getStatementParent().node;
    if (
      importedMethod(call, tools, 'ToolGroupManager', 'createToolGroup') &&
      call.node.arguments[0]?.name
    ) {
      code.appendLeft(
        stmt.end,
        `\n${inner}${releases}.push(() => ${call.node.callee.object.name}.destroyToolGroup(${call.node.arguments[0].name}));`
      );
    }
    if (
      doc.mask &&
      importedMethod(call, tools, 'segmentation', 'addSegmentations')
    ) {
      const unload = doc.insertImport('unload', tools);
      const cache = doc.insertImport('cache', core);
      code.appendLeft(
        stmt.end,
        `\n${inner}${releases}.push(() => {
${inner}  ${unload}({ segmentationId: ${doc.mask} });
${inner}  if (${cache}.getVolume(${doc.mask})) ${cache}.removeVolumeLoadObject(${doc.mask});
${inner}});`
      );
    }
    if (
      method(call, 'load') &&
      doc.volume?.parentPath.parentPath.node.id?.name ===
        call.node.callee.object.name
    ) {
      const ignore = stmt.leadingComments?.at(-1);
      if (ignore?.value.trim() === '@ts-ignore')
        code.remove(ignore.start, stmt.start);
    }
  }
  setup.traverse({
    StringLiteral(path) {
      const { node } = path;
      if (node.value === oldDicom && path.parent.key?.name === 'wadoRsRoot')
        code.overwrite(
          node.start,
          node.end,
          '"https://d14fa38qiwhyfd.cloudfront.net/dicomweb"'
        );
      if (
        doc.nifti &&
        node.value === oldNifti &&
        path.parent.id?.name === 'niftiURL'
      )
        code.overwrite(
          node.start,
          node.end,
          '"https://ohif-assets-new.s3.us-east-1.amazonaws.com/nifti/CTACardio.nii.gz"'
        );
    },
  });
  if (doc.button) {
    const state = doc.insertImport('useState', 'react');
    const ready = effect.scope.generateUidIdentifier('ready').name;
    const setReady = effect.scope.generateUidIdentifier('setReady').name;
    code.prependLeft(
      effect.node.start,
      `const [${ready}, ${setReady}] = ${state}(false);\n${indentation(doc, effect.node)}`
    );
    code.appendLeft(doc.button.end, ` disabled={!${ready}}`);
    code.appendLeft(statements.at(-1).node.end, `\n${inner}${setReady}(true);`);
  }
  const stale = invoke.node.trailingComments?.at(-1);
  if (stale?.value.trim() === 'Create a stack viewport')
    code.remove(invoke.node.end, stale.end);
  const run = invoke.node.expression;
  code.overwrite(
    run.start,
    invoke.node.end,
    `${doc.source.slice(run.start, run.end)}.catch((error) => {
${outer}  if (!${disposed}) console.error(error);
${outer}});
${outer}return () => {
${outer}  ${disposed} = true;
${outer}  ${running}.current = false;
${outer}  for (const release of ${releases}.reverse()) release();
${outer}}`
  );
}
