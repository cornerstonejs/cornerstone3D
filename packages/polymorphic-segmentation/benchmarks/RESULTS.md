# PolySeg baseline for Cornerstone3D 6.0 development

This records the port before optimization. See the [comparison with the
optimized release build](./OPTIMIZATION.md) for current measurements.

Recorded 14 December 2026 on an Apple M4 Max with 64 GiB RAM, macOS arm64,
Chrome 158.0.8127.108 and Node 24.18.0. The workspace used the 6.0 viewport
branch at `2e0c94376` with the local PolySeg port. Package versions still
read 5.19.4. See [how to run the suite and rebuild the offline report](./README.md).

The [Cornerstone run](./baseline/release.json.gz) passed **121 cases on 27
inputs** in 7 min 38 s. It included 998 timed samples across first and warm
calls. Every output check passed against the
[frozen ICR run](./baseline/reference.json.gz), which took 7 min 32 s.
Both used the same Cornerstone worker and byte-identical WASM and launcher.
The release WASM SHA-256 is
`773044bc11ea721d0f10d377a0d35a1d70af8fed3a480af2e83bc1a2a1b95f8c`.
The [quick run](./baseline/quick.json.gz) passed 39 cases in 16.74 s.
Elapsed times include launching fresh browsers and validation. Bundling
is outside the reported interval.

Times below are **warm medians in milliseconds** unless otherwise stated.
The median absolute shift between the two runs was 2.2% across all cases.
All 44 cases taking at least 100 ms on the reference stayed within 6%.
Short measurements were noisier. Treat these as observations on this
machine. Repeat close comparisons before drawing conclusions.

The two largest shifts among operations taking 10 ms or more were the
50-label add-on call and `mixed.dat` native contour rasterization.
Repeating those inputs with 15 warm samples in reverse order
([Cornerstone](./baseline/repeat-release.json.gz) followed by
[ICR](./baseline/repeat-reference.json.gz)) gave 22.24 vs 20.97 ms and
47.62 vs 49.56 ms respectively. All 13 repeated cases passed. The two
larger gaps in the first run did not repeat at the same magnitude.

## Large real inputs

| Operation          | BODY.dat direct | BODY.dat worker |
| ------------------ | --------------: | --------------: |
| Contour → surface  |        2,437.68 |        2,421.52 |
| Contour → labelmap |        5,777.49 |       13,597.95 |
| Labelmap → surface |          280.17 |          276.53 |
| Surface → labelmap |        3,668.51 |        3,622.51 |
| Contour → ribbon   |           90.18 |               — |
| Ribbon → labelmap  |        3,341.95 |               — |

`BODY.dat` has 206,770 points in 482 contours. The contour-to-labelmap
worker fills individual slices in JavaScript. Direct WASM builds a surface
and rasterizes it. The masks differ, so the two rows have independent
expectations. On `lungs.nii.gz` (512 × 512 × 545), extracting one label
took 486.14 ms directly and 516.42 ms through the worker. The direct
two-label call took 864.32 ms.

## What changes the cost

| Input points | Rings | Points per ring | Native surface | Worker surface | Native ribbon |
| -----------: | ----: | --------------: | -------------: | -------------: | ------------: |
|        1,000 |     4 |             250 |           7.23 |           6.96 |          0.88 |
|       10,000 |    40 |             250 |          58.90 |          59.49 |          4.91 |
|      100,000 |   400 |             250 |         565.09 |         570.86 |         42.80 |
|      100,000 |    40 |           2,500 |       4,784.88 |       4,722.23 |         40.81 |
|    1,000,000 | 4,000 |             250 |      10,740.68 |      10,480.89 |        436.31 |

At 100,000 points, the denser rings took **8.47×** as long to build a
surface. Both ring density and total points matter.

| Input                 | Direct all labels | Raw worker batch | Public `computeSurfaceData` |
| --------------------- | ----------------: | ---------------: | --------------------------: |
| Fixed ellipsoid, 128³ |              7.82 |             8.23 |                        9.38 |
| Fixed ellipsoid, 256³ |             32.12 |            35.31 |                       21.73 |
| Fixed ellipsoid, 512³ |            237.18 |           267.79 |                      123.91 |
| 100 cubes, 1 label    |             10.12 |             9.93 |                       10.81 |
| 100 cubes, 10 labels  |             18.18 |            27.36 |                       13.92 |
| 100 cubes, 50 labels  |             55.96 |           105.39 |                       25.77 |
| 100 cubes, 100 labels |            101.66 |           197.91 |                       31.48 |

The public add-on scans a cached volume, crops each segment, calls the
worker and caches each output surface. The raw worker batch sends the
entire volume once per label. Both returned the same per-label mesh hashes
in all seven cases. The direct multi-label call returns one combined mesh.
Use the public API column when estimating time in a Cornerstone application.

## Editing and communication

Moving one contour out of 40 in the annotation store took 56.29 ms to the
first updated cut (P95 58.21 ms) and 59.82 ms through the complete recut
(P95 63.26 ms). Surface regeneration alone took 55.49 ms. Each iteration
checked that the active slice agreed with the corresponding final cut and
that restoring the original contour restored every output. No viewport
painting is included.

| Payload | Empty echo | Clone round trip | Transfer round trip | Inbound | Conversion | Outbound |
| ------- | ---------: | ---------------: | ------------------: | ------: | ---------: | -------: |
| 2 MiB   |      0.040 |            0.597 |               0.053 |   0.385 |       8.27 |    0.120 |
| 16 MiB  |      0.040 |            4.615 |               0.065 |   2.430 |      34.19 |    0.110 |

The last three columns come from one instrumented worker call per sample.
The echo returns the whole input. The conversion returns a mesh. Transferring
a buffer detaches it from its owner. This diagnostic does not change how
Cornerstone sends application data.

## Memory

| Direct extraction | Input MiB | WASM capacity after first and last call, MiB | Chrome RSS increase to sampled peak, MiB |
| ----------------- | --------: | -------------------------------------------: | ---------------------------------------: |
| 256³, 21 calls    |        16 |                                       154.50 |                                   239.47 |
| 512³, 4 calls     |       128 |                                     1,229.75 |                                 1,332.77 |

WASM capacity stayed flat after the first call on both inputs. Capacity
includes reusable space. Chrome RSS sums seven processes sampled about
every 100 ms and can double count shared pages. These observations cannot
by themselves establish a leak.

## Geometry

- The analytic hole and island masks matched all 4,096 pixels on both the
  stack and volume paths. Both Dice scores were 1.
- The seven mesh checks matched ICR in topology, area and vertex-set
  Hausdorff distance (0 mm). The closed anisotropic mesh also matched in
  enclosed volume. Each of the six ring probes already had six boundary
  edges and two zero-area triangles in the reference. The benchmark keeps
  these visible and omits enclosed volume for the open meshes.
- The two-label reconstruction matched the frozen result. Relative to the
  source masks, the two Dice scores after smoothing and rasterization were
  0.9763 and 0.9421. Reproducing the reference and preserving the original
  shape are separate questions.

## Native stage profile

The [diagnostic run](./baseline/profile.json.gz) passed 23 operations across
nine inputs in 2 min 42 s. The table uses instrumented warm medians. Each
percentage divides a stage median by its operation median. The figures help
locate work and are separate from release timings.

| Input and operation                       | Largest measured stages                                                 |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| BODY contour → surface                    | Triangulate 2,229 ms (91%)                                              |
| BODY contour → mask                       | Rasterize 3,415 ms (58%), triangulate 2,246 ms (38%)                    |
| BODY surface → mask                       | Rasterize 3,342 ms (93%)                                                |
| BODY mask → surface                       | Smooth 168 ms (61%), flying edges 82 ms (30%)                           |
| 100,000 points in 400 rings → surface     | Triangulate 499 ms (84%), prepare contours 79 ms (13%)                  |
| 100,000 points in 40 rings → surface      | Triangulate 4,891 ms (99%)                                              |
| 1 million points in 4,000 rings → surface | Prepare contours 5,566 ms (51%), triangulate 5,199 ms (48%)             |
| 512³ padded volume → surface              | Flying edges 142 ms (59%), JS to WASM 48 ms (20%), VTK copy 45 ms (19%) |
| 100 labels in one direct call             | Flying edges 96 ms (92%)                                                |

On the 512³ padded volume, the native allocator reported about 512 MiB in use
after input conversion and about 1,024 MiB after VTK allocated its image.
The largest observed stage boundary was 1,024.7 MiB. This measures live
allocations at those boundaries. The larger WASM capacity in the memory
test includes reusable space.

All measurements cover local conversions and worker delivery in Chrome.
The native profile excludes the JavaScript-only contour fill. No UI frame
or application load time is measured.
