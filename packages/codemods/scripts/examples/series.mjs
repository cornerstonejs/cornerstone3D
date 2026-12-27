import { posix } from 'node:path';

const dicom = '@cornerstonejs/dicom-image-loader';
const publicServer = 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';

// Never combine requests by series UID alone. Only share the same literal
// public study and identical worker options from the same local helper.
function request(doc) {
  const { local, volume } = doc;
  const args = volume.node.arguments[1]?.properties;
  const imageIds =
    args?.length === 1 &&
    args[0].key?.name === 'imageIds' &&
    args[0].value?.name;
  const input =
    imageIds && volume.scope.getBinding(imageIds)?.path.node.init?.argument;
  const loader =
    input?.callee?.name && volume.scope.getBinding(input.callee.name);
  const volumeId = volume.scope.getBinding(volume.node.arguments[0].name)?.path
    .node.init;
  const init = local.filter((p) =>
    p.get('callee').referencesImport(dicom, 'init')
  );
  if (
    !loader?.path.isImportDefaultSpecifier() ||
    loader.path.parent.specifiers.length !== 1 ||
    loader.references !== 1 ||
    !loader.path.parent.source.value.startsWith('.') ||
    volumeId?.type !== 'StringLiteral' ||
    input.arguments.length !== 1 ||
    init.length !== 1 ||
    !init[0].parentPath.isExpressionStatement()
  )
    return;
  const config = input.arguments[0];
  if (
    config.properties?.length !== 3 ||
    !config.properties.every(
      (p) => !p.computed && p.value?.type === 'StringLiteral'
    )
  )
    return;
  const props = Object.fromEntries(
    config.properties.map((p) => [p.key.name, p.value.value])
  );
  if (
    props.wadoRsRoot !== publicServer ||
    !props.StudyInstanceUID ||
    !props.SeriesInstanceUID
  )
    return;
  const options = init[0].node.arguments;
  const workers = options[0]?.properties?.[0];
  const initBinding = init[0].scope.getBinding(init[0].node.callee.name);
  if (
    options.length !== 1 ||
    options[0].properties?.length !== 1 ||
    workers.computed ||
    workers.key?.name !== 'maxWebWorkers' ||
    workers.value?.type !== 'NumericLiteral' ||
    initBinding.references !== 1 ||
    initBinding.path.parent.specifiers.length !== 1
  )
    return;
  const helper =
    posix.join(posix.dirname(doc.file), loader.path.parent.source.value) +
    '.ts';
  return {
    doc,
    helper,
    config,
    input,
    loader,
    volumeId,
    initBinding,
    init: init[0],
    workers: workers.value.value,
  };
}

export function shareSeries(docs) {
  const viewers = docs.filter((doc) => doc.volume);
  if (viewers.length < 2 || !viewers.some((doc) => doc.mask)) return;
  const requests = viewers.map(request);
  const first = requests[0];
  if (
    requests.some(
      (r) =>
        !r ||
        r.helper !== first.helper ||
        r.workers !== first.workers ||
        r.doc.source.slice(r.config.start, r.config.end) !==
          first.doc.source.slice(first.config.start, first.config.end)
    )
  )
    return;
  const helper = docs.find((doc) => doc.file === first.helper);
  const fn = helper?.program.node.body.find(
    (node) => node.type === 'ExportDefaultDeclaration'
  )?.declaration;
  if (
    fn?.type !== 'FunctionDeclaration' ||
    fn.id?.name !== 'createImageIdsAndCacheMetaData' ||
    !fn.async ||
    helper.program.scope.hasBinding('loadExampleSeries')
  )
    return;
  const initialize = helper.insertImport('init', dicom);
  const pending = helper.program.scope.generateUidIdentifier('series').name;
  const parameters = first.doc.source.slice(
    first.config.start,
    first.config.end
  );
  helper.code.append(`
let ${pending}: ReturnType<typeof ${fn.id.name}> | undefined;

export function loadExampleSeries() {
  if (!${pending}) {
    ${initialize}({ maxWebWorkers: ${first.workers} });
    ${pending} = ${fn.id.name}(${parameters}).catch((error) => {
      ${pending} = undefined;
      throw error;
    });
  }
  return ${pending};
}
`);
  for (const { doc, loader, input, volumeId, initBinding, init } of requests) {
    const name = init.scope.generateUidIdentifier('loadExampleSeries').name;
    doc.code.overwrite(
      loader.identifier.start,
      loader.identifier.end,
      `{ loadExampleSeries as ${name} }`
    );
    doc.code.overwrite(input.start, input.end, name + '()');
    doc.code.remove(initBinding.path.parent.start, initBinding.path.parent.end);
    const line = doc.source.lastIndexOf('\n', init.parent.start - 1) + 1;
    const start = doc.source.slice(line, init.parent.start).trim()
      ? init.parent.start
      : line;
    doc.code.remove(start, init.parent.end);
    if (volumeId.value !== first.volumeId.value)
      doc.code.overwrite(
        volumeId.start,
        volumeId.end,
        JSON.stringify(first.volumeId.value)
      );
  }
}
