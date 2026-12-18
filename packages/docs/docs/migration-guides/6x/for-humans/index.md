---
id: index
title: For humans
summary: The structural limits in Cornerstone 5.x—viewport split, 3D textures, mobile GPUs, 4D locking, fragmented finding rules, and slow PolySeg conversions—that 6.0 was built to remove.
---

# What held Cornerstone back before 6.0

Cornerstone 6.0 breaks the 5.x API on purpose. Every breaking change answers a
real limit that clinical viewers and the Cornerstone community ran into in 5.x
and earlier. Start here to see those limits side by side; the pages that follow
walk through each 6.0 decision one at a time.

## Two kinds of viewport for one purpose

Reported by the community:
[#1045](https://github.com/cornerstonejs/cornerstone3D/issues/1045),
[#399](https://github.com/cornerstonejs/cornerstone3D/issues/399),
[#453](https://github.com/cornerstonejs/cornerstone3D/issues/453),
[#846](https://github.com/cornerstonejs/cornerstone3D/issues/846),
[#2469](https://github.com/cornerstonejs/cornerstone3D/issues/2469),
[#2530](https://github.com/cornerstonejs/cornerstone3D/issues/2530),
[#510](https://github.com/cornerstonejs/cornerstone3D/issues/510).

In 5.x, displaying 2D slices of a series was split across two incompatible
viewport classes, each backed by a different GPU texture model:

- **Stack viewport (2D texture):** loaded a list of image ids and drew one
  acquired image at a time. It stayed light on GPU memory, but could only show
  the acquisition plane—no axial, sagittal, coronal, or oblique reformats.
- **Volume viewport (3D texture):** built a volume and uploaded the **entire
  series** to the GPU as one giant 3D texture just to draw a single reformatted
  slice (such as a sagittal view).
- **Disruptive viewport conversion:** switching from an acquired stack to a
  reformat meant replacing the stack viewport with a volume viewport
  (`utilities.convertStackToVolumeViewport`), forcing application code holding
  the old viewport to find and rebind the new one.
- **GPU memory exhaustion and 3D texture size caps:** keeping full series as 3D
  textures consumed huge GPU memory—in a measured 10-viewport CT/PET/fusion
  layout, 5.x image textures took **335.6 MiB** (vs. **29.9 MiB** in 6.0). Any
  series larger than the GPU's 3D texture limit could not render in MPR at full
  resolution: 5.x either failed or fell back to lossy downsampling that altered
  the pixels on screen.

![Schematic comparing 5.x Stack (2D texture) and Volume (3D texture) viewports—which required replacing the viewport to switch planes—against 6.0's single Planar viewport, which renders both acquisition and reformats in place using 2D slice textures by default.](./diagrams/planes.svg)

![Sequential animated comparison of GPU memory for a sagittal slice: first 5.x uploads the entire axial series as a 3D texture (335.6 MiB in a 10-viewport PET/CT layout) to display one sagittal plane; then 6.0 cuts only that sagittal slice with its WebAssembly reslicer and uploads a single 2D texture (29.9 MiB in the same layout) with no downsampling.](./diagrams/texture-3d-memory.svg)

## Phones and tablets

Reported by the community:
[#1133](https://github.com/cornerstonejs/cornerstone3D/issues/1133),
[#2031](https://github.com/cornerstonejs/cornerstone3D/issues/2031),
[#2242](https://github.com/cornerstonejs/cornerstone3D/issues/2242),
[#2468](https://github.com/cornerstonejs/cornerstone3D/issues/2468),
[#2089](https://github.com/cornerstonejs/cornerstone3D/issues/2089),
[#2538](https://github.com/cornerstonejs/cornerstone3D/issues/2538),
[#1466](https://github.com/cornerstonejs/cornerstone3D/issues/1466).

Phones and tablets have tight GPU memory budgets, and mobile drivers frequently
misreport what they support:

- Some Android GPUs advertise 3D texture sizes of 2048 or more yet only render
  256 values per axis, turning volumes into a blank gray canvas or triggering
  WebGL context loss.
- iOS silently kills or reloads a browser tab that runs out of GPU memory,
  without firing any JavaScript event.
- Missing linear filtering for floating-point textures caused blank, dark, or
  inconsistent images across iOS and Android devices.

Even with failure detection and downsampling in 5.x, MPR still depended on
uploading a full-series 3D texture. 6.0 solves mobile and tablet rendering by
drawing planar slices from 2D textures, handling float-texture filtering limits
automatically, and falling back to 2D canvas when WebGL is unavailable.

![Sequential animated comparison of phones and tablets: first 5.x uploads a full 3D texture and hits Android 256-axis limits (gray canvas / context loss) or iOS GPU memory limits (tab killed); then 6.0 draws a single 2D slice texture cleanly on iOS and Android.](./diagrams/mobile-gpu-limits.svg)

## 4D and dimension groups

Reported by the community:
[#3074](https://github.com/cornerstonejs/cornerstone3D/issues/3074),
[#452](https://github.com/cornerstonejs/cornerstone3D/issues/452),
[#555](https://github.com/cornerstonejs/cornerstone3D/issues/555).

In 5.x, only volume viewports handled 4D series, and the active dimension group
belonged to the shared volume rather than each viewport:

- Stepping one viewport to another time point or phase moved every other
  viewport displaying that volume, making side-by-side comparison impossible.
- Every dimension group change rewrote the entire 3D texture on the GPU: in a
  measured 4D viewport, five steps uploaded **300 planes** (**240 KiB** per
  change) just to update one **4 KiB** slice.

In 6.0, each viewport chooses its own dimension group independently and uploads
only the single visible slice.

![Sequential animated comparison of 4D dimension groups: first 5.x moves Viewport B from group 10 to 20, forcing Viewport A to jump too and re-uploading all 60 slices (240 KiB); then 6.0 keeps Viewport A pinned on group 10 while Viewport B steps to group 20, uploading only 1 slice (4 KiB).](./diagrams/dimension-groups-4d.svg)

## Fragmented rules for measurements and masks

Reported by the community:
[#569](https://github.com/cornerstonejs/cornerstone3D/issues/569),
[#963](https://github.com/cornerstonejs/cornerstone3D/issues/963),
[#1351](https://github.com/cornerstonejs/cornerstone3D/issues/1351),
[#2003](https://github.com/cornerstonejs/cornerstone3D/issues/2003),
[#2030](https://github.com/cornerstonejs/cornerstone3D/issues/2030),
[#3119](https://github.com/cornerstonejs/cornerstone3D/issues/3119).

In 5.x, annotations, labelmaps, contours, and surfaces each followed different
visibility rules and incompatible APIs:

- **Viewport-dependent visibility:** stack viewports showed annotations only for
  the image on screen, whereas volume viewports showed every annotation in the
  frame of reference—even across different series.
- **Two mask formats and manual wiring:** labelmaps split into separate stack
  and volume forms that required explicit conversion, and every segmentation had
  to be added manually to each viewport id.
- **Separate APIs and tool-bound contours:** annotations and segments used
  different functions for color, visibility, and locking; contours did not draw
  at all unless a tool group attached a contour tool.
- **No viewport scope and stepped boundaries:** workflows comparing current vs.
  prior studies or multiple readers had no place to express display rules, and
  labelmap boundaries always rendered as jagged voxel staircases.

![Sequential animated comparison of measurement and mask rules: first 5.x shows mismatched stack vs. volume rules, manual per-viewport wiring, and tool-group-bound contours; then 6.0 shows one viewport scope and one object API routing measurements by display set and segmentations by frame of reference automatically.](./diagrams/measurements-masks-split.svg)

## Slow segmentation conversions with PolySeg

Reported by the community:
[#2330](https://github.com/cornerstonejs/cornerstone3D/issues/2330),
[#2577](https://github.com/cornerstonejs/cornerstone3D/issues/2577),
[#2874](https://github.com/cornerstonejs/cornerstone3D/issues/2874),
[#2078](https://github.com/cornerstonejs/cornerstone3D/issues/2078).

Converting between contours, labelmaps, and surfaces in 5.x ran inside the
external `@icr/polyseg-wasm` 0.4.0 package and was too slow and memory-heavy for
interactive reading:

- Turning one 482-contour body outline into a surface took **2.44 s**; turning
  it into a labelmap took **5.78 s** via mesh or **13.6 s** filled in the
  worker.
- Converting a 512³ labelmap volume to a surface left **1,229.75 MiB** of
  WebAssembly memory allocated, causing out-of-memory failures on multi-segment
  studies.

With ICR's approval, PolySeg now lives inside Cornerstone as
`@cornerstonejs/polyseg-wasm`. The same body-outline conversions now finish in
**37–77 ms**, an updated cross-plane contour cut drops from **56 ms** to
**3.2 ms**, and 512³ WebAssembly memory drops to **16 MiB**—making live
cross-plane contour cuts and near-instant 3D surfaces practical during clinical
review.

![Sequential animated before-and-after PolySeg benchmark: first 5.x (@icr/polyseg-wasm 0.4.0) stalls for 2.44 s to 13.6 s and uses 1,229.75 MiB WASM memory; then 6.0 (@cornerstonejs/polyseg-wasm) completes the same conversions in 37 to 77 ms (3.2 ms per contour edit cut) using 16 MiB WASM memory.](./diagrams/polyseg-before-after.svg)
