---
id: polyseg
title: PolySeg optimizations
summary: Why the PolySeg converters moved into Cornerstone with ICR's approval, what was optimized, how much faster the conversions became, and how the output is checked against the original.
---

# PolySeg optimizations

PolySeg converts a segmentation between its representations: contours,
labelmaps and surfaces. With the polySeg add-on registered, as in 5.x,
Cornerstone runs a conversion when a viewport asks for a representation
that a segmentation does not have yet.

```ts
// Ask a 3D viewport for a surface: PolySeg converts the contours
mask.display.forViewport(threeDViewport).setRepresentation('Surface');
```

## Why PolySeg moved into Cornerstone

In 5.x the converters came from ICR PolySeg-WASM, the npm package
`@icr/polyseg-wasm` 0.4.0, which the Imaging Informatics team of The
Institute of Cancer Research, London created. Cornerstone used the
package as published, and some conversions took seconds: in the runs
recorded below, the outline of a body, 482 contours, took 2.4 s to become
a surface.

With ICR's approval, the code now lives in Cornerstone as
`@cornerstonejs/polyseg-wasm`. Cornerstone builds it, tests it against the
original and optimizes it with the rest of the library. An application
that uses the polySeg add-on keeps its code: the add-on depends on the new
package, and an explicit install of `@icr/polyseg-wasm` can go. An
application that imports `@icr/polyseg-wasm` itself imports
`@cornerstonejs/polyseg-wasm` instead, with the same constructor,
`initialize()`, `instance` and six conversions. See the
[agent guide](../for-agents/2-rendering-changes.md#tools-on-the-next-viewports)
for the details.

## What changed

| Change                                                                                                                                   | What it speeds up                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Joining the contours of neighboring slices reuses nearest-point searches and bounds its search for a path, with the same seams as before | Contours to a surface                        |
| A labelmap is read in slabs, all labels in one pass, and only where it holds labels                                                      | Labelmap to a surface                        |
| Mesh neighbors are built in vertex order, and the smoothing keeps the passband and 20 passes of VTK                                      | Labelmap to a surface                        |
| The smoothing loop runs on WebAssembly SIMD where the browser can, else the same loop in scalar code                                     | Labelmap to a surface                        |
| A plane sweep visits only the triangles that a slice crosses, and the rasterizer writes runs of voxels                                   | Surface, contours or ribbon to a labelmap    |
| The worker fills contours line by line and loads its dependencies only when it needs them                                                | Contours to a labelmap, filled in the worker |

The SIMD loop is part of the one WebAssembly file. A browser that cannot
run it takes the scalar loop by itself, with no setting and no other
download.

## How much faster

The recorded runs used the same 27 inputs and 998 timed calls before and
after, in Chrome 158 on an Apple M4 Max with 64 GiB of memory. Each input
ran in a fresh browser. Before is the original ICR 0.4.0 binary with the
worker as it was. The times are warm medians, rounded. They cover the
conversion inside Cornerstone, not drawing or downloads. The body outline
has 482 contours and 206,770 points.

| Conversion                                         | Before | After  | Faster |
| -------------------------------------------------- | ------ | ------ | ------ |
| Body outline: contours to a surface                | 2.44 s | 37 ms  | 66.1×  |
| Body outline: contours to a labelmap, via a mesh   | 5.78 s | 77 ms  | 75.5×  |
| Body outline: contours filled in the worker        | 13.6 s | 43 ms  | 314.1× |
| Body outline: labelmap to a surface                | 280 ms | 85 ms  | 3.3×   |
| Body outline: surface to a labelmap                | 3.67 s | 43 ms  | 84.8×  |
| Body outline: ribbon to a labelmap                 | 3.34 s | 30 ms  | 112.5× |
| Lungs, two labels: labelmap to a surface           | 864 ms | 181 ms | 4.8×   |
| 512³ volume, padded ellipsoid: labelmap to surface | 237 ms | 6.3 ms | 37.9×  |
| One of 40 contours moved: first updated cut        | 56 ms  | 3.2 ms | 17.7×  |

Memory went down too:

| Measurement                                           | Before       | After   |
| ----------------------------------------------------- | ------------ | ------- |
| WebAssembly binary                                    | 5.54 MB      | 4.55 MB |
| 512³ volume to a surface: WebAssembly memory after    | 1,229.75 MiB | 16 MiB  |
| 512³ volume to a surface: peak Chrome memory, sampled | 2,081 MiB    | 915 MiB |

The Chrome figure is sampled every 100 ms over all Chrome processes, so
it includes the browser itself.

## The same output as the original

The package tests run the original ICR 0.4.0 module next to the new one
and require the same bits in every array that a conversion returns, also
on the scalar loop. In the recorded runs all 121 cases matched in Chrome,
Edge, Firefox and WebKit, with SIMD and without it. Matching the original
also keeps its limits: the tests show that a conversion gives what it gave
before, not that it is exact for every input.

[Explore all six converters](pathname:///live-examples/PolySegWasmConversions.html)
and time a conversion on your machine.
