// A diagnostic worker, never registered by the add-on. Use the same Comlink
// and Cornerstone task dispatch as production. Separate scheduling and copying
// from time spent in a local conversion without subtracting unrelated medians.
import { expose, transfer } from 'comlink';

let api;
expose({
  async start() {
    const start = performance.now();
    const { default: PolySeg } = await import('@cornerstonejs/polyseg-wasm');
    const loaded = performance.now();
    const module = new PolySeg();
    await module.initialize();
    api = module.instance;
    return { importMs: loaded - start, initMs: performance.now() - loaded };
  },
  echo({ data, move }) {
    return move ? transfer(data, [data.buffer]) : data;
  },
  convert({ data, dimensions, spacing, direction, origin, iso }) {
    const begin = performance.timeOrigin + performance.now();
    const output = api.convertLabelmapToSurface(
      data,
      dimensions,
      spacing,
      direction,
      origin,
      iso
    );
    const end = performance.timeOrigin + performance.now();
    return { begin, end, output, wasmBytes: api.HEAPU8.byteLength };
  },
});
