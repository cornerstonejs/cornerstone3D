# Cornerstone Segmentation Polymorphic Segmentation

A powerful and flexible segmentation addon for Cornerstone3D that provides polymorphic segmentation capabilities.

## Overview

The Polymorphic Segmentation package extends Cornerstone3D's segmentation capabilities with advanced features for creating, manipulating, and visualizing segmentations across different modalities and use cases.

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

To use the Polymorphic Segmentation package with Cornerstone Tools, you need to initialize it as an addon during the Cornerstone Tools initialization process.

### Basic Initialization

```js
import { init } from '@cornerstonejs/tools';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';

// Initialize Cornerstone Tools with the Polymorphic Segmentation addon
await init({
  addons: {
    polySeg,
  },
});
```

:::note
If you don't initialize polySeg as an addon, you will not be able to use the polymorphic segmentation features. But the
rest of the Cornerstone3D components will work as expected.
:::

## PolySeg benchmarks

From the built workspace, run
`pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:quick`.
The [benchmark guide](./benchmarks/README.md) covers the full conversion
suite, geometry checks, memory measurements and native profiling.
See the [before and after results](./benchmarks/OPTIMIZATION.md) for the
6.0 implementation and checks on browsers with and without SIMD.

## License

MIT
