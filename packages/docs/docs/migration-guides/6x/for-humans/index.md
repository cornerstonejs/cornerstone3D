---
id: index
title: For humans
summary: The structural limits in Cornerstone 5.x—viewport split, 3D textures, mobile GPUs, 4D locking, fragmented finding rules, separate ways to edit, and slow PolySeg conversions—that 6.0 was built to remove.
---

import BeforeAfter from '@site/src/components/BeforeAfter';

# What held Cornerstone back before 6.0

Cornerstone 6.0 breaks the 5.x API on purpose. Every breaking change answers a
real limit that clinical viewers and the Cornerstone community ran into in 5.x
and earlier. Start here to see those limits side by side; the pages that follow
walk through each 6.0 decision one at a time.

## Find your page

| You want to                                               | Read                                                                              |
| --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Show images, and know what replaces image ids and volumes | [Display sets](./1-display-sets.md), [Planar viewport](./2-planar-viewport.md)    |
| Work with a 4D series                                     | [Dimension groups](./3-dimension-groups.md)                                       |
| Understand loading, a full cache and NIfTI files          | [Loading and memory](./12-loading-and-memory.md)                                  |
| Zoom, link viewports, or save a view                      | [Camera and view state](./4-view-state.md)                                        |
| Decide what shows in which viewport                       | [Viewport scope](./5-scope.md)                                                    |
| Color, hide or lock a finding                             | [One API for annotations and segmentations](./6-annotations-and-segmentations.md) |
| Store the result of a model or an algorithm               | [Edit segments](./10-edit-segments.md)                                            |
| Get undo right, and show a proposal first                 | [Undo and previews](./11-undo-and-previews.md)                                    |
| Trust a number: units, volumes, SUV, reports              | [Measurements and statistics](./7-measurements.md)                                |
| Read and write RTSTRUCT and SEG, or convert contours      | [Contours, masks and geometry](./13-contours-and-geometry.md)                     |
| Play a clip, or measure on a video                        | [Video, slides and cine](./14-video-slides-and-cine.md)                           |
| Test an upgraded viewer                                   | [Check after the upgrade](./15-check-after-upgrade.md)                            |

## Two kinds of viewport for one purpose

Reported by the community:
[#1045](https://github.com/cornerstonejs/cornerstone3D/issues/1045),
[#399](https://github.com/cornerstonejs/cornerstone3D/issues/399),
[#453](https://github.com/cornerstonejs/cornerstone3D/issues/453),
[#846](https://github.com/cornerstonejs/cornerstone3D/issues/846),
[#2469](https://github.com/cornerstonejs/cornerstone3D/issues/2469),
[#2530](https://github.com/cornerstonejs/cornerstone3D/issues/2530).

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

<BeforeAfter
title="Viewport model: acquisition vs. reformat"
aspectRatio="680 / 340"
beforeCaption="Switching from an acquired slice to a sagittal reformat meant replacing the Stack viewport with a Volume viewport (convertStackToVolumeViewport) and rebinding code holding the old viewport."
afterCaption="One Planar viewport renders the acquisition plane and any reformat (axial, sagittal, coronal, or oblique) in place using 2D slice textures by default—keeping the same viewport object, tools, and display sets."

> <BeforeAfter.Before>

![5.x required two viewport classes: a Stack viewport (2D texture) for the acquisition plane, replaced via convertStackToVolumeViewport with a Volume viewport (3D texture) to show a sagittal reformat, forcing code holding the old viewport to rebind.](./diagrams/planes-before.svg)

</BeforeAfter.Before>
<BeforeAfter.After>

![6.0 uses one Planar viewport with 2D slice textures by default to switch between the acquisition plane and any reformat (axial, sagittal, coronal, or oblique) in place without replacing the viewport object, tools, or display sets.](./diagrams/planes-after.svg)

</BeforeAfter.After>
</BeforeAfter>

<BeforeAfter
title="GPU memory for a sagittal slice"
aspectRatio="680 / 350"
beforeCaption="Displaying a single sagittal slice required uploading the entire axial series to GPU memory as a 3D texture—311 MiB for a 512 × 512 × 311 CT—risking 3D texture limits or lossy downsampling."
afterCaption="The WebAssembly reslicer cuts only the sagittal slice in CPU memory and uploads a single 2D texture—0.6 MiB for the same CT—with no downsampling."

> <BeforeAfter.Before>

![In 5.x, showing one sagittal slice uploaded the entire axial series from System RAM to GPU memory as a 3D texture (311 MiB for a 512 × 512 × 311 CT), risking GPU memory exhaustion or lossy downsampling.](./diagrams/texture-3d-memory-before.svg)

</BeforeAfter.Before>
<BeforeAfter.After>

![In 6.0, the WebAssembly reslicer cuts only the sagittal slice in System RAM and uploads a single 2D texture to GPU memory (0.6 MiB for the same CT).](./diagrams/texture-3d-memory-after.svg)

</BeforeAfter.After>
</BeforeAfter>

## Phones and tablets

Reported by the community:
[#1133](https://github.com/cornerstonejs/cornerstone3D/issues/1133),
[#2031](https://github.com/cornerstonejs/cornerstone3D/issues/2031),
[#2242](https://github.com/cornerstonejs/cornerstone3D/issues/2242),
[#2468](https://github.com/cornerstonejs/cornerstone3D/issues/2468),
[#2089](https://github.com/cornerstonejs/cornerstone3D/issues/2089),
[#2538](https://github.com/cornerstonejs/cornerstone3D/issues/2538),
[#1466](https://github.com/cornerstonejs/cornerstone3D/issues/1466),
[#510](https://github.com/cornerstonejs/cornerstone3D/issues/510),
[#554](https://github.com/cornerstonejs/cornerstone3D/issues/554),
[#3221](https://github.com/cornerstonejs/cornerstone3D/issues/3221).

Phones and tablets have tight GPU memory budgets, and mobile drivers frequently
misreport what they support:

- Some Android GPUs advertise 3D texture sizes of 2048 or more yet only render
  256 values per axis, turning volumes into a blank gray canvas or triggering
  WebGL context loss.
- iOS silently kills or reloads a browser tab that runs out of GPU memory,
  without firing any JavaScript event.
- Missing linear filtering for floating-point textures caused blank, dark, or
  inconsistent images across iOS and Android devices.

On any device, 5.x had little to fall back on when WebGL failed:

- Without WebGL, a volume viewport could not draw, and a stack viewport drew
  only its image: no reformats, no fusion, no masks.
- A lost WebGL context was only reported, and drawing on the GPU again took a
  page reload.

Even with failure detection and downsampling in 5.x, MPR still depended on
uploading a full-series 3D texture. 6.0 solves mobile and tablet rendering by
drawing planar slices from 2D textures and handling float-texture filtering
limits automatically. When WebGL is missing or lost, planar viewports draw on a
2D canvas, and a context that comes back is used again without a reload.

<BeforeAfter
title="Mobile and tablet GPU limits"
aspectRatio="680 / 350"
beforeCaption="Uploading a full-series 3D texture exceeded tight mobile GPU budgets—hitting Android 256-per-axis driver limits (gray canvas / WebGL context loss), silent iOS tab kills, and float-texture filtering failures."
afterCaption="Planar views and MPR upload a single 2D slice texture per view—keeping GPU memory low on iOS and Android, handling float-texture filtering limits automatically, and falling back to 2D Canvas when WebGL is unavailable."

> <BeforeAfter.Before>

![In 5.x, uploading a full-series 3D texture on phones and tablets exceeded GPU memory—causing WebGL context loss, Android 256-per-axis gray canvases, silent iOS tab kills, and broken float-texture filtering.](./diagrams/mobile-gpu-limits-before.svg)

</BeforeAfter.Before>
<BeforeAfter.After>

![In 6.0, uploading a single 2D slice texture keeps mobile GPU memory low, draws the CT chest slice cleanly on iOS and Android, handles float-texture filtering limits automatically, and falls back to 2D Canvas when WebGL is unavailable.](./diagrams/mobile-gpu-limits-after.svg)

</BeforeAfter.After>
</BeforeAfter>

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

<BeforeAfter
title="4D dimension groups across viewports"
aspectRatio="680 / 350"
beforeCaption="The active dimension group lived on the shared volume: stepping Viewport B to Group 20 forced Viewport A to jump too and re-uploaded all 60 slices (240 KiB per change; 300 planes over 5 changes)."
afterCaption="Each planar viewport picks its own dimension group independently: Viewport A stays pinned on Group 10 while Viewport B steps to Group 20, uploading only 1 slice (4 KiB—60× less)."

> <BeforeAfter.Before>

![In 5.x, stepping Viewport B to dimension group 20 moved Viewport A to group 20 too because they shared a volume, and re-uploaded all 60 slices (240 KiB per change; 300 planes over 5 changes).](./diagrams/dimension-groups-4d-before.svg)

</BeforeAfter.Before>
<BeforeAfter.After>

![In 6.0, Viewport A stays pinned on dimension group 10 while Viewport B steps to group 20 on planar viewports, uploading only 1 slice (4 KiB, 60 times less).](./diagrams/dimension-groups-4d-after.svg)

</BeforeAfter.After>
</BeforeAfter>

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

<BeforeAfter
title="Visibility rules and APIs for measurements and masks"
aspectRatio="680 / 380"
beforeCaption="Annotations leaked across series in volume viewports yet stayed image-only in stack viewports, masks had to be wired manually per viewport, contours required a tool group, and annotations and segments used separate APIs."
afterCaption="One viewport scope keeps the Length annotation on CT and CT + PET (displaySet: 'same') while routing masks across all viewports sharing the same frame of reference without tool groups—controlled through one object API."

> <BeforeAfter.Before>

![In 5.x, a Length drawn on CT leaked onto PET in volume viewports while stack viewports hid it on other slices; labelmaps had to be added manually per viewport, contours required a tool group, and annotations and segments used separate APIs.](./diagrams/measurements-masks-split-before.svg)

</BeforeAfter.Before>
<BeforeAfter.After>

![In 6.0, one viewport scope keeps the Length on CT and CT + PET (displaySet: 'same') while PET stays clean; a mask added once appears in all three viewports sharing the same frame of reference without tool groups, and one object API controls both.](./diagrams/measurements-masks-split-after.svg)

</BeforeAfter.After>
</BeforeAfter>

## Every edit in its own way

In 5.x, each source of an edit had rules of its own:

- **Your own code** wrote voxels directly. Locks, neighbors and undo were up to
  you, so the result of a server or a model behaved unlike a brush stroke.
- **Undo depended on the call.** Deleting or clearing a segment could be undone
  only if the code had asked for it.
- **A late result** had no protection. A model that finished after the user had
  painted could overwrite the new work.

In 6.0 the brush, a prediction and your code use the same editor and the same
list of undo steps:

```ts title="6.0"
// The model runs inside the edit. The user sees a proposal first.
await segmentation.modifySegment(
  tumor,
  'set',
  ({ mask, dimensions, signal }) => runModel(mask, dimensions, signal),
  { viewport, preview: true }
);
```

If the user changes the mask while the model runs, the result is refused and
nothing is lost. See [Edit segments](./10-edit-segments.md) and
[Undo and previews](./11-undo-and-previews.md).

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

<BeforeAfter
title="PolySeg conversion time and WebAssembly memory"
aspectRatio="680 / 390"
beforeCaption="@icr/polyseg-wasm 0.4.0 took 2.44–13.6 s for body-outline conversions and left 1,229.75 MiB of WebAssembly memory allocated for a 512³ volume-to-surface conversion."
afterCaption="@cornerstonejs/polyseg-wasm completes the same conversions in 37–77 ms (66× to 314× faster), cuts updated contours in 3.2 ms (vs. 56 ms, 17.7× faster), and uses 16 MiB of WebAssembly memory."

> <BeforeAfter.Before>

![In 5.x (@icr/polyseg-wasm 0.4.0), warm median conversion times for a 482-contour body outline were 2.44 s (contours to surface), 3.67 s (surface to labelmap), 5.78 s (contours to labelmap via mesh), and 13.6 s (contours fill in worker), with 1,229.75 MiB WebAssembly memory for a 512-cubed volume-to-surface conversion.](./diagrams/polyseg-before-after-before.svg)

</BeforeAfter.Before>
<BeforeAfter.After>

![In 6.0 (@cornerstonejs/polyseg-wasm), the same conversions finish in 37 ms (66.1x), 43 ms (84.8x), 77 ms (75.5x), and 43 ms (314.1x), with 3.2 ms updated contour cuts (vs. 56 ms, 17.7x) and 16 MiB WebAssembly memory.](./diagrams/polyseg-before-after-after.svg)

</BeforeAfter.After>
</BeforeAfter>
