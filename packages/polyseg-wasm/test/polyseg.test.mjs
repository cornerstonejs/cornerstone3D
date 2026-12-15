import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import PolySeg from '@cornerstonejs/polyseg-wasm';
import createModule from '@cornerstonejs/polyseg-wasm/js';
import { readContours } from './fixtures/contours.mjs';
import reference from './fixtures/trans-sha256.json' with { type: 'json' };

const wasmBinary = await readFile(
  new URL(import.meta.resolve('@cornerstonejs/polyseg-wasm/wasm'))
);
const contourFile = await readFile(
  new URL('./fixtures/contour_rois/Trans.dat', import.meta.url)
);

test('supports the low-level launcher and an input with no matching label', async () => {
  const module = await createModule({ wasmBinary });
  const empty = module.convertLabelmapToSurface(
    new Uint8Array(8),
    [2, 2, 2],
    [1, 1, 1],
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [0, 0, 0],
    [1]
  );
  assert.equal(empty.points, undefined);
  assert.equal(empty.polys, undefined);
});

test('each result owns transferable buffers independent of the module and caller', async () => {
  const module = await createModule({ wasmBinary });
  const data = new Uint16Array(5 ** 3 + 8).subarray(8);
  data[62] = 512;
  const saved = data.slice();
  const run = (label) =>
    module.convertLabelmapToSurface(
      data,
      [5, 5, 5],
      [0.7, 1.3, 2],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [2, 3, 4],
      [label]
    );
  const first = run(512);
  assert.ok(first.points.length && first.polys.length);
  assert.notEqual(first.points.buffer, module.HEAPU8.buffer);
  assert.notEqual(first.polys.buffer, module.HEAPU8.buffer);
  const moved = structuredClone(first, {
    transfer: [first.points.buffer, first.polys.buffer],
  });
  assert.equal(first.points.length, 0);
  assert.equal(run(65536 + 512).points, undefined);
  assert.deepEqual(run(512), moved);
  assert.deepEqual(data, saved);
});

test('matches ICR 0.4.0 on all six conversions of Trans.dat', async (t) => {
  const polySeg = new PolySeg();
  assert.throws(() => polySeg.instance, /not initialized/);

  const progress = [];
  const assets = [];
  await polySeg.initialize({
    wasmBinary,
    updateProgress: (value) => progress.push(value),
    locateFile: (file) => {
      assets.push(file);
      return file;
    },
  });
  assert.deepEqual(assets, ['ICRPolySeg.wasm']);

  const { points, counts } = readContours(
    contourFile.buffer.slice(
      contourFile.byteOffset,
      contourFile.byteOffset + contourFile.byteLength
    )
  );

  // Compare raw geometry and voxel bytes, independently of VTK rendering.
  async function check(method, ...args) {
    const output = polySeg.instance[method](...args);
    await t.test(method, () => {
      const arrays = output.points
        ? [output.points, output.polys]
        : [output.data];
      if (output.points) {
        assert.ok(output.points instanceof Float32Array);
        assert.ok(output.polys instanceof Uint32Array);
      } else {
        assert.ok(output.data instanceof Uint8Array);
        assert.deepEqual([...output.dimensions], [262, 315, 194]);
        assert.equal(output.data.length, 262 * 315 * 194);
      }
      const hashes = arrays.map((array) =>
        createHash('sha256').update(array).digest('hex')
      );
      assert.deepEqual(hashes, reference[method]);
    });
    return output;
  }

  const surface = await check('convertContourRoiToSurface', points, counts);
  const image = await check('convertContourRoiToLabelmap', points, counts);
  const grid = [image.dimensions, image.spacing, image.direction, image.origin];
  await check('convertLabelmapToSurface', image.data, ...grid, [1]);
  await check(
    'convertSurfaceToLabelmap',
    surface.points,
    surface.polys,
    ...grid
  );
  const ribbon = await check('convertContourRoiToRibbon', points, counts);
  await check('convertRibbonToLabelmap', ribbon.points, ribbon.polys, ...grid);
  assert.ok(progress.length > 0);
  assert.ok(progress.every(Number.isFinite));
});
