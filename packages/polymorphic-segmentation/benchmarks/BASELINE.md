# PolySeg baseline for Cornerstone3D 6.0

This is the initial fixture run. See the [full before and after comparison](./OPTIMIZATION.md)
for timings of the optimized implementation.

Measured on 14 December 2026 with the 6.0 development branch at
`2e0c943760a6a34e2c1da32dee1bcdf16dc828ee` and `@icr/polyseg-wasm@0.4.0`.
The package manifests still carried version 5.19.4. The test machine was an
Apple M4 Max with 64 GiB of memory running headless Chrome 158.0.8127.108.

All times below are **median milliseconds per warm call**. Use them to
compare the same workload on similar hardware. Browser scheduling and warmup can affect short runs.

See the [expanded benchmark suite](./README.md) for reproducible comparisons,
synthetic workloads and native stage measurements.

## Direct ICR conversions

| Conversion         | Transverse | Sagittal | Coronal |  Mixed |    BODY |
| ------------------ | ---------: | -------: | ------: | -----: | ------: |
| Contour → surface  |       7.77 |     6.63 |   11.21 |   6.04 | 2467.26 |
| Contour → labelmap |      51.73 |    48.83 |   79.75 |  48.03 | 5887.41 |
| Labelmap → surface |     288.10 |   243.63 |  288.11 | 215.30 |  274.36 |
| Surface → labelmap |      47.17 |    44.61 |   72.85 |  45.32 | 3651.10 |
| Contour → ribbon   |       0.98 |     0.91 |    1.36 |   0.83 |   93.24 |
| Ribbon → labelmap  |      43.28 |    40.87 |   62.79 |  38.71 | 3300.65 |

## Cornerstone worker

| Conversion         | Transverse | Sagittal | Coronal |  Mixed |     BODY |
| ------------------ | ---------: | -------: | ------: | -----: | -------: |
| Contour → surface  |       6.30 |     5.40 |   10.95 |   4.58 |  2430.54 |
| Contour → labelmap |     313.80 |   156.24 |  219.25 | 192.89 | 12766.41 |
| Labelmap → surface |     290.31 |   248.12 |  295.26 | 218.41 |   281.24 |
| Surface → labelmap |      49.12 |    46.80 |   76.03 |  46.76 |  3603.38 |

The contour → labelmap worker fills closed polylines on individual slices.
The native converter first builds a surface. They produce different masks.
For example, on the transverse input the worker filled 928,332 voxels and
the native converter filled 8,758,812. Only the direct module exposes
ribbon conversion.

## NIfTI labelmap to surface

| File                 | Input dimensions | Labels             | Direct, all labels | Direct, first label | Worker, first label |
| -------------------- | ---------------- | ------------------ | -----------------: | ------------------: | ------------------: |
| `body.nii.gz`        | 256 × 164 × 380  | 1                  |             274.87 |              274.87 |              285.19 |
| `segmentator.nii.gz` | 512 × 512 × 135  | 13, 14, 15, 16, 17 |             408.49 |              108.87 |              113.98 |
| `lungs.nii.gz`       | 512 × 512 × 545  | 1, 2               |             849.94 |              473.72 |              517.38 |

The first label is the one used for the worker comparison. Each input is a
uint8 label volume with the source dimensions and spacing, identity
direction and zero origin. Body and segmentator have five warm runs each.
Lungs has three.

## Inputs and timing

| File           | Contours |  Points | Generated grid  | Warm runs |
| -------------- | -------: | ------: | --------------- | --------: |
| `Trans.dat`    |       21 |   1,642 | 262 × 315 × 194 |         9 |
| `Saggital.dat` |       34 |   1,330 | 249 × 203 × 316 |         7 |
| `coronal.dat`  |       57 |   2,322 | 218 × 243 × 300 |         7 |
| `mixed.dat`    |       21 |   1,232 | 277 × 296 × 195 |         7 |
| `BODY.dat`     |      482 | 206,770 | 256 × 164 × 380 |         5 |

Each input used one fresh Chrome process, one direct module and one
Cornerstone worker with idle termination disabled. For contours, each mesh,
ribbon and labelmap came from the same file. The slice filler used the
direct output grid and a single segment. The worker timer includes message
passing. The first call for each method, file loading, output validation and
rendering are excluded from the medians. The separate direct module
initialization took 13.82 to 19.00 ms over local loopback.

## Verification after the port

The monorepo build reproduced the ICR launcher and WebAssembly binary byte
for byte. Both runs completed 442 calls across 58 cases. All mesh and
labelmap hashes and returned geometry metadata matched across builds.
This checks implementation parity on the sample inputs.

For the largest contour input, BODY, the direct measurements were as follows.

| Conversion         | Original | Rebuilt |
| ------------------ | -------: | ------: |
| Contour → surface  |  2467.26 | 2454.73 |
| Contour → labelmap |  5887.41 | 5810.38 |
| Labelmap → surface |   274.36 |  273.39 |
| Surface → labelmap |  3651.10 | 3550.73 |
| Contour → ribbon   |    93.24 |   92.99 |
| Ribbon → labelmap  |  3300.65 | 3366.19 |

The worker's BODY contour → labelmap median was 12766.41 ms before the
port and 12985.60 ms after it. Both runs used the JavaScript slice filler.

## Repeat the workload

Run from a built workspace with Chrome installed.

```sh
node packages/polymorphic-segmentation/benchmarks/run.mjs --all --json > polyseg.json
```

The JSON includes first calls, individual warm samples, dimensions, mesh
sizes and SHA-256 digests. See the [build and benchmark instructions](../../polyseg-wasm/README.md).
