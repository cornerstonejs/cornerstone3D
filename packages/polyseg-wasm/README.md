# @cornerstonejs/polyseg-wasm

PolySeg converts planar contours, meshes, ribbons and binary labelmaps in
WebAssembly. It has no dependency on a viewport, rendering engine or DOM.
For Cornerstone tools, install `@cornerstonejs/polymorphic-segmentation`
and register the add-on. It includes this package and runs conversions in
a worker.

## Direct use

```sh
npm install @cornerstonejs/polyseg-wasm
```

```ts
import PolySeg from '@cornerstonejs/polyseg-wasm';

const polySeg = new PolySeg();
await polySeg.initialize({ updateProgress: console.log });
const api = polySeg.instance;

// Two closed contours, one square on each of two planes.
const points = new Float32Array([
  0, 0, 0, 8, 0, 0, 8, 8, 0, 0, 8, 0, 0, 0, 2, 8, 0, 2, 8, 8, 2, 0, 8, 2,
]);
const counts = [4, 4];
const mesh = api.convertContourRoiToSurface(points, counts);
const image = api.convertContourRoiToLabelmap(points, counts);
const grid = [
  image.dimensions,
  image.spacing,
  image.direction,
  image.origin,
] as const;
const surface = api.convertLabelmapToSurface(image.data, ...grid, [1]);
const mask = api.convertSurfaceToLabelmap(mesh.points, mesh.polys, ...grid);
const ribbon = api.convertContourRoiToRibbon(points, counts);
const ribbonMask = api.convertRibbonToLabelmap(
  ribbon.points,
  ribbon.polys,
  ...grid
);
```

Initialize once per worker. Conversion calls are synchronous. In a browser,
run large inputs in a worker to keep input and rendering responsive.
Returned arrays own their storage. A worker can transfer the buffers
without detaching the module's memory or affecting another result.

- Pass flat XYZ triples and one point count per contour. The counts must
  cover every point in order. Supply triangulated VTK cells in the form
  `[3, a, b, c]`, where each index refers to a point in the input.
- `convertLabelmapToSurface` accepts several label values. If none are
  present, `points` and `polys` are empty typed arrays. Check
  `mesh.points.length` before computing bounds. The native routine uses
  spacing and origin. The Cornerstone worker handles nonstandard
  direction matrices and preserves double precision when rotating points.
- Empty contour or mesh inputs return empty typed arrays. An empty mask
  has zero dimensions. Malformed input and failed native conversions
  throw. Catch the error before publishing a new representation.
  After a native abort, initialize a fresh instance.
- The two rasterizers require all six arguments for compatibility. The
  native implementation computes the output grid. Use the dimensions,
  origin, spacing and direction returned with the mask.
- `convertContourRoiToLabelmap` first constructs a closed surface. The
  Cornerstone worker also offers JavaScript contour filling on individual
  slices. Those operations can fill different voxels.

## Migrating from ICR

Replace `@icr/polyseg-wasm` with `@cornerstonejs/polyseg-wasm`. The constructor,
`initialize()`, `instance` and the six conversion signatures are preserved.
The `/js` subpath exports the raw Emscripten launcher. Its native
interface can still omit fields on an empty result. Use the package's
default export for validation and typed empty results. The `/wasm` subpath
resolves to the binary for applications with their own asset loader.

The default loader resolves the binary next to the module with
`new URL(..., import.meta.url)`. To host it elsewhere, supply a
`locateFile(file, prefix)` callback. For Node or a preloaded binary, use
`await polySeg.initialize({ wasmBinary })` with the file bytes.

## Development in Cornerstone3D

Run these commands at the repository root after installing dependencies.

```sh
pnpm run build
pnpm --filter @cornerstonejs/polyseg-wasm test
pnpm run example PolySegWasmConversions
```

The example brings the ICR demos together and includes surface to labelmap.
It uses all five contour samples and all three NIfTI labelmaps in
`test/fixtures`. Only the runtime, declarations, documentation and notices
are published to npm.

### Benchmark

The [Cornerstone PolySeg benchmark suite](../polymorphic-segmentation/benchmarks/README.md)
measures the built package and the real add-on worker. It includes a frozen
ICR reference, generated scaling cases, geometry checks and a separate
instrumented native build. Start with the quick run.

```sh
pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:quick
pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:full
pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark BODY.dat
pnpm --filter @cornerstonejs/polyseg-wasm build:profile
pnpm --filter @cornerstonejs/polymorphic-segmentation benchmark:profile
```

See the [before and after comparison](../polymorphic-segmentation/benchmarks/OPTIMIZATION.md)
for measurements, output checks and remaining limitations. The
[original 6.0 measurements](../polymorphic-segmentation/benchmarks/BASELINE.md)
describe the first import.

The benchmark uses local Chrome by default. Set
`POLYSEG_BROWSER_CHANNEL=chromium` to use Playwright Chromium. It uses an
ephemeral loopback server and a fresh browser per input. The default is
`Trans.dat`. The all-input run takes several minutes. It covers all six
direct conversions, four worker operations and single- and multi-label
surface extraction. Input decoding and result checks run outside the timer.
The first worker call includes worker startup. The JSON includes every
warm sample, output hashes and the first call separately. Compare like
inputs and label counts on the same machine.

### Native rebuild

The normal build copies the checked-in Emscripten outputs from
`src/generated`, so application builds need no C++ toolchain. After editing
`native/`, rebuild both generated files with Docker and run the tests.

```sh
pnpm --filter @cornerstonejs/polyseg-wasm run build:wasm
pnpm --filter @cornerstonejs/polyseg-wasm run verify:wasm
pnpm --filter @cornerstonejs/polyseg-wasm test
```

`verify:wasm` builds into `build/verify`, checks the shipped files
and tests recovery from a controlled allocation failure.

The script pins the original linux/amd64 Kitware VTK image by digest and
runs CMake and Emscripten 3.1.28 in an isolated container. Commit the
regenerated JS and WASM with native changes. The optional
`build:profile` command writes only to `build/profile` and never updates
the release module. The tests compare the
`Trans.dat` outputs with SHA-256 digests captured in Chrome from the
released ICR module. Review changes in geometry and masks before updating
those fixtures.

## Provenance

Imported from [ICR PolySeg-WASM 0.4.0](https://bitbucket.org/icrimaginginformatics/polyseg-wasm/src/0fdf4f40e089f57e5ff9927a099a58465891ea90/).
The native code retains its original headers. The TypeScript loader and
workspace build replace the original JavaScript wrapper and shell build.
The imported converters include the [PerkLab PolySeg rules](https://github.com/PerkLab/PolySeg/tree/7186d8bba27b7aefc67abfa019898d8079be8b78).
Cornerstone specializes the native algorithms for this API and retains
the VTK implementation for other inputs. The optional SIMD smoothing
loop is embedded in the main binary. Engines that cannot instantiate it
use the same algorithm compiled to scalar WASM. No extra asset, worker,
or cross-origin isolation setting is required.
See [third-party notices](./THIRD_PARTY_NOTICES.txt) for the original
authors and licenses, including PerkLab, Slicer and VTK.
