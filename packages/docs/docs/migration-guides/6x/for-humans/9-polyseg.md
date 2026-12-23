---
id: polyseg
title: PolySeg optimizations
summary: Why PolySeg moved into Cornerstone with ICR's approval, what changed, how much faster each conversion became, and how bit-exact output is verified.
---

# PolySeg optimizations

PolySeg converts segmentations between contours, labelmaps, and surfaces. With
the `polySeg` add-on registered, Cornerstone runs conversions automatically when
a viewport requests a representation a segmentation does not yet have.

```ts
// Ask a 3D viewport for a surface: PolySeg converts on demand
mask.display.forViewport(threeDViewport).setRepresentation('Surface');
```

A conversion works group by group in a 4D series, and an open contour gives no
voxels. [Contours, masks and geometry](./13-contours-and-geometry.md) lists what
differs from 5.x.

## Moved into Cornerstone

In 5.x, conversions ran inside the external package `@icr/polyseg-wasm` 0.4.0,
created by the Imaging Informatics team at The Institute of Cancer Research,
London. Complex conversions took seconds—turning a 482-contour body outline into
a surface took **2.44 s**, and filling it in the worker took **13.6 s**.

With ICR's approval, the codebase now lives inside Cornerstone as
`@cornerstonejs/polyseg-wasm`, built, optimized, and tested alongside the rest
of the library. Apps using the `polySeg` add-on need no code changes (you can
remove any direct dependency on `@icr/polyseg-wasm`). Apps importing the WASM
package directly simply switch the import to `@cornerstonejs/polyseg-wasm`,
keeping the same constructor, `initialize()`, `instance`, and six conversions.

## What changed

| Change                                                                                                      | What it speeds up                        |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Reuses nearest-point searches and bounds path search when stitching slice contours, keeping identical seams | Contours to surface                      |
| Reads labelmaps in slabs across all labels in one pass, skipping empty regions                              | Labelmap to surface                      |
| Builds mesh neighbors in vertex order while preserving VTK's 20-pass smoothing and passband                 | Labelmap to surface                      |
| Runs the smoothing loop with WebAssembly SIMD where supported, falling back to identical scalar code        | Labelmap to surface                      |
| Sweeps planes across only intersecting triangles and rasterizes voxel spans                                 | Surface, contours, or ribbon to labelmap |
| Fills contours scanline by scanline in the worker and loads dependencies lazily                             | Contours to labelmap (worker fill)       |

WebAssembly SIMD ships inside the single WASM binary and activates automatically
when supported (for the body outline, labelmap-to-surface drops from 99 ms
scalar to 84 ms with SIMD).

## Measured speedups

Benchmarks ran the same 27 inputs (998 timed calls) before and after in fresh
browser tabs, comparing `@icr/polyseg-wasm` 0.4.0 against
`@cornerstonejs/polyseg-wasm`. Times are warm medians for the conversion itself
(excluding rendering and downloads). The body outline has 482 contours and
206,770 points.

| Conversion                                         | Before | After  | Faster     |
| -------------------------------------------------- | ------ | ------ | ---------- |
| Body outline: contours to a surface                | 2.44 s | 37 ms  | **66.1×**  |
| Body outline: contours to a labelmap, via a mesh   | 5.78 s | 77 ms  | **75.5×**  |
| Body outline: contours filled in the worker        | 13.6 s | 43 ms  | **314.1×** |
| Body outline: labelmap to a surface                | 280 ms | 85 ms  | **3.3×**   |
| Body outline: surface to a labelmap                | 3.67 s | 43 ms  | **84.8×**  |
| Body outline: ribbon to a labelmap                 | 3.34 s | 30 ms  | **112.5×** |
| Lungs, two labels: labelmap to a surface           | 864 ms | 181 ms | **4.8×**   |
| 512³ volume, padded ellipsoid: labelmap to surface | 237 ms | 6.3 ms | **37.9×**  |
| One of 40 contours moved: first updated cut        | 56 ms  | 3.2 ms | **17.7×**  |

Memory dropped sharply as well:

| Measurement                                           | Before       | After   |
| ----------------------------------------------------- | ------------ | ------- |
| WebAssembly binary                                    | 5.54 MB      | 4.55 MB |
| 512³ volume to a surface: WebAssembly memory after    | 1,229.75 MiB | 16 MiB  |
| 512³ volume to a surface: peak Chrome memory, sampled | 2,081 MiB    | 915 MiB |

_(Chrome memory is sampled every 100 ms across all browser processes.)_

## Bit-exact parity with the original

A package test runs `@icr/polyseg-wasm` 0.4.0 side by side with the new module
on every pull request and requires bit-for-bit identical output arrays on both
SIMD and scalar paths. During development the same comparison passed all 121
cases in Chrome, Edge, Firefox, and WebKit.
