import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const notExported = { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' };

test('Node resolves the built state entry points for ESM and CommonJS', () => {
  for (const subpath of [
    '',
    '/annotation',
    '/segmentation',
    '/segmentation/helpers/getSegmentationActor',
    '/segmentation/labelmapModel/labelmapPrimaryLayerFields',
  ]) {
    const id = `@cornerstonejs/tools${subpath}`;
    const path = fileURLToPath(import.meta.resolve(id));
    assert.equal(path, require.resolve(id));
    assert.ok(
      existsSync(path),
      `Build the tools package before checking ${id}`
    );
  }
});

test('state and rendering internals are private for require and dynamic import', async () => {
  for (const id of [
    '@cornerstonejs/tools/annotation/annotationState',
    '@cornerstonejs/tools/segmentation/getSegmentation',
    '@cornerstonejs/tools/internal/imageVolume',
    // These replay voxels for Undo and Redo, past the history of the user.
    '@cornerstonejs/tools/utilities/segmentation/maskDelta',
    '@cornerstonejs/tools/utilities/segmentation/voxelReplay',
    '@cornerstonejs/tools/utilities/segmentation/voxelRuns',
    '@cornerstonejs/core/internal/gridTransform',
    '@cornerstonejs/core/internal/sliceGrid',
    '@cornerstonejs/core/internal/volumeLoaderRegistry',
  ]) {
    assert.throws(() => require(id), notExported);
    await assert.rejects(import(id), notExported);
  }
});

// `./utilities/*` serves every file of the folder. A file that works on the
// internal record of an object, or on the recorder of the history, is a part of
// the editor: an application cannot get such a record, and a call would store
// an edit past locks, previews and Undo.
test('no published utility takes the internal records, the edit recorder or a closed utility', async () => {
  const root = dirname(require.resolve('@cornerstonejs/tools/package.json'));
  const { exports } = require('@cornerstonejs/tools/package.json');
  const dist = join(root, 'dist', 'esm');
  const closed = Object.keys(exports)
    .filter((path) => exports[path] === null)
    .map((path) => path.slice('./'.length));
  assert.ok(closed.length);
  for (const path of closed) {
    assert.ok(
      existsSync(join(dist, `${path}.js`)),
      `The exports close ./${path}, which is gone. Remove the entry.`
    );
    const id = `@cornerstonejs/tools/${path}`;
    assert.throws(() => require(id), notExported);
    await assert.rejects(import(id), notExported);
  }

  const internal = new Set([
    'stateManagement/records',
    'stateManagement/editHistory',
    ...closed,
  ]);
  for (const name of internal)
    assert.ok(existsSync(join(dist, `${name}.d.ts`)), `${name} has moved`);
  const open = readdirSync(join(dist, 'utilities'), { recursive: true })
    .filter((file) => file.endsWith('.d.ts'))
    .map((file) => join('utilities', file))
    .flatMap((file) => {
      const code = readFileSync(join(dist, file), 'utf8');
      return [...code.matchAll(/(?:from |import\()['"](\.[^'"]+)\.js['"]/g)]
        .map(([, path]) => relative(dist, join(dist, dirname(file), path)))
        .filter((path) => internal.has(path))
        .map((path) => `${file.slice(0, -'.d.ts'.length)} takes ${path}`);
    })
    .filter((line) => !internal.has(line.split(' ')[0]));
  assert.deepEqual(
    open,
    [],
    'Move the file to src/internal, or close its path with null in the exports'
  );
});

test('annotations load as plain data without a DOM', () => {
  assert.equal(typeof HTMLDivElement, 'undefined');
  const { state } = require('@cornerstonejs/tools/annotation');
  const record = (annotationUID) => ({
    annotationUID,
    metadata: { toolName: 'Length', FrameOfReferenceUID: 'frame' },
    data: {
      label: '',
      handles: {
        points: [
          [0, 0, 0],
          [1, 1, 0],
        ],
      },
    },
  });
  assert.equal(state.addAnnotation(record('one')), 'one');
  assert.equal(
    state.addAnnotation(record('two'), { collectionId: 'r' }),
    'two'
  );
  assert.ok(state.updateAnnotationData('one', { label: 'lesion' }));
  const saved = JSON.parse(JSON.stringify(state.save()));
  state.removeAllAnnotations();
  assert.equal(state.getAllAnnotations().length, 0);
  assert.ok(state.restore(saved));
  assert.equal(state.getAnnotation('one').data.label, 'lesion');
  assert.throws(() => state.getAnnotations('Length', {}), TypeError);
  state.removeAllAnnotations();
});

test('existing loader and utility paths keep internal helpers private', async () => {
  const volume = await import('@cornerstonejs/core/loaders/volumeLoader');
  const grid = await import('@cornerstonejs/core/utilities/isValidVolume');
  const images = await import(
    '@cornerstonejs/tools/utilities/segmentation/getOrCreateImageVolume'
  );
  assert.equal(typeof volume.registerUnknownVolumeLoader, 'function');
  assert.equal(typeof grid.isRegularVolumeGrid, 'function');
  assert.equal(typeof images.default, 'function');
  assert.ok(!('volumeLoaders' in volume));
  assert.ok(!('resolveVolumeLoader' in volume));
  assert.ok(!('sliceGridStatus' in grid));
  assert.ok(!('inPlaneTolerance' in grid));
  assert.ok(!('getOrCreateRegularImageVolume' in images));
});
