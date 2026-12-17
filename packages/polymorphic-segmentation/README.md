# @cornerstonejs/polymorphic-segmentation

Convert a segmentation between contours, labelmaps and surfaces. Each
viewport displays one representation of the segmentation at a time.

## Installation

```bash
npm install @cornerstonejs/polymorphic-segmentation
```

The add-on includes [`@cornerstonejs/polyseg-wasm`](../polyseg-wasm/README.md).
Its worker loads the native module on demand. Contour filling on stacks and
volumes runs in JavaScript and can run without downloading WebAssembly.
Applications using only the add-on can remove the old `@icr/polyseg-wasm`
dependency.

## Initialization

Register the add-on when initializing Cornerstone Tools.

```js
import { init } from '@cornerstonejs/tools';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';

await init({
  addons: {
    polySeg,
  },
});
```

## Choose the output

```ts
import { segmentation } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function showSurface(id: string, viewport: Types.IViewport) {
  const mask = segmentation.get(id);
  if (!mask) return;
  mask.display.forViewport(viewport).setRepresentation('Surface');
}
```

To rasterize a contour or surface without changing the display, call
`await polySeg.computeLabelmapData(id, { reference: { volumeId } })`.
Use `{ reference: { imageIds } }` for individual frames. Alternatively
pass `{ viewport }` to use the segmentation's source and the dimension
group shown in that viewport. In a fusion, provide the intended grid
explicitly if the source is ambiguous. Load the source first.

An obsolete request can return `undefined`. Check the result before using
it. The returned data refers to a newly cached volume or images. A byte
mask holds values through 255. Larger indices through 65535 use a
16-bit mask. To request geometry without creating annotations, call
`computeContourCuts(id, { viewport })`.

## Conversion failures

Listen for `Enums.Events.WEB_WORKER_PROGRESS` from `@cornerstonejs/core`
on its `eventTarget`. Check `detail.error` even at 100% and use
`detail.id` when available to identify a failed segment. A successful
batch can contain partial results. Empty geometry has no points and
failed conversions must leave the previous valid surface intact.

Start with one worker. A native conversion can use substantially more
memory than its input mask. The add-on scans each labelmap layer,
crops to the requested segments and sends large blocks separately.
An allocation failure on a large block lowers the size limit for later
conversions. WebGL texture budgets govern a separate resource.

## PolySeg benchmarks

From the built workspace, run
`pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:quick`.
The [benchmark guide](./benchmarks/README.md) covers the full conversion
suite, geometry checks, memory measurements and native profiling.
See the [before and after results](./benchmarks/OPTIMIZATION.md) for the
6.0 implementation and checks on browsers with and without SIMD.

## License

MIT
