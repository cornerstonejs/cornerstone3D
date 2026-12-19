// This launcher is linked from the production objects with a 32 MiB heap cap.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import createModule from '../build/verify/limited.mjs';

test('a failed allocation aborts the module and a new instance still works', async () => {
  const wasmBinary = await readFile(
    new URL('../build/verify/limited.wasm', import.meta.url)
  );
  let aborts = 0;
  const module = await createModule({
    wasmBinary,
    onAbort: () => aborts++,
    printErr: () => {},
  });
  const geometry = [
    [1, 1, 1],
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [0, 0, 0],
  ];
  // A label outside Uint16 selects the full Int32 VTK allocation (36 MiB).
  const data = new Uint8Array(1024 * 1024 * 9);
  assert.throws(
    () =>
      module.convertLabelmapToSurface(data, [1024, 1024, 9], ...geometry, [
        65536,
      ]),
    WebAssembly.RuntimeError
  );
  assert.equal(aborts, 1);
  const fresh = await createModule({ wasmBinary });
  const small = new Uint8Array(27);
  small[13] = 1;
  const mesh = fresh.convertLabelmapToSurface(small, [3, 3, 3], ...geometry, [
    1,
  ]);
  assert.ok(mesh.points.length && mesh.polys.length);
});
