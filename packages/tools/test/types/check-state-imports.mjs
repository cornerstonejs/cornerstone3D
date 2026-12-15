import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);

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

test('state wildcards are private for require and dynamic import', async () => {
  for (const id of [
    '@cornerstonejs/tools/annotation/annotationState',
    '@cornerstonejs/tools/segmentation/getSegmentation',
  ]) {
    const error = { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' };
    assert.throws(() => require(id), error);
    await assert.rejects(import(id), error);
  }
});
