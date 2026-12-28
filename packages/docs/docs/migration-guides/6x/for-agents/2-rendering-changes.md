---
id: rendering-changes
title: Rendering changes
summary: Verify image rendering, appearance, volume sampling, events and viewport queries after the automated edits.
---

# Rendering changes

The [codemods](./3-api-map.md#what-the-codemods-handle) can update
settings and appearance calls. Check the resulting pixels, the selected
layer and the phase in each pane. [Why one planar viewport](../for-humans/2-planar-viewport.md).

Use this reference to check 6.0 against the same scenes in your 5.x
application. The generic viewports available as an option in 5.x are the
basis for 6.0. See [migrating viewports](./1-next-viewports-only.md) and
the [5.x API map](./3-api-map.md) for the calls to change.

The application chooses the display set and the plane: the acquisition
plane, a reformat, or several planes for MPR. How a planar viewport draws
is its own choice and no API reads it. In the acquisition plane it draws
the images as they are, or cuts the slice from the volume of the images,
with the same picture; a reformat and a slab are always cut from the
volume. Where a comparison depends on that choice, it says so in these
words.

Some examples type the event parameter to show its detail. For a DOM
listener in strict TypeScript, cast the listener to `EventListener` as in
the example apps.

## Automatic texture selection

In `'auto'` mode a single planar image usually needs a 2D texture.
A reconstructed plane is sampled in memory. WebGL draws the result,
or the CPU draws on a canvas when WebGL is unavailable. A slab can use
a 3D texture depending on [its depth and work estimate](#slab-texture-selection).
A volume with more than one component per voxel, such as an RGB volume,
is not sampled on the CPU: in `'auto'` and `'2d'` its reformats and slabs
use the 3D texture (`decideSliceOnCpu` in `PlanarRenderPathDecisionService.ts`).

For scalar images, WebGL now corrects for rounding of the projected image
corners during linear interpolation with 2D and 3D textures. With a 2D
texture, nearest sampling also uses the corrected pixel center. Linear
interpolation keeps fractional values until the window or colormap is
applied. These changes can affect pixels near sharp edges, especially in
small or rotated views and narrow windows. Labelmaps keep their own
sampling rules.

Use `viewport.getRenderPlan()` to inspect the result for each layer.
`reslice` is `'none'` for a source image, `'gather'` for a cut along
a voxel axis, `'resample'` for a different plane and `'texture3d'` when
the GPU samples the volume. Use `draw` to distinguish WebGL and Canvas.
See [the render plan](#the-render-plan).

- **A single plane uses less GPU memory.** Even a volume larger than the
  device's 3D texture limit can still display a slice.
- **The edge pixels of a slice can differ between the two GPU paths.** The
  GPU volume path leaves an edge pixel whose centre lies outside the volume
  with the background, and shows a pixel that the slice covers in part with
  a part of its value. The CPU slice, drawn on the GPU and on the canvas, clips a
  tilted slice at the pixel centre, and shows an edge pixel of a slice along
  a volume axis with the share of it that the slice covers (the CPU takes the
  4 samples of a 4x multisampled GPU picture, so a GPU without multisampling
  can differ from it there by one pixel).
- **Float data stays float on devices that cannot filter float textures.**
  A planar viewport can sample fractional PET values in memory when
  the device cannot filter a floating-point 3D texture. This fallback
  also applies to an explicit 3D texture request.
- **Tilted acquisitions keep their in-plane offset.** On a regular series
  with gantry tilt, the vector between adjacent image origins determines
  the volume's slice step. Use the grid's world and index transforms to
  locate a voxel. Use the [acquisition plane](#check-the-acquisition-grid)
  for camera orientation. The slice step can point in a different direction.
  A brush stroke now lands on the same anatomy in the source image and
  in a reconstruction.
- **Streaming CT frames can use less memory.** A 16-bit CT can declare a
  range wider than signed 16-bit values after rescaling. The DICOM loader
  can cache each integer frame that fits in `Int16Array` while the volume
  keeps its original `Float32Array` type for reads across frames.
  For a slope of 1 and a constant integer offset, a live texture can
  start with 16-bit storage during streaming. Cornerstone checks incoming
  values across phases and widens the texture if a frame or an edit
  needs more range or precision. A progressive frame whose current pixels
  fit can stay in the live 16-bit texture. A later frame with fractional or
  out-of-range values still widens it before upload. Fractional rescaling keeps floating-point
  precision. GPU savings depend on normalized 16-bit texture support.

### What the memory examples measure

The [human guide](../for-humans/3-dimension-groups.md#memory-no-texture-of-the-whole-volume)
compares 5.29.8 volume viewports with 6.0 planar viewports in `'auto'`
mode on the same synthetic inputs. We tracked WebGL texture allocations,
updates and deletions in Chrome 159 with SwiftShader on macOS. Each pane
measured 190 × 190 pixels. We counted the live image texels after rendering
and multiplied by the bytes per texel. These figures exclude CPU arrays,
lookup tables, render targets, driver overhead and other browser memory.

**Ten-pane PET/CT layout.** The CT held 512 × 512 × 311 samples and PET
held 144 × 144 × 311. This renderer used four bytes per texel for both.
We showed axial, sagittal and coronal views of CT, PET and fusion, plus
one coronal PET maximum intensity projection through a 400 mm slab.

- In 5.x, the panes shared one full CT and one full PET texture
  (**335.6 MiB**).
- In 6.0, the projection kept a full PET texture. For each modality of
  width `w`, the other panes used two `w × w` and four `w × 311`
  textures, including the fusion layers (**29.9 MiB** in total).

**One 4D pane.** We fixed the slice in a 20-phase study of 64 × 64 × 60
eight-bit samples per phase. We rendered group 10, reset the upload
counts, then rendered groups 11 through 15 in order.

- In 5.x, each change updated 60 planes of one 240 KiB texture.
  Five changes uploaded 300 planes.
- In 6.0, each change uploaded a single 4 KiB image. Five changes
  uploaded five planes.

The first comparison measures storage. The second also counts transfers.
For your viewer, check the actual texture formats and render plan.
A different texture mode, slab or layout can change both results.

### Check the acquisition grid

For an acquisition camera use
`utilities.getAcquisitionPlaneOrientation(volume).viewPlaneNormal`.
The third column of `volume.direction` gives the direction of the step
between slice origins. Keep that column for index-to-world calculations.
On a tilted CT the step can include sideways movement even though the
acquired planes are parallel.

Before offering automatic MPR or a slab, check
`utilities.isRegularVolumeGrid(imageIds)` for the images **in each phase**.
For example, origins that move sideways by 1 mm at every slice form a
regular tilted grid. A single slice that jumps sideways by 1 mm and then
returns breaks that grid. Cornerstone allows for position rounding up to
5% of the smaller in-plane pixel spacing, capped at 0.05 mm, and checks
the through-plane gaps separately.

If the check fails, keep the acquired frames for viewing, painting and
picking. For a mask stored as individual images, segmentation statistics
pair each mask with its referenced frame. Keep those frames in the cache.
An automatic reconstruction would put some pixels at the wrong world
positions. With an irregular lateral shift, mounting a plane that requires
reconstruction can fail. You can supply a volume already resampled onto a
valid grid. Keep labelmap geometry aligned with its own source.

A gap along a tilted acquisition is an uneven gap. An explicit MPR mount
can still use that series. A sideways jump off the acquisition line can
prevent the mount. Reopening the acquired images works even if an earlier
slab request could not run. An explicit slab on a new mount still has to
pass the geometry checks.

If the application already reconstructed a series, a matching labelmap
can follow that reconstruction. Each mask frame must map to exactly one
source image with the same plane and dimensions. The reconstructed view
reads and writes the original mask pixels. Opening a different series in
another pane leaves the acquired mask geometry alone. For a resampled
series with a different grid, supply a labelmap aligned to that grid.

`utilities.VoxelManager.worldToIndexContinuous` throws `RangeError` for
a singular grid, such as one with zero spacing. A sampler without a valid
inverse returns `NaN`. Check the grid before editing. Do not substitute
voxel zero for an unavailable position.

### Choose a texture mode

Leave `rendering.planar.textureMode` at `'auto'` for the usual viewer.
The device, available memory and the requested projection determine
the rendering path. `'2d'` requests a resliced texture and `'3d'` requests
a 3D texture. Both remain subject to device support and safe fallback.
The per-display-set option takes precedence. A CPU canvas requires no
WebGL texture. The texture mode and rendering backend control different
parts of the drawing process. Neither selects the brush's data.

```ts
import { setTextureMode } from '@cornerstonejs/core';

setTextureMode('auto');
await viewport.setDisplaySets({
  displaySetId,
  options: { textureMode: '3d' },
});
```

Omit `textureMode` on a mount to inherit the global preference. Check
`viewport.getRenderPlan()` to see what each layer actually uses.

### How the CPU cuts the slice of a volume

The rule follows the axes of the volume itself, the frame axis (the axis
along which the frames, the images of the series, are stacked) and the two
axes of a frame, whatever the orientation of the patient: an axial view of
a sagittal series is a plane across its frames, a sagittal view of it is its
acquisition plane.

- **The acquisition plane** (the view normal along the frame axis, on a
  frame) is the frame as the volume holds it: nothing is sampled and nothing
  is copied; the GPU uploads the array of the frame. While the volume loads,
  each arriving frame of the plane is shown the same way. One copy, a gather
  of the frame, is still made when the frame is seen from its back (its rows
  then run the other way) and when the frame is held in another array type
  than the volume's. A frame decoded at a lower resolution (a sub-resolution
  decode) is scaled to the grid once, when it arrives, and that copy is
  shown.
- **The two other planes of the grid** (the normal along one axis of a frame)
  are gathered from the frames, one row of the slice per frame: a row is a
  run of the frame (`TypedArray.set` of a part of it) where the plane runs
  along the rows of the frame, and a column of the frame where it runs along
  its columns. Only the rows of the frames that have arrived are gathered;
  the frames that have not are not read, and their rows hold zeros. While the
  volume loads, a frame that arrives changes its one row: that row is
  written, and only that row of the texture is uploaded.
- **A plane none of whose frames has arrived** (the mount of a pane before
  the first frame of a streaming volume, or a plane whose frames come later)
  is not read, nothing is allocated for it and nothing is uploaded: the layer
  shows nothing, only the background of the pane, until the first frame of
  the plane arrives, which is drawn at the next animation frame. The pane
  reports its render and fires its events as before (`IMAGE_RENDERED`,
  `NEW_IMAGE`, `DISPLAY_SETS_CHANGED`, `CAMERA_MODIFIED`), and its camera is
  the same. 5.x showed a slice of zeros through the
  window of the layer there, a grey square for a CT. This holds for the GPU
  backend; the CPU backend draws a volume once it holds a frame, and draws
  zeros for the frames that have not arrived.
- **The first frame of such a plane only uploads its slice**: after the
  first picture of the pane, in a task of background priority, the engine
  draws the pane once into its WebGL context, without showing it and without
  an event, with each layer that has no slice yet as an image of one texel
  that covers no pixel. vtk.js then compiles the programs of the layers,
  makes their colour and opacity textures and, for a translucent overlay, the
  buffers of its pass, which it did in the frame of the first slice before.
  A first frame that comes before that task builds them in its own frame,
  as before. The update of a load and the render that it asks for are one
  animation frame (the engine runs the update at the start of its frame),
  where the render came one frame after the update before; this holds for the
  volume slice path of the 3D texture too. A layer of this path that has no
  opacity ramp has an opacity function of 1
  (`actor.getProperty().getScalarOpacity(0)`), where it had none: vtk.js
  keeps one opacity texture per function, and made a new one at every slice
  of a layer with none. The pixels are the same.
- **NEAREST and LINEAR give the same values on the grid**: the interpolation
  type does not choose another path for these planes; the GPU filters the
  texture when it enlarges it.
- **An overlay on another volume's plane** (a PET over a CT) keeps its own
  grid in its plane, as a texture that the GPU scales; along the normal it is
  the mix of its two planes of voxels on either side of the plane (LINEAR) or
  the nearest one (NEAREST), a mix of two gathered planes.
- **Only an oblique plane, a volume whose axes do not follow the view, or a
  slab** goes through the general sampler (`utilities.sampleVolumeSlice`).

What this costs for one 512 x 512 x 135 CT: the acquisition plane copies 0
bytes per arriving frame and reads its 262,144 values once for their range;
a sagittal or coronal plane writes and uploads 1 kB (one row of 512 values)
per arriving frame, where it gathered and uploaded the whole 512 x 135 slice
at each update before; a pane mounted before the first frame reads and
allocates nothing, where it allocated, wrote and uploaded a slice of zeros
(1 MB for the axial plane). In the ten panes of OHIF's TMTV layout (a page
bundled as OHIF bundles Cornerstone, Apple M2 Ultra), the first content of
the CT panes comes 104 ms after the mounts (134 ms when the first slice still
built them, 65 ms in 5.18.3, which builds its 3D textures and programs in its
mounts and shows its first picture 16 ms later), 22 ms after the first CT
frame (54 ms).

### The WebAssembly module of the CPU sampler

Core embeds an 8,048-byte WebAssembly SIMD module as base64 text in
`utilities/resliceWasm.generated.ts`, so it is part of the core build: there
is no `.wasm` file to copy and `wasmBasePath` plays no part. It runs in the
default planar path, not only on the CPU backend: under `textureMode: 'auto'`
a view of a volume without a slab is sampled on the CPU and drawn as a 2D
texture, and `utilities.sampleVolumeSlice` uses it too. Core compiles it on
first use, once per page or worker, and keeps a failure without retrying.
Under a Content-Security-Policy the compile needs `'wasm-unsafe-eval'` in
`script-src`; that keyword allows WebAssembly only, not JavaScript `eval`.
Without it, or without WebAssembly SIMD (Safari before 16.4), the typed-array
JavaScript path gives the same values. It can be slower for interpolated
planes and maximum intensity projections sampled on the CPU.
The browser then reports one CSP violation (`blockedURI`
`'wasm-eval'`), and Cornerstone logs nothing. No setting turns the module
off. It reserves 640 KiB of memory on first use, for the life of the page.
For tilted planes with aligned rows, SIMD supports Int16, Uint16 and
Float32 data. Oblique slabs can project two or four layers in one pass
while preserving the original order and double-precision accumulation.
Wide rows with constant borders reuse the result at each edge until a
layer exposes more detail. A Float32 source row with a NaN, infinity or
negative zero switches the sampler back to JavaScript to preserve
interpolation and ties.

For straight coronal minimum and maximum projections, the sampler can
copy contiguous integer rows as one block and reduce them in pairs.
Partial rows, gaps and blocks larger than the existing scratch buffer
keep the row-by-row path.

`packages/core/wasm/reslice/build.mjs` rebuilds it from `reslice.cpp` in a
pinned Docker image, and CI checks that the committed module matches the
source. Run `pnpm bench:reslice` at the repository root to measure the
sampler with SIMD available and under a policy that blocks WebAssembly.
The benchmark checks the output pixels and intensity range in both modes.
Use `pnpm bench:reslice thick-max thick-min thick-mean thick-sum` to compare
the four projection modes on the same 50 mm slab.

## A volume slice sits on a slice centre

A planar viewport moves through a volume in whole slices: steps of the spacing
along the view normal, for any orientation. A jump to a world point shows the
slice closest to that point. This holds for `setViewReference` with a
`cameraFocalPoint`, for a scroll and for a crosshair drag.

A legacy volume viewport put its camera on the exact point and sampled the
volume there, between two slices. So in 6.0 the focal point read back after a
jump can differ from the requested point by up to half a slice spacing. A
point asked at 29.97 slices shows slice 30, and the picture is that slice, not
a mix of two.

Code that compares the camera focal point with the point it asked for should
allow half a slice spacing, or keep the point itself.

On an oblique view a jump with `setViewReference({ cameraFocalPoint })` stays
on the point, between two slices: the focal point read back is the point.
`viewport.scroll(0)` after the jump moves the view onto the closest slice, as
the legacy helpers did with `scroll(0)` after `setCamera`.

`WorldCrosshairTool` does the second. It keeps one world point for a tool
group, which no camera owns. Each linked viewport shows its closest slice, and
the marker counts as off the slice only beyond half the slice spacing.
`SliceIntersectionTool` draws the lines of the other planes, and moves, turns
and thickens them. Together they are the crosshair for the next viewports.

`CrosshairsTool` still works on the planar viewports of an MPR layout. It moves
through the slices, with its centre on a slice centre. Its rotation handles
turn the planes of the other viewports about the centre, through the
orientation of the view state, and a pixel keeps its size in mm. Its slab
handles set `slabThickness` in the appearance of the other viewports, and
the slab lines show it. With `autoPan` it pans a viewport whose centre would
leave the canvas. Against the legacy volume viewport:

- A slab of the handles is a maximum intensity projection, as before, or
  what the configuration `slabThicknessBlendMode` names. A display set whose
  appearance names a `blendMode` keeps it, where the legacy tool replaced
  it. When the slab goes, so does the blend mode that the tool gave.
- The handles mark the two faces of the slab. A 10 mm slab reaches 5 mm
  on either side of the plane. Check saved widths against the intended
  physical depth when migrating from the legacy volume renderer.
  See [Slabs and scrolling](#slabs-and-scrolling).
- By default every display set of the viewport gets the slab, as every volume
  did. `filterActorUIDsToSetSlabThickness` limits it to the display sets it
  names, by display set id or by volume id.
- After a turn the centre is worked out from the view references, and a view
  reference puts a turned plane on its closest slice. So the centre can move
  by up to half a slice spacing.
- `resetCrosshairs` resets the views and takes the slabs back to none, as
  before.

## The slice grid of a volume view

The slices of a view of a volume lie on one grid along the view normal: the
scroll, the snap, the reported index, `getNumberOfSlices()`, the default
slice, a view reference and the cut of a surface all use it. The
[volume slice navigation specification](../../../specs/core/volume-slice-navigation/implementation.md)
defines it. In short, with `n` the view normal and `min` and `max` the
smallest and the largest projection of the centres of the corner voxels:

- the step `s` is the thickness of one voxel along `n` (the default of
  `rendering.sliceStepMeasure`, `'l1'`);
- the view has `M + 1` slices, `M = round((max - min) / s)`;
- slice `k` lies at `start + k * s`, `start = min + (max - min - M * s) / 2`,
  so the grid is centred on the volume;
- an oblique view whose slices would pass between voxels that way, such as one
  turned by 45 degrees, has them elsewhere, by at most half a step, and can
  have one slice more or less;
- a view that asks for no slice opens on slice `floor((M + 1) / 2)`, the
  middle slice counted along the view.

So a one-step traversal shows each voxel on exactly one slice, in every
orientation, and a brush fill on one oblique slice no longer shows on the
next and the previous slice
([#2912](https://github.com/cornerstonejs/cornerstone3D/issues/2912)).

What changes for an application:

- **A view along a volume axis keeps its slices.** An axial, sagittal or
  coronal view of an axial series has one slice for each plane of voxels, at
  the voxel centres, as before: the positions and `getNumberOfSlices()` do
  not change.
- **A view with an even number of slices opens one slice further, where its
  normal points against the volume axis.** The default slice is
  `floor(N / 2)` in view order, where the 5.x
  `resetCamera` took `floor(N / 2)` in volume order. A coronal view of a
  512 x 512 x N axial CT (normal `[0, -1, 0]`) opens on index 256, at
  `j = 255`, where it opened on index 255 (`j = 256`); an axial view of an
  even number of slices (normal `[0, 0, -1]`) and the acquisition view of an
  even count move the same way. A sagittal view and every view of an odd
  count open where they did. The OHIF `'middle'` preset and the default now
  agree.

  ```ts
  // A coronal view of 512 slices opens on 256 in view order.
  const middle = Math.floor(viewport.getNumberOfSlices() / 2);
  viewport.getCurrentImageIdIndex() === middle; // true after a mount
  ```

- **A reset keeps the slice.** The 5.x `resetCamera()` of a volume viewport
  also went back to the middle slice. `resetViewState()` and `reset()` stay on
  the slice on display. For a Reset button that goes back, move the view too:

  ```ts
  viewport.resetViewState();
  await viewport.setImageIdIndex(Math.floor(viewport.getNumberOfSlices() / 2));
  ```

- **An oblique view has fewer slices, on another grid.** The step was the
  length of the projected spacing (`'l2'`), which is shorter than one voxel
  for an oblique normal; the step is now the voxel thickness. A view tilted by
  45 degrees between two axes of 1 mm has a step of 1.41 mm where it had 1 mm,
  so about 30 % fewer slices, and its slices lie where each voxel shows on one
  of them. A slice index of an oblique view that an application stored names
  another position now. Store a view reference with its point instead
  (`viewport.getViewReference()`, which has `cameraFocalPoint` and
  `viewPlaneNormal`), and give it to `setViewReference` later. To convert a
  stored index `k` of the old grid, take its point `min + k * l2` along the
  normal, with `l2 = utilities.getSpacingInNormalDirection(volume, normal)`
  and `min` the smallest projection of the corner voxel centres, and go to
  that point:

  ```ts
  // Before: an index stored for an oblique view
  viewport.setImageIdIndex(storedIndex);

  // After: a point stored for the view
  viewport.setViewReference({
    FrameOfReferenceUID: viewport.getFrameOfReferenceUID(),
    viewPlaneNormal: stored.viewPlaneNormal,
    cameraFocalPoint: stored.cameraFocalPoint,
  });
  ```

- **`rendering.sliceStepMeasure` is `'l1'` by default.** `'l1'` steps by the
  thickness of one voxel along the normal; `'l2'` by the length of the
  projected spacing, the step of 5.x. Both give the same
  slices along a volume axis. `'l2'` stays an option: an oblique view then
  has the old count and step, on the centred grid, and two adjacent oblique
  slices show some of the same voxels.

  ```ts
  init({ rendering: { sliceStepMeasure: 'l2' } }); // the step of 5.x
  ```

- **`utilities.snapFocalPointToSlice` snaps to the centred grid** of the range
  and the step it is given: for a range that is not a whole number of steps
  its first frame lies `(range - M * step) / 2` past `min`, where it lay at
  `min`. `scrollSlabs` and the scroll by another volume step on that grid.
- **`utilities.getTargetVolumeAndSpacingInNormalDir` gives the voxel
  thickness** along an oblique normal, so an annotation of the tools shows on
  an oblique slice when it lies within half a voxel thickness of it, one
  slice only.
- **`getSlicesClippingPlanes` gives one entry for each slice of the grid,**
  so the cut of a surface (a contour segmentation on an MPR view) is the cut
  of the slice on display, also for an oblique view.
- **`utilities.getVolumeSliceGrid` gives the grid of a view before a
  mount.** For a volume (`volumeId` of a volume in the cache, or `imageIds`,
  whose `imagePlaneModule` metadata gives the geometry: no pixel is loaded)
  and an orientation (`ACQUISITION`, `AXIAL`, `SAGITTAL`, `CORONAL` or view
  vectors) it gives `numberOfSlices`, `step`, `defaultSliceIndex`,
  `defaultSliceWorldPoint`, `viewPlaneNormal`, `viewUp`,
  `getSliceWorldPoint(k)`, `getSliceIndex(point)` and
  `getViewReference(k)`. It runs the slice basis and the grid of the
  viewport, so its answers are what a viewport reports after a mount with no
  start: `getNumberOfSlices()`, `getSliceIndex()`, the camera focal point.
  `getViewReference(k)` names the point and the plane of slice k and no
  volume or slice index, so a mount of any volume of the frame of reference
  takes it as `initialViewReference` and starts on its slice nearest to that
  point. The grid and the slice step were internal before (no public way to
  know them before a mount).

  ```ts
  const grid = utilities.getVolumeSliceGrid({
    volumeId: ctVolumeId,
    orientation: Enums.OrientationAxis.CORONAL,
  });

  grid.numberOfSlices; // 512 for a 512 x 512 x N axial CT
  grid.defaultSliceIndex; // 256
  ```

### A series tilted less than half a slice

A request for a standard orientation (`OrientationAxis.AXIAL`, `SAGITTAL` or
`CORONAL`) shows the acquired images when the series is tilted from that
orientation so little that the plane of an image moves by less than half a
slice across the image (`utilities.isAcquisitionPlaneNormal` on the frame
geometry: rows, columns, the pixel spacing, `spacingBetweenSlices` or
`sliceThickness`). A larger tilt, such as
a sagittal MR tilted by 13 degrees, shows the true axis, reformatted, as
before and as the legacy volume viewport did. Images that cannot form a
volume stay on the image path for any standard orientation. To see the
acquired images of a tilted series, ask for `OrientationAxis.ACQUISITION` or
give no orientation.

## Orientation of a volume

- **A requested axis is the true axis.** A viewport asked for `AXIAL`,
  `SAGITTAL` or `CORONAL` shows that plane, also on a series that was acquired
  tilted, as the legacy volume viewport does. `ACQUISITION` shows the plane of
  the acquisition. The next viewport of 5.x opened a tilted series on its
  acquisition plane when the closest axis was asked for. A series that is not
  tilted is not affected: there the axis is a slice of the acquisition.
- **A requested axis has the camera of its name.** `AXIAL`, `SAGITTAL` or
  `CORONAL` at the mount of a volume gives the camera of `MPR_CAMERA_VALUES`,
  also on a series whose images face another way (rows or columns that run
  against the patient axis, slices in the other direction), as the legacy
  volume viewport does. The next viewport of 5.x gave the acquisition camera
  when the axis was the axis of the acquisition, so such a series showed
  mirrored or turned. `getViewState().orientation` keeps the requested
  name even when the planes coincide. For example, save an axial CT view
  and reuse its orientation on a sagittally acquired MR. `AXIAL` still
  opens an axial plane. `ACQUISITION` opens a sagittal plane. Setting the
  orientation on mount and setting it later have the same result.
- **A planar viewport without an orientation opens a volume in its
  acquisition plane.** A legacy `ORTHOGRAPHIC` viewport without options opened
  in `AXIAL`. Pass the orientation in `defaultOptions` or in the options of
  `setDisplaySets`.
- **The reformat names work in three places.** `axial_reformat`,
  `sagittal_reformat`, `coronal_reformat` and `reformat` give the same view
  in the options of a viewport or of a display set, in `setOrientation` and
  in `setViewState({ orientation })`. A name stands for the axes of the
  images, matched to the patient axis of the name. `reformat` takes the
  patient axis closest to the view on display, or closest to the acquisition
  when it comes with the mount. The view state does not keep the name:
  `getViewState().orientation` gives the view vectors that it stands for.
- **Give both vectors to `setOrientation`.** `setOrientation(input)` is
  `setViewState({ orientation: input })`, so
  `setOrientation({ viewPlaneNormal, viewUp })` and
  `setViewState({ orientation: { viewPlaneNormal, viewUp } })` give the same
  view. No rule fills in or corrects a view up. Without a `viewUp` the view
  takes the view up of the acquisition. The legacy viewport kept the current
  view up when that was orthogonal to the new normal, and otherwise took
  `[0, 0, 1]` for a normal along x or y and `[0, -1, 0]` for a normal along
  z. A `viewUp` that is not orthogonal to the normal throws. The legacy
  viewport made it orthogonal.
- **`setOrientation` keeps the point in view, the pan and the zoom.** The
  legacy volume viewport resets its camera on `setOrientation` and shows the
  middle of the volume. `resetViewState()` goes back to the orientation of the
  viewport options. The zoom that stays is a factor of the fit, and the fit
  is worked out for the new orientation, so the picture can change its size
  on the screen: an oblique view can show smaller than on the legacy
  viewport, with the background at its sides. Set the zoom again after the
  turn for another size.
- **A turn lands on a slice.** A named orientation, or vectors along a voxel
  axis, moves the point in view onto the closest slice, by up to half a
  slice. So contours and other findings of that slice show at once. Vectors
  between the axes keep the point, because a rotation tool turns about it in
  small steps. A view state or a reference that names a point keeps it.
- **A reference without an up direction uses the standard view.** A finding
  from an SR often has only a `planeRestriction`. The jump shows the axial,
  sagittal or coronal view closest to that plane. The drawn line never
  becomes the up direction, so the picture is not mirrored.
- **A legacy `setCamera({ viewPlaneNormal, viewUp })` kept the camera
  position** and moved the focal point, so the cut moved too.
  `setViewState({ orientation })` keeps the point in view, so on a thin
  volume the two show cuts that are slices apart.
- **A stack that is asked for another plane moves to its volume.** A
  display set mounted with no orientation, or `ACQUISITION`, shows as a stack
  in the plane of its images, with or without a `volumeId`. Mounted with
  another orientation, the viewport shows the images as a volume when they
  form one, and the mount throws when they do not. After the mount,
  `setOrientation` and `setViewState({ orientation })` with an orientation
  that is not the plane of the images move the stack to the volume of its
  images in place, and the pane draws the new plane when
  the volume is mounted. On images that form no regular grid they change
  nothing and do not throw, the view state keeps its orientation, and the
  viewport warns once. `canRenderOrientation(orientation)` tells before the
  call: for a mounted stack it is true for the plane of its images, and for
  another orientation when its images form a regular grid.
- **A flip is a flag of the view state.** The legacy volume viewport flipped
  by moving its camera to the other side of the slice, so its view plane
  normal turned around. A next viewport keeps `flipHorizontal` and
  `flipVertical` in the view state and mirrors the picture.
- **A flip comes before the rotation, as on the legacy viewports.** A view
  with a rotation and a flip shows the image flipped, then turned by the
  rotation, clockwise on the screen. So
  `setViewState({ rotation: 30, flipHorizontal: true })` gives the view up
  `[0.5, -0.866, 0]` of the legacy
  `setViewPresentation({ rotation: 30, flipHorizontal: true })` on an axial
  view, and reads back rotation 30. A flip written alone, by `setViewState`
  or by `viewportProjection.withFraming`, mirrors the picture on the
  screen, as the legacy `flip`, `setCamera` and `setViewPresentation` did:
  on a turned view the rotation becomes 360 minus the rotation for each flip
  that changes, so rotation 30 and then `flipHorizontal: true` reads
  rotation 330. In 5.x a next viewport turned first and flipped after, and
  kept the rotation on a flip: a view state with a rotation and one flip now
  shows the picture turned the other way. To show such a stored view state
  as 5.x did, write `360 - rotation` with it.

## Slabs and scrolling

### Slab texture selection

With `textureMode: 'auto'`, a projection up to 10 mm deep uses CPU
sampling when its estimated work fits the budget. A deeper or more
expensive projection can use a 3D texture. Both paths use the requested
physical depth. The same rule applies when a reader drags the Crosshairs
handles or an application changes the slab.

```ts
viewport.setDisplaySetAppearance(displaySetId, {
  blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
  slabThickness: 5,
});

const [layer] = viewport.getRenderPlan();
// 6.0: { reslice: 'gather', slab: 5, draw: 'webgl' } on a plane of the voxel
//   grid ('resample' on an oblique plane), no reason, and no 3D texture.
```

- **Configure the two limits together.** `rendering.planar.cpuSlab` has
  `maxThicknessMm` (default 10) and `maxVoxelSamples` (default 25 million).
  The renderer estimates the number of samples for each principal plane
  and keeps the largest estimate. For an oblique cut it also checks the
  sampling step along the ray and the larger of the native and screen
  grids. Rotating or resizing a view can put the slab over budget. In that
  case the render plan can report `reason: 'slabWork'`. To prefer a 3D
  texture for every projection and a 2D texture for single planes, set
  `maxThicknessMm` to zero.

  ```ts
  init({ rendering: { planar: { cpuSlab: { maxThicknessMm: 0 } } } });
  ```

- **What they trade.** A slab on the CPU holds no 3D texture (135 MB for a
  512 x 512 x 135 CT, 600 MB for a 512 x 512 x 600 one, and the same again in
  the memory of the machine on a software rasterizer) and shows its first
  frame sooner, most of all on a large volume. On a device with a GPU each
  frame of it costs more than a frame of the 3D texture, which draws any slab
  in about 1.5 ms. Without a GPU (SwiftShader) the CPU slab is the faster
  path. A larger `maxThicknessMm` keeps more slabs off the GPU memory at the
  cost of frame time; a smaller one the other way round.
- **The full slab is the picture of every frame** on a plane of the voxel
  grid (the axial, sagittal and coronal planes of a volume that is not
  rotated, also the plane of the images): it is the maximum, minimum or mean
  of planes gathered from the frames, sampled at once, with no coarse preview
  first. On an oblique plane a sampler made for slabs samples it; a slab of
  more than 1 million voxel samples there shows a coarse slab while the view
  moves and the full slab within about 100 ms at rest. As for a plain slice
  of a coloured layer, a maximum or minimum slab with linear interpolation is
  sampled once more on the screen grid 100 ms after the view rests, one
  sample per screen pixel as the 3D texture takes them.
- **CPU and WebGL share one sampling rule.** Sample the central plane
  and symmetric pairs out to the two physical faces. Use the volume's
  world-to-index transform to choose a step along the ray. On an oblique
  plane the fastest moving index advances at most one eighth of a voxel
  between samples. This keeps thin bright structures in the projection
  even with anisotropic spacing or tilt. Keep a sub-voxel slab on the
  central plane. For both a plain image slice and a slab, nearest
  interpolation chooses the lower voxel index at an exact tie on the CPU
  and GPU. Labelmap sampling is unchanged. A sample outside the volume
  does not shift the remaining positions. The step used for scrolling is a
  separate setting.
- **A slab shows everything in its depth, on a tilted plane too.** Each pixel
  is the projection of the voxels on its ray within half the thickness on each
  side of the plane, for a source, a fused layer and a labelmap. The central
  plane itself can lie beside the volume there: a pixel is empty only when that
  part of its ray misses the volume. An average and a sum count the samples
  inside the volume only. `utilities.sampleVolumeSlice` follows the same rule
  and gives its `outsideValue` only to a ray that misses the volume. The 6.0
  betas up to beta.33 and the opt-in `PLANAR_NEXT` viewport of 5.x left out the
  sides of a tilted slab, up to 44% of a full depth maximum at 45 degrees. The
  5.x volume viewport drew them.
- **Check saved widths.** Negative, infinite and NaN thicknesses raise
  `RangeError`. The endpoints represent half the requested thickness
  on each side. Large finite requests stay bounded by available data.
  Changing paths at the work or thickness limit preserves the sample
  positions. Releasing the larger texture at rest uses the same rule.
- **The render plan says how the slab is read.** A slab on the CPU has
  `reslice: 'gather'` on a plane of the voxel grid, also in the plane of the
  images and
  `'resample'` on any other plane, with `slab` in mm and `draw: 'webgl'`. A
  slab of the 3D texture has `reslice: 'texture3d'` and `reason: 'slab'` (or
  `'slabWork'`). One `RENDER_PLAN_CHANGED` fires when a slab crosses
  `maxThicknessMm`.
- **A slab handle dragged over the threshold mounts the 3D texture once.**
  Once a pane draws a slab from the 3D texture, changing the plane,
  thickness or blend keeps the texture for one second after the last
  change. Rotating through a cardinal axis therefore avoids repeated
  uploads. After that second, a slab that the CPU can compute frees it. A slab turned off leaves the 3D texture at once. So dragging a slab
  handle from 2 mm to 20 mm and back draws every step, mounts the 3D texture
  once, and frees it when the drag ends under the threshold.
- With `textureMode: '3d'` the renderer can use the 3D texture even for
  a thin slab. In code that checks the render plan, replace the old
  reason `'sliceFirstOff'` with `'texture3d'`. Check `reslice` for the
  actual sampling path. With `textureMode: '2d'` it computes the projection before
  upload. Without WebGL, or where the 3D path would lose precision or
  exceed the device limit, the layer can use CPU sampling.
- **A 4D volume:** the slab is of the dimension group that the viewport
  shows.

- **Projection modes.** Use `MAXIMUM_INTENSITY_BLEND`,
  `MINIMUM_INTENSITY_BLEND`, `AVERAGE_INTENSITY_BLEND` or
  `ADDITIVE_INTENSITY_BLEND` for maximum, minimum, average or sum.
  Clearing a previous maximum or minimum restores the average.
- **A slab with the composite blend mode draws as an average.** The legacy
  volume viewport casts rays through the slab, so voxels in front hide what
  lies behind them.
- **Scrolling by slabs is an option.** `viewport.scroll(1)` on a legacy volume
  viewport with a slab steps by the slab thickness. On a planar viewport it
  steps by one slice. Pass `scrollSlabs: true` to `utilities.scroll` or to
  `viewport.scroll(delta, { scrollSlabs: true })` to step by the slab.
  `getCurrentImageIdIndex()` and `getNumberOfSlices()` take no arguments and
  count slices. No member counts the slab steps; the detail of
  `SCROLL_OUT_OF_BOUNDS` does (see
  [Scroll and its event](#scroll-and-its-event)).
- **A labelmap follows the slab, a contour stays on its slice.** In a thick
  slab or a MIP view a labelmap shows across the slab thickness. A contour of
  a segmentation shows on its own slice only, at the centre of the slab: it
  is kept within half a slice spacing of the centre plane, whatever the slab
  thickness. Both as in 5.x. To see the structures of every slice of a slab,
  show the segmentation as a labelmap in that viewport.
- **A slab is set for each display set.** `slabThickness` and `blendMode` are
  keys of the appearance of one display set. The legacy `setSlabThickness`
  set all actors. A change of `slabThickness` fires
  `DISPLAY_SET_APPEARANCE_CHANGED` with `slabThickness` in `changedKeys`, and
  no `CAMERA_MODIFIED`, where the legacy member fired `CAMERA_MODIFIED`. No
  appearance change fires a camera event.
- **Slab thickness is the full distance in millimetres.** A 10 mm slab
  extends 5 mm on either side of its plane in both WebGL and Canvas.
  The crosshair handles mark these boundaries. Brushes and new area
  annotations read the same depth from `planeRestriction.referencePlaneThickness`.
  Use `utilities.getViewSlabDepthOfViewport(viewport)` from tools to
  read it. A 5.x application that stored a distance from the centre to
  one face must double that distance when migrating saved settings.
  For example, the 5.29.5 volume call `setSlabThickness(10)` reached
  10 mm on each side. Set `slabThickness: 20` for that same depth in 6.0.
  Keep values that already express the full width.
- **A slab is the step of `getTargetVolumeAndSpacingInNormalDir`.** With a
  `volumeId` and `useSlabThickness`, the step that
  `utilities.getTargetVolumeAndSpacingInNormalDir` gives is the
  `slabThickness` of the appearance of the source display set, as the
  legacy `getProperties().slabThickness` was. In 5.x a next viewport gave the
  spacing of the volume. Without a `volumeId` (`targetId` undefined), the
  volume is still the one with the finest spacing, and `useSlabThickness`
  gives the slab as well. In 5.x that call gave the spacing of the volume on
  every viewport, the legacy volume viewport too.
- **An average slab shows in the fidelity.** An average slab in the
  appearance of the source display set sets the display resolution of
  `getFidelityState()` along the view normal to the slab thickness, as the
  slab of the legacy volume viewport did: a reduction along the normal that
  the slab averages away is not reported. A maximum or minimum intensity slab
  picks one sample and changes nothing. In 5.x a next viewport left the slab
  out.
- **`loop` wraps a volume too.**
  `utilities.scroll(viewport, { delta, loop: true })` wraps at both ends in
  every plane. The legacy volume viewport ignored `loop`.
  `StackScrollTool` passes its `loop` configuration on, so a tool that is set
  to loop wraps a volume too.
- **A volume too large for a 3D texture draws its slabs on the CPU.**
  Check the layer's `reason` in `viewport.getRenderPlan()`. The value
  `'textureSize'` means a dimension exceeds the device limit.
  `'textureFailed'` means the 3D texture failed, and `'floatFilter'`
  means the device cannot filter the required floating-point texture.
  The CPU samples the same physical depth in each case, even if WebGL
  draws the resulting 2D image.
- **Large slabs can use a coarser grid.** While the renderer computes a
  large slab it can display a lower-resolution projection. If the CPU
  would need more than 200 million voxel samples, it reduces the number
  of pixels in the plane and reports `reason: 'slabTooLarge'`. The
  depth and the spacing between samples along each ray stay the same.

  ```ts
  viewport.setDisplaySetAppearance(displaySetId, {
    blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
    slabThickness: 30,
  });
  // 6.0: a coarse slab at once, then the slab; over the limit a coarser
  // slab, still 'slabTooLarge'.
  const [layer] = viewport.getRenderPlan();
  ```

- **`jumpToSlice` with a `volumeId` counts the slices of that volume.**
  `utilities.jumpToSlice(element, { imageIndex, volumeId })`, with the id of
  another volume that the viewport shows, such as the PET of a fusion, goes to slice
  `imageIndex` of that volume along the view, and clips the index to its
  slices. In 5.x the index counted the slices of the source volume while
  each step went by the spacing of the named volume, so the jump landed
  elsewhere.

## Scroll and its event

- **One scroll.** `utilities.scroll(viewport, options)`,
  `viewport.scroll(delta, options)` of a planar viewport and
  `viewport.scroll(delta, debounceLoading, loop)` of a video viewport go
  through one function, so one request gives the same position and the same
  event by each of them. A planar viewport takes the options of
  `utilities.scroll`, including `loop`, `scrollSlabs` and `volumeId`.
- **`SCROLL_OUT_OF_BOUNDS` fires when a scroll stops at an end.** A scroll
  without `loop` that stops at the first or the last position, short of the
  position it asked for, fires it once on the element of the viewport and
  once on `eventTarget`, after the viewport moved. A position is an image of
  a stack, a slice of a volume along the view in any orientation, a slab with
  `scrollSlabs` while the source has one, a slice of the volume that
  `volumeId` names, or a frame of a video, which a step of its `scrollStep`
  moves by. An event of the core does not bubble: a listener added on the
  element and a listener added on `eventTarget` both hear it, so a 5.x
  listener on `eventTarget` keeps working once its event has the new name.
  `StackScrollTool`, cine and `utilities.jumpToSlice` scroll through the same
  function; cine and a jump never ask past an end, so they fire nothing.
- **Nothing fires for a scroll inside the range, or with `loop`.** With
  `loop` the scroll wraps around. `CAMERA_MODIFIED` fires when a position is
  asked for and `NEW_IMAGE` when it shows. A viewport of one position, a
  stack of one image or a volume of one slice, fires `SCROLL_OUT_OF_BOUNDS`
  on each scroll.
- **The detail** has `viewportId`, `renderingEngineId`, `displaySetId`,
  `volumeId`, `sliceIndex`, `numberOfSlices`, `delta`, `direction` and
  `imageId`. `sliceIndex` is the position the scroll stopped at, `0` or
  `numberOfSlices - 1`, counted in the positions above, with the names of the
  detail of `NEW_IMAGE`.
  `delta` is the delta asked for, `direction` is `-1` toward the first
  position and `1` toward the last. `displaySetId` is the source display set.
  `volumeId` is the volume of the steps where the viewport cuts the slice
  from a volume: the `volumeId` of the scroll, else the volume on display. `imageId` is the image on display,
  undefined for an oblique cut or a reformat.
- **What 5.x did.** `STACK_SCROLL_OUT_OF_BOUNDS` fired on
  `eventTarget` from `utilities.scroll` on a stack viewport and on a video, with
  `loop` too, before the scroll, with `{ imageIdIndex, direction }`: the
  image before the scroll and the delta. On a volume viewport `utilities.scroll`
  fired `VOLUME_VIEWPORT_SCROLL` after each scroll, and
  `VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS` in its place past an end in the
  acquisition plane only, with `volumeId`, `viewport`, `delta`,
  `desiredStepIndex`, `currentStepIndex`, `numScrollSteps` and
  `currentImageId`. A volume of one slice fired nothing, and
  `viewport.scroll` fired nothing.
- **A video scroll lands on a frame.** A video viewport pauses and goes to
  the frame `delta` steps away; with `loop` it wraps by frames.
- **A fast scroll loads the image where the user stops first.** This is for a
  stack whose images are not loaded yet. While two images are on their way, the
  next one waits until one of them is there or has failed, and 40 ms at most.
  If the user has gone on by then, the image is not loaded. So a fast drag over
  a slow link loads the first images, a few that it passes and the last one. On
  a fast link the pictures follow the hand, also when one image is late. An
  image that is loaded shows at once.
  Each viewport waits for its own images only. It does so for every way to go
  to an image: `scroll`, `utilities.jumpToSlice`, `setImageIdIndex`, a view
  reference, a view state and a linked viewport. In 5.x the `scroll()` of a
  stack viewport waited 40 ms before each image that was not loaded, also
  before the first one, and `setImageIdIndex` did not wait.
- **The promise of an image that passed by resolves too**, with the ID of that
  image, although it was not loaded. `getCurrentImageId()` names the image on
  display. The image loads when the user comes back to it, or before that by a
  prefetch, such as `utilities.stackContextPrefetch` of the tools.
- **There is no setting for this wait.** `debounceIfNotLoaded` is gone from the
  configuration of `StackScrollTool`. `debounceLoading` of `utilities.scroll`
  and `utilities.jumpToSlice` changes nothing on a viewport of Cornerstone3D.
  Only a viewport that the application registered, and that scrolls itself,
  gets it, as the second argument of its `scroll()`.

In 5.x, the application could listen for a stack-specific event.

```ts
eventTarget.addEventListener(
  Enums.Events.STACK_SCROLL_OUT_OF_BOUNDS,
  (evt: Types.EventTypes.StackScrollOutOfBoundsEvent) => {
    if (evt.detail.direction > 0) {
      showNextSeries();
    }
  }
);
eventTarget.addEventListener(
  Enums.Events.VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS,
  (evt: Types.EventTypes.VolumeScrollOutOfBoundsEvent) => {
    const { viewport, currentStepIndex, numScrollSteps } = evt.detail;

    loadMoreSlices(viewport.id, currentStepIndex === numScrollSteps);
  }
);
```

After, in 6.0:

```ts
eventTarget.addEventListener(
  Enums.Events.SCROLL_OUT_OF_BOUNDS,
  (evt: Types.EventTypes.ScrollOutOfBoundsEvent) => {
    const { viewportId, sliceIndex, numberOfSlices, direction } = evt.detail;

    if (direction > 0) {
      showNextSeries();
    }

    loadMoreSlices(viewportId, sliceIndex === numberOfSlices - 1);
  }
);
```

## Sharpening and smoothing

- **`sharpening` and `smoothing` are keys of the appearance** of the source
  display set of a planar or a 3D viewport, with the numbers that the legacy
  `setProperties` takes:
  `viewport.setDisplaySetAppearance(displaySetId, { sharpening: 1 })`. The
  picture is the picture of the legacy viewport. In 5.x the next viewports had
  neither.
- **A viewport that draws on the CPU sharpens and smooths too.** The legacy CPU
  path ignored both numbers.
- **With both above 0 the picture shows the sharpening only,** as on the legacy
  viewport: vtk.js draws each pass of a view on its own, and the last one wins.
- **With the tiled rendering engine neither is drawn on the GPU,** on the
  legacy viewports and on the next ones alike: that engine does not ask a
  viewport for its render passes.

## The appearance of a display set

- **A sigmoid window on a volume is drawn.**
  `setDisplaySetAppearance(displaySetId, { voiLUTFunction })` with
  `SAMPLED_SIGMOID` draws the sigmoid on every path of a planar viewport, on
  the GPU and on the CPU. In 5.x a next planar viewport stored the key and drew
  a linear window for a volume.
- **The key is `voiLUTFunction`** on the planar and on the 3D appearance. The
  legacy properties and the detail of the legacy `VOI_MODIFIED` spell it
  `VOILUTFunction`.
- **A colormap update keeps what it does not name.**
  `{ colormap: { threshold: 100 } }` keeps the stored name and opacity
  mapping, and `{ colormap: { name } }` keeps the stored threshold and opacity
  mapping, as the legacy `setProperties`, on a planar and on a 3D viewport. A
  field given as `undefined` is removed. In 5.x a next planar viewport
  replaced the whole colormap, so the name was lost. In 6.0,
  `DISPLAY_SET_APPEARANCE_CHANGED` carries the whole colormap.
- **One opacity.** `colormap.opacity` is gone: the opacity of a display set is
  the `opacity` of its appearance, and the colormap has `opacityMapping` and
  `threshold`, whose values are values of the data. See
  [One opacity](#one-opacity).
- **No default properties.** `setDefaultProperties`, `getDefaultProperties`,
  `clearDefaultProperties` and `resetToDefaultProperties` have no twin. An
  application keeps its own default and sets it with
  `setDisplaySetAppearance`. `resetDisplaySetAppearance(displaySetId)`
  goes back to the look of the data. So does a key given as `undefined`, for
  that key alone, on a slice, a 3D volume, a surface and a mesh.
- **A window needs two finite numbers.** On every viewport, a `voiRange`
  with a missing end or a value that is not a number is ignored with a
  warning, and the other keys of the call apply. An image whose file has
  such a window starts at the range of its pixels.
  `utilities.getVOIRangeFromWindowLevel` gives `undefined` for such a width
  or centre.
- **A mask takes `visible` and `opacity` only.** Here `maskId` is the
  display set ID of the mask in `viewport.getDisplaySets()`. The [style of
  the
  segmentation](./6-display-layer.md#set-defaults-save-a-layout-and-reset-a-pane)
  owns its colours, the opacity of each segment and the outline.
  `setDisplaySetAppearance(maskId, { visible, opacity })` hides or dims the
  whole mask, on the GPU and on the CPU. A window or a colormap on a mask is
  ignored.
- **An appearance is what was set; what is drawn has its own getter.**
  `getDisplaySetAppearance(displaySetId)` gives the overrides: the keys that
  a caller set, and nothing else. A key that was never set is undefined.
  `getEffectiveDisplaySetAppearance(displaySetId)` gives what is drawn, the
  defaults included, as the legacy `getProperties()` did. See
  [The appearance event and the two getters](#the-appearance-event-and-the-two-getters).
- **A reset of the appearance does not move the camera.**
  `resetDisplaySetAppearance(displaySetId)` also clears the slab, the blend
  mode, the opacity and the visibility. `resetViewState()` resets the view.
- **A reset of the appearance clears the overrides.** After
  `resetDisplaySetAppearance(displaySetId)`,
  `getDisplaySetAppearance(displaySetId)` gives `{}`, and a hidden display
  set shows again. `resetDisplaySetAppearance(displaySetId, ['voiRange'])`
  resets the window alone. To keep a display set hidden, set
  `{ visible: false }` again after the reset.
- **An edit of an actor does not last.** The next appearance update writes
  the look of the actor again. Set the look through the appearance.
- **No preset on a slice.** A preset is a look of a 3D viewport. For a slice,
  register a colormap and set `colormap: { name, opacityMapping }`.
- **No `callback` on a display set.** These appearances draw what the
  callbacks of the examples drew on a slice viewport:

  | The callback set                             | Appearance                                                                 |
  | -------------------------------------------- | -------------------------------------------------------------------------- |
  | A CT window of -160 to 240                   | `{ voiRange: { lower: -160, upper: 240 } }`                                |
  | A PET window of 0 to 5, inverted             | `{ voiRange: { lower: 0, upper: 5 }, invert: true }`                       |
  | A PET colormap with opacities by SUV, fusion | `{ voiRange: { lower: 0, upper: 5 }, colormap: { name, opacityMapping } }` |

  For the last one the opacities between 0 and 1 show as given. The legacy
  viewport drew them weaker, see
  [a labelmap fill is drawn with the configured alpha](#a-labelmap-fill-is-drawn-with-the-configured-alpha).
  `petColorMapPresentation()` of `utils/demo/helpers/volumePresentationRecipes.js`
  gives the weaker points: with it the PET layer of a fusion looks as the
  legacy volume viewport drew it with the callback, within two levels of 255,
  measured on a fusion like the TMTV example. Its second argument gives the
  points for a fusion whose volumes have other bounds.

## The appearance event and the two getters

`Events.DISPLAY_SET_APPEARANCE_CHANGED` replaces `VOI_MODIFIED` and
`COLORMAP_MODIFIED`, which are gone. It fires on the element of the viewport,
once for each change of the appearance of one display set, for every key of
the appearance of the family: the window (`voiRange`), `voiLUTFunction`,
`invert`, `colormap`, `opacity`, `visible`, `blendMode`, `slabThickness`,
`interpolationType`, `sharpening` and `smoothing` of a planar viewport, also
`preset`, `color` and `sampleDistanceMultiplier` of a 3D viewport, the
playback keys of a video, the line and grid keys of an ECG and the window of
a whole slide. It fires on every viewport family.

### Why it changed

The detail of `VOI_MODIFIED` named a volume and no display set, and it could
not tell a window that a caller set from a window that the data has. The
VOI synchronizer therefore wrote the window of every mount into the other
viewports as an explicit setting, and an application that stored the
appearance stored computed windows: OHIF guessed with `isComputedVOI`, by
comparing the stored window with the default window, which also threw away
a window that the user had set to the default. A window level drag fired
`VOI_MODIFIED` and a colormap change of a 3D viewport fired both events. A
slab change fired a made-up `CAMERA_MODIFIED`.

### The cause

Each event says why the appearance changed, in `detail.cause`:

| Cause       | When it fires                                                                                                                                                                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'mount'`   | The display set was mounted and has its first appearance: the defaults of its data and of its family, with the overrides set before the mount. Once per mount, after the display set is bound. `changedKeys` holds every key that has a value                                                                                               |
| `'edit'`    | A call of `setDisplaySetAppearance` changed an override, and with it maybe the value on display. A call that changes nothing fires nothing                                                                                                                                                                                                  |
| `'reset'`   | A call of `resetDisplaySetAppearance` removed overrides: the keys are back to their defaults                                                                                                                                                                                                                                                |
| `'default'` | A value on display changed and no call made it: the default of a key without an override changed. A scroll of a stack to an image with another default window, invert (MONOCHROME1) or VOI LUT function fires it once, with each such key; so does a remount on another render path with another default window. The overrides are the same |

When a series mixes MONOCHROME1 and MONOCHROME2 images, the invert
setting may change on scroll. Listen for the appearance change to update
the readout. The same pattern works for `voiLUTFunction`.

```js
element.addEventListener(
  Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
  ({ detail }) => {
    if (detail.changedKeys.includes('invert')) {
      showInvert(detail.effective.invert);
    }
  }
);
```

### The detail

| Key                 | What it is                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `viewportId`        | The viewport                                                                                                                              |
| `renderingEngineId` | Its rendering engine                                                                                                                      |
| `displaySetId`      | The display set whose appearance changed                                                                                                  |
| `role`              | `'source'` or `'overlay'`                                                                                                                 |
| `volumeId`          | The volume that the display set draws; undefined for a display set drawn as images                                                        |
| `cause`             | `'mount'`, `'edit'`, `'reset'` or `'default'`                                                                                             |
| `changedKeys`       | The keys whose override or value on display changed                                                                                       |
| `overrides`         | What `getDisplaySetAppearance(displaySetId)` gives after the change: what a caller set. Copy and store this                               |
| `effective`         | What `getEffectiveDisplaySetAppearance(displaySetId)` gives after the change: what is drawn, the defaults included. Show and compare this |

The type is `Types.EventTypes.DisplaySetAppearanceChangedEvent` (and
`...EventDetail`), with the appearance of the family as its type parameter,
`PlanarDisplaySetAppearance` when none is given. The appearance types
`PlanarDisplaySetAppearance`, `Volume3DDisplaySetAppearance`,
`VideoDisplaySetAppearance`, `WSIDisplaySetAppearance` and
`ECGDisplaySetAppearance` are exported from `@cornerstonejs/core`.

### What does not fire

- The labelmap of a segmentation on a planar viewport, and a segmentation
  surface on a 3D viewport: the segmentation style owns their look. The
  legacy viewports fired no VOI event for a labelmap either.
- A display set that is not mounted. Its overrides are stored and the mount
  fires them.
- A viewport made with `suppressEvents`.
- A scroll to an image without a window (a range whose upper end is below
  its lower end).

A display set that is drawn as images over the source of a stack fires now,
with its own `displaySetId` and `role: 'overlay'`. The legacy event was
silent for it, because its detail would have read as the window of the
source.

### Overrides and the values on display

- `getDisplaySetAppearance(displaySetId?)` gives the overrides only, so
  `setDisplaySetAppearance(id, getDisplaySetAppearance(id))` changes nothing
  and fires nothing, on every family. A window that a caller set stays an
  override also when it equals the default window of the image on display:
  nothing compares numbers. Without an id it reads the source display set.
  It gives `{}` for a mounted display set without overrides.
- `getEffectiveDisplaySetAppearance(displaySetId?)` gives what is drawn: on a
  planar viewport the overrides over `visible: true`, `opacity: 1`, and the
  default window, invert (true for MONOCHROME1) and VOI LUT function of the
  image on display, or of the canonical middle image for a display set drawn
  from its volume (`voiLUTFunction` is undefined where the metadata has
  none: such data is drawn linear); on a 3D viewport over
  `visible: true`, `opacity: 1` and the default window of the volume; on a
  video, an ECG and a whole slide over the defaults that the mount sets
  (`playbackRate: 1`, `loop: true`, `muted: true`, `objectFit: 'contain'`,
  `lineWidth: 1`, `showGrid: true`). Undefined for a display set that is not
  mounted.
- `setDisplaySetAppearance(id, { key: undefined })` removes the override of
  that key.
- `resetDisplaySetAppearance(displaySetId?, keys?)` removes all the
  overrides, or those of the keys given.
- A 3D reset goes back to the defaults.

Code that copies an appearance to another viewport or stores it reads the
overrides. Code that shows a value or compares it (a readout, a toggle such
as invert, a tool that starts from the current window) reads the effective
values. In the tools, the magnifier loupe and the viewport capture copy the
overrides; the window level tools, the livewire, the grow cut and the
colorbar read the effective values.

### Synchronizers

The VOI synchronizer (`synchronizers.createVOISynchronizer`) acts on
`'edit'` and `'reset'` only, and on the keys that it synchronises: the
window, the invert with `syncInvertState`, and the colormap and the opacity
with `syncColormap`. An edit copies the overrides of those keys that changed; a
key whose override the edit removed is reset in the target. A reset resets
the same keys in the target, which goes back to its own defaults: it does
not take the effective values of the source, which are defaults of the
source. A mount and a default write nothing into the other viewports, so an
application that stores the appearance stores only what a user set.

The slab thickness synchronizer listens to this event too, and acts when
`changedKeys` holds `slabThickness` on the source display set, for every
cause but `'default'`. A slab change fires no `CAMERA_MODIFIED`.

### Before and after

A window level readout. Before, the readout listened to `VOI_MODIFIED` and
read the default window at the mount itself:

```ts
import { Enums, type Types } from '@cornerstonejs/core';

showWindowLevel(
  viewport.getDisplaySetAppearance()?.voiRange ?? viewport.getDefaultVOIRange()
);

element.addEventListener(
  Enums.Events.VOI_MODIFIED,
  (evt: Types.EventTypes.VoiModifiedEvent) => {
    if (evt.detail.volumeId && evt.detail.volumeId !== shownVolumeId) {
      return;
    }

    showWindowLevel(evt.detail.range);
  }
);
```

After, the mount fires the event with the default window, and the readout
takes the window on display of the source:

```ts
import { Enums, type Types } from '@cornerstonejs/core';

element.addEventListener(
  Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
  (evt: Types.EventTypes.DisplaySetAppearanceChangedEvent) => {
    const { role, changedKeys, effective } = evt.detail;

    if (role === 'source' && changedKeys.includes('voiRange')) {
      showWindowLevel(effective.voiRange);
    }
  }
);

showWindowLevel(viewport.getEffectiveDisplaySetAppearance()?.voiRange);
```

A synchronizer of two viewports that an application wrote. Before, it
copied every window, also the window of a mount and of a scroll, as an
explicit setting:

```ts
first.element.addEventListener(
  Enums.Events.VOI_MODIFIED,
  (evt: Types.EventTypes.VoiModifiedEvent) => {
    second.setDisplaySetAppearance({
      voiRange: evt.detail.range,
      invert: evt.detail.invert,
    });
  }
);
```

After, it copies what a caller set or reset, and nothing else. A key given as
`undefined` removes the override in the second viewport:

```ts
first.element.addEventListener(
  Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
  (evt: Types.EventTypes.DisplaySetAppearanceChangedEvent) => {
    const { cause, changedKeys, overrides, displaySetId } = evt.detail;
    const keys = changedKeys.filter(
      (key) => key === 'voiRange' || key === 'invert'
    );

    if (!keys.length) {
      return;
    }

    if (cause === 'edit') {
      second.setDisplaySetAppearance(
        displaySetId,
        Object.fromEntries(keys.map((key) => [key, overrides[key]]))
      );
    } else if (cause === 'reset') {
      second.resetDisplaySetAppearance(displaySetId, keys);
    }
  }
);
```

`synchronizers.createVOISynchronizer` of the tools does this, with the
target display set found by id, by volume or as the source of the target.

A colormap listener. Before:

```ts
element.addEventListener(
  Enums.Events.COLORMAP_MODIFIED,
  (evt: Types.EventTypes.ColormapModifiedEvent) => {
    const { volumeId, colormap } = evt.detail;

    if (volumeId === ptVolumeId) {
      updateLegend(colormap.name, colormap.threshold);
    }
  }
);
```

After, the listener tests the key, and the mount of a PET with a colormap
fires it too:

```ts
element.addEventListener(
  Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
  (evt: Types.EventTypes.DisplaySetAppearanceChangedEvent) => {
    const { volumeId, changedKeys, effective } = evt.detail;

    if (volumeId === ptVolumeId && changedKeys.includes('colormap')) {
      updateLegend(effective.colormap?.name, effective.colormap?.threshold);
    }
  }
);
```

### What the codemod does

The step `api-names` renames `Events.VOI_MODIFIED`,
`Events.COLORMAP_MODIFIED` and the four detail types, and reports each site
for review with the text: "DISPLAY_SET_APPEARANCE_CHANGED fires once for
every change of the appearance of a display set, also at its mount and when
a scroll shows an image with another default window: test detail.cause and
detail.changedKeys; the window is detail.effective.voiRange, the colormap
detail.effective.colormap, what a caller set detail.overrides". In a
listener that `addEventListener` gets as a function of the file, it rewrites
the reads of the detail: `range` becomes `effective.voiRange`,
`invert` becomes `effective.invert` and
`colormap` `effective.colormap`, also in a destructuring pattern;
`viewportId` and `volumeId` stay. It reports a listener that is not a
function of the file, a detail that goes on as a whole, and
`invertStateChanged`. It also flags `VOILUTFunction` and
`voiLUTSequenceApplied`. [Read the actual VOI state of the affected
source](./7-display-migration.md#read-voi-for-the-source-that-changed).
It reports for review a read of
`getDisplaySetAppearance` whose value is shown or compared (a comparison, a
`!`, a template string, JSX), with the text "it gives the overrides only,
what a caller set, and here the value is shown or compared: use
getEffectiveDisplaySetAppearance for what is drawn, the defaults included".

## One opacity

`colormap.opacity` is gone. A display set has one opacity, the `opacity` of
its appearance, from 0 to 1. Its colormap has `name`, `opacityMapping` and
`threshold` (`Types.AppearanceColormap`). Every render path draws the alpha of
a pixel as `opacity * ramp(value)`, and 0 below `threshold`, where `ramp` is
the `opacityMapping`: linear between two points, constant past the first and
the last, and 1 everywhere without a mapping. The values of the mapping and
the threshold are values of the data (a pixel value, a Hounsfield unit, an
SUV), as on the legacy volume viewport, so a change of the window keeps them.
The opacity function of the volume of a 3D viewport follows the same rule.

### Why it changed

Use a single `opacity` for a slider and `colormap.opacityMapping` for
value-dependent opacity. The slider can then fade the layer without
replacing the mapping. See the [opacity table](./3-api-map.md#one-opacity)
for the corresponding 5.x properties.

### Set an opacity or a mapping

Use a constant opacity for the whole layer.

```ts
viewport.setDisplaySetAppearance(ptDisplaySetId, {
  colormap: { name: 'hsv' },
  opacity: 0.5,
});
```

Opacities by value of the data, such as the PET of a fusion:

```ts
viewport.setDisplaySetAppearance(ptDisplaySetId, {
  colormap: {
    name: 'hsv',
    opacityMapping: [
      { value: 0, opacity: 0 },
      { value: 0.1, opacity: 0.8 },
      { value: 1, opacity: 0.9 },
    ],
  },
});
```

An opacity slider over those points. The opacity scales them, so the slider
keeps no copy of them:

```ts
viewport.setDisplaySetAppearance(ptDisplaySetId, { opacity: sliderValue });
```

The opacity on display:

```ts
// The default opacity is 1.
const opacity =
  viewport.getEffectiveDisplaySetAppearance(ptDisplaySetId)?.opacity;
```

### Notes

- **A threshold keeps the mapping above it.** Below the threshold the alpha
  is 0, from the threshold on it is `opacity * ramp(value)`. The legacy
  volume viewport of 5.x rose from 0 at the threshold to
  the next point of the mapping, so the values just above the threshold drew
  weaker than the mapping gives. This is not copied.
- **A colour layer has no value for a ramp.** An RGB image or volume is drawn
  with `opacity`; its `opacityMapping` and `threshold` do nothing.
- **The opacity without the ramp of a colormap:** `{ colormap: { opacityMapping: [] }, opacity }`
  draws the opacity alone; `opacityMapping: undefined` removes the mapping
  from the stored colormap too.
- **A removed opacity is 1 again.** `{ opacity: undefined }` and
  `resetDisplaySetAppearance(displaySetId, ['opacity'])` draw the opacity 1
  on a planar viewport.
- **Synchronizers.** `createVOISynchronizer(name, { syncColormap: true })`
  copies the opacity with the colormap.
- **The legacy look of a numeric opacity is not copied.** The legacy volume
  viewport drew an opacity `a` as `1 - (1 - a) ** f` (see
  [a labelmap fill is drawn with the configured alpha](#a-labelmap-fill-is-drawn-with-the-configured-alpha)).
  A next viewport draws `a`.

### What the codemod does

The `api-names` step recognizes literal appearance settings in
`setDisplaySetAppearance`, the 5.x `setDisplaySetPresentation` call, the
`appearance` of a mount entry, or a value typed `PlanarDisplaySetAppearance`
or `Volume3DDisplaySetAppearance`:

- `colormap: { opacity: <number> }` to `opacity: <number>` beside the
  colormap, the number given as a literal or by a `const`;
- `colormap: { opacity: [...] }` to `colormap: { opacityMapping: [...] }`,
  also in a `const` that the appearance names, and in a value typed
  `Types.AppearanceColormap`;
- `Types.ColormapPublic` to `Types.AppearanceColormap`.

The `viewport-members` step writes the same form for the 5.x
`setProperties({ colormap })`. Each site that a step cannot rewrite is
reported in `cornerstone3d-6-manual` with
`colormap.opacity is gone: a number is the opacity of the appearance (opacity beside the colormap), a list of { value, opacity } points is colormap.opacityMapping`:
a number when the appearance has an `opacity` too (choose one), a value that
is not a number or a list that the file shows, a number in a colormap that a
`const` holds, a colormap with an `opacity` that the file does not show to
reach Cornerstone (a hanging protocol, a store of the application), a spread
into a colormap whose type has an `opacity`, and each read of
`colormap.opacity`.

## Display area and stretch

- **The display area lives only in the view state.**
  `viewport.setViewState({ displayArea })` sets it,
  `viewport.getViewState().displayArea` reads it, and
  `viewport.setViewState({ displayArea: undefined })` clears it. A planar
  viewport has no `setDisplayArea()`, `getDisplayArea()`, `options`,
  or `setOptions()` any more. `Events.DISPLAY_AREA_MODIFIED` is
  gone: a change of the display area fires `CAMERA_MODIFIED` when the picture
  moves, and a listener reads `viewport.getViewState().displayArea`. The
  codemod rewrites the two calls.

  ```js
  // Before
  viewport.setDisplayArea(displayArea);
  const shown = viewport.getDisplayArea();
  element.addEventListener(Events.DISPLAY_AREA_MODIFIED, onArea);

  // After
  viewport.setViewState({ displayArea });
  const shown = viewport.getViewState().displayArea;
  element.addEventListener(Events.CAMERA_MODIFIED, () =>
    onArea(viewport.getViewState().displayArea)
  );
  ```

- **A display area shows as it is.** A patch with a display area and none of
  `scale`, `scaleMode`, `anchorWorld` and `anchorCanvas` sets `scale: [1, 1]`,
  `scaleMode: displayArea.scaleMode ?? 'fit'`, `anchorWorld: undefined` and
  `anchorCanvas: [0.5, 0.5]`, as `setDisplayArea` did. A key of the patch
  wins: `setViewState({ displayArea, scale: [2, 2] })` shows the display area
  twice as large. Before this change `setViewState({ displayArea })` merged,
  and a scale that the view state already had multiplied the display area.
- **The display area of the options is the first display area of the view
  state.** `defaultOptions.displayArea` of `enableElement` shows from the
  first draw, and `viewport.getViewState().displayArea` gives it. Before this
  change the option was not applied, as a 5.x stack viewport did not apply it
  at `setStack`, and code called
  `viewport.setDisplayArea(viewport.defaultOptions.displayArea)` after the
  mount; that call can go.
- **`storeAsInitialCamera: true` makes the display area the one of a
  reset.** `resetViewState()` (with `resetPan` and `resetZoom`) shows the
  last display area given with `storeAsInitialCamera: true`, in
  `defaultOptions` or in `setViewState`, and clears any other display area,
  as the legacy `resetCamera` applied the display area of the options. Zoom 1
  and pan `[0, 0]` are still the fit, not the display area.

  ```js
  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      displayArea: { imageArea: [0.5, 0.5], storeAsInitialCamera: true },
    },
  });
  // After a zoom and a pan of the user:
  viewport.resetViewState(); // shows the display area again
  ```

- **A display area of `type: 'SCALE'` reads its `scale` against the fit.** A
  scale of 1 is the fit of the picture. On a legacy viewport 1 meant one
  image pixel on one screen pixel. The scale of the view state multiplies
  it, as it multiplies any other display area, so a `zoom` or a `scale` next
  to it in a patch is the zoom that you read back. Before this change the
  `scale` of the display area won, and
  `withFraming(viewport, { displayArea, zoom: 3 })` read back the
  scale of the display area.
- **A pan or a zoom through `viewportProjection` takes the display area
  away.** `viewport.setViewState(viewportProjection.withFraming(viewport, { pan }))`,
  and the same with `zoom` or `scale`, starts from the picture that the
  display area gave and moves or grows it. A zoom with no `anchorCanvas` is
  about the centre of the canvas. After it `viewport.getViewState().displayArea`
  is undefined. The pan tool, the zoom tool and a zoom and pan synchronizer
  work this way, in every plane. Before this change the
  display area stayed: a pan did nothing and a zoom was multiplied by the
  zoom of the display area. To set a display area again, call
  `viewport.setViewState({ displayArea })`. `setPan(pan)` and `setZoom(zoom)`
  of a planar viewport work the same way, so `setPan(getPan())` and
  `setZoom(getZoom())` keep the picture, as on a legacy viewport. Before this
  change `setPan` dropped the zoom back to the fit and `setZoom` lost the pan.
- **A display area in a framing decides where the picture is.** In
  `viewport.setViewFraming({ displayArea, pan })` the display area places the
  picture and the pan is not used; after it
  `viewport.getViewState().displayArea` is the display area. Before this
  change the pan won and the display area was dropped, so a framing that was
  read with its display area lost the display area when it was written back.
  A `zoom` or a `scale` next to the display area is measured against the
  fit, as `getViewFraming` reads them. A patch with a display area and no
  `zoom`, `scale` or `fitScale` shows the display area as it is.
- **The framing keeps how the view fits.** The framing of a planar viewport
  has `scaleMode` and `fitScale`: the scale mode and the scale of the view
  state, which is measured against the display area when there is one,
  against the fit of the stretched picture for `scaleMode: 'fitAspect'`, and
  against the fit otherwise. `zoom`, `scale` and `pan` stay those of the
  picture against the fit, as tools read them. A `fitScale` in a patch wins
  over `scale` and `zoom`, except next to a zoom that was changed in a copy
  of a framing (see "A whole framing restores a view" below). So
  `viewport.setViewFraming(viewport.getViewFraming())`
  changes no pixel, in every scale mode and with a stretch, also after a
  resize, and the framing of one viewport gives another viewport of another
  size the same fit: a display area that fits the width fits the width there.
  Before this change the framing had no scale mode, its writer set
  `scaleMode: 'fit'`, and its `scale` was taken against the fit of the
  viewport it was written to.

  ```js
  // Before: kept the keys of the view state to restore a view
  const saved = pick(viewport.getViewState(), [
    'displayArea',
    'anchorWorld',
    'anchorCanvas',
    'scale',
    'scaleMode',
    'rotation',
    'flipHorizontal',
    'flipVertical',
  ]);
  other.setViewState({ displayArea: undefined, ...saved });

  // After
  const framing = viewport.getViewFraming();
  other.setViewFraming(framing);
  ```

- **A framing carried to another size keeps the world point at the
  centre.** The `zoom` of a framing is measured against the fit of the
  canvas it is written to, and its `pan` is in canvas pixels at zoom 1, as
  `getPan()` and the tools read it. Every framing also has `worldPan`, the
  same shift in world units (millimetres on a planar or 3D viewport, pixels
  of the video, the units of the slide, and of the trace layout on an ECG
  viewport), and `setViewFraming` takes it in place of `pan`. So a framing
  read on one pane and written to a pane of another size shows the same
  world point at the centre at the same zoom against the fit, a resize,
  which keeps the camera, keeps `worldPan`, and a view that goes to a pane
  of another size and back, by framings, by resizes or by a mix of the two,
  comes back as it was. Before this change the pan in canvas pixels was
  kept: a 3D or planar view resized into a pane of half the size and
  written back to a pane of the first size by its framing came back with
  half its pan. A resize keeps the parallel scale, as in 5.x, so where the
  fit changes with the shape of the pane (a pane taller than the picture),
  a framing written back after a resize has the zoom of the resized pane; a
  whole slide viewport keeps the resolution of its map through a resize, as
  in 5.x, so there it has it at any change of size. The view framing synchronizer copies `worldPan` too when it has no
  selector. To change the pan of a framing that was read, drop its
  `worldPan`:

  ```ts
  // Before: pan [40, 20] on a pane of 400 by 300 pixels
  const framing = viewport.getViewFraming();
  smallPane.setViewFraming(framing); // pan [40, 20], another world point

  // After
  smallPane.setViewFraming(framing); // pan [20, 10] on 200 by 150, same point
  viewport.setViewFraming({ ...framing, worldPan: undefined, pan: [0, 0] });
  ```

- **The framing of a 3D viewport goes to a viewport of another size.** Its
  `camera` gives the direction, its `zoom` is applied against the fit of the
  viewport it is written to, for that direction, and its `worldPan` keeps
  the world point at the centre. On the same viewport
  `setViewFraming(getViewFraming())` changes no pixel. Before this change
  the camera was applied as it was, so on a viewport of another size the
  zoom against the fit changed. A framing without its `camera` keeps the
  direction of the view and applies its `zoom`, `pan` and `rotation`, as a
  partial framing does on a planar viewport; before, its `position` and
  `scale` were taken as camera fields and the view lost its direction.
- **A selector gives only what it names, and a framing carries no phase.**
  `getViewFraming({ zoom: true })` is `{ zoom }` on every family, a 3D
  viewport too (`camera`, `scale` and `position` are selectable there
  through `viewportProjection.getFraming`). The `camera` of a 3D framing has
  no `dimensionGroupNumber`, and `setViewFraming` keeps the dimension group
  of the viewport it is written to, also for a `camera` that has one: a
  framing copied from a pane on group 10 to a pane on group 20 leaves that
  pane on group 20. Change the group with
  `setViewState({ dimensionGroupNumber })`. Before this change a 3D
  viewport gave every key whatever the selector, its camera with the
  dimension group too, so a copied zoom also copied the direction and the
  group. The 5.x `getViewPresentation(selector)` gave only the selected
  keys.

  ```ts
  // Before: the right pane moved to group 10 and to the direction of the left
  right.setViewFraming(left.getViewFraming({ zoom: true }));

  // After: only the zoom; the right pane keeps group 20 and its direction
  right.setViewFraming(left.getViewFraming({ zoom: true }));
  ```

- **The values of a projection snapshot are its `metrics`.**
  `viewportProjection.get(viewport).metrics` (`presentation` in 5.x) is the
  view measured on the canvas it is drawn on now: zoom, rotation, flips,
  the tagged scale and position, and `canvasPan`, the pan in pixels of that
  canvas at the zoom of the view. `canvasPan` replaces `pan` and `rawPan`,
  which held the same value. The framing that another viewport takes is
  `viewport.getViewFraming()`: its `pan` is in canvas pixels at zoom 1, and
  its `worldPan` in world units. At zoom 2 one view has `canvasPan`
  `[80, -40]` and `pan` `[40, -20]`, and on an image of 256 mm fitted to
  512 pixels `worldPan` `[20, -10]` mm. The codemod renames `presentation`
  and its `pan` and `rawPan`. A projection adapter of the application makes
  its snapshot with `metrics`.

  ```ts
  // Before
  const { rawPan } = viewportProjection.get(viewport).presentation;

  // After
  const { canvasPan } = viewportProjection.get(viewport).metrics;
  ```

- **A whole framing restores a view; a zoom changed in a copy of it is
  applied.** A planar framing read without a selector has `zoom`, `scale`
  and `fitScale`, and both `pan` and `worldPan`, so that it restores a
  stretched view, a display area and a view of another size exactly. In a
  patch `fitScale` wins over `scale`, which wins over `zoom`, and `worldPan`
  wins over `pan`. A read always gives its `zoom` as the vertical value of
  its `scale`, so a patch whose `zoom` differs from the vertical value of
  its own `scale` is a copy with a changed zoom: the zoom gives the size,
  the `scale` gives only the stretch (the ratio of its two values) and the
  `fitScale` is not used. So `setViewFraming({ ...framing, zoom: 3 })` shows
  zoom 3 and keeps the stretch, the scale mode, the display area, the
  rotation and the flips, as the same spread did in 5.x and as the other
  families do. The zoom is taken against the fit of the viewport it is
  written to: on a viewport of another aspect ratio, a stretched fit or a
  display area with a changed zoom shows that zoom, not the restored picture
  times the change. Before this change the zoom of such a copy did nothing
  on a planar viewport.

  A pan changed in a copy is still not used:
  `setViewFraming({ ...framing, pan: [0, 0] })` keeps the pan of `framing`,
  because its `worldPan` wins and nothing in the object tells a changed pan
  from a read. Pass the pan alone, or leave `worldPan` out. A key given as
  `undefined` counts for `scale`, which is then `[1, 1]`, so a zoom next to
  `scale: undefined` is not applied; it does not count for `fitScale` or
  `worldPan`. The codemod rewrites a pan after a spread to
  `worldPan: undefined, pan` and leaves a zoom after a spread as it is.

  ```ts
  // The zoom of a copy is applied
  viewport.setViewFraming({ ...framing, zoom: 3 });

  // A pan needs the worldPan of the copy left out
  viewport.setViewFraming({ pan: [0, 0] });
  viewport.setViewFraming({ ...framing, worldPan: undefined, pan: [0, 0] });
  ```

- **A framing can be read and written while the element has no size.** While
  the element of a viewport is hidden (`display: none`), detached from the
  document (a pane that unmounts) or of zero width or height, every family
  frames the view at the last size its canvas had: `getViewFraming()`,
  `getZoom()` and `getPan()` give the view as it was last drawn, and
  `setViewFraming(framing)` sets it, so a framing stored when a pane unmounts
  restores its pan, also on a 3D viewport. A framing written without a size
  is shown as written when the element gets its size back; when the element
  comes back at another size, the next `renderingEngine.resize()` sets the
  framing that the viewport read back after the write again, against the fit
  of that size and with the same world point at the centre, as
  `setViewFraming(framing)` of that framing does on a viewport of that size. A view that was set while the element had a size
  follows the resize as any resize does. Before this change a 3D, video,
  whole slide or ECG viewport read its size at the moment: a framing read
  without a size had a pan of `[0, 0]` on a 3D viewport, a wrong pan on a
  video or an ECG viewport and no zoom on a whole slide viewport, and a
  planar viewport lost its pan after a `renderingEngine.resize()` of the
  tiled engine while it was hidden.
- **The framing has no slab thickness and no window.** `slabThickness` of
  `ViewFraming` and `slabThickness`, `windowLevel` and `paletteLut` of
  `ViewFramingSelector` are gone; nothing read them. The slab thickness and
  the window are the appearance of a display set
  (`viewport.getDisplaySetAppearance(displaySetId)`).
- **The framing has no aspect ratio.** `aspectRatio` of `ViewFraming` and of
  `ViewFramingSelector` is gone: no viewport gave it or applied it, so
  `setViewFraming({ aspectRatio: [2, 1] })` changed nothing. The 5.x
  `setViewPresentation` stretched the view by it. The stretch of a planar
  view is the scale pair of its framing:

  ```ts
  // Before
  viewport.setViewPresentation({ aspectRatio: [2, 1] });
  const [x, y] = viewport.getViewPresentation().aspectRatio;

  // After
  viewport.setViewFraming({ scale: [2, 1] });
  const [x, y] = viewport.getViewFraming({ scale: true }).scale;
  ```

- **`getViewFraming` has the framing of the family.** On a planar viewport it
  takes a `PlanarViewFramingSelector` and gives a `PlanarViewFraming`, so
  `viewport.getViewFraming({ scale: true })?.scale` needs no cast; on a 3D
  viewport it gives the `Volume3DProjectionFraming` with its `camera`. The
  type marks `camera` optional: a read with a selector that does not name it
  leaves it out. `Types.IViewport` takes the framing as type parameters and
  gives the general `ViewFraming` without them.
- **A turn after a pan turns the picture about its own centre.** A pan set
  through `viewportProjection.withFraming(viewport, { zoom, pan })` stays
  through a later rotation, so the picture turns about its own centre. The
  legacy `setCamera({ focalPoint, position, parallelScale })` kept a world
  point at the centre of the canvas, so a later rotation turned the picture
  about the centre of the canvas.
- **No stored initial camera.** Zoom 1 and pan `[0, 0]` are always the fit.
  `storeAsInitialCamera` of a display area only makes it the display area of
  `resetViewState()`. A display area does not change the interpolation
  either.
- **A stretch is the scale pair of the view state.**
  `viewport.setViewState({ scale: [x, y] })` stretches the picture, in every
  plane, on the GPU and on the CPU.
  `viewportProjection.getFraming(viewport, { selector: { scale: true } })`
  returns the pair in its `scale`. A planar viewport has no `setAspectRatio()`,
  and the `aspectRatio` option is not applied.
- **A stretched picture can fit the canvas.** With `scaleMode: 'fitAspect'`
  the pair is measured against the fit of the stretched picture:
  `viewport.setViewState({ scale: [w / h, 1], scaleMode: 'fitAspect' })` is
  the legacy `setAspectRatio([w, h], { fit: true })`, and the fit follows a
  resize. Without the fit, `setAspectRatio([w, h])` kept the horizontal
  scale: `setViewState({ scale: [x, (x * h) / w], scaleMode: 'fit' })`, with
  `x` the first number of the `scale` that `viewportProjection` gives.
- **`getAspectRatio()` follows the scale pair.** A planar viewport answers
  the pair divided by its smaller number: `[2, 1]` after
  `viewport.setViewState({ scale: [2, 1] })`, as the legacy stack viewport
  answered after `setAspectRatio([2, 1])`. The other families do not stretch
  and answer `[1, 1]`.

## A copy of the view between viewports

`tViewport.setCamera(sViewport.getCamera())` copied the focal point and the
parallel scale, so two viewports of other data showed the same place at the
same size. A next viewport has no camera to copy, and zoom 1 is the fit of
each viewport: a zoom and a pan copied between a CT and a PT viewport give
another size and another place. These calls give the legacy picture:

1. `tViewport.setViewReference(sViewport.getViewReference())`.
2. The zoom of the target is
   `sourceZoom * targetParallelScale / sourceParallelScale`, with each
   parallel scale from `viewport.getResolvedView()?.toICamera()` at zoom 1.
3. The pan brings the focal point of the source to the centre of the
   canvas: with `point = tViewport.worldToCanvas(sourceFocalPoint)`, the pan
   is `pan + (centre - point) / zoom`.

Steps 2 and 3 go through `viewportProjection.withFraming`. In step 1 the
focal point of the view reference is the centre of the slice that the source
draws (see "The referenced image of a cut slice is the image of the slice on
display"), so a target of a finer grid goes to that centre, up to half a
slice of the source away from the point that the source shows. To give the
target the point of the source, write a reference of a point and a plane:
`{ FrameOfReferenceUID, viewPlaneNormal, cameraFocalPoint }` with the focal
point of `sViewport.getResolvedView()?.toICamera()`.

The camera position synchronizer does all of it between two planar
viewports: the same parallel scale and the same world point at the centre of
the canvas, whatever the extents of the two volumes, as the 5.x `setCamera`
gave. See "The camera position synchronizer keeps one scale, one centre and
moves a slice only with a move along the normal" below.

## The dimension group of a dynamic volume

A dynamic (4D) volume is split into dimension groups: by time, or by another
tag such as the b-value, the echo or the cardiac trigger time. 6.0 says
"dimension group" in every name, numbered from 1, and the older names are
gone (see [Dimension group names](./3-api-map.md#dimension-group-names)).

To open a 4D series directly, give the display set a volume ID with the
`cornerstoneStreamingDynamicImageVolume:` prefix and the complete image
list. The built-in loader groups the frames on the first mount, including
an acquisition view. You can still register your own loader for the same
scheme. A plain list of images carries no request to group the frames.
The split now reads its attributes from the instance metadata when no
provider supplies the tag directly: `TemporalPositionIdentifier`, the b-value,
the trigger time, the echo time, the echo number and the attributes of a
cardiac series. A series that previously opened as one group may now split
into phases. Check the group count and the selected time point when
restoring a saved view. A custom provider for the tag still takes
precedence.

For a custom scheme, pass either built-in loader directly to
`volumeLoader.registerVolumeLoader`. A direct registration of the dynamic
loader also selects the requested phase on the first mount with an empty
cache. Both registration functions, including
`volumeLoader.registerUnknownVolumeLoader`, accept the built-ins without
casts under strict TypeScript. In 5.x, a variable or property typed
`Types.VolumeLoaderFn` could hold the previous fallback. In 6.0, infer
the type or use `ReturnType<typeof volumeLoader.registerUnknownVolumeLoader>`.
Check for a previous loader and supply image IDs before delegating to it.
Both built-ins require them. See
[Store or call a previous fallback](../../../concepts/cornerstone-core/volumeLoader.md#store-or-call-a-previous-fallback)
and [Open a dynamic volume](pathname:///live-examples/genericDynamicVolume.html).

In 5.19.0, a volume viewport included its dimension group in the view
reference. In 6.0, planar and 3D viewports can show different phases of the
same dynamic volume.

- **`setViewReference({ dimensionGroupNumber })` changes this viewport
  alone.** The viewport keeps the number in its view state
  (`getViewState().dimensionGroupNumber`) and draws that dimension group on
  every render path; `volume.dimensionGroupNumber` and the other viewports
  of the volume do not change. 5.19 wrote
  `volume.dimensionGroupNumber`, which moved every viewport of the volume.
  The reference names the dynamic volume, or the viewport takes the volume on
  display, for example the PET overlay of a fusion; the reference must be in
  the frame of reference of the viewport (or name none) and its number one
  of the volume (1 to `numDimensionGroups`), else nothing changes.
- **An invalid phase leaves the camera and phase unchanged.** For a mounted
  dynamic volume, `setViewState({ dimensionGroupNumber })` on planar and 3D
  viewports throws `RangeError` unless the number is an integer from 1 through
  `numDimensionGroups`. The shared volume setter checks the same range.
  Earlier 6.0 builds could report phase 21 of a 20-phase study in 3D while
  displaying the shared phase. A 3D viewport showing only surfaces can
  still select a phase without an image volume.
- **A viewport that has no dimension group of its own follows the
  volume.** `volume.dimensionGroupNumber = n` and `volume.scroll(delta)` stay
  the shared default: they move every viewport of the volume that never set
  one, as before. `setViewState({ dimensionGroupNumber: undefined })` and
  `resetViewState()` put a viewport back on the dimension group of the
  volume; `resetViewState({ resetDimensionGroup: false })` keeps it, and so
  does the reset of a resize.
- **A mount can start on a dimension group:**
  `setDisplaySets({ displaySetId, options: { initialViewReference: { dimensionGroupNumber } } })`.
- **`Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED`** fires on the element
  of the viewport and on the event target when the dimension group that the
  viewport shows changes: by its own number, or by the number of the volume
  while it has none of its own (`followsVolume: true`). The detail has
  `viewportId`, `renderingEngineId`, `volumeId`, `dimensionGroupNumber` and
  `numDimensionGroups`. The mount fires none, and
  `DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED` still fires for the volume.
- **`getViewReference()` has `dimensionGroupNumber`,** the dimension group
  that the viewport shows, from 1. With `{ volumeId }` it is that of the
  named volume, for example the PET overlay of a fusion. A static volume
  gives none.
- **`isReferenceViewable(viewRef)` is false for another dimension group** of
  the viewport. With `{ withNavigation: true }` it is true when the volume
  has that dimension group.
- **A viewport whose data has no dimension group takes a reference with one
  as if it had none,** with or without navigation (a static volume, a stack,
  a whole slide or an ECG), as the legacy viewports of 5.19 did. A dynamic
  volume of one dimension group counts as a static volume, as in 5.19: its
  view reference has no dimension group.

Before (5.19), one number for every pane of the volume:

```ts
left.setViewReference({ ...left.getViewReference(), dimensionGroupNumber: 1 });
right.setViewReference({
  ...right.getViewReference(),
  dimensionGroupNumber: 20,
});
// volume.dimensionGroupNumber is 20, and both panes show dimension group 20
```

After (6.0), each pane keeps its own, and a pane without one follows the
volume:

```ts
left.setViewReference({ ...left.getViewReference(), dimensionGroupNumber: 1 });
right.setViewReference({
  ...right.getViewReference(),
  dimensionGroupNumber: 20,
});
// left shows 1, right shows 20, volume.dimensionGroupNumber is unchanged

volume.dimensionGroupNumber = 7;
// a third pane of the volume shows 7; left and right keep 1 and 20

left.setViewState({ dimensionGroupNumber: undefined });
// left follows the volume again and shows 7
```

On the GPU volume path a viewport with a dimension group of its own draws
from a 3D texture of its own, the size of one dimension group of the volume;
a change of its number refills that texture. A viewport that follows the
volume shares the texture of the volume, as before. The sampled slice paths
read the voxels of the dimension group of the viewport and need no texture.

**Announce an edit of the voxels of a 4D volume.** The 3D texture gets only the
slices that changed: those of an image that arrives, is replaced or leaves the
cache, all of them for another dimension group, and those of an edit that you
announce. In 5.x each scroll, window and pan step sent the whole dimension group
again, so an edit that nobody announced showed at the next one. As for a 3D
volume, call `modified()` after the edit and render:

```ts
volume.voxelManager.setAtIJK(40, 60, 12, 0);
volume.modified();
viewport.render();
```

- Call `modified()` on **each volume that has the image**. A 3D volume over the
  images of one dimension group shares their voxels with the 4D volume, and a
  write through `cache.getImage(imageId).voxelManager` changes both. No volume
  hears of a write through another one.
- `volume.modified()` reaches every pane, and a 3D texture then gets every slice
  once. `volume.markFrameModified(slice)` sends that slice only, but reaches 3D
  textures only: a slab that needs one, and a 3D view. A thin plane is cut on the
  CPU and does not follow it.

If your application sets a texture budget with
`ImageVolume.setTextureBudget(bytes)` and the budget is full, the pane never
shows another group. A slab of a planar viewport is cut on the CPU, with the
same depth, and its render plan has `reason: 'textureBudget'`. A 3D viewport
or a colour volume, which have no CPU path, shows nothing of that volume.
`getFidelityState().shownState` is then `'unavailable'`, with a message for
the user in `issues`. Each layer goes back to its texture when there is room.

A 4D labelmap, like the image, shows the dimension group of each viewport.
A brush paints that group. A pane never shows the mask of another group.

### Images decide whether a volume is 3D or 4D

A 3D volume has one image for each slice. Several dimension groups given to
the 3D scheme used to make a grid that looked real and was wrong: 5 slices
of 2 mm and 3 groups became 15 slices of 0.57 mm. The mount or the load now
fails, and the message names the number of groups. This holds for the 3D
scheme, for a volume ID without a scheme, for the decimating loader, for
`volumeLoader.createAndCacheVolumeFromImages` and its `Sync` form, and for
`utilities.generateVolumePropsFromImageIds`. Choose one of two ways:

```ts
const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);

if (imageIdGroups.length > 1) {
  // All groups: the 4D scheme.
  displaySetRegistry.add('perfusion', {
    imageIds,
    volumeId: 'cornerstoneStreamingDynamicImageVolume:perfusion',
  });
  // Or one group: a 3D volume.
  displaySetRegistry.add('first', { imageIds: imageIdGroups[0] });
}
```

The headers have to say it. Part 10 files that have not loaded, or phases
without a known tag, still pass as one 3D series.

### Groups that are uneven or still loading

- **Each group keeps its own record of what arrived.** A pane on group 20
  draws as soon as its images are there, and no longer waits for the series.
- **`volume.isDimensionGroupLoaded(n)`** is true only while the cache holds
  every image of the group. `DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED` also fires
  for a series of one group.
- **A group can miss a slice.** The grid has every slice of the series, and
  the missing one stays empty. `getDimensionGroupImageIds(n)` lists only the
  images of the group, so its index is not the slice.
  `getDimensionGroupSliceImageIds(n)` has one entry for each slice, `undefined`
  where the group has no image.
- **Sums need complete data.** `generateImageFromTimeData`,
  `updateVolumeFromTimeData` and `getDataInTime` of
  `utilities.dynamicVolume` (tools) throw when a group lacks a slice that they
  read. They gave `NaN` or a wrong number, in 5.x too. Wait for the group, or
  leave it out:

  ```ts
  const groups = Array.from(
    { length: volume.numDimensionGroups },
    (_, i) => i + 1
  ).filter((n) => volume.isDimensionGroupLoaded(n));

  if (groups.length > 1) {
    const mean = csTools.utilities.dynamicVolume.generateImageFromTimeData(
      volume,
      Enums.GenerateImageType.AVERAGE,
      { dimensionGroupNumbers: groups }
    );
  }
  ```

- **`getDataInTime` says which voxel each row belongs to.** With a `maskVolumeId`
  it returns `[values, ijkCoords]`. For a mask on another grid than the volume,
  5.x gave the same coordinate in every row: the last corner of the mask volume,
  or of the box that was painted, whether the mask has a voxel there or not. Now
  `ijkCoords[n]` is the voxel of the mask that `values[n]` belongs to, as it
  already was for a mask on the grid of the volume. Each one is an array of its
  own. `values[n]` has one value for each entry of
  `dimensionGroupNumbers`, also when a group is named twice: `[2, 1, 2]` gives
  three values. For a mask on another grid 5.x gave two, and the first was
  twice the value of group 2.
- **A group number needs the headers.** While headers are missing,
  `utilities.getImageDimensionGroup` can answer `undefined` for a 4D series.
  Do not store that answer before `utilities.areDimensionGroupsKnown(imageIds)`
  is true.
- **Gated NM files** use the slice that the file names. Each later time slot
  used to lie beyond the volume, so such a series can move against a CT.

### NIfTI files

`createNiftiImageIdsAndCacheMetadata` now gives the image IDs of **every**
volume of a 4D file: all slices of volume 1, then of volume 2. In 5.x it gave
the first volume only. Split the list as above before you choose the scheme.
A file with one volume gives the same IDs as before.

```ts
const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);

// The first volume only, as in 5.x.
displaySetRegistry.add('nifti', { imageIds: imageIdGroups[0] });
```

- The number of a group is its place in the file. NIfTI does not always say
  whether the fourth axis is time, a b-value or something else.
- The promise rejects for a file that is missing, broken or not supported,
  such as RGB24, INT64 or more than four dimensions. Catch it. A file that
  ends too early rejects the images after its end, and they no longer read
  as 0.
- **Values can differ from 5.x.** A file with only a slope or only an
  intercept is scaled now, big-endian files read right, and large values no
  longer wrap. Remove your own rescaling, and any swap of `pixelSpacing`: it
  is `[row, column]`.
- **`NIFTI_VOLUME_LOADED` waits for the voxels.** In 5.x it came after the
  header, with no slice loaded. It now comes once for each download, when the
  voxels are unpacked and scaled. Code that used it to learn of the header
  waits for the promise of `createNiftiImageIdsAndCacheMetadata` instead. For
  "every slice is loaded" use `volume.load(callback)`, which also calls back
  for a volume that is in the cache.
- **Compression is read from the file.** A `.nii.gz` file also opens from a
  blob URL, from a relative URL and from a server that unpacks it on the way.

## A task after the render of a frame

`renderingEngine.registerAfterRenderTask(task)` runs `task` after each frame
of the engine that drew viewports, with the ids of the viewports that the
frame drew (a frozen array). It runs synchronously in the animation frame of
the draw, right after the `IMAGE_RENDERED` events of that frame and before
the frame returns, so what it draws over a viewport shows in the same frame
as its pixels. It returns the function that removes the task; a task that
throws is logged and the frame goes on. Both rendering engines have it.

```ts
const remove = renderingEngine.registerAfterRenderTask((viewportIds) => {
  viewportIds.forEach((viewportId) => drawOverlay(viewportId));
});

remove();
```

## Events and image loading of a planar viewport

- **Canvas emits `IMAGE_RENDERED` once per completed frame.** Earlier 6.0
  builds also fired it while drawing each layer. A listener can now read the
  composited image, including visible labelmaps, when the event arrives.
  Remove any code that waits for one event per layer.
- **One event for new data: `DISPLAY_SETS_CHANGED`.** It replaces
  `VIEWPORT_NEW_IMAGE_SET` and `VOLUME_VIEWPORT_NEW_VOLUME`, which are gone
  from `Enums.Events`. Every viewport family fires it on its element: a
  planar, a 3D, a video, an ECG and a whole slide viewport. It fires once for
  each `setDisplaySets`, `addDisplaySet` and `removeDisplaySet` that commits,
  that is when the data of the call is loaded and bound and the getters of
  the viewport (`getDisplaySets()`, `getImageIds()`, `getActors()`,
  `getCurrentImageIdIndex()`) answer for the new display sets. A call that a
  newer `setDisplaySets` supersedes fires nothing, and so does a call that
  rejects. A `removeDisplaySet` of an id that the viewport does not show
  fires nothing. On a mount it fires after the first `NEW_IMAGE`, where the
  two old events fired. The detail has `displaySets` (each
  `{ displaySetId, role }`, as `getDisplaySets()` gives them),
  `sourceDisplaySetId`, `added`, `removed` and `sourceChanged`.
- **`DISPLAY_SETS_CHANGED` also fires for an overlay.** The two old events
  fired only when the source was mounted. The new event fires when a labelmap
  or another overlay is added or removed too, with `detail.sourceChanged`
  false. A listener that cares only for the source returns early then, or a
  cine stops each time a segmentation is shown. `sourceChanged` is true when
  the source is another display set, or when the call mounted it again, as
  each `setDisplaySets` does. A viewport that shows only overlays has no
  source: `detail.sourceDisplaySetId` is undefined.

  Before:

  ```ts
  element.addEventListener(Enums.Events.VIEWPORT_NEW_IMAGE_SET, restartCine);
  element.addEventListener(
    Enums.Events.VOLUME_VIEWPORT_NEW_VOLUME,
    restartCine
  );
  ```

  After:

  ```ts
  element.addEventListener(
    Enums.Events.DISPLAY_SETS_CHANGED,
    (evt: Types.EventTypes.DisplaySetsChangedEvent) => {
      if (!evt.detail.sourceChanged) {
        return;
      }

      restartCine();
    }
  );
  ```

  A listener that shows each layer, such as a histogram for each display
  set, reads `detail.displaySets` and needs no event of its own for the
  layers of a viewport.

- **The labelmap of a stack follows the slice without an event.** The tools
  draw the labelmap of a stack as one display set for each labelmap layer,
  whose image is the labelmap image of the slice on display. A scroll gives
  that display set the image of the new slice and fires no
  `DISPLAY_SETS_CHANGED`: its id stays the same in `getDisplaySets()`, and
  the actor entry of `getActors()` names the labelmap image of the slice
  (`referencedId`). The event fires when the labelmap is added or removed,
  and when a layer has no image on the new slice. A mask that is cut from a
  volume or from another series stays in the list while the plane lies
  beside it, and such a scroll fires nothing. `getVolumeIds()` lists no
  volume for it, with or without `includeSegmentations`: each labelmap image
  is a display set of its own, with no volume in the cache. Behind it,
  `viewport.addImages([{ displaySetId, imageId }])` with the id of a display
  set that the viewport shows replaces the image of that display set and
  fires nothing; a new id fires the event once, as before.

  A listener of the layers runs when a layer comes or goes, and no longer at
  each scroll:

  ```ts
  element.addEventListener(Enums.Events.DISPLAY_SETS_CHANGED, (evt) => {
    updateLayers(evt.detail.displaySets);
  });
  ```

  To follow the labelmap image of the current slice, listen for
  `NEW_IMAGE` and read `getActors()`.

- **One event for a new image: `NEW_IMAGE`.** It replaces `STACK_NEW_IMAGE`
  and `VOLUME_NEW_IMAGE`. No next viewport fires those two. `NEW_IMAGE` fires
  after another image of a stack shows, after another slice of a volume
  shows, and for each frame of a video. A listener for stacks and a listener
  for volumes become one listener. `detail.imageIndex` of `VOLUME_NEW_IMAGE`
  is `detail.sliceIndex` now. A listener that came from `STACK_NEW_IMAGE`
  and reads `detail.image` also runs for a volume, where there is no image:
  check `detail.image`. It fires for the
  source display set only: an overlay such as a labelmap fires nothing. The
  detail has the same keys in every mode:
  - `viewportId` and `renderingEngineId`.
  - `displaySetId` is the source display set, whose image shows.
  - `cause` says why it fired: `'mount'`, `'navigation'` (another image or
    slice) or `'betterStage'` (a sharper stage of the image on display).
  - `sliceIndex` is the index of the image that shows: the index of the
    image in a stack, the slice index of the view of a volume, the index of
    the frame of a video. The slice index of a volume counts along the view,
    in any orientation, and can run against the order of the image IDs.
    `viewport.getSliceIndex()` can be ahead of it, see [the image on display
    and the
    request](#the-image-on-display-and-the-image-that-was-asked-for).
    `setImageIdIndex` and `initialImageIdIndex` keep their names.
  - `numberOfSlices` is how many there are along the view, which is what
    `viewport.getNumberOfSlices()` gives.
  - `imageId` is the image on display, which is what
    `viewport.getCurrentImageId()` gives. It is undefined for a cut of a
    volume that shows no single image.
  - `image` is the image object where the viewport draws its images. It is
    undefined where it cuts the slice from the volume of the images, and on
    a video.
- **`NEW_IMAGE` fires once at a mount and once for each change.** At a mount
  it fires once, for what the mount shows: the image in the acquisition
  plane, or the slice of a reformat. The display sets are in place then, so
  every getter of the viewport answers in the listener. Then it fires once
  for each change of the image or of the slice of the source. A better stage
  of a progressive load of the image on display fires it again, with the
  better image and `cause: 'betterStage'`. Return early for that cause in a
  listener that moves another pane. A display set that is mounted over the
  source, such as the second volume of a fusion, fires none. When
  `removeDisplaySet()` takes the source away, the first display set left is
  the source, and it fires once with `cause: 'navigation'`: the place stays,
  but the image, the index and the number of slices are its own. While
  `setDisplaySets()` replaces or empties a scene, no old display set fires, so
  a linked pane stays until the new source shows. In 5.x a next
  viewport fired the old pair twice at the mount of a volume, the first time
  for a slice that it never showed, and once more for each display set over
  the source at a mount and at every scroll. A listener that waited for the
  second event of a mount, or that counted events, changes.
- **`CAMERA_MODIFIED` fires on each change of the view state,** a scroll
  included, and once after the source mounts. `detail.cause` says why:
  `'mount'`, `'resize'`, `'imageRequest'` (a stack was asked for another
  image, and the picture has not changed yet) or `'view'`. Use the cause to
  tell a mount or a resize. Do not compare `previousCamera` with `camera`.
  Code that follows the picture of a stack needs `NEW_IMAGE`. The order at a
  mount is `NEW_IMAGE`, `CAMERA_MODIFIED`, `DISPLAY_SETS_CHANGED`. Restoring
  the same planar state twice does not fire a second camera event.
  `CAMERA_RESET` fires from `resetViewState()` only, also in the acquisition
  plane, where the legacy stack viewport never fired it.
- **No `PRE_STACK_NEW_IMAGE` and no `STACK_VIEWPORT_SCROLL`.** Both are gone
  from `Enums.Events`, as are `STACK_NEW_IMAGE` and `VOLUME_NEW_IMAGE`. A
  scroll is a view state change like any other. `CAMERA_MODIFIED` fires at once when an
  index is asked for, before the image loads. `NEW_IMAGE` fires when the
  image or the slice shows.
- **One scroll event, `SCROLL_OUT_OF_BOUNDS`, when a scroll stops at an
  end.** `STACK_SCROLL_OUT_OF_BOUNDS`, `VOLUME_VIEWPORT_SCROLL` and
  `VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS` are gone. See
  [Scroll and its event](#scroll-and-its-event).
- **No `ACTORS_CHANGED` and no `CLIPPING_PLANES_UPDATED`.** Both are gone
  from `Enums.Events`. No next viewport has a list of actors to change or
  sets slab clipping planes on a vtk mapper. The
  [Events](./3-api-map.md#events) rows say what to listen to.
- **A failed image load is reported, and the index can be asked for again.**
  The image loader fires `IMAGE_LOAD_FAILED` on the `eventTarget` with the
  image id and the error. In 5.x the failure was an unhandled rejection on a
  next viewport and the index was never loaded again. `loadAndCacheImage` no
  longer leaves an unhandled rejection either: its own promise still rejects.
  A planar viewport does not fire the legacy `IMAGE_LOAD_ERROR`. The row of
  the event in [Events](./3-api-map.md#events) says what differs in the
  detail.
- **`setImageIdIndex()` resolves when the image is shown,** as on the legacy
  stack viewport, and `getCurrentImageIdIndex()` gives the requested index
  at once. The promise resolves too when the load failed, or when the user went
  on to another image meanwhile (see
  [Scroll and its event](#scroll-and-its-event)). In 5.x it resolved before the
  load and the index lagged behind until the image was drawn.
  `getCurrentImageId()` gives the image
  that is drawn, so the two can differ, see [the image on
  display](#the-image-on-display-and-the-image-that-was-asked-for). Before
  the first image of a mount is drawn it is undefined, also between
  `setDisplaySets()` and the first `NEW_IMAGE`, where the legacy stack
  viewport gave the image id of the index at once. The tools render on a
  viewport that shows nothing yet, so a tool that reads the image there
  waits for it: the ultrasound pleura and B-line tool finds no fan until the
  first image is drawn (`getFanShapeGeometryParameters()` gives false) and
  derives it at the next render.
- **A stack follows the image retrieve configuration.** Staged and
  progressive loading that is registered for `'stack'` with
  `imageRetrieveMetadataProvider` works with `setDisplaySets`. Without a
  configuration an image is requested as on the legacy stack viewport: as an
  interaction request with priority 5. In 5.x a next viewport requested it as
  a prefetch.
- **One appearance event in place of `VOI_MODIFIED` and
  `COLORMAP_MODIFIED`.** `DISPLAY_SET_APPEARANCE_CHANGED` fires once for each
  change, in every plane, on the GPU and on the CPU, with `cause` and
  `changedKeys`; a call that changes nothing fires none, where the legacy
  volume viewport fired for each call. A window
  set equal to the one on display fires one, because it becomes an override.
  A scroll to an image with another window of its own fires it with cause
  `'default'`, on the GPU and on the CPU; while a window is set a scroll
  fires none. A labelmap fires none. Its `volumeId` is the volume that the
  display set draws, none for a display set drawn as images, and stays the
  volume that the mount drew when the registration names another volume
  while the mount loads. See
  [The appearance event and the two getters](#the-appearance-event-and-the-two-getters).
- **`suppressEvents` in the options of a planar viewport is honoured.** No
  call takes a `suppressEvents` argument.
- **One rule answers `isReferenceViewable` on a planar viewport, however it
  draws.** A planar viewport draws the images of a display set as they are,
  or cuts its slices from their volume, and moves to the volume by itself
  when it turns. The answer does not follow that choice, nor a change of
  render backend or texture mode: the same display set on the same slice
  gives the same answer. A reference is viewable when what it names is
  mounted (its frame of reference, display set, volume or image) and it lies
  in the plane, on the slice and in the dimension group on display;
  `withNavigation` also takes another slice or dimension group of that
  plane, `withOrientation` another plane. The legacy stack viewport and the
  legacy volume viewport had two rule sets, and 6.0 betas up to beta.5 kept
  both inside one viewport, so a pane flipped its answers after a turn to
  another plane and back, with the same image on screen. The cases that
  changed are in the bullets below.
- **`isReferenceViewable` honours `asOverlay`,** so a labelmap image that is
  not among the images of the viewport but lies on the geometry of the image
  on display shows. With `asNearbyProjection` a reference by a focal point
  shows when the point lies within half a slice of the slice on display:
  half the distance to the next image in the plane of the images (see "The
  half slice of a stack is half the distance to the next image" below), half
  the scroll step of the volume along the view in another plane, without the
  upper edge along the normal. A reference that only its point places takes
  the same half slice without the option (see
  [An annotation shows on the slices where it lies](#an-annotation-shows-on-the-slices-where-it-lies)).
- **`isReferenceViewable` honours `asVolume`,** which asks whether a volume
  of the data could show the reference, in any plane and at any slice, also
  when the images form no regular grid. A reference that names no image is
  viewable with it when it names a volume or a frame of reference and is in
  the frame of reference of the viewport, as on the legacy stack viewport. A
  reference that names an image by `referencedImageURI` alone is viewable so
  only when the viewport has that image. The legacy volume viewport, and 6.0
  betas where the viewport drew a volume, did not read it.
- **`withOrientation` turns what can show another plane.** A volume, and
  images that form a regular grid, which `setViewReference` turns to another
  plane by a move to their volume. Images that form no regular grid stay in
  their plane and do not read it. Alone it turns the view about its focal
  point: a reference is viewable when it lies on the slice of its plane
  through that point. With `withNavigation` it is viewable on any slice of
  that plane, which `setViewReference` goes to. The legacy volume viewport
  compared the slice index of a reference of another plane with its own
  slice index there, so it took a sagittal slice 4 on an axial slice 4. 6.0
  betas did not read it where the viewport drew the images.
- **A view reference crosses between a stack and a volume of the same
  images.** A next view reference names its display set (`displaySetId`). A planar
  viewport of another display set that has the image that the reference
  names takes it, as the legacy stack and volume viewports did:
  `isReferenceViewable(viewRef, { withNavigation: true })` is true, and
  `setViewReference(viewRef)` shows that image. The slice index and the
  volume of such a reference count in the other display set and are not
  asked. A reference of other images, or of a plane that the viewport does
  not show, is not viewable. Without the option the answer is true when the
  viewport shows that image; the legacy volume viewport compared the slice
  index of the stack with its own there, and answered false.
- **The slice index of a reference counts the way the reference counts.**
  Where the viewport draws the images, its slice index counts the image ids
  in their order; where it cuts them from their volume, it counts the slices
  of its view, sorted by position, and `getViewReference()` names the
  volume. A reference that counts the other way (it names a `volumeId` and
  the viewport draws the images, or the other way round) is checked by the
  image that it names, by its plane restriction or by its focal point, not
  by its slice index. This is the case of one display set drawn from its
  images in one viewport and from its volume in another, and of a reference
  that names no display set, as the annotations of the legacy stack viewport
  keep: `volume.isReferenceViewable(stack.getViewReference())` is true when
  the volume shows the image of the stack, in whatever order the stack holds
  its images. The legacy volume viewport compared the slice index of the
  stack with the slice of the volume and answered false when the two orders
  differ. A reference that has only a slice index, as `{ sliceIndex }`, is
  checked by it in the slices of the viewport, as `getCurrentImageIdIndex()`
  of that viewport gives them; the same image can have another index where
  the volume is drawn, when the image ids run against the view.
  `setViewReference` on a volume uses a slice index only with the `volumeId`
  of the volume, as before. `getViewReference({ sliceIndex })` of a viewport
  that draws the images places the focal point and the plane restriction on
  the image of that slice, as a volume does; before, they stayed on the
  image on display while the reference named the other image.
- **A reference of data that is no longer registered is taken by its image or
  its plane.** The check does not read the display set that a reference names
  in `displaySetRegistry`, nor its volume in the cache, so an application can
  remove the display set of a viewport that it closes while annotations keep
  references to it. A reference that names an image is viewable on a planar
  viewport that has that image, as on the legacy stack and volume viewports.
  A reference that names no image, as that of a sagittal slice, is viewable
  by its plane on a planar viewport of its frame of reference, however it
  draws, and on a 3D viewport: with navigation in that plane, without it on
  the slice of its point, as the legacy volume viewports took it with
  navigation. The legacy stack viewport took such a reference only with
  `asVolume`. A reference that names neither an image nor a plane, as
  `{ displaySetId, volumeId }`, is viewable only on a viewport that shows that
  display set or that volume. A reference that names only a frame of
  reference places nothing: it is viewable on any slice of a viewport of
  that frame, as on the legacy volume viewport; the legacy stack viewport
  took it only with `asVolume`. An earlier build of
  6.0 refused a reference of a display set that was not registered, or of a
  volume that was not in the cache, with every option, and a reference of
  another display set that names no image. `setViewReference` already moved
  to such a reference. Before, an application kept the registration while a
  reference to it could be shown; now it can remove it:

  ```js
  renderingEngine.disableElement(stackViewportId);
  displaySetRegistry.remove(stackDisplaySetId);

  if (
    volumeViewport.isReferenceViewable(annotation.metadata, {
      withNavigation: true,
    })
  ) {
    volumeViewport.setViewReference(annotation.metadata);
  }
  ```

- **A stack stays where it is for a reference of other images.** Where the
  viewport draws its images, `setViewReference` with a reference
  that names an image it does not hold moves nothing, whatever slice index or focal point comes
  with it, as on the legacy stack viewport. In 5.x the next stack went to the
  slice index of such a reference, which counts in the other series. Where
  the viewport cuts the slice from the volume of the images, a reference of
  another series in the same frame of reference still moves the view to its
  plane, as on the legacy volume viewport.
- **A stack stays where it is for a reference of a volume that names no
  image.** A sagittal or coronal reconstruction can give a
  `volumeId`, no image, and a slice index that counts in the slices of that
  view. Where the viewport draws the images, `setViewReference` moves
  nothing for it unless the images can turn to that plane, as
  `isReferenceViewable(viewRef, { withNavigation: true })` answers false: the
  plane is another one, which takes `withOrientation`. The legacy stack
  viewport went to the
  image of the stack at that slice index (a sagittal slice 16 put a stack of
  8 images on its last image). A stack that shows that volume as an overlay
  still goes to the image at the point of the reference. To show the
  reference, the application mounts the display set of the reference, and
  the viewport turns to its plane by itself:

  ```js
  // Before: the stack went to the image at viewRef.sliceIndex
  stackViewport.setViewReference(sagittalViewport.getViewReference());

  // After
  const viewRef = sagittalViewport.getViewReference();
  const turn = { withNavigation: true, withOrientation: true };

  if (!stackViewport.isReferenceViewable(viewRef, turn)) {
    await stackViewport.setDisplaySets({ displaySetId: viewRef.displaySetId });
  }

  stackViewport.setViewReference(viewRef);
  ```

- **A view of the plane of the images decides a reference of one of its
  images by the image.** There `isReferenceViewable(viewRef, { withNavigation:
true })` is true for a reference that names an image of the viewport
  whatever plane it names, as on the legacy stack viewport, because each
  image shows in its own plane. So the images of a series in several
  orientations take a reference of an image of another orientation, also
  with the `viewPlaneNormal` or the `planeRestriction` of that image. In 5.x
  the next planar viewport checked that plane against the plane on display
  and answered false. A reference whose `referencedImageId` is the image on
  display is viewable with no options at all, whatever plane it names, as
  on the legacy stack viewport, also where the viewport cuts that image from
  its volume. A view in another plane, a reformat, shows no image of the
  series: there an image of the viewport is viewable with orientation and
  navigation, as the plane of the image is another one.
- **A reference of a frame of reference, a plane or points is placed by its
  point.** A reference that names no image, no slice index, no range and no
  plane restriction, as a 3D point annotation or
  `{ FrameOfReferenceUID, viewPlaneNormal, cameraFocalPoint }`, is viewable
  on the slice that holds its focal point, which reaches half a slice to
  each side (the next bullet), with or without `asNearbyProjection`, and with
  navigation on every slice of its plane. One without a focal point is placed by the points of its
  annotation (the option `points`), each of which must lie there; one with
  neither, as `{ FrameOfReferenceUID }` or `{ displaySetId }`, is viewable on
  every slice. `setViewReference` goes to the image nearest to the point, as
  a volume of the images goes to its slice, so the setter and
  `isReferenceViewable(viewRef, { withNavigation: true })` agree.

  ```ts
  const pointReference = {
    FrameOfReferenceUID,
    viewPlaneNormal,
    cameraFocalPoint,
  };

  viewport.isReferenceViewable(pointReference);
  // Before, where the viewport drew the images: false on every slice, also
  // with withNavigation, as the legacy stack viewport of 5.18.3. Where it
  // drew the volume: true on every slice of the plane.
  // After: true on the slice that holds the point, within half a slice, and
  // with withNavigation on every slice of the plane.
  viewport.setViewReference(pointReference);
  // Before, where the viewport drew the images: no move. After: to the image
  // nearest to the point.
  ```

  The 5.x call `stackViewport.setViewReference({ cameraFocalPoint: point })`
  goes to the image nearest to the point again.

- **The half slice of a stack is half the distance to the next image.**
  With `asNearbyProjection` a stack takes a point that belongs to the image
  on display: the image of the stack nearest to the point along the normal
  of the image. Towards a neighbour image the image reaches half the
  distance to that neighbour (on each side its own neighbour, so a stack of
  uneven spacing has an uneven half slice); beyond the first or the last
  image, half the distance to its one neighbour. A volume view has the same
  half slice, half its scroll step. A point halfway between two images
  belongs to the one further along the view plane normal. The legacy 5.x stack viewport used
  half the z spacing of the image data. With its 0.001 mm spacing it
  only accepted a point within 0.0005 mm of the
  image: a 3D point annotation 0.2 mm from the image did not show.

  ```ts
  // A stack of images 1 mm apart, on the image at z = 10
  viewport.isReferenceViewable(
    { FrameOfReferenceUID, cameraFocalPoint: [x, y, 10.3] },
    { asNearbyProjection: true }
  );
  // Before: false (within 0.0005 mm only)
  // After: true (within 0.5 mm, half the distance to the next image), also
  // without the option
  ```

  The neighbours are the images before and after the image on display in
  the stack, with a position and an orientation in their image plane
  metadata, in a plane parallel to the image and not on it. A stack of one
  image, or one whose neighbours have no position, lie in another plane or
  at the same position (the frames of a multiframe image without a
  position of each frame), takes half the `spacingBetweenSlices` of the
  image on display, else half its `sliceThickness`, and without either keeps
  the half slice of 5.x (0.0005 mm). The z spacing of the image data of a
  stack (`getImageData().spacing[2]`) stays 0.001 mm; other code reads it.

  What changes with it: `isReferenceViewable` and
  `getReferenceViewableCheck()` with `asNearbyProjection`, and for a
  reference that only its point places without it, and the annotations that
  `filterAnnotationsForDisplay(viewport, annotations)` keeps (see
  [An annotation shows on the slices where it lies](#an-annotation-shows-on-the-slices-where-it-lies)),
  in the plane of the images whether the viewport draws them or cuts them
  from their volume. In another plane the half slice is half the scroll step
  of the volume along the view, `rendering.sliceStepMeasure`: on an oblique
  view it is longer than the spacing of the volume along the normal, which
  6.0 betas took, so the slices of the view leave no point out.

- **A stack takes a slice index only of its own display set.** Where the
  viewport draws its images,
  `setViewReference({ displaySetId: 'other', sliceIndex: 3 })` moves
  nothing. A slice index past the last
  image or between two images moves nothing either. A slice index with no
  display set, or with the display set of the stack, goes to that image.
- **The referenced image of a cut slice is the image of the slice on
  display.** Where the viewport cuts the slice from the volume of the
  images, `getViewReference()` names the image of the slice whose centre is
  its `cameraFocalPoint`. A slice that lies on no image, as a slice of an
  oblique view, names none.
- **A cut slice goes where the legacy volume went for a part of a
  reference.** Where the viewport cuts the slice from the volume of the
  images, `setViewReference` uses a `sliceIndex` only with the
  `volumeId` of the volume and a `viewPlaneNormal`; a slice index without
  them moves nothing. In the acquisition plane a named image goes before a
  `cameraFocalPoint`, and an image of another series of the frame of
  reference moves the view to the plane of its image position. In 5.x the
  next viewport went to a bare slice index in the order of the view, and to
  the focal point before the image. For a reference of another frame of
  reference, or of none, the legacy volume viewport threw "Incompatible view
  refs"; a planar viewport moves nothing and does not throw, except for a
  reference that names an image of the volume (next line). A
  `cameraFocalPoint` without a frame of reference still moves it.
- **A reference of an image needs no frame of reference.** A reference that
  names an image (`referencedImageId` or `referencedImageURI`) and no
  `FrameOfReferenceUID` is decided by the image, which names its data
  itself: it is viewable when the slice on display shows that image, and
  with navigation when the viewport has it, also where the viewport cuts the
  image from its volume. The legacy volume viewport, and 6.0 betas where the
  viewport drew the volume, refused it with every option. `setViewReference`
  with such a reference goes to the image when the viewport has it, where
  the legacy volume viewport threw "Incompatible view refs". The legacy
  volume viewport did not read the image of a reference with a frame of
  reference either, and answered true for any image of its frame of
  reference when the reference had no `sliceIndex`; a planar viewport shows
  it on the slice of that image.
- **A reference with a value that is not finite moves nothing.** A view
  reference whose `cameraFocalPoint`, `viewPlaneNormal`, `viewUp`, plane
  restriction or `sliceIndex` holds NaN or an infinity, as the centre of an
  empty segment gives, is not viewable with any option, and
  `setViewReference` moves nothing and does not throw, in both modes. The
  legacy volume viewport threw "Incompatible view refs" for a focal point of
  NaN and stayed. In 5.x the next planar viewport went to slice NaN and drew
  nothing.
- **A reference of a sagittal or a coronal slice is viewable with navigation
  on every slice of that view.** Its slice index counts in the slices along
  the view, as on the legacy volume viewport. In 5.x the next planar
  viewport counted it against the number of images, so
  `isReferenceViewable(viewRef, { withNavigation: true })` answered false for
  most sagittal and coronal slices of a CT, and a viewport that copied
  another only after that check stayed on its slice. With
  `{ withOrientation: true, withNavigation: true }` a reference of another
  plane of the volume with a point (its focal point, as `getViewReference()`
  gives it, or the point of its plane restriction) is viewable whatever its
  slice index, which counts in the slices of its own plane, and
  `setViewReference` turns the view and goes to that point. In 5.x the next
  planar viewport checked it against the slices of the view, so an axial
  view of 8 slices refused a sagittal reference at slice 16.
- **A slice index of another plane without a point is no slice of the
  view.** A reference with a slice index and a plane that is not the plane
  of the view (its view plane normal, or the plane of its plane
  restriction), and no point, names a slice of the grid of that plane, which
  the view does not have: `isReferenceViewable` refuses it with every
  option and `setViewReference` moves nothing. The 5.x volume viewport
  changed the orientation but ignored the slice index.

  ```js
  // An axial view of a volume of 64 x 48 x 20 voxels
  const sagittal40 = {
    FrameOfReferenceUID,
    volumeId,
    viewPlaneNormal: [1, 0, 0],
    sliceIndex: 40,
  };

  viewport.isReferenceViewable(sagittal40, {
    withOrientation: true,
    withNavigation: true,
  });
  viewport.setViewReference(sagittal40);

  // Now: false, and the view stays axial on its slice. Give a point
  // (cameraFocalPoint) to go there, or use getVolumeSliceGrid to turn a
  // slice index of that plane into its point:
  const grid = utilities.getVolumeSliceGrid({
    volumeId,
    orientation: Enums.OrientationAxis.SAGITTAL,
  });

  viewport.setViewReference(grid.getViewReference(40));
  ```

- **A reference of a volume is viewable on every display set of that
  volume.** Two display sets that register the same `volumeId` show the same
  voxels, so a viewport of one takes a reference that names the other as its
  `displaySetId` and that volume as its `volumeId` as its own reference: its plane
  and its slice index count, as on the legacy volume viewport, which had no
  display set id. In 5.x the next viewports refused such a reference that
  names no image (a sagittal or a coronal one) with every option.
- **A reference of an overlay moves the view and keeps the source.** When the
  display set that a reference names (by `displaySetId`, `volumeId` or image) is
  an overlay of a planar viewport, as the PET of a fusion,
  `setViewReference` moves the view to the plane and the point of the
  reference, and the source and the order of the layers stay, as on the
  legacy volume viewport. The slice index of such a reference counts in the
  overlay and is not used; a stack goes to its image at the point of the
  reference. In 5.x the next planar viewport made the overlay its source.
  A reference that names the source, or a display set that the viewport
  does not show, does what it did; the dimension group of a dynamic overlay
  is selected as before, for the viewport alone (see
  [The dimension group of a dynamic volume](#the-dimension-group-of-a-dynamic-volume)).
- **No view reference changes the source.** `setViewReference` moves the
  view and never makes the display set that it names the source. This holds
  also while `addDisplaySet(displaySetId, { role: 'source' })` mounts its
  display set: a reference of the old source that comes before the new layer
  is in place, as from a synchronizer, moves the view and leaves the new
  source. An earlier build of 6.0 made the old source the source again there:
  after the mount `getSourceDisplaySetId()` named the old display set and
  `getRenderPlan()` put it first, while the layers gave the role of the
  source to the new one. To change the source, mount the display set with
  `role: 'source'`.
- **`ELEMENT_DISABLED` carries the viewport that closes** in
  `detail.viewport`. Prefer it to a lookup by ID: if you open a new pane
  under the same IDs before you destroy the old engine, the IDs name the new
  one already.
- **`IMAGE_SPACING_CALIBRATED` fires from `calibrateSpacing(imageId)`,** and
  its detail has `worldToIndex` and `scale`. It does not fire by itself when
  a newly shown image has another calibration, as it did on the legacy stack
  viewport. `utilities.calibrateImageSpacing` of the tools makes the call. An
  application that writes a calibration into the metadata itself makes the
  call too, or the annotations of that image are not worked out again.
- **`getFrameOfReferenceUID()` always returns a string.** It takes no slice
  index. For images without a frame of reference it is a name made from the
  set of their images, `noFrameOfReference-<number of images>-<digest>`, where
  the legacy viewport returned undefined. The digest is the SHA-256 of the
  sorted URIs of the images (`utilities.imageIdToURI`) as a JSON array, read
  as UTF-16 code units of two bytes, the high byte first, in 64 hexadecimal
  digits, so two different sets of images do not get one name.
  `utilities.getImagesFrameOfReferenceUID(imageIds)` gives that name, and a
  surface that polySeg converts from a labelmap of such images takes it, so
  `SegmentationIntersectionTool` draws its cut on the planar viewports of
  the images. So every planar viewport and every display set of the same
  images has the same frame of reference, as on the legacy viewports: each
  takes the view references of the others, and an annotation drawn on one of
  them is in the group of the others and shows on each viewport of its
  image. Other images
  without a frame of reference have another one: their annotations are in
  another group, where the legacy viewports put the annotations of all such
  images in one group (`undefined`), and `getAnnotations(toolName, element)`
  gave them all. In 5.x the next planar viewport made up a frame of
  reference for each viewport, so two viewports of the same images did not
  share annotations or view references. Only a viewport with no data still
  gives the 5.x name made of the type and the id of the viewport
  (`planarNext-viewport-<viewportId>`). An earlier build of 6.0 made the name
  with a 32-bit hash in place of the digest (the FNV-1a hash of the sorted
  URIs joined by new lines, `utilities.fnv1aHash`). A view reference saved
  with that earlier name still restores: `setViewReference` and
  `isReferenceViewable` take it in place of the new name, at the top of the
  reference and in its plane restriction, when it names one of the images of
  the viewport, and `getViewReference` gives the new name.
- **Stored annotations of images without a frame of reference take the new
  name.** An annotation stored from 5.x, or from a 5.x next viewport, holds
  `undefined` or `planarNext-viewport-<viewportId>` in
  `metadata.FrameOfReferenceUID`, and in `metadata.planeRestriction` when
  it has one. An annotation stored from an earlier build of 6.0 may hold the
  earlier name of the same images. Confirm the source image and geometry
  first. For these synthetic IDs only, use the current viewport's frame in
  both metadata fields before inserting the record. A real DICOM frame
  mismatch needs registration. Changing a UID cannot align geometry.

  ```ts
  import type { PlanarViewport } from '@cornerstonejs/core';
  import { annotation, type Types } from '@cornerstonejs/tools';

  function restoreAnnotation(
    stored: Types.Annotation,
    viewport: PlanarViewport
  ): void {
    const frameOfReferenceUID = viewport.getFrameOfReferenceUID();
    const { metadata } = stored;

    if (metadata) {
      metadata.FrameOfReferenceUID = frameOfReferenceUID;

      if (metadata.planeRestriction) {
        metadata.planeRestriction.FrameOfReferenceUID = frameOfReferenceUID;
      }
    }

    const uid = annotation.state.addAnnotation(stored, { viewport });
    if (!uid) throw new Error('Annotation import refused');
  }
  ```

- **`getImageData()` of a stack gives a plain object as `imageData`,** not a
  vtk.js image data. It has `getDirection`, `getDimensions`, `getSpacing`,
  `getBounds`, `worldToIndex` and `indexToWorld`, on the GPU and on the CPU.
  So the bounds and the value at a world point are read in one way for a
  stack and for a volume, see the rows `getBounds()` and
  `getIntensityFromWorld()` of
  [the map](./3-api-map.md#members-of-the-volume-viewport-only).
- **`getDefaultImageData()` of a planar viewport answers on the CPU too.** For
  a volume drawn on the CPU it gives the vtk.js image data of the volume, as
  for a CPU slice drawn on the GPU. For a stack drawn on the CPU it gives the `imageData`
  of `getImageData()`, the plain object above. The 5.x next planar viewport
  gave undefined for both, so the ONNX segmentation controller of
  `@cornerstonejs/ai` threw on a CPU viewport.

### The image on display and the image that was asked for

While a stack loads the image of a scroll, and after that load failed, the
viewport has two answers. A video has the same two while it seeks.

| About the picture                                                                                                                                   | About the request                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `getCurrentImageId()`, `getViewReference()`, `getViewReferenceId()`, `getImageData()`, `isReferenceViewable()`, `NEW_IMAGE`, the findings on screen | `getCurrentImageIdIndex()`, `getSliceIndex()`, `getViewState()`, for a video also `getFrameNumber()` and `getCurrentTime()` |

Never pair an ID from the left with an index from the right. The index of
the picture is `viewport.getViewReference().sliceIndex`, or
`detail.sliceIndex` in a listener of `NEW_IMAGE`. After a failed load
`getCurrentImageId()` stays with the image before. `viewportStatus` is
`LOADING` or `LOAD_FAILED` meanwhile, and no drawing can start. Pan, zoom
and window still draw the old image, so `IMAGE_RENDERED` can fire with the
status `LOADING`. To ask about the new image, await the jump:

```ts
await viewport.setImageIdIndex(40);
viewport.isReferenceViewable(reference);
```

The promise resolves also when the load failed, or when the user went on to
another image meanwhile. `getCurrentImageId()` says which image shows.

**A click belongs to the picture under it.** The tools hold a click back for
400 ms, as the possible first half of a double click. When code changes the
view, the dimension group or the display sets of that viewport meanwhile, or
the active segment, the active segmentation or a tool that is active or
passive, the click is delivered first, with its own picture and target. The
second click is then a click of its own, and `MOUSE_DOUBLE_CLICK` does not
fire. A request that changes nothing leaves the double click alone. A click
is dropped, without `MOUSE_DOWN` and `MOUSE_CLICK`, when its picture is gone by
then: another image was on its way already, the viewport was closed, or a
callback of `batch` moved the view. A button that is still down begins on the
picture of its delivery.

### An annotation shows on the slices where it lies

A planar viewport decides which annotations show on the slice on display in
two steps, the same whether it draws the images of a display set or cuts
the slice from their volume, on the GPU and on the CPU, as 3D Slicer does:

1. **Scope:** the scope rules of the viewport, the eyes and the frame of
   reference decide which annotations belong to it (see
   [Choose what travels between panes](./6-display-layer.md#choose-what-travels-between-panes)).
2. **Place:** one geometric test decides which of those lie on the slice.

The slice reaches half the distance to the next slice on each side: in the
plane of the images, half the distance to the neighbouring image on that
side; in another plane, half the scroll step of the volume along the view.
The slab thickness does not count. A point at the signed distance `d` from
the plane of the slice, along the view plane normal, lies on the slice when
`-h <= d < h`, so a point halfway between two slices lies on one of them:
the one further along the normal.

- **The Probe and the drag probe:** the annotation, one point, shows in any
  orientation when its point lies on the slice, so a Probe shows on the
  axial, the sagittal and the coronal slice through its point. So does one
  point of a tool built on `ProbeTool`, as a tool instance of the Probe
  (`toolGroup.addToolInstance(toolName, 'Probe')`). The tool class
  registered for the `toolName` of the annotation decides: an annotation
  whose tool is not registered keeps to its plane, and so does a prompt
  built on the Probe that one viewport keeps for itself (`viewportLocal`
  tool state, as the include and exclude markers of `@cornerstonejs/ai`).
- **A shape with a plane**, also of one point, as a key image with its
  point, a label, an ETDRS grid or a contour while it has its first point
  only. The plane is the `viewPlaneNormal` that it stores, else the normal
  of its `planeRestriction`, else the normal of the image that it names. It
  must be parallel to the slice (the cosine of the angle at least 0.999),
  and the depths of all its points (its handles, else the polyline of its
  contour) must reach the slice: a contour that tilts across several slices
  shows on each of them.
- **Points without a plane**, as a 3D annotation of several points: every
  point lies on the slice.
- **Never:** an annotation of another frame of reference, or with a point,
  a normal or a focal point that is not a finite number.
- **By its reference, as before:** an annotation on the canvas (always), one
  with a range of slices (`multiSliceReference`, on the slices of its range),
  and one that no point places, as a key image without a point (where the
  viewport shows what it names). On a slice that its place cannot tell from
  the other images of the viewport, an annotation that names an image shows
  on that image only: images without a position of their own (an
  ultrasound, a photograph, whose loader fills in default values), and the
  frames of a cine at one position.

`utilities.planar.filterAnnotationsForDisplay(viewport, annotations)` applies
both steps, and `context.forViewport(viewport).inspect(target).position` reports
the second (`'onSlice'`, `'otherSlice'`, `'otherPlane'`). With
`withNavigation`, `withOrientation` or `asVolume` in its options the filter
asks what the viewport could show after a move or a turn, which
`isReferenceViewable` answers, the same for both ways of drawing.
`utilities.planar.filterAnnotationsWithinSlice(annotations, camera, spacing)`
applies the place test to the visible annotations for slices `spacing`
apart around the focal point of the camera, with no frame of reference to
check; there an annotation that no point places shows when its plane is
parallel, as before.

```ts
// Images 1 mm apart. A Probe and a Label at z = 10.3, a Length on the image
// at z = 10.
filterAnnotationsForDisplay(viewport, [probe, label, length]);
// On the image at z = 10: all three. On the image at z = 11: none.
// On the sagittal slice through the Probe: the Probe only.
```

| Before                                                | The rule                                                                                                                                                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.x stack viewport                                    | By the image: an annotation showed on the image that it names, and one that names no image did not show.                                                                                                                                     |
| 5.x volume viewport, and 6.0 betas that drew a volume | One point: a parallel plane, and its first handle or polyline point within half the slice spacing plus 0.001 mm on both sides. A tilted shape showed by its first point, a Probe only in its own plane, and no frame of reference was asked. |
| 6.0 betas that drew the images                        | By the image on display; another series by its first point within half a slice; no image only exactly on the plane. The same slice of a volume kept more.                                                                                    |

### An overlay of a streaming volume shows no copy of another slice

A volume that loads with the interleaved retrieve stages
(`ProgressiveRetrieveImages.coarseInterleavedRetrieveStages`, the default of
OHIF) first fills each frame that has not arrived with a copy of the image of a
loaded frame near it, up to 32 frames away. A source shows those copies: they
are its coarse preview, and that stays. In 5.x an overlay
drew them too, so a PET over a CT showed another slice of the PET (in OHIF, a
copy of the frame 27 slices away, then of a neighbour) until the frame on the
plane of the CT arrived.

In 6.0 an overlay draws nothing where its plane reads a frame that holds no data
of its own position (a copy, or nothing yet), until that frame arrives at any
quality (`SUBRESOLUTION` and up). In the acquisition plane that is the frame on
the plane; between two frames the nearest one, within half a slice, is enough
for the sampled slice paths, which then read it alone; a slab needs every frame
of the slab, and a sagittal, coronal or oblique plane every frame that it
crosses, so such an overlay shows once the frames that it crosses have loaded.
The application changes nothing; a labelmap is not a streaming volume and
draws as before.

```ts
viewport.setDisplaySets(
  {
    displaySetId: 'ct',
    options: {
      orientation: Enums.OrientationAxis.AXIAL,
      initialImageIdIndex: 40,
    },
  },
  { displaySetId: 'pt', options: { role: 'overlay' } }
);
// Before: the PET layer showed copies of other PET slices while it loaded.
// Now: the PET layer is empty on slice 40 until its frame there arrives.
```

### One IMAGE_VOLUME_MODIFIED for an image and its copies

A streaming volume fired `IMAGE_VOLUME_MODIFIED` once for each frame that a
delivery changed. The interleaved retrieve stages copy each image that arrives
into the empty frames near it, in the same task, so the 135 images of a PET
fired 518 events, and every listener ran 518 times. In 6.0 the volume fires one
event for the deliveries of one task (an image and its copies, or one batch of
the images that the cache already held): 135 events for that PET. The event
fires in a microtask after the deliveries, before any render, and the last one
before `IMAGE_VOLUME_LOADING_COMPLETED`. Its detail is as before
(`volumeId`, `numberOfFrames`, `framesProcessed`, `FrameOfReferenceUID`), with
the numbers of the last delivery.

```ts
eventTarget.addEventListener(Events.IMAGE_VOLUME_MODIFIED, onModified);
volume.load();
// Before: onModified ran once for each frame that a delivery changed (518).
// Now: once for each image and the copies of it (135), never after
// IMAGE_VOLUME_LOADING_COMPLETED.
```

A listener that counted the events to follow the load reads
`detail.framesProcessed` or `volume.getImageQuality(index)` instead. While a
volume loads, the sampled slice paths of a planar viewport draw again only when
a frame that their plane reads changed, so a copy into a frame that the view
does not show costs no sample of the slice. Both backends follow that rule: on
the CPU (`renderBackend: 'cpu'`) a change of a frame of the plane draws at the
next animation frame, and a plane across the frames draws at the pace of the
GPU, about ten times a second. The
`rendering.planar.cpuVolume.volumeModifiedThrottleMs` throttle (5000 ms by
default) holds only for an edit of the voxels of a loaded volume.

### The default window of a streaming volume

A volume whose metadata gives no window takes the range of the values of its
canonical middle image (see
[One window for a pane drawn from its volume](#one-window-for-a-pane-drawn-from-its-volume)).
That image came from a second request, made after the volume had queued every
request of its retrieve stages, so the mount of the volume (`setDisplaySets`)
waited for the whole load. In 6.0 the window of a streaming volume reads the
image that the volume itself loads: the image of the cache once the volume
has that frame, else the pending request of the volume for it. A volume that
does not stream loads the image as before. The stages ask for the image in
the middle of the list first: a position between 0 and 1 of a stage is
rounded to the nearest image, so position 0.5 is image `floor(N / 2)` for an
even count too (it was `floor((N - 1) / 2)`). A PT volume scaled to SUV takes
the window 0 to 5.

A planar viewport does not wait for that image. The mount resolves, and the
first slice that arrived is drawn at once with the range of the values of the
images that arrived as its window. When the middle image arrives, the window
becomes its range once, and `DISPLAY_SET_APPEARANCE_CHANGED` fires once with
cause `'default'`. A window that the user or the application set before stays
on display; the default changes under it, for a reset.

```ts
await viewport.setDisplaySets({
  displaySetId: 'pt',
  options: { orientation: Enums.OrientationAxis.AXIAL },
});
// Before: resolved after every image of a PET without a window had loaded.
// Now: resolves without waiting for an image; the window follows when the
// middle image arrives.
```

### When a pane draws while a volume loads

A streaming volume asked every rendering engine to render each viewport that
showed it at every 2% of its deliveries (`utilities.autoLoad`), and once more
at the end of its load. In 6.0 the volume asks for no render while it loads:
the render path of each layer that shows it follows `IMAGE_VOLUME_MODIFIED`
and `IMAGE_VOLUME_LOADING_COMPLETED` and draws its pane only when its own
picture can have changed, at most once per animation frame:

- a plane that reads a few frames (the acquisition plane of the volume, a thin
  slab along it) draws at the next animation frame when one of its frames
  changed, and nothing for a delivery into another frame;
- a plane that reads most frames (the other planes of the grid, an oblique
  plane, a slab such as a MIP over the whole volume, on the sampled slice
  paths and on the slab path of the 3D texture) draws at the ticks of one
  clock that every loading picture shares, every 100 ms, so the layers and
  the panes that a load changes draw in the same animation frame; the first
  delivery that gives such a pane something to show is drawn at the next
  animation frame, and the ticks pace only the updates after it (the
  sagittal and coronal panes of OHIF's TMTV layout showed their first rows up
  to 100 ms after they arrived);
- an overlay that draws nothing yet (its frames hold no data of its plane)
  draws no frame until it has something to draw;
- the end of the load draws at once.

In the TMTV layout of OHIF (ten panes, a CT and a PET streaming) the panes
drew 263 frames during the load in a page without OHIF, and 5.18.3 drew 274;
they draw 31 now, and the pictures at the end are the same. `utilities.autoLoad(volumeId)`
is unchanged: an application that calls it still renders every viewport that
shows the volume. The protected fields `autoRenderOnLoad`, `reRenderFraction`
and `reRenderTarget` of the streaming volume are gone.

```ts
document.addEventListener('CORNERSTONE_IMAGE_RENDERED', countFrames, true);
await viewport.setDisplaySets({
  displaySetId: 'pt',
  options: { orientation: Enums.OrientationAxis.AXIAL },
});
// Before: every pane that shows the PET fired IMAGE_RENDERED at every 2% of
// its deliveries, whether its picture changed or not.
// Now: a pane fires IMAGE_RENDERED when its picture changed: about 10 times a
// second for a pane across the frames, once per arriving frame of its plane
// for the acquisition plane.
```

An application that drew something of its own on each render of a pane during
a load (a progress overlay that listens to `IMAGE_RENDERED`) listens to
`IMAGE_VOLUME_MODIFIED` and reads `detail.framesProcessed` instead.

### A volume whose requests the application queued loads once

`getImageLoadRequests()` hands out the requests of the images of a streaming
volume, for an application that orders the requests of several volumes itself
(OHIF's `interleaveTopToBottom`: one request of the CT, one of the PET, in
turn). Asking for the requests changes nothing about the volume. It counts as
loading from its first running request, or from a `load()` that finds queued
ones. Put the requests into `imageLoadPoolManager` with their
`additionalDetails` **before** the mount. The mount then joins that load,
starts no second one, and each frame is delivered once.

```ts
const requests = [...ct.getImageLoadRequests(0), ...pt.getImageLoadRequests(0)];

requests.forEach(
  ({ callLoadImage, imageId, imageIdIndex, options, ...request }) =>
    imageLoadPoolManager.addRequest(
      () => callLoadImage(imageId, imageIdIndex, options),
      request.requestType,
      request.additionalDetails,
      request.priority
    )
);
await viewport.setDisplaySets({
  displaySetId: 'ct',
  options: { orientation: Enums.OrientationAxis.AXIAL },
});
```

- A queue of your own is not seen by the mount. The mount then starts its own
  load, and your order is lost.
- Requests that you took before `cancelLoading()` start nothing. Take new ones.

### A load can end without all images

- **`volume.loadStatus.loaded` is true only when every image is there.**
  After a load with failed images it is `{ loaded: false, loading: false }`.
  5.x said `loaded: true`.
- **`!volume.loadStatus.loading` does not tell that a load has ended.** It is
  also true before the first load.
- **`IMAGE_VOLUME_LOADING_COMPLETED` fires at the end of each load**, also when
  every image failed. Add the listener before the mount or `load()`. The event
  is not repeated for a later listener, and a load of cached images can end
  inside `load()`.
- **`volume.load(callback)` also works when the load may be over.** It can
  start a load. `success` in the callback covers all images.

  | State of the volume                 | `volume.load(callback)`                                  |
  | ----------------------------------- | -------------------------------------------------------- |
  | Every image is there                | Calls back at once. The event does not fire again        |
  | It loads                            | Calls back at the end of that load                       |
  | Never loaded, or cancelled          | Starts a load and calls back at its end                  |
  | Some or all images failed           | Asks for those again and calls back when that load ends  |
  | The full cache has no room for more | Calls back at once with `success: false`, without a load |
  | It left the cache                   | Starts nothing and does not call back                    |

- **A cancelled load has no end.** `cancelLoading()`, and the removal of the
  volume from the cache, fire `IMAGE_VOLUME_LOADING_CANCELLED`. The callback and
  `IMAGE_VOLUME_LOADING_COMPLETED` do not come.
- **A volume that has nothing to load has no `loadStatus`.** That is a local or
  derived volume, or one that `createAndCacheVolumeFromImages` made when all
  images were in the cache. It fires no event, and `load(callback)` does not call
  back.
- **A later `load()` asks for the failed images again.** Each mount calls it,
  so `IMAGE_VOLUME_LOADING_COMPLETED` can fire once more.
- **`imageLoader.loadAndCacheImage(imageId, options, signal?)`** resolves with
  the quality that you asked for. If another pane loads a lossy stage of the
  image, the promise waits for the full image. It rejects, and no longer
  throws, when no loader is registered for the scheme.
- **`volumeLoader.createAndCacheVolumeFromImages` and its `Sync` form** give a
  volume that still has to load when an image is missing or reduced in the
  cache. A viewport loads the rest. Other code calls `volume.load()`.
- **A load can be aborted.** When the volume is removed from the cache while
  it is made, `volumeLoader.createAndCacheVolume` rejects with an error
  whose `name` is `'AbortError'`. `setDisplaySets` and `addDisplaySet` do
  the same on a pane that is still open. Ignore that error when your
  application closed the study.

### The limit of `imageRetrievalPoolManager` holds

The WADO-RS loader told this pool that a download was over before it was sent.
So `setMaxSimultaneousRequests` and `maxNumRequests` of the pool did nothing in
5.x, and every download started at once. In 6.0 a download counts from its start,
`beforeSend` included, until its last byte or its failure. The default is 200 for
each type.

```ts
imageRetrievalPoolManager.setMaxSimultaneousRequests(
  Enums.RequestType.Prefetch,
  20
);
// Before: no effect. A series of 400 images started 400 downloads.
// Now: at most 20 background downloads run at a time.
```

- **Search the application for `imageRetrievalPoolManager`.** Report each limit
  that it sets, with the number. The documentation of 5.x had an example with 20
  for each type, so 20 is the most likely one. A number that did nothing can now
  slow down a load. Remove the line, unless the application wants that limit.
- **`imageLoadPoolManager` is another pool.** Its limit held in 5.x too.
- **An image that the user asks for passes the waiting downloads.** A request of
  type `Interaction` for an image that a background load has asked for moves that
  download to type `Interaction`. The image is still downloaded once. It does not
  pass the downloads that run, up to 200 by default. The moved request has the
  `additionalDetails` of the new one, so a filter by the `volumeId` of the
  background load no longer removes it.
- **A removed download fails its image.** `clearRequestStack(type)` and
  `filterRequests(keep)` of this pool now find downloads that wait. Their images
  reject with an error whose `name` is `'AbortError'`, `IMAGE_LOAD_FAILED` fires
  for each, and a later request downloads them again. An application that shows
  each failure to the user leaves this name out.
- **A silent server passes the limit.** When a server sends no data for 60 seconds,
  the downloads that wait for it no longer count, and the next ones start. Nothing
  is aborted, and there is no setting for it. The data of one download counts for
  all that were sent to the same server. A byte range request gives its data only
  when it is complete, so byte ranges can pass the limit on a slow line.
  `imageLoadPoolManager` has no such rule.
- **A server that never answers keeps a place** until then. An application can end
  such a download with `xhr.timeout`, set in the `beforeSend` of
  `dicomImageLoader.init`. Do not add it on your own: the time includes the wait
  behind up to 200 other downloads, so on a slow line images fail that are fine. It
  does not end a `beforeSend` that never finishes. `xhr` is `null` for streaming
  and byte range requests.
- **A hook that throws fails its image.** An error in `open`, `beforeSend`,
  `beforeProcessing`, `onreadystatechange` or `errorInterceptor` could leave the
  image loading for ever.

### Volume classes of your own

If you extend a volume class, remove the line that sets `numFrames`. It is
now calculated from the images and has no setter. The line throws, and the
volume never loads.

```ts
class MyVolume extends StreamingImageVolume {
  getImageIdsToLoad = () => {
    // 5.x: this.numFrames = this.imageIds.length;
    return this.imageIds;
  };
}
```

### What the full cache may remove

When the cache needs room, it removes images that a loader can bring back. It
never removes these:

- an image of a volume in the cache, also when it arrives late. If two
  volumes share it, it stays until the last one leaves;
- a mask image, until you remove its segmentation;
- a derived image that you made with `createAndCacheDerivedImage` and its
  family, until you call `cache.releaseImages(imageIds)` or remove it;
- an image that a function given to `cache.addImageRetainer(getImageIds)` names.

A local image without a `referencedImageId` can still go, as in 5.x.

So an application that makes derived images of its own has to let them go:

```ts
cache.releaseImages(imageIds); // The cache may remove them when it needs room.
cache.removeImageLoadObject(imageId); // Or remove one now.
```

`createLocalVolume({ preventCache: true })` keeps its slices in the same way.
Call `cache.releaseImages(volume.imageIds)` when you are done with it. If
nothing can go, a new image does not fit and `CACHE_SIZE_EXCEEDED` fires. A
stack still shows that image, and a volume counts it as failed.
`cache.purgeCache()` removes every image and volume, masks too.

### setDisplaySets and addDisplaySet take effect in call order

On every viewport family (planar, 3D, video, ECG and whole slide) the calls of
`setDisplaySets` and `addDisplaySet` of one viewport take effect in the order
they were made. An `addDisplaySet` made while a `setDisplaySets` still loads
waits for it and adds to its result; before, it mounted at once, and the
`setDisplaySets` then removed it (planar, 3D) or mounted beside it (an ECG
viewport could bind two waveforms). A later `setDisplaySets`, or a `destroy`,
ends both: they resolve at once, bind nothing and fire no
`DISPLAY_SETS_CHANGED`. On an ECG viewport the add of a second waveform is
refused with its message once the `setDisplaySets` has settled. The 3D and the
whole slide viewport had no queue at all; they follow the rule now too.

```ts
viewport.setDisplaySets({
  displaySetId: 'ct',
  options: { orientation: Enums.OrientationAxis.AXIAL },
});
viewport.addDisplaySet('labelmap', { role: 'overlay' });
// Before: the labelmap mounted first and the CT replaced it.
// Now: the CT mounts, then the labelmap over it; DISPLAY_SETS_CHANGED fires
// for each, in that order.
```

## Surfaces in a planar viewport

- **A surface shows as contours.** The conversion of a Surface representation
  to contours did nothing on a next planar viewport, because the planes of its
  slices were missing. `utilities.getSlicesClippingPlanes(viewport)` gives
  them, for a volume and for a stack, and the cut of a surface into the
  contours of each slice uses it in both modes.
- **The contours cut from surfaces are given for each viewport and each
  surface.** `clipAndCacheSurfacesForViewport(surfacesInfo, viewport)` of
  polySeg gives the contours of those surfaces on that viewport only, and
  keeps none of them after the call, so
  `extractContourData` of its result no longer holds the contours that
  other viewports or other segmentations with the same segment index got
  before, which a viewport then showed twice. The id of each surface names
  the surface (its geometry id; for a labelmap, the segmentation and the
  segment index), and the bounding box of a surface is computed again when
  its points or its polys change. In 5.x the result held every contour cut
  before, and a box was kept for good, in two of the paths by the segment
  index.
- **Handle a failed surface cut.** If you call
  `clipAndCacheSurfacesForViewport` directly, handle a rejected promise
  when the worker fails. Earlier builds could log the failure and return
  an empty result. A successful cut can still give an empty collection
  when the surface misses the slices. Simultaneous requests for the same
  mesh can share a worker task. Each viewport gets its own cuts, and a
  failed task rejects each request that shared it so the caller can retry.
- **A surface is cut by all the slices of a plane in one pass.** The worker
  of polySeg gives each triangle to the planes that it crosses, so cutting
  the 31 structures of an RTSTRUCT (2,265 contours) by the 512 slices of a
  sagittal pane takes about 2 s where a vtkCutter run per plane took about
  48 s. Points of a surface at one position count as one point, so a loop
  that crosses a place where the surface repeats a point is one closed path;
  the per-plane run split such loops into open pieces (the skin of that
  RTSTRUCT gave 10 paths on a sagittal slice, now 2: its outer and inner
  boundaries). Each contour of the result of
  `clipAndCacheSurfacesForViewport` has the `sliceIndex` of its slice. The
  points of a contour are the same, in another order.
- **Contour and Surface cut a slice at the same plane.** Both cut midway
  between the two clipping planes of the slice that
  `getSlicesClippingPlanes` gives, so the two representations of a surface
  draw the same lines on a slice, also where that plane meets vertices of
  the surface. On an oblique view the planes of core can move by
  micrometres with a pan, and the two then agree to that. Before, Contour
  cut each slice 0.05 mm behind its centre, at its first clipping plane, and
  Surface cut the plane on display: on the slices of a large body surface
  some small loops differed. The cuts of a contour set on another plane
  (the sagittal pane of an RTSTRUCT) move by those 0.05 mm too; on the
  sample contours of the examples a few points moved by up to about one
  pixel of a 512 pixel pane.
- **A slice whose cut does not form regions shows its lines.** The Contour
  representation of a surface, a labelmap or a contour set on another plane
  builds the closed loops of the cut of each slice into regions with their
  holes. Where that throws for a segment on a slice (loops that cross or
  touch in a way a region does not allow, as on a few slices of a large
  smoothed surface of a body), that segment shows the lines of its cut on
  that slice: each closed loop is a closed contour of its own and each open
  line stays open, drawn as an outline without a fill, so nothing is filled
  across a loop that would have been a hole. The other segments of the slice
  keep their regions. One warning on the logger
  `cs3d.tools.tools.displayTools.Contour.contourCuts` names the
  segmentation, the segment, the slice and the reason, once for the
  segmentation and the plane. Before, such a slice drew nothing, a scroll
  onto it threw in the listeners of the view, and a first show on it warned
  that the cut failed.
- **A Surface representation shows as its cut.** On a planar viewport the
  surface of each segment is a prop of the renderer of the viewport. It
  draws the lines where the surface crosses the plane on display, 2 px
  wide, whether the viewport draws its images or cuts the slice from a
  volume, on the GPU and on the CPU: an outline on a slice that cuts the
  surface, nothing on a slice that does not. On both backends the lines are
  pixels of the canvas of the viewport, so a copy of the canvas holds them.
  The main thread cuts the surface again when the slice or the plane
  changes, at the centre of the slice on display (the slice whose centre
  lies nearest the plane that the viewport draws, in world coordinates),
  and draws the lines on the plane that the viewport draws (the focal point
  of its camera). A view turned to an oblique plane can draw a fraction of
  a slice from that centre. So the lines follow each scroll and change of
  orientation, a turn to an oblique plane too, and a pan or a zoom keeps the
  cut. A pane that draws on the CPU after its WebGL context is lost
  keeps them. The style `renderFullSurface: true` draws the whole surface
  instead where the slice is drawn on the GPU; where it is drawn on the CPU,
  which draws lines only, it draws the cut, and the tools warn once for the
  viewport. Adding a surface does not move the view.
  The legacy viewport reset its camera, which moved a volume to its centre
  slice. The colour of a segment follows a change, as in 3D.
  `getActors()` does not list the prop. `getSurfaceActorEntry` of
  `@cornerstonejs/tools/segmentation/helpers/getSegmentationActor` finds it,
  as on the legacy viewports: the entry has the prop as `actor` and the
  representation UID of the surface as `representationUID` and as `uid`.
  Differs: the prop draws new points and polys of a surface when they are
  other arrays, also of the same lengths, or the same arrays with another
  length (a face appended in place), and the prop of a segment that the
  labelmap no longer has, the last one too, goes at the next update of the
  surfaces. The legacy viewports kept the old mesh when the lengths were the
  same, and kept the surface of a removed segment. Values changed in place,
  in the same arrays with the same lengths, do not show, as on the legacy
  viewports: give the surface new arrays (`surface.points = movedPoints`)
  before the segmentation modified event.

## vtk.js actors and widgets of the application in a planar viewport

- **A prop goes into the renderer of the viewport.** In every plane, as on
  a 3D viewport:

  ```ts
  viewport.getRenderer().addActor(actor);
  viewport.render();

  viewport.getRenderer().removeActor(actor);
  viewport.render();
  ```

  It replaces `addActor`, `addActors`, `setActors` and `removeActors` of the
  legacy stack and volume viewports for a prop that is not data. The
  application keeps the prop: `getActors()` does not list it, and the
  `ACTORS_CHANGED` event is gone. The prop is drawn with the slice, in world
  coordinates, so it follows a zoom, a pan and a scroll. The clipping range
  of the camera holds every visible prop, so a prop is not cut by the depth
  of the slice. A prop behind the slice is hidden by the slice where the
  slice covers it, as on the legacy stack viewport. The viewport does not
  clip a prop to its slab: an application that wants the cut sets clipping
  planes on the mapper of its prop. A prop does not move the fit of a reset,
  which is the fit of the display set.

- **Widgets.** `viewport.addWidget(widgetId, widget)`, `getWidgets()` and
  `removeWidgets()` are on the planar viewport as on the 3D viewport. The
  orientation marker of `OrientationMarkerTool` shows on a planar viewport
  and turns with the orientation of the view, in both modes.
- **The orientation marker keeps its corner.** The viewports of an engine draw
  into one canvas, which has the size of the largest viewport. In 5.x the marker
  of `OrientationMarkerTool` moved, often out of its picture, when a larger
  viewport opened or closed, until its own viewport got another size. Now the
  default engine puts it into its corner again. Remove code that calls
  `updateViewport()` of the widget for this. Choose the place with
  `viewportCorner`, `viewportSize`, `minPixelSize` and `maxPixelSize` of the
  tool. A place that code sets with `setViewport()` on the renderer of the marker
  lasts until the viewport or the canvas gets another size.
  `OrientationControllerTool` also finds a click in a viewport that is smaller
  than this canvas.
- **No orientation marker on the CPU.** `OrientationMarkerTool` and
  `OrientationControllerTool` add no marker to a planar viewport that draws
  on the CPU, which would not draw it, so they make no WebGL context for
  one. An empty planar viewport counts as drawing on the CPU while the
  render backend resolves to `'cpu'`. Each tool adds its marker when the
  viewport draws with WebGL again (`setRenderBackend`, the `renderBackend`
  of a display set, a restored context) and takes it off when the viewport
  goes back to the CPU; `hasOrientationMarker(viewportId)` of the
  controller is `false` meanwhile. A tool that would add its marker to such
  a viewport warns once for it instead, through the logger
  `cs3d.tools.tools.OrientationMarkerTool` or
  `cs3d.tools.tools.OrientationControllerTool`.
- **On the CPU only the props made of lines show.** A slice drawn on the CPU
  is drawn on a 2D canvas, and WebGL does not draw the vtk.js renderer. The
  viewport draws on that canvas, over the slice and its layers, each prop of
  the renderer that is made of lines: a vtk.js actor whose mapper gives poly
  data with lines and no faces, such as the cut of a Surface
  representation. A line is drawn in the colour, the opacity and the line
  width (in pixels of the canvas) of the property of its actor, moved by the
  matrix of the actor, and not where it stands behind the slice; colours
  given to its points are not drawn. Any other prop (a mesh of faces, a
  volume, an image) and a widget do not show. The viewport does not throw.
  It warns once, through the logger
  `cs3d.core.RenderingEngine.PlanarViewport`, with the number of those
  props and of the widgets that do not show, and again after a later draw
  on the GPU and a new switch to the CPU.
- **A view that shows only a prop is a 3D viewport.** A planar viewport takes
  its camera from its display set and draws nothing without one. A view of
  vtk.js props alone, such as the output of `vtkImageCPRMapper`, is a
  `VOLUME_3D` viewport: `getRenderer().addActor(actor)`,
  `setViewState({ viewPlaneNormal, viewUp })`, `resetViewState()`.

## How a pane draws is hidden

Choose the data and the plane. Cornerstone can reconstruct another
plane, draw a slab or show crosshairs in the same viewport. Layers
and segmentations from a different series use their own geometry.

- For the initial window, see [image defaults](#image-defaults).
- There is no public stack or volume mode. `viewport.getRenderPlan()`
  reports how each layer is drawn. `viewport.getCurrentMode()`,
  `utilities.getViewportContentMode()`, `utilities.viewportIsInStackMode()`,
  `utilities.viewportIsInVolumeMode()` and `Types.ViewportContentMode` are
  gone from the API.

The declarations and the exports of the packages have none of them, so
TypeScript refuses a call of any of them. Test `viewport.type` for the
family of a viewport and read `viewport.getDisplaySets()` for what it
shows. The tools of Cornerstone read how a pane draws in their own code, for
drawing, reading pixels, navigation and the timing of cine only; no brush,
selection or export decision reads it. See
[How a pane draws is hidden](./3-api-map.md#how-a-pane-draws-is-hidden) in
the map.

```ts
await viewport.setDisplaySets({ displaySetId: 'ct' });

const [source] = viewport.getRenderPlan();

if (source.reslice !== 'none' || source.slab > 0) {
  showReformatBadge();
}
```

### A question of a view reference with orientation agrees with setViewReference

`setViewReference` of a reference that names no image and another plane of
the display set on display turns a pane drawn from its images to that plane,
by a move to the volume of its images, when they form a regular grid.
`isReferenceViewable(reference, { withOrientation: true })` now answers yes
for such a reference. A pane whose images do not form a regular grid
cannot change to that plane and answers no.

```ts
const sagittal = sagittalViewport.getViewReference();
const options = { withNavigation: true, withOrientation: true };

// A regular series can be shown in the requested plane.
stackViewport.isReferenceViewable(sagittal, options);
```

The display filters of the annotations pass no `withOrientation`, so a pane
shows the same annotations on the same slices as before.

## A layer of another series is placed by its position

A layer of another series on a planar viewport, a display set mounted as an
overlay from its image ids (a PT over a CT, a second MR series), is cut out
of its own volume at the plane of the source image on display, whatever the
path of the source. The source keeps its own path: a CT drawn from its
images stays on its images. The layer is gathered on the CPU when the plane
lies along its voxel grid and resampled for any other plane, and drawn as a
2D texture; it holds no 3D texture.

```ts
await viewport.setDisplaySets(
  { displaySetId: 'ct' },
  { displaySetId: 'pt', options: { role: 'overlay' } }
);

viewport.getRenderPlan();
// [{ displaySetId: 'ct', reslice: 'none', ... },
//  { displaySetId: 'pt', reslice: 'none', ... }]: the PT is cut out of its
// volume at the plane of the CT image on display
```

For a PET overlay with a different number of images, let the viewport
place the PET by position. The CT can stay in acquisition order.

```ts
await viewport.setDisplaySets(
  { displaySetId: 'ct' },
  { displaySetId: 'pt', options: { role: 'overlay' } }
);
```

- The layer makes a volume of its images and loads all of them, as on a pane
  drawn from a volume. A layer whose images form no regular grid is drawn from
  its images ([below](#a-layer-with-missing-or-uneven-slices)).
- Its mount waits for none of its images, as the mount of a volume: a layer
  whose images do not load is mounted with empty slices, and
  `setDisplaySets` does not reject for it.
- Its window, invert and VOI LUT function come from the middle image of its
  volume, as for any layer drawn from its volume
  ([One window for a pane drawn from its volume](#one-window-for-a-pane-drawn-from-its-volume)).
- A 4D layer shows the dimension group that the viewport shows.
- A move of the source to its volume moves the source only: the layers are
  on their volumes already. A layer that becomes the source, when the source
  is removed, keeps its volume.
- In its render plan the layer reads `'none'` in the plane of its own images
  (an axial PT over an axial CT), `'gather'` across them and `'resample'`
  for any other plane, never `'texture3d'` without a slab. The picture is
  that of the volume either way.
- With `textureMode: '3d'` a compatible source can use a 3D texture.
  The mask can still use a separate 2D texture.

### A layer with missing or uneven slices

A volume has one step between its slices. A layer whose images do not form a
regular grid (`utilities.isRegularVolumeGrid(imageIds)` is false, for a 4D
series in one of its dimension groups) is therefore drawn from its images. So
is a layer whose gaps are each almost the same but add up, when an image would
lie more than half a slice, and more than 1 mm, from its place in the volume. On
each plane of the source the viewport shows the image that was acquired there.
6.0 betas up to beta.33 made an evenly spaced volume of such a series, and
showed slices at the wrong place: with 10 of 30 slices of 3 mm missing, up to
9 mm off. 5.29.8 did the same in `setVolumes`, and in a generic planar viewport
for a display set with a `volumeId`. Without one, that viewport took the image
at the index of the source image.

- **An image shows within half a slice of its place.** Half a slice is half the
  distance to its nearer neighbour, and never more than half the usual distance
  of the series, or half the slice thickness where that is larger. Two images
  meet halfway when their distance is within 20% of the usual one, so only a
  missing slice leaves a gap. In a gap the layer shows nothing, and the source
  shows.
- **It loads each image when it comes on display**, as a stack does. Until then
  the layer shows nothing. To avoid that, load the images before:
  `imageLoader.loadAndCacheImage(imageId)`.
- **Its window comes from each image**, as for any display set drawn from its
  images. Set a `voiRange` to keep one window.
- **It has no other plane and no slab.** When the source shows another plane,
  as a sagittal reconstruction, the layer shows nothing, and
  `viewport.canRenderOrientation(orientation, 'pt')` is false. With a
  `slabThickness` it still shows one image, and its references have no depth.
  The viewport reports both to the user as a display issue, the second one where
  the slab holds other images than the one that shows:

  ```ts
  const { issues } = viewport.getFidelityState();

  // [{ code: 'planeNotInLayer', message: 'A layer is not shown in this plane, ...' }]
  // [{ code: 'slabNotInLayer', message: 'A layer shows one image and not its slab, ...' }]
  ```

- **A small turn does not matter.** While a turn against the source moves the
  image by less than half a slice from side to side, the whole image shows. From
  there on it is another plane.

- **It does not matter who made a volume of these images.** A cached volume of
  them has the same wrong places, so the layer does not use it. To show such a
  series in every plane, resample it to a regular grid and give that volume as
  the `volumeId` of the display set. The viewport uses a volume that has a grid
  of its own.
- **Its dimension group** is the `dimensionGroupNumber` of the view state of the
  viewport, or the first one. There is no volume whose group could change.

### The references of a layer name what it shows

`getViewReference({ volumeId })`, `getCurrentImageId({ volumeId })` and
`getViewReferenceId({ volumeId })` of a layer name the image of the layer on
the plane of the source. Where the layer has no slice, there is no
`referencedImageId` and no `sliceIndex`, and `cameraFocalPoint` is on the plane
of the source.

```ts
// A PET at 6, 12 and 18 mm over a CT with an image each 3 mm, on the CT image
// at 18 mm.
viewport.getCurrentImageId({ volumeId: petVolumeId });
// Before, in 6.0 betas up to beta.33: the PET image at 6 mm.
// After: the PET image at 18 mm. On the CT image at 0 mm: undefined.
```

The `sliceIndex` of such a reference counts the slices of the layer along the
view, as for any volume, which can run against the order of its image IDs. A
layer with 8 images that shows image 3 can have the slice index 4. In 5.29.8 a
layer without a `volumeId` over a stack gave the index of its image. Do not use
the slice index to look up an image: read `referencedImageId`. A layer that is
drawn from its images still gives the index of the image.

When the source is removed, the layer that becomes the source stays on the
place that showed.

### A segmentation of another series on a pane drawn from its images

A labelmap of another series (a CT segmentation on a PET, a SEG of a T2 on
an ADC) on a planar viewport that draws its source from its images is cut
at the plane of the image on display, as on a pane drawn from its volume: a
plane along the voxel rows and columns of the labelmap copies one slice of
it, any other plane takes the nearest voxel for each pixel. It is drawn as a
2D image over the source, with no 3D texture, and the pane stays on its
images. A labelmap made on the images of the pane keeps the pairing of its
images with them (no resample): a labelmap image that references an image
of the pane (`referencedImageIds`, or the `referencedImageId` of a derived
labelmap image), lies on one, or has neither a reference nor a plane. A labelmap
made on several images of one place, as on the dimension groups of a 4D series,
shows on those images only.

The labelmap of a series with missing or uneven slices shows the labelmap image
that lies on the plane, as the
[layer of that series](#a-layer-with-missing-or-uneven-slices) does, and nothing
in a gap. It does so over acquired images and over a reconstruction, with WebGL
and on the CPU. Of a 4D labelmap it is the labelmap image of the dimension group
on display. A click picks and a brush paints the labelmap image that shows, so in
a gap they do nothing.

#### Which labelmap image a viewport shows

One rule answers this for the picture, for a click, for the tools and for
`segmentation.state.getCurrentLabelmapImageIdsForViewport`. The viewport finds
the image of the series that lies on its plane, at the time point on display, and
shows the labelmap image that is made on that image, or none.

- **A labelmap of some slices shows on those slices only.** It does not reach
  into a slice that has no labelmap image, also when the slices with one are
  evenly spaced, such as every second one. In the 6.0 betas up to beta.33 each
  labelmap image reached half the way to the next one over another series and in
  a reconstruction, and on a stack a brush changed the nearest labelmap image,
  which did not show.
- **It shows across the images and in a slab** when its slices follow one another,
  as slices 20 to 40 of a series. With other slices in between it shows in the
  plane of its images only, as the labelmap of a series with a missing slice does.
- **A plane along the slices shows one labelmap image on the whole viewport**, also
  halfway between two of them. A brush, scissors or a fill changes that image. On
  a plane that crosses the slices, each voxel on the plane shows and is changed.
- **A labelmap with one image for each place belongs to every time point.** One
  with images on several time points shows each on its own.
- **Where no labelmap image shows, an edit is refused** with `CHANGE_REFUSED` and
  the reason `representation`. No labelmap image is made for it: to make the slice
  editable, add one. On a stack, 5.29.8 did nothing there and did not tell, or it
  showed and changed the labelmap image at the index of the image in the stack,
  which is of another slice ([below](#a-labelmap-image-is-matched-by-reference-then-by-plane)).
  On a time point without any labelmap image the segmentation is out of scope, so
  the reason is `noTarget`.
- **Register the display set of the series**, or load its volume. A viewport of
  another series learns from it which slices exist. When nothing names the series,
  and there is room for slices between the labelmap images, each shows within its
  slice thickness only.

```ts
segmentation.addSegmentations([
  {
    segmentationId: 'ctSeg',
    representation: {
      type: SegmentationRepresentations.Labelmap,
      data: { imageIds: ctLabelmapImageIds },
    },
  },
]);
// With the default segmentation scope the PET pane can display this
// compatible labelmap. Choose its representation only if needed.
segmentation
  .get('ctSeg')
  ?.display.forViewport(petViewport)
  .setRepresentation('Labelmap');
```

The labelmap must share the viewport's frame of reference. To check
which data a pane can display, see [segmentation scope](./6-display-layer.md#choose-what-travels-between-panes).

## A labelmap image is matched by reference, then by plane

A derived labelmap keeps the origin, orientation, dimensions and spacing
of its source at creation. A stroke maps from world coordinates into
that grid. Scrolling between mask slices or reconstructing the image
in another pane leaves the grid fixed. Exactly halfway between two valid
mask slices, drawing, picking, single-slice painting, erasing and preview
choose the higher mask index. At `k = 0.5`, that is slice 1 even when
looking from the other direction. Image intensities, multi-slice brushes
and slabs keep their own sampling rules.

For individual frames without a regular grid, each labelmap layer tries
the following matches in order.

1. the labelmap images that reference the image: the image at the same
   place in the `referencedImageIds` of the layer, else the
   `referencedImageId` of the labelmap image (a derived labelmap image has
   it);
2. else the labelmap image that lies on the image: the same rows, columns,
   orientation and position;
3. else the labelmap image at the index of the image in the stack, only when
   that labelmap image has neither a reference nor a plane (an image plane
   with a position and an orientation).

5.18.3 took the labelmap image at the index of the
image in the stack before the plane, wherever no labelmap image referenced
the image. A labelmap of part of a stack showed on the other images:

```ts
const labelmapImageIds = imageLoader
  .createAndCacheDerivedLabelmapImages(stackImageIds.slice(20, 40))
  .map((image) => image.imageId);

segmentation.addSegmentations([
  {
    segmentationId: 'part',
    representation: {
      type: SegmentationRepresentations.Labelmap,
      data: { imageIds: labelmapImageIds },
    },
  },
]);

// Before: stack images 0 to 19 showed the labelmaps of images 20 to 39,
// also with referencedImageIds: stackImageIds.slice(20, 40).
// After: stack images 0 to 19 show no labelmap, images 20 to 39 their own.
```

A labelmap with only `imageIds` follows the matching plane if the
image order is reversed. A full labelmap in the same order and a mask
with explicit `referencedImageIds` keep their existing behavior.

## The render plan

Each layer of a planar viewport has a plan: how one plane of it is read, the
thickness of its slab, what draws it, the render backend that draws it, and
why.

```ts
viewport.getRenderPlan();
```

```ts
[
  {
    displaySetId: 'ct',
    role: 'source',
    reslice: 'gather',
    slab: 0,
    draw: 'webgl',
    backend: 'gpu',
  },
];
```

`reslice` names the method that reads one plane of the layer, not the
processor that runs it:

- `'none'`: the image itself, with no copy: a layer drawn from its images,
  or a volume in the plane of its images.
- `'gather'`: copied out of the images, for a plane along the voxel grid,
  such as the sagittal and the coronal plane of an axial series.
- `'resample'`: interpolated on the CPU, for any other plane (an oblique
  plane).
- `'texture3d'`: cut by the GPU out of a 3D texture of the volume (the
  `vtkImageResliceMapper` path). Only this value holds a 3D texture.

A labelmap layer reports the work needed to prepare its plane. A sagittal
cut across an axial mask can report `reslice: 'gather'` and `draw: 'webgl'`
together. The CPU gathered the plane, then WebGL drew it. The mask grid
can differ from the image grid. Check each layer in `getRenderPlan()` and
`RENDER_PLAN_CHANGED`.

`slab` is the slab thickness in mm, or 0 for one sample. Either backend can
draw a slab made on the CPU. Only `'texture3d'` means the shader sampled the
volume. `draw` is `'webgl'` or `'canvas'` (a 2D canvas, drawn on the CPU).
`backend` is the render backend that draws the layer, as
`setRenderBackend()`, the `renderBackend` mount option and
`registerRenderBackend()` name it: `'gpu'`, `'cpu'` or the id of an
extension backend, never `'auto'`. `reason` says why the layer is drawn this
way: `slab`, `slabWork`, `texture2d`, `texture3d`, `notSampled`,
`floatFilter`, `textureSize`, `textureReduced`, `textureBudget`,
`textureFailed`, `slabTooLarge`, `pinned`, `noWebGL` or `contextLost`. A
layer drawn the plain way, its images or a plane of its volume read on the
CPU and drawn by WebGL, has no `reason`.

| Case                                      | `reslice`   | `slab`              | `draw`   | `reason`  |
| ----------------------------------------- | ----------- | ------------------- | -------- | --------- |
| A CT drawn from its images                | `none`      | 0                   | `webgl`  |           |
| An axial PT layer over that CT            | `none`      | 0                   | `webgl`  |           |
| An axial CT drawn from its volume         | `none`      | 0                   | `webgl`  |           |
| A sagittal or coronal pane of an axial CT | `gather`    | 0                   | `webgl`  |           |
| An oblique pane                           | `resample`  | 0                   | `webgl`  |           |
| A 5 mm MIP of a sagittal pane             | `texture3d` | 5                   | `webgl`  | `slab`    |
| A full PT MIP                             | `texture3d` | the depth of the PT | `webgl`  | `slab`    |
| No WebGL, a sagittal pane                 | `gather`    | 0                   | `canvas` | `noWebGL` |
| No WebGL, a 5 mm MIP of a sagittal pane   | `gather`    | 5                   | `canvas` | `noWebGL` |

`getRenderPlan()`, `Events.RENDER_PLAN_CHANGED` and their types
(`RenderPlanLayer`, `RenderPlanReslice`, `RenderPlanDraw`, `RenderPlanReason`,
`RenderPlanChangedEventDetail`) are stable API. The names and their meaning are
stable. A 6.x release can add new values to `reslice`, `draw` and `reason`, so
keep a default case:

```ts
const [plan] = viewport.getRenderPlan();

switch (plan.reslice) {
  case 'none':
    showLabel('Acquired images');
    break;
  case 'texture3d':
    showLabel('3D texture');
    break;
  default:
    showLabel(`Drawn as ${plan.reslice}`);
}
```

`Events.RENDER_PLAN_CHANGED` fires on the element and on the `eventTarget`
when an entry changes, whatever field changes: a turn to a plane that is read
another way (an axial pane turned to sagittal goes from `'none'` to
`'gather'`), a new slab thickness, a new render backend, a new reason. A turn
from one oblique plane to another, a scroll, a zoom and a pan fire nothing. A
pane that moves from its images to their volume in the plane of the images
reads `'none'` before and after, so it fires nothing either: the picture is
the same. Cornerstone changes the path of a layer by itself only when the new
path draws the same pixels. `retryGpu()` lets the layers that left the GPU try
it again.

Inspect a layer to find the texture and drawing path.

```ts
const [layer] = viewport.getRenderPlan();
const holds3DTexture = layer.reslice === 'texture3d';
const onCanvas = layer.draw === 'canvas';
```

The plan is the one public description of a render path. The 5.x names of the
paths are gone from the public API: `ActorRenderMode`, `ActorMapperProxy`,
`ActorEntry.actorMapper`, the `renderMode` of a layer and the `renderMode`
option of a 3D mount. An actor entry names its layer by `displaySetId`:

```ts
// Before
const isImageSlice =
  entry.actorMapper?.renderMode === ActorRenderMode.VTK_IMAGE;
const mapper = entry.actorMapper.mapper;

// After
const layer = viewport
  .getRenderPlan()
  .find((planLayer) => planLayer.displaySetId === entry.displaySetId);
const isImageSlice = layer?.reslice === 'none' && layer.draw === 'webgl';
const mapper = entry.actor.getMapper();
```

| 5.x render mode   | `reslice`                                    | `draw`   |
| ----------------- | -------------------------------------------- | -------- |
| `vtkImage`        | `none`                                       | `webgl`  |
| `vtkSampledSlice` | `none`, `gather` or `resample`, by the plane | `webgl`  |
| `vtkVolumeSlice`  | `texture3d`                                  | `webgl`  |
| `cpuImage`        | `none`                                       | `canvas` |
| `cpuVolume`       | `none`, `gather` or `resample`, by the plane | `canvas` |

`entry.actor.isA('vtkImageSlice')` tells an image slice actor from a canvas
actor (`CanvasActor`) or a volume actor. There is no public stack or volume
mode: see [How a pane draws is hidden](#how-a-pane-draws-is-hidden).

An extension backend registers one render mode for each code path, in the
slots `frame`, `cpu` and `gpuVolume`. The slots name code paths; the render
plan says what a layer drawn by the mode of a slot does: `frame` reads
`reslice: 'none'`, `gpuVolume` reads `'texture3d'`, and `cpu` reads
`'none'`, `'gather'` or `'resample'` by the plane:

```ts
// Before
registerRenderBackend({
  backend: 'myOrg:webgpu',
  renderModes: {
    image: { id: 'myOrg:webgpuImage', createDefinition },
    volume: { id: 'myOrg:webgpuVolume', createDefinition },
  },
});

// After
registerRenderBackend({
  backend: 'myOrg:webgpu',
  renderModes: {
    frame: { id: 'myOrg:webgpuImage', createDefinition },
    gpuVolume: { id: 'myOrg:webgpuVolume', createDefinition },
  },
});
```

`frame` is required, `cpu` and `gpuVolume` are optional. `image` is `frame`
and `sampledVolume` is `cpu`; `volume` is `cpu` on a backend with
`surface: 'cpu'` (the built-in CPU backend filed its CPU slicer there) and
`gpuVolume` on any other.

## Viewport queries

A planar and a 3D viewport answer five questions that an application asked
of the cache, of a vtk mapper or of the actor list before. The answers come
from the data, so they are the same on every render path.

### The volumes on display

```ts
// Before
const volumeIds = [
  ...new Set(
    viewport
      .getActors()
      .map((entry) => entry.referencedId)
      .filter((id) => viewport.hasVolumeId(id))
  ),
];

// After
const volumeIds = viewport.getVolumeIds();
```

`getVolumeIds()` gives the volume of each mounted display set once, the source
first, then the overlays in mount order, by the rule of `hasVolumeId` below:
the volume that a display set is cut from, or the volume of the images that a
viewport draws as they are, once the cache holds it. It leaves out the
labelmap of a segmentation, an overlay whose descriptor has a `reference` of
kind `'segmentation'` as the tools mount it, so a window level panel with a
row for each volume gets no row for a hydrated SEG.
`getVolumeIds({ includeSegmentations: true })` lists the labelmaps too. A
labelmap that the tools draw as images beside a slice cut on the CPU is a
display set of one image with no volume in the cache, and is in neither list.
`getVolumeId()` gives the volume of the source by the same rule.

A viewport that draws a CT from its images lists the CT volume once another
viewport or the application has made it, and nothing before: nothing is made
or loaded to answer. 6.0 betas listed no volume for a display set drawn from its images,
and `getVolumeId()` was undefined there.

### The viewports of a volume

```ts
const viewports = utilities.getViewportsWithVolumeId(volumeId);
const hasIt = viewport.hasVolumeId(volumeId);
```

`hasVolumeId(volumeId)` is true when a mounted display set, the source or an
overlay, is that volume, however the viewport draws it: the volume that its
slices are cut from, or the volume of its images that the cache holds under
the id that the display set has as a volume (the `volumeId` of its mount,
else of its registration, else `utilities.getDefaultVolumeId` of its images).
`utilities.getViewportsWithVolumeId(volumeId)` lists those viewports, and
`hasVolumeURI` and `utilities.getViewportsWithVolumeURI` answer the same way
for a part of the id. A viewport of other data in the same frame of
reference is not one of them, nor is one of the same images under another
volume id, nor one whose images would only get the volume: nothing is made or
loaded to answer. 6.0 betas answered false where the viewport drew the
images, so a lookup of the volume of a CT missed the pane that showed the CT
in the plane of its images. `getVolumeIds()` and `getVolumeId()` answer by
the same rule. Code that needs the voxels or the image data of the volume
itself reads the volume of the cache; `getImageData()` of a viewport that
draws the images gives the image on display:

```ts
const volume = cache.getVolume(volumeId);
const { imageData, voxelManager } = volume;
```

### The display set of a volume

```ts
const displaySetId = viewport.getDisplaySetIdForVolumeId(volumeId);
```

A planar and a 3D viewport have it. When two mounted display sets share the
volume, the answer is the source when it is one of them, else the first in
mount order. To address a specific layer, keep its ID from `getDisplaySets()`.
A display set drawn from its images is found by the id that its images have
as a volume, and by every id that `getVolumeIds()` names for it, as the
`volumeId` of its mount once the cache holds that volume, so the VOI
synchronizer, the colorbar and `getImageData(volumeId)` find it by that id.
6.0 betas found it only by the id of its images.

### The range of the values

```ts
// Before
const volume = cache.getVolume(volumeId);
const range = volume
  ? volume.voxelManager.getRange()
  : actor.getMapper().getInputData().getPointData().getScalars().getRange();

// After
const range = viewport.getScalarRange(displaySetId);
```

`getScalarRange(displaySetId)` gives `[min, max]` of the data of a display
set, of the source without an id:

- A display set drawn as a volume, and the volume of a 3D viewport: the range
  of the whole volume, as `voxelManager.getRange()` gives it from the pixel
  values that the loader gave for each image. While the volume loads it is
  the range of the images that have arrived: read it again at
  `IMAGE_VOLUME_MODIFIED`. A dynamic volume gives the range of the dimension
  group of the volume.
- A display set drawn as images (a stack): the range of the image on display,
  its `minPixelValue` and `maxPixelValue`. Read it again at `NEW_IMAGE`.

It is undefined before the data arrives, for a surface and for a display set
that is not mounted. A video, a whole slide and an ECG viewport have no window
and no such member.

`ViewportColorbar` of the tools takes its image range from it. On a viewport
drawn on the CPU (a stack, or a volume with `renderBackend: 'cpu'`) the
colorbar showed `[-1000, 1000]`, its default; it shows the range of the data
now. For a stack on the GPU it read the pixels of the image, which gives the
same numbers where the loader's values are those of the pixels.

### The acquisition plane

```ts
const inAcquisitionPlane = viewport.isInAcquisitionPlane();
```

A stack is always in its acquisition plane. A volume is when the view plane
normal is the scan axis of the source volume, by
`utilities.isAcquisitionPlaneNormal`: an axial view of an axial series is, a
sagittal reformat or an oblique plane of it is not. The same rule (a tilt
that moves the plane by less than half a slice across the image) decides
which standard orientation shows the acquired images, see
[A series tilted less than half a slice](#a-series-tilted-less-than-half-a-slice). With nothing mounted the
answer is false. `utilities.isInAcquisitionPlane(viewport)` stays: it calls
the member of a planar viewport, gives true for a video and a whole slide
viewport, and false for a 3D viewport, which has no plane of its own, and for
an ECG viewport.

### A 3D viewport that shows a surface

```ts
viewport.getDisplaySets();
```

Read the mounted display sets to check for a surface. The renderer's
internal mode is not a supported way to identify content.

## A viewport on the CPU shows the GPU picture

With `renderBackend: 'auto'`, a planar viewport can draw while the browser
temporarily blocks new WebGL contexts at startup. It uses a 2D canvas,
then checks the GPU again when the wait ends. An uncommitted brush preview
stays visible through the switch. Use `viewport.getCanvas()` to read the
current picture, and `viewport.getRenderPlan()` to see how each layer draws.
A forced GPU backend and a 3D viewport require WebGL2. A WebGL1-only
browser can use planar Canvas rendering. Disable 3D actions there.

When a browser backgrounds a tab, the WebGL recovery clock pauses
while the document is hidden. A visible loss that persists for two seconds
can switch affected planar layers to Canvas. A restored, usable context
allows the engine to draw with WebGL again. Other engines remain independent.
An explicit CPU preference still applies. Use `retryGpu()` to request a
fresh attempt after correcting a device or memory problem.

A context lost during a large upload fires `GPU_MEMORY_FAILURE` once, with
`mustReload: false`, because the context can still come back by itself or
through `retryGpu()`. When it does not come back,
`WEBGL_CONTEXT_RESTORE_TIMEOUT` fires once for that failure: the context is
still lost after ten seconds in which the page was visible and WebGL was
available to the site, counted from the switch of the planar layers to
Canvas (two seconds after the loss, so twelve seconds at the earliest) or
from the end of a wait for WebGL. A hidden page or a new wait starts the
ten seconds again. Its detail is the same failure (`at`, engine, context)
with `mustReload: true`, and `getLastGpuMemoryFailure()` returns it, also
when the application acknowledged the first report. Offer a reload then. A
context that comes back later still draws and fires
`WEBGL_CONTEXT_RESTORED`; `getLastGpuMemoryFailure()` then stops returning
the advice. Take the offer back when the restored event names the same
`renderingEngineId` and `contextIndex`:

```ts
let reloadAdvice:
  | Types.EventTypes.WebGLContextRestoreTimeoutEventDetail
  | undefined;

eventTarget.addEventListener(
  Enums.Events.GPU_MEMORY_FAILURE,
  (evt: Types.EventTypes.GpuMemoryFailureEvent) => {
    showFailure(evt.detail); // mustReload is false
  }
);
eventTarget.addEventListener(
  Enums.Events.WEBGL_CONTEXT_RESTORE_TIMEOUT,
  (evt: Types.EventTypes.WebGLContextRestoreTimeoutEvent) => {
    reloadAdvice = evt.detail; // the same failure, with mustReload: true
    offerReload();
  }
);
eventTarget.addEventListener(
  Enums.Events.WEBGL_CONTEXT_RESTORED,
  (evt: CustomEvent<{ renderingEngineId: string; contextIndex: number }>) => {
    const { renderingEngineId, contextIndex } = evt.detail;
    const sameContext =
      reloadAdvice?.renderingEngineId === renderingEngineId &&
      (reloadAdvice.contextIndex ?? 0) === contextIndex;

    if (sameContext) {
      reloadAdvice = undefined;
      withdrawReload();
    }
  }
);
```

An application that counts `GPU_MEMORY_FAILURE` sees one event for each
failure. In 5.x every lost context reported `mustReload: true` in
`GPU_MEMORY_FAILURE`, since a restored context did not draw, and 5.x has no
`WEBGL_CONTEXT_RESTORE_TIMEOUT`.

Read `getGpuMemoryStatus()` from `@cornerstonejs/core` for a status display.
`webglBlocked`, `webglBlockReason` and `webglBlockedUntil` describe a
temporary block. Use `whenWebGLAvailable()` to wait for the next retry.
`pageBytes` estimates the GPU resources owned by this page. When `applies`
is true, `limitBytes` gives the active GPU budget. Account for worker
memory and CPU image data separately.

- **Same colours and opacity.** It uses the colour tables of the GPU path.
- **The area around the image has the background colour of the viewport.** It
  was black.
- **The canvas that shows has the class `cornerstone-canvas`.** On the CPU a
  planar viewport draws into a second canvas and moves the class to it, as
  the legacy CPU stack viewport drew into the canvas of that class. So code
  that finds the canvas of a viewport by the class reads the picture.
  `viewport.canvas` stays the GPU canvas, and `viewport.getCanvas()` gives
  the canvas that shows. In 5.x a next viewport kept the class on the hidden
  GPU canvas.
- **The canvas that shows keeps its pixels in memory.** The CPU draw step
  reads that canvas back at each draw that blends a translucent layer over
  what is below it (a fusion), composes labelmaps that overlap, or sharpens
  or smooths the picture, so its 2D context is made with
  `willReadFrequently: true`. `viewport.getCanvas().getContext('2d')` gives that
  context: what an application draws on it is drawn on the CPU, and a read
  of it (`getImageData`) is a copy from memory. Chrome moved such a canvas
  off the GPU itself after its second read; a canvas that was never read
  now starts there too, and a draw of a stack on the CPU took the same time
  (on a Mac, 1.4 ms at 512 by 512 pixels and 4.7 ms at 1024 by 1024, with
  and without the attribute). The canvas into which the CPU draw step
  writes the pixels of an image is no longer read back at all, and the
  overlay layer of a video viewport, which composes its labelmaps the same
  way, keeps its pixels in memory too.
- **The canvas that shows has the size of the GPU canvas.** A planar
  viewport sizes its CPU canvas as the rendering engines size the canvas of
  a pane, at the first frame and at each resize: the CSS size of the box of
  the pane (`getBoundingClientRect()`) times the device pixel ratio,
  rounded. 5.x sized the CPU canvas by `clientWidth` and
  `clientHeight`, which are rounded CSS sizes, so a pane whose CSS size
  times the device pixel ratio is not a whole number had a CPU canvas one
  device pixel off its GPU canvas: a pane of 333.3 by 250.7 CSS pixels at a
  ratio of 1.25 had a CPU canvas of 416 by 314 pixels and a GPU canvas of
  417 by 313. Code that sizes a canvas of its own to match the one that
  shows reads it from the canvas:

  ```ts
  // Before: the size of the CPU canvas, which could be a pixel off the GPU one
  const width = Math.round(element.clientWidth * window.devicePixelRatio);

  // After: the size of the canvas that shows, on the CPU and on the GPU
  const { width, height } = viewport.getCanvas();
  ```

- **Use fractional CSS coordinates for interaction.** Pass the pointer position
  relative to the viewport to `canvasToWorld()`. Both renderers use the
  measured CSS size, including fractions. Rounding that size or multiplying
  a pointer position by the device pixel ratio can move a brush stroke to
  the next voxel. Use `viewport.getCanvas().width` and `.height` only when
  working with the backing pixels. The browser rounds each backing dimension
  independently. For a 325 by 271 CSS pixel pane at 2.625×, the backing
  canvas measures 853 by 711 pixels. To compare a screenshot with a pick,
  map the center of the sampled pixel back to CSS coordinates on each axis.

  ```ts
  const canvas = viewport.getCanvas();
  const rect = canvas.getBoundingClientRect();
  const world = viewport.canvasToWorld([
    ((column + 0.5) * rect.width) / canvas.width,
    ((row + 0.5) * rect.height) / canvas.height,
  ]);
  ```

- **Check which VOI curve is active.** Both renderers support a valid VOI LUT
  Sequence. A named colormap or `useVOILUTSequence: false` disables it.
  Changing the VOI LUT function from the source default also disables it
  unless you set `useVOILUTSequence: true`. Read
  `viewport.getVOILUTState()?.voiLUTSequenceApplied` to check the result.
  If the image provides both a sequence and a window, disabling the
  sequence restores the window center and width unless you supplied
  your own range.
  Modality scaling is a separate step. The CPU skips the modality lookup
  table for pixels that have already been scaled.
- **A linear image is drawn once more, exactly, when the view rests.** This
  takes about 0.1 s, also while the volume still loads.
- **The rendering engine draws CPU viewports too.** `renderingEngine.render()`,
  `renderViewports()` and `renderViewport()` draw them once in the next frame.
- **A mount draws once on the CPU.** The renders that `setDisplaySets` asks
  for while it mounts wait, and the viewport draws once when the mount ends,
  before `DISPLAY_SETS_CHANGED`, so a mount fires one `IMAGE_RENDERED`, as
  the legacy CPU stack viewport drew once in the frame of the rendering
  engine. The draw of a linear image at rest fires one more. In 5.x a next
  viewport drew at each render call, so a mount of a stack fired
  `IMAGE_RENDERED` three times.
- **A scroll of a stack draws once on the CPU.** While a stack loads the
  image of a new slice (`setImageIdIndex`, `scroll`, `utilities.scroll`, or
  `setViewState` with a slice), the draw of the scroll waits, and the
  viewport draws once when the image comes, as the legacy CPU stack viewport
  drew once with the new image. A pan, a zoom, a flip, a window change and a
  resize do not wait: they draw the old image at once. The draw of a linear
  image at rest fires one more `IMAGE_RENDERED`. When the load fails the
  viewport draws once with the image shown before. In 5.x a next viewport
  first drew the image shown before, so a scroll fired `IMAGE_RENDERED` up
  to three times.

- **A labelmap is drawn with its outline.** The CPU draws the outline as the
  GPU does, in screen pixels: the outline width of the style, wider for the
  active segment by `activeSegmentOutlineWidthDelta`, the inactive styles
  (`outlineWidthInactive`, `fillAlphaInactive`, `outlineOpacityInactive`),
  and the outline and fill alphas. The labelmap of a volume gets an outline at
  the faces of the volume, as on the GPU; the labelmap of a stack none at the
  edges of the image. The legacy CPU stack viewport drew no labelmap at all,
  so a segmentation now looks the same after a move to the CPU. On the CPU a
  labelmap is read with nearest, as on the GPU, also when its display set has
  a linear interpolation. With a slab, the GPU volume path measures the
  outline in voxels; the CPU stays in screen pixels.
- **Labelmaps that overlap blend as on the GPU.** The GPU blends the
  translucent layers of a view without an order (vtk.js order independent
  translucency): where two labelmaps overlap, the colour is the mean of their
  colours weighted by their alphas, and it covers the image with the alpha
  `1 - (1 - a1) (1 - a2)`. The CPU now does the same, so the order in which
  the segmentation representations were added does not change the picture on
  either path. In 5.x a next viewport on the CPU drew the labelmap added last
  on top.

Not equal yet: the CPU samples a slab in steps of at most 200 million voxel
samples. A deeper slab, such as one through the whole volume, is drawn coarser,
and the render plan of its layer reports `slabTooLarge`.

## A labelmap fill is drawn with the configured alpha

A legacy volume viewport drew a labelmap as a volume, and the fill came out at
about half of the configured alpha: a `fillAlpha` of 0.5 looked like 0.26. The
next viewports draw the fill with the configured value, so segmentations look
stronger than on a legacy volume viewport. To get close to the old look, lower
`fillAlpha` and `fillAlphaInactive` in the labelmap style: 0.26 in place of
0.5.

The same holds for a colour layer with a numeric opacity, such as the PET
layer of a fusion: the opacity is applied as given.

## An opaque slice of a volume is drawn at its window

A legacy volume viewport drew a slice of an opaque volume, such as a CT,
darker than its window: at 92.5% of its grey for the PET and CT studies of
the examples, so white came out as 236 of 255, and at about 72% for volumes
of other bounds (the same weaker opacity as above, applied to an opacity of
1). This held with and without a `callback`. A next viewport draws the grey
of the window, as the legacy stack viewport did, so a CT shown as a volume is
a little brighter than in 5.x, alone and under the PET layer of a fusion. To
get the old look, give the CT `opacity: 0.925` in its appearance (`0.726`
for the other bounds); with it a fusion matched the legacy picture within two
levels of 255.

## Image defaults

- **A MONOCHROME1 image starts inverted.** The photometric interpretation of
  the metadata determines the default. When that field is missing, a custom
  loader can supply `image.invert`. In 5.x, a conflicting loader flag could
  cause the CPU and GPU to disagree. Each image follows its own metadata
  until the application sets `invert` in the display set appearance.
- **An image without a window starts at its pixel range.** It was 0 to 255.
- **A volume without window metadata** starts at the range of the values of
  its canonical middle image; until that image arrives, at the range of the
  values of the images that arrived (see
  [The default window of a streaming volume](#the-default-window-of-a-streaming-volume)).
- **A volume starts with the look of its canonical middle image:** its
  window, its invert (MONOCHROME1) and its VOI LUT function. See
  [One window for a pane drawn from its volume](#one-window-for-a-pane-drawn-from-its-volume).
- **`invert` inverts a colour (RGB) volume.** The legacy volume viewport
  inverted the transfer function of an RGB volume, which vtk.js ignores for
  three dependent components, so `invert: true` left its colours as they
  were. In 6.0 the colours are inverted, as for a grey volume; leave `invert`
  out to keep the 5.x picture.

## One window for a pane drawn from its volume

A planar pane draws a display set from its images (a stack) or from the
volume of those images. The two take their default look in two ways:

- **A pane drawn from its images** takes the window, the invert and the VOI
  LUT function of each image, as the legacy stack viewport did. A scroll
  through an MR whose files give a window for each image changes the window
  at each image, and so do the frames of a US cine and the images of a
  display set of several series.
- **A pane drawn from a volume** takes one look for every slice, every plane
  and every dimension group: the window, the invert (MONOCHROME1) and the VOI
  LUT function of the canonical middle image of the volume, as the legacy
  volume viewport took the window of its middle image. The canonical middle
  image is the image at `floor(N / 2)` of the images sorted along the scan
  axis, the same for a list in either order; for a dynamic (4D) volume it is
  that image of the dimension group at `floor(G / 2)` of its `G` groups, so
  one window serves all dimension groups.

A pane that moves from its images to the volume in place (the crosshairs, a
slab, `setOrientation` or `setViewState` with another or an oblique plane)
changes its window once, from the window of the image on
display to the window of the middle image, and keeps that window: the move
goes one way, so turning the slab off or turning back to the plane of the
images does not bring the window of each image back. The same MR in the same
plane can look different mounted with no orientation (the window of each
image) and mounted as `AXIAL` (the window of the middle image), as a legacy
stack viewport next to a legacy volume viewport did.

The move copies nothing into the overrides. `getDisplaySetAppearance()`
holds only what the user or the application set, and such a window, invert
or VOI LUT function stays on display through the move, a slab and a turn,
for every image, until `resetDisplaySetAppearance()`.

```ts
// 5.x: a stack viewport and the volume viewport of an MPR were two
// viewports of the MR.
await stackViewport.setStack(imageIds, 0);
// The window of image 1, 0 to 1,047, and of each image after a scroll.
await mprViewport.setVolumes([{ volumeId }]);
// The window of the middle image, 0 to 5,411, on every slice.

// 6.0: one pane moves from the images to the volume, for a slab.
await viewport.setDisplaySets({ displaySetId: 'mr' });
// The window of image 1, 0 to 1,047, and of each image after a scroll.
viewport.setDisplaySetAppearance('mr', { slabThickness: 10 });
viewport.getEffectiveDisplaySetAppearance().voiRange;
// { lower: 0, upper: 5411 } on every slice, also after a slab is turned off
viewport.getDisplaySetAppearance();
// {}: the move sets no override
```

- **A MONOCHROME1 volume starts inverted, and a volume keeps the VOI LUT
  function of its files,** as a stack does. `getDefaultInvert()` reports
  the default for a volume too.
- **A 4D volume with an even number of dimension groups opens with another
  window.** 5.x took the image at `floor(N / 2)` of the
  flat list of all groups, the first slice of a group. 6.0 takes the middle
  slice of the middle group.
- **A window per image is kept on a pane drawn from its images only.** To
  keep it on a pane drawn from its volume, set it as an override from the
  image (the application knows which image it wants).

## The array type of a volume

- **A volume takes the array type that its series can hold.** The type is
  read from the metadata of the series: the bits allocated, the bits stored,
  the pixel representation and the scaled range across **every frame**,
  including all dimension groups. An unsigned 12-bit MR with identity
  scaling uses `Uint16Array`. A series with up to 8 stored bits and integer
  values in 0–255 can use `Uint8Array`. Fractional scaling requires
  `Float32Array`.

  **Headers that do not fit the pixels.** Cornerstone checks the decoded
  values of each frame, on every modality. If a value does not fit the type
  chosen from the header, the volume takes the narrowest type that holds it,
  across all dimension groups, and refreshes its GPU textures. For example, a
  CT frame that declares 12 stored bits can contain 40000. With an intercept
  of −1024, the volume keeps 38976 and does not wrap to −26560. A volume with
  fractions becomes a `Float32Array`.

  If you keep an array during loading, read it again with
  `volume.voxelManager.getCompleteScalarDataArray()` after the load
  completes. An array returned before the change remains a snapshot.
  You can keep the same voxel manager.

  A streaming CT may declare a wider range than its decoded pixels need.
  A subset in cache cannot prove the whole series fits in `Int16Array`.
  For valid CT metadata, the public volume type stays stable as frames
  arrive. A Float32 volume can hold compact integer frames. With a slope
  of 1 and a constant integer offset, its texture can start at 16 bits.
  Cornerstone checks each incoming frame and widens the texture if needed.
  After loading, it checks all full-resolution frames across all dimension
  groups.

  **A write can change the type.** Writing 0.5 or −5 into a volume of
  `Uint16Array` widens the slice, `volume.dataType` and the texture, so the
  value is kept. This holds for every volume, also one outside the cache. Read
  pixel arrays again after an edit and notify the volume with
  `volume.modified()` before rendering.

  In 5.x a volume made while its first, middle and last
  images were in the cache took the array of those images, and the image
  loader gives an image of a stack the smallest array that holds its own
  values. A 12 bit MR whose outer slices and middle slice held values below
  256 became a `Uint8Array` volume whose other slices were cut at 255
  (`getCompleteScalarDataArray()`, the GPU texture and the picture of an
  MPR), while `voxelManager.getRange()` gave the true range, `[0, 943]` for
  the MR of OHIF M65. The voxel manager of a volume also answers
  `getConstructor()` with the type of the volume, where it gave the array of
  its first image.

  ```ts
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

  const volume = volumeLoader.createAndCacheVolumeFromImagesSync(
    volumeId,
    imageIds
  );
  const values = volume.voxelManager.getCompleteScalarDataArray();
  ```

  Before, `values` of that MR was a `Uint8Array` whose values stopped at 255;
  after, it is a `Uint16Array` with every value.

  A volume of derived or local images (`createAndCacheDerivedImages`,
  `createAndCacheLocalImage`) keeps the array of its images: their pixel
  module says it, and an `Int16Array` image now says that it is signed.

- **A colour volume has three values for each voxel.** This holds for RGB, every
  `YBR_*` and `PALETTE COLOR`. `getCompleteScalarDataArray()` and
  `getSliceData()` return three times as many values as in 5.x, which left
  two of them out. Step by `voxelManager.numberOfComponents`.
- **Uncompressed 4:2:2 ultrasound is converted to RGB.** Such frames
  (`YBR_FULL_422`) kept their raw bytes before. Remove a workaround of your own.
- **`sizeInBytes` of a 4D volume** is the size of one dimension group. It
  threw or gave `NaN`.

### The pixels of the slice on display

`utilities.getCurrentSliceData(viewport)` gives the pixels as the pane shows
them. The first value is the top left of the slice on the screen, also in a
sagittal or coronal view and after a flip or a turn by 90 degrees.
5.x gave the rows of a sagittal and a coronal slice from the bottom up, so
remove code that turns them around. The pixel `[x, y]` is the voxel
`[x, y, 0]` times `sliceToIndexMatrix`. For a flipped or turned stack the
pixels are a copy. It throws for an oblique view and for a turn by another
angle.

## Whole slide viewports

- **World points follow the coordinate system of the slide.** The row of a
  pixel was not flipped before the image orientation was applied, so a world
  point landed outside the slide. World points saved from a next whole slide
  viewport of 5.x show shifted in 6.0.
- **Canvas points are in CSS pixels at any device pixel ratio.** On a screen
  with a device pixel ratio of 2, `canvasToWorld` returned the point of
  another place on the slide.
- **The slide keeps the orientation that the microscopy viewer gives it.** The
  next viewport of 5.x set the rotation of the map to 0, so a slide could show
  turned by a quarter against the legacy viewport. The rotation of the view
  state is now a rotation on top of the orientation of the slide: 0 shows the
  slide as the legacy viewport does.
- **A reset shows the whole slide again.** `resetViewState()` and `reset()` take
  the zoom, the pan and the rotation back to those that the slide opens with,
  as on the other viewport types, and fire one `CAMERA_MODIFIED` and then
  `CAMERA_RESET`. The options `resetPan`, `resetZoom` and `resetRotation` mean
  what they mean on a planar viewport: each is true unless you give false.
  `renderingEngine.resize(immediate, false)` resets a slide too, so it fits the
  new size. The legacy viewport did nothing on a reset, and the 6.0 betas up to
  beta.35 took back the rotation alone. For that:

  ```ts
  viewport.resetViewState({ resetPan: false, resetZoom: false });
  ```

- **The rotation is in degrees,** as on a planar viewport. It was in radians.
  This holds for `setViewState({ rotation })`, for the `rotation` of a view
  framing and for `getRotation()`, which now gives the rotation of the
  view state and no longer always 0.
- **The slide starts at the view that the microscopy viewer fits to the
  canvas,** as on the legacy viewport. The next viewport of 5.x wrote zoom 1,
  one fixed level of the pyramid, which is another view on a slide that is not
  square or on a canvas of another size. `getViewState().zoom` is undefined
  until a slide is mounted. A slide mounted in place of another one starts at
  its own fit and straight, as on the legacy viewport; the 6.0 betas up to
  beta.35 kept the rotation of the slide before. To keep a view, read it before
  and set it after, or while the slide loads:

  ```ts
  const { rotation } = viewport.getViewState();
  const opened = viewport.setDisplaySets({ displaySetId });
  viewport.setViewState({ rotation });
  await opened;
  ```

- **The slide on display leaves as soon as another one starts to load,** as in
  5.x: the viewport is empty and `viewportStatus` is `'noData'` until the other
  one is there, and stays so when it does not load. A planar and a 3D viewport
  keep the old picture until the new data is ready; a slide and a video do not.
- **Every slide opens whole and zooms on.** A slide with a `THUMBNAIL` image, or
  with one level alone, opened cut off, stopped at one pixel of the slide for
  one of the screen, and a slide of one level had no zoom at all. Any slide was
  cut off in a pane where its longer side has less than 256 pixels. That was so
  in 5.x too. The zoom levels of `getZoom()` count from the size of the slide
  now for every slide: for those with a thumbnail and those of one level they
  were the indices of its images, so a stored level of such a slide means
  another zoom.
- **Pan.** `getPan()` and `setPan(pan)` are in canvas pixels on the screen, as
  on every viewport type, and a canvas delta added to `getPan()` moves the
  slide by that delta, also when it is turned. The pan is measured from the
  centre of the slide: it is `[0, 0]` when the centre of the slide is at the
  centre of the canvas. The legacy viewport measured it from the view at
  mount, so a pan that your application stored in 5.x means another place,
  and `setPan(pan, true)` stored a new origin, which has no twin. A framing
  carries the same pan divided by its zoom:
  `viewportProjection.withFraming(viewport, { pan })` returns the view
  state for a new pan. `setViewState({ centerIndex })` moves the view in
  pixels of the slide.
- **The view state is the view of the map.** The microscopy viewer changes the
  view by itself, when it fits the slide to its new size or when a user drags
  in the overview. `getViewState()`, `getViewFraming()` and
  `getResolvedView()` read the map, so a pan, a rotation or a zoom set after
  that keeps the rest of the view. Before, it brought the older view back.
- **Every move of the slide fires `CAMERA_MODIFIED`,** also a move that the
  microscopy viewer makes by itself: its own mouse wheel and pinch zoom, its
  zoom to a box and rotation with Shift, and a drag in the overview. It fires
  once for each frame of the map that shows another view, before the
  `IMAGE_RENDERED` of that frame, so a linked viewport follows. Another size of
  the element fires it once with the cause `'resize'`. The legacy viewport and
  the 6.0 betas fired none for these.
- **A stored view state comes back as it was,** also through JSON and at the
  coarsest zoom level. `getViewState()` gives the `resolution` of the map and
  its `zoom` level. `setViewState()` takes the resolution, unless the zoom is
  another level than the one of that resolution: so
  `setViewState({ ...viewport.getViewState(), zoom })` sets the zoom. Levels of
  0 and below are given and taken as they are, as in 5.x.
- **Zoom.** In `viewportProjection` the zoom of a whole slide viewport is a
  factor against the fit, as on every family: 1 is the view at which the
  microscopy viewer fits the slide to the canvas at mount, and 2 shows the
  slide twice as large. `getZoom()`, `setZoom()` and `zoom` of the view
  state are the zoom level of the map of the microscopy viewer, which is
  another number: copy a zoom to a viewport of another family through
  `viewportProjection`.
- **The zoom in ends at 32 CSS pixels for one pixel of the slide,** a
  `resolution` of 1/32 in the view state. It had no end, also in 5.x: the wheel
  went on into one flat colour, where the world points, in single precision, no
  longer matched the picture. The limit holds for the wheel, a trackpad, a
  pinch, a zoom to a box, the zoom tool, `setZoom()`, `setViewFraming()` and
  `setViewState()`. A stored view that is further in opens at the limit, at the
  same place. A linked viewport whose slide has fewer pixels stops at its own
  limit, while the others go on. A slide with so few pixels that it needs more to
  fill the viewport ends at the fit. The pixels are CSS pixels, so the limit is
  the same on a display with a device pixel ratio of 2, where one pixel of the
  slide then takes 64 pixels of the display. A pinch stops at both ends of the
  zoom and no longer springs back from beyond them.
- **A narrower window gives more contrast.** `lower` of `voiRange` is black and
  `upper` is white, and `averageWhite` becomes neutral. 5.x had this
  the wrong way round, on slides and on videos. Drop windows that your
  application stored to suit the old look. It works in Safari too.
  `WindowLevelTool` windows a slide, as on the legacy viewport, from the full
  range of 0 to 255 on; in the 6.0 betas it threw at each move of the mouse.
- **Annotations draw over the slide.** The slide sits inside
  `.viewport-element`, under the SVG layer. CSS that looks for
  `.DicomMicroscopyViewer` as a child of your element has to look deeper.
- **The zoom of a turned slide** in a framing counts against the fit of the
  slide that is not turned. A framing gives the same place back at any angle.
  The microscopy viewer shows no border of a turned slide, so at the fit it
  shows it larger. With the turn back the slide is as large as before, unless
  the element got another size meanwhile; in the 6.0 betas it stayed large. A
  reset always gives the whole slide.
- **Annotations saved on a legacy whole slide viewport show.** Their
  references carry a view plane normal and a plane restriction, which the next
  viewport of 5.x rejected.
- **`setViewReference` goes to the place of a reference.** It did nothing on a
  slide, also in 5.x. The point of the plane restriction, which a measurement
  has, else the focal point, comes to the centre of the canvas, as far as the
  edges of the slide allow. The zoom and the rotation stay. A reference to
  another slide moves nothing. `getViewReference()` has the point at the centre
  as its `cameraFocalPoint` again. So a click on a measurement in a list shows
  it:

  ```ts
  viewport.setViewReference(annotation.metadata);

  // The metadata keep the place where it was drawn. After it was moved:
  viewport.setViewReference(
    viewport.getViewReference({ points: annotation.data.handles.points })
  );
  ```

- **`canvas`** is on the viewport, for code that reads the size. The
  microscopy viewer draws the slide, so the canvas holds no pixels of it.
  There is no `getCanvas()`.
- **The web client** of a slide falls back to the `WADO_WEB_CLIENT` metadata
  of its first image when the display set names none, as on the legacy
  viewport.
- **No `scroll()`.** A slide has no slices, and a zoom is
  `setZoom(zoom, canvasPoint)`. The legacy `scroll()` zoomed by a factor of
  1.1 for each step. `utilities.scroll` and the stack scroll tool do nothing
  on a whole slide viewport and do not throw, so the wheel of the stack
  scroll tool no longer zooms a slide. The microscopy viewer zooms on the
  wheel by itself then. Put the zoom tool on the wheel to zoom with it instead.
- **One gesture does one thing.** The microscopy viewer has a mouse wheel and
  a pinch zoom, a zoom to a box with Shift and a rotation with Alt and Shift.
  A gesture that an active tool is bound to belongs to that tool, and a press
  with Shift on an annotation to the annotation. Before, also in 5.x, both
  acted: the zoom tool on the wheel zoomed twice, and a line drawn with Shift
  also zoomed to its box. So a notch of the wheel with the zoom tool on it
  zooms by less now, by the step of the tool.
- **`suppressEvents`** in the options silences `CAMERA_MODIFIED` and
  `CAMERA_RESET`, as on the legacy viewport.
- **`viewportStatus` is `'rendered'` once the map has drawn the tiles of its
  view.** The map of the microscopy viewer draws in frames of its own and
  loads its tiles after them. `IMAGE_RENDERED` fires for each frame of the
  map, also while tiles load, as on the legacy viewport; the status becomes
  `'rendered'` when the map has drawn every tile of the view at its
  resolution (its `rendercomplete`), and again after each later complete
  draw, such as when the tiles of a zoom have come. A pass of the rendering
  engine only asks the map to draw, so after one the status is
  `'needsRender'` until the map has drawn, as after each move of the slide.
  The 5.x viewport reported
  `'rendered'` after the first engine pass, even before a tile arrived.
- **A slide whose frames do not load says so.** For each frame that the server
  does not give or that cannot be decoded, `IMAGE_LOAD_FAILED` fires once on
  the `eventTarget`, as for an image, with the image id of that frame. When no
  frame has come, `viewportStatus` is `'loadFailed'`. Before, also in 5.x, the
  viewport was black, said `'rendered'` and gave no event. Where one frame is
  missing, the slide shows a coarser level.
- **`addDisplaySet` mounts a slide.**
  `viewport.addDisplaySet(displaySetId, options)` takes the
  `WSIMountOptions` of an entry of `setDisplaySets`, mounts what that entry
  mounts, and leaves the slides on display as they are. Without a `role`
  the slide is the source of a viewport that shows nothing, else an
  overlay: a microscopy viewer of its own over the slides on display, with
  the view of the source.
- **The slide that the viewport is about is its source.** With two slides,
  the calls without a display set id (`setDisplaySetAppearance(props)`,
  `getDisplaySetAppearance()`), the frame of reference, `getImageData()`,
  `getCurrentImageId()`, `getViewReference()`, the transforms and the view
  that the viewport reads back from the map follow the source, as on every
  family. Each slide, including an overlay, uses its own window
  (`voiRange`, `averageWhite`).
- **A whole slide viewport is made for one slide.** A second slide mounts
  (`addDisplaySet`, or two entries of `setDisplaySets`), but 6.0 does not
  support it for interaction. The microscopy viewer keeps its own mouse wheel
  zoom, pinch zoom and rotation and shift drag zoom on each slide, and they
  move the slide on top alone. The viewport reads its view from the source,
  so it does not see such a move, and the next `setViewState` (a tool, a
  synchronizer, a reset) takes the slide on top back to the view of the
  source. Show one slide per viewport.

## ECG viewports

- **Annotations saved on a legacy ECG viewport show.** Their references carry
  a view plane normal and a plane restriction, which the next viewport of 5.x
  rejected.
- **No `getNumberOfSlices()`.** An ECG is one record and has no slices. The
  legacy viewport gave 1. `scroll()` moves the time window, as in 5.x on the
  next viewport. The legacy `scroll()` did nothing.
- **`suppressEvents`** in the options silences `CAMERA_MODIFIED` and
  `CAMERA_RESET`.
- **An annotation is drawn on its own lead.** In a trace layout with several
  columns each lead shows a part of the record, and some leads show twice. A
  point is drawn in a cell of its own lead that shows its sample, and an
  annotation is hidden when no cell shows all of its points. In 5.x such a
  point was drawn in the cell of another lead.
- **The default trace layout differs from the legacy viewport.** The legacy
  viewport draws twelve rows of one lead. The next viewport draws three rows
  of four leads and a rhythm strip for a record of eight leads or more and
  five seconds or more. Set `traceLayout` in the options of the viewport or in
  its view state for another one.
- **`getContentDimensions()` follows the trace.** The size of the content is
  worked out from the sweep speed and the trace layout, so it changes with
  them. The legacy viewport worked it out from the number of samples and the
  sampling frequency alone. Code that sizes its element from it reads it
  again after a change of `sweepSpeed` or `traceLayout`.
- **A resize keeps the camera and the layout of the traces.** Without a
  sensitivity the traces fill the height of the canvas at the mount and at
  a reset of the pan and the zoom (`resetViewState()`, the toolbar reset,
  `renderingEngine.resize()` with `keepCamera` false). A resize keeps that
  layout and the camera, as a planar viewport keeps its own: the time and
  the amplitude at the centre of the canvas stay at the centre, and the
  height of the canvas in units of the traces stays. Across a change of the
  width the traces keep their size in pixels and show more or less time;
  across a change of the height they scale with the canvas. A pane of
  another shape shows the same traces with room above and below them, or
  on the sides. `getContentDimensions()` keeps its value.

  ```ts
  // On a pane of 400 by 300 pixels
  viewport.setViewFraming({ pan: [40, 20], zoom: 1.5 });
  element.style.width = '600px';
  renderingEngine.resize(true);
  viewport.getViewFraming();
  // The traces stay in place. The result is { zoom: 1.5, pan: [40, 20] }.
  ```

- **An ECG viewport shows one waveform.**
  `viewport.addDisplaySet(displaySetId, options)` takes the
  `ECGMountOptions` of an entry of `setDisplaySets` and mounts what that
  entry mounts. A request for two waveforms rejects without changing the
  view. Use a second ECG viewport or replace the current waveform with
  `setDisplaySets`.

  ```text
  [ECGViewport] An ECG viewport shows one waveform, and addDisplaySet("ecg:second") would show 2: "ecg:first", "ecg:second". Mount one with setDisplaySets({ displaySetId }), which shows it in place of the waveform on display, and show the others in other ECG viewports.
  ```

## 3D viewports

- **A reset fits like the first mount.** `resetViewState()` zoomed out further
  than the first picture.
- **The first mount fits the camera in the orientation of the options,** also
  when a camera was written while the viewport showed nothing, as the reset
  of `TrackballRotateTool` on a resize does. In 5.x the next 3D viewport put
  that camera back after the fit, so it kept the default camera of vtk.js
  until `resetViewState()`, and that reset kept the wrong orientation. The
  legacy 3D viewport reset the camera at `setVolumes` in the same way.
- **A mount fires `CAMERA_MODIFIED`, as a planar mount does.** It fires once
  for the call, after the display sets are bound and before
  `DISPLAY_SETS_CHANGED`, with the camera that the view opens with as its
  `camera` and as its `previousCamera`: at the first mount, and at a
  `setDisplaySets` (or an `addDisplaySet` on a viewport that shows nothing)
  whose fit changed the camera on display, for other data or for a camera
  that was turned or zoomed since the last fit. A mount that leaves the
  camera as it was fires none: the same data again on an untouched camera,
  or an overlay added with `addDisplaySet`. With `suppressEvents` it fires
  none. The 5.x 3D viewport reset the camera on each `setVolumes` call
  and fired an event on every reset.

  ```js
  viewport3D.element.addEventListener(Events.CAMERA_MODIFIED, onCamera);
  await viewport3D.setDisplaySets({ displaySetId: 'ct' });

  // Now: onCamera is called once, before DISPLAY_SETS_CHANGED, and
  // detail.previousCamera is the camera of detail.camera
  ```

- **A 3D viewport turns to the orientation of its options when it is made,**
  as the legacy 3D viewport did, so a surface or a prop of a tool that shows
  before any volume is seen from that side, and `resetViewState()` fits it
  there. In 5.x a next 3D viewport kept the camera of vtk.js until a volume
  was mounted; only the adapter turned it. The acquisition orientation, which
  needs a volume, and no orientation keep the camera of vtk.js, as on the
  legacy viewport.
- **`setViewReference()` moves the camera.** It did nothing, so a camera
  synchronizer between two 3D viewports did nothing.
- **A direction alone turns the camera about its focal point.**
  `setViewState({ viewPlaneNormal })` keeps the distance and the zoom, and
  keeps the view up as far as it can. Give a `position` for another place.
- **A preset is a key of the appearance, and it stays.**
  `setDisplaySetAppearance(displaySetId, { preset: 'CT-Bone' })` applies a
  preset. A later change of the window, of
  `invert` or of the opacity rescales the colours that are there. In 5.x each
  appearance update rebuilt a grey ramp, so a preset was lost at the next
  change of the window.
- **Another sample distance compiles no shader.** vtk.js writes the largest
  number of samples of a ray into the shader of a volume, so each value of
  `sampleDistanceMultiplier`, and each size of a volume, waited for the compiler
  before its first picture. This number is a uniform now, and all volumes with the
  same kind of look share one program. The pictures do not change. A shader with
  code of the application stays that of vtk.js, with the number in its text:
  `ShaderReplacements`, `FragmentShaderCode`, `VertexShaderCode` or
  `GeometryShaderCode` in `mapper.setViewSpecificProperties({ OpenGL })`. So does
  the shader of a segmentation that `VolumeCroppingTool` shows outside its box only
  (`setDisjointSegmentation`).
- **A 3D volume with light reads less on a GPU.** For the light, vtk.js reads the
  six voxels around each sample of a ray, also where the opacity function gives 0.
  A volume of whole numbers, with one value for each voxel, leaves out these reads
  now, and the pictures do not change. How much time this saves depends on the preset and the
  data: most for a preset that hides air and soft tissue, nothing for one that
  gives every value an opacity. The shader of vtk.js stays without a GPU
  (`getRenderingCapabilities().softwareRasterizer`), because some presets would be
  slower there, and with code of the application, as above.
- **The colour keys of the legacy `setProperties` are appearance keys:**
  `voiLUTFunction` (the legacy `VOILUTFunction`), `colormap` (with `name`,
  `opacityMapping` and `threshold`), `blendMode`, `sharpening` and
  `smoothing`.
- **`resetDisplaySetAppearance(displaySetId)`** removes the overrides and
  goes back to the defaults of the volume; the transfer functions are built
  anew. It does not move the camera: `resetViewState()` does.
- **Events.** `DISPLAY_SET_APPEARANCE_CHANGED` fires from a 3D viewport, once
  for each change and once when a display set is mounted, and
  `DISPLAY_SETS_CHANGED` fires on each mount and removal. None of them fired
  in 5.x. A
  colormap change fires one event. For a preset change, listen to
  `DISPLAY_SET_APPEARANCE_CHANGED` with
  `changedKeys: ['preset']`. Read the preset with
  `getDisplaySetAppearance(displaySetId)?.preset`.
- **A surface is a display set.**
  `viewport.addDisplaySet(geometryId)` mounts
  the surface of a geometry of the cache, `viewport.removeDisplaySet(geometryId)`
  removes it, and its colour, opacity and visibility are its appearance.
  `geometryId` is the key that was given to
  `geometryLoader.loadAndCacheGeometry`, not `geometry.id`: for a mesh loaded
  from a URL the two differ, and `addDisplaySet(geometry.id)` throws. A
  3D viewport has no `addActor`, `addActors`, `setActors`, `removeActors` and
  `getActor`, and `ACTORS_CHANGED` is gone. `getActors()` stays and
  gives the actors of the display sets.
  [The 3D viewport](./3-api-map.md#the-3d-viewport) has the call for each
  member.
- **A 3D mount has no option `renderMode`.** What a display set shows
  follows from its descriptor: image ids give a volume, a geometry id (or the
  id of a geometry of the cache, with no registration) a surface.

  ```ts
  // Before
  await viewport.addDisplaySet(geometryId, { renderMode: 'vtkGeometry3d' });

  // After
  await viewport.addDisplaySet(geometryId);
  ```

  The codemod removes the key where its value is `'vtkVolume3d'` or
  `'vtkGeometry3d'`, and `'auto'` on a viewport typed as a 3D viewport.

- **A geometry display set needs no image ids.** Register it as
  `{ geometryId, reference }` with
  `displaySetRegistry.add`, and
  `addDisplaySet(displaySetId)` mounts the geometry `geometryId`, with the
  representation UID of the reference on its actor entry. In 5.x such a
  registration needed `imageIds: []`: without it the mount loaded the display
  set id as a geometry id and rejected.
- **A surface shown first is fitted as a reset fits it.** When a surface is
  the first thing that a 3D viewport shows, the mount fits the camera with
  the fit and the view angle of 90 degrees of `resetViewState()`, as the
  legacy `setActors` and `resetCamera` did, so a later reset does not change
  the picture. In 5.x the mount used the fit of vtk.js, with a view angle of
  30 degrees and the bounding radius as the parallel scale, and the first
  `resetViewState()` changed the picture. A parallel scale that was set
  before that mount is lost: set it after the surface is mounted.
- **A reset fits a surface that reaches outside the volume.**
  `resetViewState()`, and the zoom and the pan against the fit, count a
  visible surface. The legacy viewport fitted the volume only, so such a
  surface was cut off. With every surface inside the volume the fit is as
  before.
- **A new colour of a segment shows on its surface.** The Surface
  representation of a segmentation mounts the surface of each segment as a
  display set, and the colour is its appearance. On the legacy viewport the
  colour of a surface that was in the scene did not change.
- **New points and polys of a surface show at the next render.** A 3D
  viewport draws them when they are other arrays, also of the same lengths,
  or the same arrays with another length (a face appended in place). The
  legacy viewport kept the old mesh when the lengths were the same. In 5.x
  the next 3D viewport drew other arrays only, not a face appended in place.
  Values changed in place, in the same arrays with the same lengths, do not
  show, as on the legacy viewport: give the surface new arrays.
- **A viewport that shows only surfaces has no source.** The tools mount a
  surface as an overlay, so `getDisplaySets()` lists it with the role
  `'overlay'`.
- **A prop of a tool belongs to the tool.** A handle or a line goes into the
  scene with `viewport.getRenderer().addActor(actor)`. The tool keeps the
  actor and removes it itself. `getActors()` does not list it, and a reset
  fits it only when the viewport shows no volume. The handles of
  `VolumeCroppingTool` leave the scene when the tool is disabled and come
  back when it is active again. On the legacy viewport they stayed.
- **Widgets.** The orientation marker shows on a 3D viewport. `addWidget`
  and `getWidgets` are on the 3D viewport and on the planar viewport, the two
  next viewports with a vtk.js renderer. No next viewport has `getWidget`:
  keep your own reference to a widget that you add.
- **Orientation controller.** The 5.29.8 checks remain available.
  `tool.hasOrientationMarker(viewportId)` reports whether the controller
  has been added. The tool schedules it after
  `OrientationControllerTool.ADD_MARKER_DELAY_MS` (500 ms). Wait past
  that delay before testing for absence. During a 3D drag, the controller
  follows the viewport's reduced render area and returns to full resolution
  with it. Removing a viewport from the tool group cancels its pending marker.
- **One orientation marker for each viewport.** With the tool in two tool
  groups, each tool made a marker for the viewports of both groups. The
  first marker of each viewport stayed in the shared render window and drew
  in the corner of every viewport, so a view could show the marker of
  another view. Each tool now makes the markers of its own tool group only,
  in every rendering engine. The keys of `tool.orientationMarkers` are no
  longer viewport IDs: find a marker by its `viewport` field.
- **A 3D viewport shows segmentations only as surfaces.** The legacy 3D
  viewport drew a Labelmap representation as a volume, with the maximum
  intensity blend, and the next 3D viewport of 5.29 drew nothing. A 3D
  viewport draws surface data, and a labelmap or contours as a surface once
  `'Surface'` is chosen for it, which converts them with the PolySeg add-on.
  It mounts no labelmap volume. `'Labelmap'` and `'Contour'` chosen for a 3D
  viewport throw: see
  [Choose the representation](./6-display-layer.md#choose-the-representation).
- **Zoom and pan.** Zoom 1 and pan `[0, 0]` are the fit of a reset. They are
  read and written through `viewportProjection`, as on every next viewport.
  A 3D viewport also has `getZoom`, `setZoom`, `getPan` and `setPan`, as
  every viewport type has. They call `viewportProjection`: `getZoom()` is the
  zoom of the framing, `getPan()` is its pan in canvas pixels on the
  screen (`pan * zoom`), and `setZoom(zoom, canvasPoint)` and `setPan(pan)`
  are one view state change each. The second argument of `setZoom` is a
  canvas point that the picture stays under, not `storeAsInitialCamera`. The
  zoom is measured against the fit for the direction of the camera now. So
  it changes when the camera turns to a side where the content has another
  extent. A rotation about the view axis keeps it: the fit is the one of the
  view plane normal at rotation 0, and a patch with a rotation and a zoom
  gives that zoom. The legacy members measured against the camera of the
  last reset.
  `resetViewState()` takes no `storeAsInitialCamera`.
- **`getRotation()` gives the rotation of the view,** the `rotation` of the
  framing in degrees. The legacy member always gave 0. The angle is about the
  view axis, so a camera that orbits to another direction keeps it.
- **The rotation is absolute also when the camera looks along the view up of
  rotation 0.** There that view up gives no direction, so the rotation of
  `viewportProjection` is measured from the view plane normal of the view of
  rotation 0: its opposite when the camera looks along the view up, the
  normal itself when it looks against it. That is where the view up turns to
  when the camera orbits there from the view of rotation 0, so the rotation
  keeps its value on that orbit, and the same rotation twice gives the same
  view.
- **`suppressEvents`** in the options of a 3D viewport silences its camera
  and appearance events, as on the legacy viewport.
- **No display area and no aspect ratio on a 3D viewport.** `setDisplayArea`,
  `getDisplayArea`, `setAspectRatio` and the `displayArea` and `aspectRatio`
  options are not carried over to the 3D viewport. Set the parallel scale and
  the focal point through the view state.
- **Perspective.** `ViewportType.PERSPECTIVE` is removed. A 3D viewport with
  `parallelProjection: false` in its options draws the volume in perspective,
  and `setViewState({ parallelProjection: false })` turns one to it. A
  parallel scale, a dolly, a reset, `canvasToWorld` and `worldToCanvas`
  answer as on a legacy 3D viewport made with that option. A zoom of
  `viewportProjection` moves the camera towards its focal point and keeps the
  focal point and the view angle, so the picture grows. The legacy `setZoom`
  changed the parallel scale, which a perspective picture does not use. The
  legacy `PERSPECTIVE` type was a slice
  viewport: it drew a thin slab from a camera that stood one bounding radius
  away with a view angle of 90 degrees, and `setZoom` did nothing on it.
  Nothing in the library used it.
- **The clipping range is fitted at every camera write,** to the bounds of
  every visible prop of the renderer, as the legacy 3D viewport fitted it at
  `setVolumes`, `setCamera` and `resetCamera`. In 5.x the next 3D viewport
  kept `[-1e6, 1e6]` after a mount and put back the range that came with the
  camera, so a volume or a surface in perspective could disappear after a
  zoom of `viewportProjection`, and a turn to perspective through the view
  state drew nothing until `resetViewState()`. `getViewState().clippingRange`
  gives the fitted range; a `clippingRange` given to `setViewState` is not
  applied.
- **The actor of one display set.** A volume input of the legacy API could
  carry an `actorUID` for `getActor(actorUID)`. A display set has no such
  option. `getActors()` gives the actor entries, and each one names its volume
  in `referencedId`.
- **No `callback` on a display set.** A legacy volume input could carry a
  `callback` that edited the actor. The appearance of the display set says
  how the data looks. These give the picture of the callbacks that the
  examples used:

  | The callback set                                            | Appearance                                                                               |
  | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
  | A CT window of -160 to 240                                  | `{ voiRange: { lower: -160, upper: 240 } }`                                              |
  | A PET window of 0 to 5, inverted, as a MIP                  | `{ voiRange: { lower: 0, upper: 5 }, invert: true, blendMode: MAXIMUM_INTENSITY_BLEND }` |
  | Colour and opacity points of its own, such as label colours | `{ preset, interpolationType }` with a preset object that holds the points               |

  A preset object has the keys of the entries of `CONSTANTS.VIEWPORT_PRESETS`:
  `colorTransfer` and `scalarOpacity` hold the points, and `shade: '0'` turns
  the shading off.

- **Small ones.** `getVolumeId`, `getImageIds` and `getImageData` answer for
  the volume that is asked for. A 3D viewport has no
  `isOrientationChangeable`, no `hasImageURI` and no
  `getIntensityFromWorld`.
  [The 3D viewport](./3-api-map.md#the-3d-viewport) has the calls that
  replace them.
- **`getFrameOfReferenceUID()` always returns a string,** as on a planar
  viewport.

## Video viewports

- **View references carry the view plane normal and the camera,** so
  annotations on a video get their statistics.
- **`NEW_IMAGE` fires for each frame while the video plays,** for the frame
  of a seek, and once at every mount for the frame that the mount shows (the
  first frame, or the frame of `options.frameNumber`), as a planar viewport
  fires it at every mount. The legacy video viewport fired its
  `STACK_NEW_IMAGE` at a mount too, twice, once for each of the two draws of
  the frame that its mount made. Its detail has the keys that a planar viewport
  gives: `displaySetId` is the video, `sliceIndex` the 0-based index of the
  frame, `numberOfSlices` the number of frames and `imageId` the image id of
  the frame. `image` is
  undefined. The detail has no `time` and no `duration`, which the legacy
  video viewport put into `STACK_NEW_IMAGE`: read
  `viewport.getCurrentTime()`. The length of the media is `detail.duration`
  of `IMAGE_RENDERED` of a video viewport, beside `detail.time`;
  `Types.EventTypes.ImageRenderedEventDetail` does not type the two keys.
  `viewport.getNumberOfFrames() / viewport.getFrameRate()` is the length of
  the frames of the metadata, which can be shorter. The legacy video viewport fired
  `STACK_NEW_IMAGE` with each draw: on each animation frame while the video
  played, and on each render, pan, zoom, reset, resize and seek, also when
  the frame stayed the same. `NEW_IMAGE` does not fire for a pan, a zoom, a
  resize or a render: listen to `CAMERA_MODIFIED` for a pan or a zoom, and to
  `IMAGE_RENDERED` for a draw.
- **`options.frameNumber` of `setDisplaySets` is honoured.**
- **`addDisplaySet` mounts a video.**
  `viewport.addDisplaySet(displaySetId, options)` takes the
  `VideoMountOptions` of an entry of `setDisplaySets`, mounts what that
  entry mounts, and leaves the videos on display as they are.
  Without a `role` the video is the source of a viewport that shows
  nothing: it sets the view up, shows `options.frameNumber` and fires
  `NEW_IMAGE`. On any other viewport it is an overlay: a video element over
  the videos on display, in their view (zoom, pan, rotation) and on the
  time that the view shows, with no `NEW_IMAGE`. The second entry of
  `setDisplaySets` mounts in the same way. A labelmap over a video is
  drawn by the
  segmentation tools with `addImages`. `addDisplaySet` of a
  labelmap display set rejects, as `setDisplaySets` does, with
  `The display set "…" has no imageId, which a VideoViewport needs to show it`.
- **The calls without a display set id follow the source,** also when the
  source is not the first display set, as after a mount with
  `role: 'source'`: playback, the frame, `NEW_IMAGE`, the image data, the
  image IDs, the view reference and `setDisplaySetAppearance(props)`.
- **`voiRange` and `averageWhite` of the appearance are applied.** `lower` is
  black and `upper` is white, the opposite of 5.x, see
  [Whole slide viewports](#whole-slide-viewports).
- **`IMAGE_RENDERED` fires.** A next video viewport fires it when what it shows
  changes: a new frame, a seek, a pan, a zoom, a resize or a call of
  `render()`, at most once for each animation frame. The next video viewport
  of 5.x never fired it, so an annotation did not follow a pan or a zoom
  there. The legacy viewport fires one with every draw, so on every animation
  frame while a video plays.
- **The pixels of the frame.** `getImageData()` gives the pixels of the
  frame on display, as on the legacy viewport, so a probe and the ROI tools
  give statistics. There are none during a seek. While the video plays, a
  value is stored only when the browser tells which frame it drew, so some
  frames have no value until a pause.
  A world point of a video is a pixel. `getImageData().spacing` is the size of
  that pixel in millimetres, as in 5.x. `getImageData().imageData` describes
  the grid in the world, so its `getSpacing()` is `[1, 1, 1]`. In 5.x it gave
  the millimetres too, and the ROI tools measured the wrong pixels on a video
  with a pixel spacing other than 1.
- **Await a frame.** `setFrameNumber(n)` and `seek(time)` return a promise
  that resolves when the frame shows. Until then `getFrameNumber()` is the
  frame that was asked for and `getCurrentImageId()` the one on screen, see
  [the image on
  display](#the-image-on-display-and-the-image-that-was-asked-for). After
  `setFrameNumber(n)` the time is the middle of the frame, so a browser that
  rounds times down shows the right one. The promise rejects when the browser
  cannot decode the frame. `viewportStatus` is `LOAD_FAILED` then, the frame
  before stays on display, and other frames show only after a new mount. A call
  that nobody awaits gives no unhandled rejection.
- **Four small members are gone:** `modality`, `getImageDataMetadata()`,
  `hasImageURI()` and `getSliceIndexForImage()`.
  [The video viewport](./3-api-map.md#the-video-viewport) has the calls that
  replace them.
- **A reference to a video without a frame is viewable on every frame.**
  `isReferenceViewable({ referencedImageURI })` is true for the URI of the
  video without a frame number. The URI of one frame is viewable on that
  frame, and the URI of a frame range on the frames of the range. With
  `{ withNavigation: true }` each of the three is viewable on every frame,
  which is the answer of the legacy `hasImageURI()`.
- **Frame range and playback.** Frame numbers start at 1. `play()` and
  `pause()` are on the viewport, and there is no `togglePlayPause()`:
  `viewport.isPlaying()` tells whether the video plays, also after a tool
  started it or the video ended. In 5.x `isPlaying` was a private field of
  the legacy viewport; code that read it as a field gets a method now. The
  frame range is the view
  state key `frameRange`: `viewport.setViewState({ frameRange: [5, 10] })`.
  Playback stays in the range, and a reset and a mount clear it. There is no
  `setFrameRange()` and no `getFrameRange()`. A change of the range is a view
  state change, so it fires `CAMERA_MODIFIED`.
- **The scroll step is the view state key `scrollStep`:**
  `viewport.setViewState({ scrollStep: { value: 4, unit: Enums.VideoEnums.SpeedUnit.FRAME } })`,
  or `SpeedUnit.SECOND` for seconds, in place of `setScrollSpeed(4)`. Each
  step of `scroll()`, of `utilities.scroll` and of the stack scroll tool
  moves that far, and `getNumberOfSlices()` and `getSliceIndex()` count in
  steps, as with the legacy scroll speed. A reset and a mount keep it. The
  steps divide the number of frames of the metadata; the legacy viewport
  divided the length of the media times the frame rate, which can be a few
  frames more, so a long drag of the stack scroll tool can end one step
  apart.
- **A write of the view state keeps the time of a playing video.**
  `getViewState()`, `getResolvedView()`, `setViewState()` and
  `resetViewState()` read the time of the media first, so a pan, a zoom, a
  new scroll step or a reset while the video plays does not move it back to
  the last time read, as on the legacy viewport. In 5.x such a write could
  set the video back by up to the time since that read, about one animation
  frame while it played.
- **`setPlaybackRate()` sets the rate only.** On the legacy viewport it also
  started playback, and paused below a rate of 0.0625.
- **An annotation over a range of frames shows on every frame of the range.**
  In 5.x it showed on its first frame only. `getViewReference()` gives a range
  while a video plays inside a frame range.
- **Rotation.** `getRotation()` gives the rotation of the view in degrees; the
  legacy member always gave 0. The video turns about the centre of the canvas, and
  `canvasToWorld` and `worldToCanvas` follow the rotation. In 5.x the video
  turned about its top left corner and the two transforms ignored the
  rotation, so annotations landed beside the picture.
- **A turn and a stored view of a video are two writes.** Name only the rotation
  to turn the video about the centre of the canvas. A view state with an anchor
  is set as it is, because the anchor says where the video goes: after a zoom
  at a point, the anchor is that point, and another rotation written into the
  whole view state turns the video about it.

  ```ts
  // A turn by 90 degrees about the centre
  viewport.updateViewState(({ rotation = 0 }) => ({ rotation: rotation + 90 }));

  // A view stored before comes back as it was
  const stored = viewport.getViewState();
  viewport.setViewState(stored);
  ```

- **`invert`** of the appearance is applied.
- **`canvas`** is a canvas of the size of the viewport. It is a plain field
  that holds no pixels of the frame, and there is no `getCanvas()`. The
  pixels of the frame come from `getImageData()`.
- **A video opens paused on its first frame** or on `options.frameNumber`.
  A 5.x video could open on the second frame. On iOS, Safari can stop at
  the metadata until playback starts. If the network stays idle for 250 ms
  without a frame, the viewport can briefly play the video muted, pause it,
  restore the mute setting and seek to the requested frame. Listen to
  `NEW_IMAGE` to follow the frame shown to the reader. Internal seeks during
  startup can fire native media events without publishing intermediate frames.
  On devices that provide only `ManagedMediaSource`, the viewport disables
  remote playback for local `blob:` URLs so WebKit can open the stream.
- **The browser supplies the video decoder.** Check codec support on the
  target device. An idle video with zero duration, no buffered data and no
  decodable frame can cause WebKit to report no media error. In this case the
  mount rejects with `no decodable frame`. Applications should allow for an
  absent `MediaError` when handling a rejected mount.
- **A video that does not load rejects the mount.** When the element of the
  video fires `error` before its first frame (a URL that answers with an HTML
  page or a 404, a file that the browser cannot decode), `setDisplaySets`
  rejects with an error that names the display set, the URL and the media
  error: its code, as `MEDIA_ERR_SRC_NOT_SUPPORTED`, and the message of the
  browser. Its `cause` is the `MediaError` of the element. As for a planar
  mount that rejects, `DISPLAY_SETS_CHANGED` does not fire. The video is
  unbound and its element removed, its appearance overrides are those from
  before the call, and the next `setDisplaySets` mounts as on a new
  viewport; the videos shown before went when the call started, as they do
  for a mount that loads. A video that fails after its metadata, before its
  first frame, has fired `DISPLAY_SET_APPEARANCE_CHANGED` with cause
  `'mount'` already, as its appearance applies when it is bound. A call that
  a newer `setDisplaySets` supersedes ends at once, as on a planar viewport:
  it resolves and fires nothing, and the video that it waits for, before or
  after its metadata, stops its load (its `src` is removed and `load()`
  drops the request) and goes with its listeners, also when its server
  never answers. A later error has no effect. A video that the viewport removes
  (`removeDisplaySet`, a new `setDisplaySets`, `destroy()`) drops its
  request too. An error after the first frame, as a
  network that goes while the video plays, does not fail the mount. There is
  no time limit: `stalled` says that the data is slow and `abort` that the
  load starts again, so the call waits until the browser gives the frame or
  an error, as a planar mount waits for its image. To give up after a time,
  race the promise with a timer and mount again: the newer call supersedes
  the waiting one. In 5.x `setVideo()` could wait indefinitely. In 6.0
  handle a rejected mount when the URL does not point to a playable video.

  ```ts
  try {
    await viewport.setDisplaySets({ displaySetId: 'v' });
  } catch (error) {
    // [VideoViewport] The display set "v" did not load its video
    // https://host/index.mp4: MEDIA_ERR_SRC_NOT_SUPPORTED (MEDIA_ELEMENT_ERROR: Format error)
    showLoadError(error.message);
  }
  ```

- **`getPan()` and `setPan()` are in canvas pixels on the screen,** `[0, 0]` at
  the fit, as on the other next viewports, and a drag of the pan tool moves
  the picture with the mouse at any rotation.
- **A resize keeps the camera,** as on a planar viewport: the height of the
  canvas in pixels of the video and the point of the video at the centre of
  the canvas stay. Across a change of the width the video keeps its size in
  pixels and its distance from the centre; across a change of the height it
  scales with the canvas. The zoom against the fit (`getZoom()`,
  `getViewFraming().zoom`) and `getPan()` read after it are those of the new
  size; the world pan stays. One `CAMERA_MODIFIED` fires. With the object fit
  `fill` the video has no one scale and fills the new size.
  Write the framing read before the resize back after it to keep the zoom
  against the fit:

  ```ts
  // A video of 4 by 3 on a pane of 400 by 300 pixels at zoom 1.5
  element.style.width = '250px';
  renderingEngine.resize(true);
  viewport.getViewFraming().zoom;
  // After: 2.4, the video at the size in pixels that it had

  const framing = viewport.getViewFraming();
  element.style.width = '250px';
  renderingEngine.resize(true);
  viewport.setViewFraming(framing);
  // Both: 1.5 against the fit of the new size
  ```

- **A framing patch with a new rotation turns first.**
  `viewportProjection.withFraming(viewport, { rotation, zoom, pan })` on
  a video applies the rotation, then the zoom, then the pan, so the pan
  reads back as written, as with two patches. In 5.x the pan of such a patch
  was measured at the old rotation and read back turned.
- **`suppressEvents`** in the options silences `CAMERA_MODIFIED` and
  `CAMERA_RESET`.
- **A labelmap over a video.** A video viewport shows a labelmap segmentation,
  and the brush, the eraser and the threshold brush paint into it. No 5.x
  release showed one, from 5.0.0 to 5.18.2. The labelmap is given as images,
  one labelmap image for each frame of the video, derived from the image
  ids of the frames (`.../frames/1`, `.../frames/2`, and so on):

  ```js
  const labelmapImageIds = imageLoader
    .createAndCacheDerivedLabelmapImages(viewport.getImageIds(), {
      voxelRepresentation: Enums.VoxelManagerEnum.RLE,
    })
    .map((image) => image.imageId);

  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: labelmapImageIds },
      },
    },
  ]);
  // Registration supplies the data to compatible video viewports.
  // No second call to install a representation is required.
  ```

  The RLE representation keeps a long video small: a frame without labels
  takes almost no memory, where a full buffer takes one byte per pixel of
  each frame. The labelmap image of the frame on display is drawn over the
  video, in the pixels of the video, with the zoom, the pan and the rotation
  of the view, and it changes with the frame, also while the video plays. It
  is drawn as the planar viewport draws a labelmap on the CPU: the segment
  colours, the fill alpha, the outline and the visibility of the segmentation
  style apply, with the GPU or the CPU setting alike. Undo takes a brush
  stroke back, `SEGMENTATION_DATA_MODIFIED` and `SEGMENTATION_RENDERED` fire
  as on a planar viewport, and `getSegmentIndexAtWorldPoint` reads the
  labelmap of the frame on display. `utilities.segmentation.getStatistics`
  gives the statistics of the frame on display of the video viewport that
  shows the segmentation: the pixels of that frame under its labelmap image,
  red, green and blue apart (`mean.value` is `[r, g, b]`), as for a colour
  image of a stack, and `frameNumber` in the result names the frame. The
  other frames are not read, as the video element gives the pixels of the
  frame on display only: show a frame (`setFrameNumber`) to get its
  statistics. Without a video viewport that shows the segmentation,
  `getStatistics` rejects with an error that says so; a frame without a
  labelmap image rejects too. A video has no flip, so there is none to
  follow.

  ```ts
  // 6.0: the statistics of frame 12, the frame on display
  await videoViewport.setFrameNumber(12);
  const stats = await segmentation
    .get(segmentationId)
    ?.segment(1)
    ?.computeStatistics({ viewport: videoViewport });
  const [meanRed, meanGreen, meanBlue] = (stats?.mean.value ?? []) as number[];
  console.log(stats?.frameNumber); // 12
  ```

- **`getActors()` and `addImages()`** are on the video viewport again, as on
  the legacy one. `getActors()` lists the images drawn over the video (the
  labelmap image of the frame on display), and
  `addImages([{ imageId, displaySetId }])` draws an image of the cache over the
  video as a labelmap; `removeDisplaySet(displaySetId)` takes it away, and the
  images go with the source video. The labelmap
  display of the tools calls them. The id of an image is its `displaySetId`, else
  its `representationUID`, else its image id, as on a planar viewport; an
  `actorUID` is not read.
- **Annotations draw over the video.** The video element sits in the layer
  of the viewport canvas, just above the canvas: the canvas background shows
  around the video, and the labelmap and the SVG layer of the tools draw over
  it. Before, the video element was the last child of the viewport element
  and covered the SVG layer, so an annotation, a contour segmentation and the
  brush cursor did not show over a video (measured: a contour drawn on the
  `videoContourSegmentation` example changed no pixel on the screen).
- **The layer of the labelmaps has the size of the canvas of a pane.** The
  canvas over the video on which a video viewport draws its labelmaps (the
  canvas after the video elements) takes the size that the rendering
  engines give the canvas of a pane, at its first draw and at each resize:
  the CSS size of the box of the element (`getBoundingClientRect()`) times
  the device pixel ratio, rounded. A CSS pixel of the view is drawn on it as
  the width of the layer over the width of the box across and as its height
  over the height of the box down, so a labelmap lands on the pixels of the
  video on the screen. On fractional pixel ratios the CSS size can
  differ from the number of device pixels. Read the actual size from
  the layer. The 5.x video viewport did not have this layer.

  ```ts
  // Before: the size of the layer, which could be a pixel off the box
  const width = Math.round(element.clientWidth * window.devicePixelRatio);

  // After: the size of the layer
  const layer = element.querySelector('video + canvas');
  const { width, height } = layer;
  ```

- **`getImageIds()` gives the same array** while the video stays the same, as
  a planar viewport gives the same array for its stack. With a new array on
  each call, a reference check of each labelmap image worked out the ids of
  every frame again, so a frame change of a video of 3,360 frames with its
  labelmap took 2.4 s; with the same array, and with the labelmap display
  not scanning every labelmap image on a video, it takes 2 ms. Do not change
  the array that it gives.

## Tools on the next viewports

- **The slab thickness synchronizer reads the appearance.** It listens to
  `DISPLAY_SET_APPEARANCE_CHANGED` with `slabThickness` in `changedKeys`,
  where the legacy synchronizer listened to the `CAMERA_MODIFIED` of a slab
  change, and gives the slab of the source display set of the source viewport
  to every display set of each target. A source that shows a stack
  gives no slab, as the legacy synchronizer took none from a stack viewport,
  and each viewport is read from its own rendering engine.
- **The camera position synchronizer keeps one scale, one centre and moves
  a slice only with a move along the normal.** Between two planar viewports
  it gives the target, in one write of its view state, what the 5.x
  `setCamera` gave it:
  - the parallel scale of the source, so the panes of a group show the same
    world height in the canvas: the same millimetres per canvas pixel on
    panes of one size, and on panes of other sizes the same parallel scale,
    as 5.x. The zoom that each pane reports against its own fit (`getZoom()`)
    then differs between panes of volumes of other extents, a CT and a PET:
    that is right, zoom 1 is the fit of each pane;
  - the world point at the centre of the canvas of the source, whatever the
    extent and the centre of each volume;
  - the view up and the view plane normal of the source, through the
    rotation and the flips of its framing. Two viewports with the same view
    before their rotation get the same rotation and flips;
  - a slice only when the event moved the source along its normal (a
    scroll, a jump, a move of the crosshairs, a reset): the slice of the
    target's own grid nearest to the position of the source, with the
    position itself as the point of the view state, so the target reads it
    back without moving. A target that shows that slice already (within
    half a slice, a point half way between two slices keeps the slice on
    display; 5.18.3 put the target one slice lower on such a tie) is not
    written for it. A zoom, a pan, a rotation in the plane,
    a flip or a resize of the source never moves a target along its normal,
    and a write that comes back from a target never moves the source.

  A mount or a resize of the source (the `cause` of its `CAMERA_MODIFIED`
  says so) moves no
  pane along its normal and writes no other pane: the source takes the
  scale, the centre and the view up of the first other pane of the group in
  step with it, in the order the viewports were added to the synchronizer,
  and keeps its slice. So a pane that joins a group at its mount takes the
  scale and the centre of the group, where 5.x gave the
  group the first view of the pane (its slice too). The slice that a joining
  pane opens on stays its own: an application that puts it on the slice of
  the group moves it there (`setViewReference` with a point and a plane),
  and that move along the normal moves the others only where they are not
  on their nearest slice. A pane that was placed while it was alone in the
  group (no camera event of it reached another pane), or the one pane of the
  group that shows data when the synchronizer was made after its mount, is
  the group for a pane that joins it. When several panes show data and none
  is in step yet (the synchronizer was made after their mounts), the first
  event drives the scale and the centre of the group. A target of another
  plane in the frame of reference of the source turns to its plane and view
  up with a view reference of the plane and the point (a second write, the
  first time only), and its rotation is then counted from that view up: 0
  for a sagittal target of an axial source turned by 45, where 5.x read 90,
  the angle from the view up of its first plane. A stack of another plane
  takes nothing. A target of another frame of reference takes the parallel
  scale only. A pane joins a group at its mount only when it is in the
  group at that time: add it to the synchronizer before its
  `setDisplaySets`, before or after it is enabled (see "A synchronizer takes
  a viewport before it is enabled").

  A 3D viewport of a group takes the camera of a 3D source, as the 5.x
  `setCamera` gave it: the direction, the view up and the focal point, and
  the half height of the view at the focal point (the parallel scale of a
  parallel camera, the distance times the tangent of half the view angle of
  a perspective one). A parallel target takes it as its parallel scale, and
  the distance of the source; a perspective target takes the view angle of
  a perspective source and the distance that gives that height, so two
  perspective views have one camera, and keeps its own view angle for a
  parallel source. The projection of each pane stays, as 5.x did not copy
  it. Between a planar and a 3D viewport the target turns to the plane and
  the view up of the source, as the 5.x camera copy turned it, and takes the
  world point at the centre and the scale; a 3D target keeps its depth
  along the normal, as the slice of a planar view means nothing to a 3D
  camera, so a scroll of the planar pane writes no 3D pane. Each target is
  written once, not when it has the view already, and nothing comes back.
  A 3D mount fires a camera event as a planar mount does (see
  [3D viewports](#3d-viewports)), so a 3D pane that joins a group takes the
  camera of the group at its mount.
  A pair of other families (a video, a whole slide, an ECG viewport) takes
  the view reference of the source and its zoom and pan against the fit. One
  of them that gets another size takes those of the first other viewport in
  step with it that shows data, and writes no other; in the 6.0 betas a video
  gave the group its own.

  The camera position synchronizer has no option for the other behaviour,
  each pane at the same zoom against its own fit. The zoom and pan
  synchronizer (`createZoomPanSynchronizer`) and the view framing
  synchronizer give the same zoom and pan against the fit of each pane, and
  no slice; with a camera position synchronizer on the same panes the two
  write the scale in turn.

  The dimension group of a dynamic (4D) volume does not travel with the
  camera position synchronizer, as in 5.18.3: a target keeps its dimension
  group.
  Panes of one dynamic volume that set no dimension group of their own show
  the dimension group of the volume. To give other panes the dimension group
  of a source, set it on them (each target then keeps it as its own):

  ```ts
  const { dimensionGroupNumber } = source.getViewReference();

  target.setViewReference({
    ...target.getViewReference(),
    dimensionGroupNumber,
  });
  ```

- **The zoom and pan synchronizer and the view framing synchronizer give a
  pane that mounts the zoom and the pan of its group.** They read a mount
  and a resize as the camera position synchronizer
  reads them: neither is a change of the group. The pane that fired it writes
  no other pane and takes the zoom and the pan (the framing that the view
  framing synchronizer copies) of the first other pane of the group in step
  with it, in the order the viewports were added; a pane is in step once a
  change of it reached the group or the group wrote it. When none is in
  step and one other pane alone shows data (it was placed while it was
  alone in the group, or mounted before the synchronizer was made), that
  pane is the group. With no such pane, or with several none of which is in
  step, the pane keeps its own zoom and pan and writes nothing; the next
  change of a pane drives the group. This holds for planar panes in every
  plane and for 3D panes. A change of a camera (a zoom, a pan,
  a scroll, a reset) still gives every other pane the zoom and the pan of
  the pane that changed.

  5.x gave the whole group the fit (zoom 1, pan 0) of a
  pane that mounted in it, also a 3D pane since its mount fires a camera
  event: a group at a zoom of 2 went back to its fit when a pane got new
  data. A resize of a pane in a group now gives that pane the zoom and the
  pan of the group against its new size; before, it gave the group the zoom
  that the kept camera had against the new fit of the resized pane.

  ```ts
  const synchronizer = synchronizers.createZoomPanSynchronizer('zoomPan');

  synchronizer.add({ renderingEngineId, viewportId: 'ct' });
  synchronizer.add({ renderingEngineId, viewportId: 'pt' });
  // The ct pane is at a zoom of 2; the pt pane mounts new data
  await ptViewport.setDisplaySets({ displaySetId: 'pt2' });
  // Before: both panes at zoom 1, the fit of the pt pane
  // After: both panes at zoom 2, the zoom of the group
  ```

  The camera position synchronizer differs in one case: when several panes
  show data and none is in step (the synchronizer was made after their
  mounts), the event of a mount there drives the scale and the centre of
  the group.

  ```js
  // The petCt example: a CT pane (512 x 512, 0.977 mm) and a PET pane
  // (128 x 128, 4.69 mm), sagittal, in one camera position synchronizer
  await utilities.jumpToSlice(ct.element, { imageIndex: 256 });
  pt.setZoom(pt.getZoom() * 1.5);

  // Now: ct.getSliceIndex() 256; parallel scale 147.15 on both panes;
  // ct.getZoom() 1.5, pt.getZoom() 1.77
  ```

- **Linked panes follow the image that shows.** A scroll of a stack moves the
  other panes once, when its image is there. An image that does not load
  moves nothing. Reference lines, slice intersections, crosshairs and
  reference cursors move with the picture too. A better stage of the same
  image moves no pane. A scroll never changes the zoom or the pan of the pane
  that scrolls, and with `syncPan: false` or `syncZoom: false` it does not
  give them to the others either. A pane that is not ready stops no other
  pane.

  A synchronizer of your own that follows slices listens to `NEW_IMAGE`. The
  camera event of a stack comes when an image is asked for:

  ```ts
  const { NEW_IMAGE } = Enums.Events;

  SynchronizerManager.createSynchronizer(
    'sameSlice',
    NEW_IMAGE,
    (_synchronizer, _source, target, event) => {
      const { cause, sliceIndex } = (event as Types.EventTypes.NewImageEvent)
        .detail;

      if (cause === 'betterStage') {
        return; // The same image, sharper. Nobody moved.
      }

      const { viewport } =
        getEnabledElementByIds(target.viewportId, target.renderingEngineId) ??
        {};

      if (viewport instanceof PlanarViewport) {
        viewport.setImageIdIndex(sliceIndex);
      }
    }
  );
  ```

- **A synchronizer takes a viewport before it is enabled.** A synchronizer
  knows a viewport by its rendering engine id and its viewport id, so
  `add`, `addSource` and `addTarget` take one that is not enabled yet, as an
  application that names the panes of its groups before they exist does:
  the viewport becomes a source when it is enabled (`ELEMENT_ENABLED`), and
  a target at once. In 5.x, an early registration could leave the pane
  listening to its group without driving it. A disabled viewport still
  leaves the synchronizer,
  so one that is enabled again under the same id is added again, before or
  after that enable. The synchronizer listens to `ELEMENT_ENABLED` only while
  one of its sources is not enabled yet, and the removal of one that never
  came leaves no listener.

  ```js
  const sync = synchronizers.createCameraPositionSynchronizer('axial');

  sync.add({ renderingEngineId, viewportId: 'ctAxial' });
  renderingEngine.setViewports(viewportInputs);

  // Now: ctAxial is a source from its enable on
  ```

- **The crosshairs set up moves no viewport.** `CrosshairsTool` set active,
  passive or enabled, a mount of a viewport of its tool group and the add of
  a viewport work out the centre where the slices that the views draw meet
  (as before) and write no viewport whose slice holds that centre already,
  so the set up fires no `CAMERA_MODIFIED` on such a viewport.
  `setToolCenter` moves only the viewports whose slice does not hold the
  centre. In PET/CT this keeps an intermediate PET position from
  shifting the CT onto another slice. `resetCrosshairs` still puts
  each view on the centre of the slice it draws after its reset,
  as the legacy volume viewport did.

- **Respond to presentation and render completion separately.**
  `SEGMENTATION_REPRESENTATION_ADDED` and
  `SEGMENTATION_REPRESENTATION_MODIFIED` have been removed. Use
  `context.forViewport(viewport).subscribe(refresh)` for a panel. Call
  the returned function when the panel unmounts. `DISPLAY_MODIFIED`
  on the core `eventTarget` can report an optional `target`,
  `viewportId` and `renderingEngineId`. It can cover more than one
  item. `SEGMENTATION_RENDERED` reports `segmentationId`, `viewportId`,
  `type` and optionally `renderingEngineId` after rendering. It fires for each
  segmentation when that one is ready. A pan, a zoom or a turn does not fire
  it. It comes for a labelmap
  or a surface when the image has rendered, for a Contour representation
  once the annotation render has drawn the contours of that render, so
  they are on screen. In 5.x it fired for contours too when the image had
  rendered, before the annotation render drew them. A later frame can still
  add cuts for another plane. See
  [event handling and projected contours](./7-display-migration.md#work-with-projected-contours).
- **A contour of a contour set has the plane of its points.** The Contour
  representation makes an annotation for each contour of a contour set
  (`PlanarFreehandContourSegmentationTool`). Its `metadata.viewPlaneNormal`
  is now the normal of the plane of the points of that contour, and its
  `referencedImageId` the image nearest along that normal. The sign follows
  the nearest of the axial (`[0, 0, -1]`), sagittal (`[1, 0, 0]`) and
  coronal (`[0, -1, 0]`) view plane normals, and a contour that lies in one
  of those planes takes that normal as it is. In 5.x every annotation of a
  contour set had the view plane normal of the viewport that drew the set
  first: the first one that was given the representation, when the
  viewports had not drawn their frame yet. So the contours of an RTSTRUCT,
  which lie in axial planes, showed only in the sagittal pane of an MPR when
  the RTSTRUCT was added there first. A contour whose points span no plane
  still takes the normal of that viewport.
- **A contour set shows its cut on a viewport of another plane.** A planar
  viewport whose plane is not the plane of the contours of a segment (the
  sagittal and coronal panes of an MPR over the axial contours of an
  RTSTRUCT, an oblique plane, a stack whose images lie in another plane)
  draws the cut of that segment by the slice on display. It needs the polySeg
  add-on, `cornerstoneTools.init({ addons: { polySeg } })` with
  `@cornerstonejs/polymorphic-segmentation`; without it the viewport draws
  nothing of that segment and one warning says so. What happens:
  - The contours of each segment are made into a surface once, in the worker
    of polySeg (once for each dimension group of a 4D series), and again
    after each `SEGMENTATION_DATA_MODIFIED` of the segmentation, however
    many viewports, planes or representations ask for it and whenever they
    ask: a conversion that runs is shared. A segmentation that has a Surface
    representation is cut with that surface and not converted. The segments
    whose contours reach the slice on display are converted first, and in
    each group the ones with fewer contour points first.
  - Each surface is cut by every slice of the plane as soon as it is made
    (with the surfaces made while the cut before it ran), in one task of the
    worker, and its contours are added to the slice on display: the panes
    fill in segment by segment, and no cut annotation is taken away while
    they fill. A viewport cuts again when its plane changes (a rotation,
    another orientation, another volume, 150 ms after the last change).
    Viewports of one plane share the cut.
  - Scrolling can reuse the projection on the next slice of the same
    plane. Its cuts live in the renderer. The stored contour
    `annotationUIDsMap` contains only the segmentation's source contours.
    A projected cut never becomes a stored annotation automatically.
  - The contours of a segment that lie in the plane of the viewport are drawn
    as they are and not cut, so a pane never draws a cut over them. A 3D
    viewport is not cut.
  - Only a contour set is cut: a segmentation whose Contour representation
    has geometry (`geometryIds`, such as an RTSTRUCT). Contours drawn with
    the contour segmentation tools (freehand, spline, livewire) are
    annotations only; they show on the plane they were drawn on and on no
    other plane, as in 5.x.
  - A segment that cannot be converted (contours on planes that are not
    parallel, no closed contour of three points or more, a conversion that
    fails or gives no surface) gets no cut and one warning on the logger
    `cs3d.tools.tools.displayTools.Contour.contourCuts` that names the
    segmentation, the segment and the reason, once for each version of the
    contours. A segment whose cut on a slice does not form regions shows the
    lines of its cut there
    ([Surfaces in a planar viewport](#surfaces-in-a-planar-viewport)).
  - `Events.SEGMENTATION_CONTOUR_CUTS_COMPLETED` (new) fires on the
    `eventTarget` when the cuts of a segmentation on a viewport are all drawn
    for its plane: every segment that needs a cut is cut or has failed, and
    the contours of the slice on display are drawn. Its detail has the
    `viewportId`, the `segmentationId`, the `segmentIndices` that are cut and
    the `failedSegmentIndices`. It fires once per viewport and segmentation
    each time the cuts become complete: after the first conversion, and again
    after a change of the contours or of the plane, never while a conversion
    or a cut for that viewport is pending. A scroll needs no new cut, so it
    fires nothing. A viewport in the plane of the contours needs no cut: it
    is complete when the representation has rendered on it, and fires once
    then with no segment index.
    `segmentation.getContourCutsState(viewport, segmentationId)`
    gives `'pending'` or `'complete'` at any time, so a caller that
    subscribes late asks it first. `SEGMENTATION_RENDERED`
    fires once the contours of its render are drawn, which can be before
    the cuts, as before, and `ANNOTATION_RENDERED` after each batch of them,
    with nothing that marks the last.

  [Observe completion](./7-display-migration.md#work-with-projected-contours)
  on the actual viewport. When the viewport goes away, unsubscribe.

  The contours of an RTSTRUCT of 31 structures (2,265 contours) show their
  first cut in the sagittal and coronal panes about 1.8 s after the
  representation is added and their last about 16 s after, with the one
  polySeg worker of the default, in Chrome on a recent Mac; before, the cut
  came for every structure at once after 18.6 s.

  In 5.x a generated cut could replace the source UID set for a segment.
  In 6.0 the stored UID set stays intact. Neither the set nor an annotation
  query gives the exact cuts on screen. See
  [explicit conversion](./7-display-migration.md#work-with-projected-contours)
  to compute new geometry for another use.

- **polySeg converts in one instance of its worker by default, and an
  application can ask for more.** `registerPolySegWorker`, which the polySeg
  add-on calls at its first use, registers one instance, as in 5.x, and
  takes `maxWorkerInstances` from `init` of the add-on. An instance is made
  at the first task that needs it and ends after 2 s without a task.
  Each instance loads the 4.55 MB WebAssembly binary on its first native
  conversion. JavaScript contour filling can run without that download.
  The measurements below used about 400 MB more per worker at peak.
  PolySeg sends one task
  to each instance at a time, and the cut of a surface goes before the
  conversions that wait. Measured on the RTSTRUCT above, from the moment the
  representation is added:

  | Workers | First cut shown | Last cut shown | Memory at the peak (browser total) |
  | ------- | --------------- | -------------- | ---------------------------------- |
  | 1       | 1.8 s           | 16 s           | 2.2 GB                             |
  | 2       | 1.8 to 3 s      | 12 to 13 s     | 2.6 GB                             |
  | 4       | 2 s             | 11 to 12 s     | 3.2 GB                             |

  Four do little better than two there, as its largest structure alone
  takes 7 s. To choose the number, call `init` of the add-on before its
  first conversion:

  ```ts
  import * as polySeg from '@cornerstonejs/polymorphic-segmentation';

  // 5.x and 6.0: one instance, unless set
  polySeg.init({ maxWorkerInstances: 2 });
  cornerstoneTools.init({ addons: { polySeg } });
  ```

  **PolySeg package change.** The add-on now depends on
  `@cornerstonejs/polyseg-wasm`. If you only use the add-on, keep its import
  and remove any explicit installation of `@icr/polyseg-wasm` that you no
  longer need. If you call the low-level converters directly, replace the
  ICR dependency with `@cornerstonejs/polyseg-wasm` at the same version as
  your other Cornerstone packages. The 6.0 codemod updates literal imports
  including `/js` and `/wasm`. Update your package manifest, lockfile and
  bundler configuration separately.

  ```ts
  import PolySeg from '@cornerstonejs/polyseg-wasm';

  const polySeg = new PolySeg();
  await polySeg.initialize();
  const mesh = polySeg.instance.convertContourRoiToSurface(points, counts);
  ```

  The native converter prints `icrPlanarContourToClosedSurfaceConversion ...
GetSpacingBetweenLines: Contour spacing is not consistent` for a structure
  whose contours have a gap along their normal: a structure of two parts,
  such as a PTV that holds two targets. It is noise. The surface goes through
  every contour of both parts and does not cross the gap; the conversion
  takes the mean spacing of the contours, so the surface of each part ends
  half that mean spacing beyond its last contour (0.7 to 1.5 mm for the five
  such structures of the RTSTRUCT above) instead of half the spacing of its
  contours (0.5 mm).

- **`ANNOTATION_RENDERED` fires after a draw of contours that are not being
  edited.** The annotation rendering engine fires it once for each draw of a
  viewport in which a tool drew, and the freehand contour tool, which the
  contour segmentation tool extends, now says that it drew whenever it drew
  a contour, with `calculateStats` on or off. 5.x said so
  only while a contour was drawn or edited, so a pane that showed only the
  contours of an RTSTRUCT, or finished freehand contours, never fired the
  event. A draw that draws nothing, as a slice with no contour, fires none.
  The spline and livewire contour tools already said so. A viewport in no
  tool group draws the contours of a segmentation too, so it fires the
  event as well.

  ```ts
  // 5.x: never fired on a pane with only the contours of an RTSTRUCT
  // 6.0: fires once for each draw of the pane that drew a contour or its cut
  element.addEventListener(
    cornerstoneTools.Enums.Events.ANNOTATION_RENDERED,
    (evt) => updateOverlay(evt.detail.viewportId)
  );
  ```

- **The contours of a contour segmentation show only on a viewport that has
  its contour representation, in every plane.** The filter of
  the freehand contour tools (`filterInteractableAnnotationsForElement` of
  `PlanarFreehandROITool`, which `PlanarFreehandContourSegmentationTool`
  inherits) gives the annotations that the viewport shows and, of a contour
  segmentation, those of a segmentation with a Contour representation on the
  viewport; a hidden segment or a hidden representation draws nothing on any
  viewport. The cut of a contour set on a viewport of another plane follows
  the same rule. 5.x kept that rule on a volume viewport only; a stack
  viewport drew the contours of every segmentation of its frame of reference
  on its image once one annotation of the tool passed the rule.
- **A synchronizer keeps apart the options of two rendering engines whose
  viewports have the same id.** `setOptions` and `getOptions` of a
  synchronizer take the id of the rendering engine as a last argument,
  which can be left out:
  `synchronizer.setOptions(viewportId, options, renderingEngineId)` and
  `synchronizer.getOptions(viewportId, renderingEngineId)`. Options set
  with it are those of the viewport of that rendering engine and go before
  the options set without it, which are those of the viewport id in every
  rendering engine, as in 5.x. The image slice and the zoom and pan
  synchronizers read the options of a target with its rendering engine id.
  In the same way `utilities.spatialRegistrationMetadataProvider` takes
  the rendering engine ids after the viewport ids: `add(query, matrix)`
  with the query
  `[viewportId1, viewportId2, renderingEngineId1, renderingEngineId2]`
  adds a registration for the viewports of two rendering engines, and
  `get('spatialRegistrationModule', ...query)` gives it before the one
  added for the viewport ids alone. The image slice synchronizer asks so,
  and `utilities.calculateViewportsSpatialRegistration` adds its
  registration with the rendering engine ids only, so a pair of other
  rendering engines does not take it and calculates its own. Asked with the
  viewport ids alone, `get` gives the last registration added for them, with
  or without rendering engine ids, as in 5.x. In 5.x two
  rendering engines whose viewports had the same id shared the options and
  the registrations. A synchronizer with `eventSource: 'eventTarget'` takes
  the source of an event from its `renderingEngineId` and `viewportId`; an
  event with a `viewportId` alone that several rendering engines have is
  ignored. In 5.x such an event came from the first rendering engine with
  that viewport id. The view framing synchronizer reads the source
  viewport from its own rendering engine; in 5.x it read it from the
  rendering engine of the target.
- **`utilities.calculateViewportsSpatialRegistration` adds a registration.**
  It reads the image plane of the image on display of each viewport
  (`getCurrentImageId()`) and adds the translation from one to the other.
  So the image slice synchronizer, which calculates it at its first move
  for a target in another frame of reference that has no registration,
  keeps the offset that the two viewports had then. 5.19.1 reads the image
  on display too. Before 5.19.1 it read the slice index of each viewport as
  an image id, found no image plane and added nothing: such a target did
  not move unless the application had added a registration. The
  orientation of an image is its
  `imageOrientationPatient`, else its `rowCosines` and `columnCosines`; an
  image with no orientation or no position gives no registration, and the
  call does not throw.
- **A calculated registration holds for the frames of reference it was
  calculated for.** `utilities.spatialRegistrationMetadataProvider` gives
  the registration of `calculateViewportsSpatialRegistration` only while
  both viewports are there and show the frame of reference that they
  showed then. After a viewport gets the data of another study, the image
  slice synchronizer takes the identity for two viewports of one frame of
  reference, or calculates the registration again. Once a viewport is
  disabled, or its rendering engine destroyed, the registration is gone,
  also for `get` with the viewport ids alone. A registration that the
  application added with `add` stays until the application replaces it,
  also when its matrix is one that `get` gave for a calculated registration.
  Before 5.19.1 a calculated registration stayed with the viewport ids for
  good. From 5.19.1 the image slice synchronizer removes a registration
  that it calculated, with
  `spatialRegistrationMetadataProvider.add([viewportId1, viewportId2], undefined)`,
  once a viewport shows another frame of reference. In 6.0 the provider
  drops it for every caller, and the synchronizer makes no such call.
- **A registration replaces the one of the other direction.**
  `spatialRegistrationMetadataProvider.add([viewportId1, viewportId2, ...], matrix)`
  removes the registration from `viewportId2` to `viewportId1` added with
  the same kind of query, so `get` gives `matrix` one way and its inverse
  the other way. A query that is its own reverse, such as two viewports of
  the same id, keeps its registration. In 5.x a direct registration went
  before the inverse of a newer one of the other direction.
- **`utilities.getImageLegacy(element)` of the core is gone.** Use
  `cache.getImage(viewport.getCurrentImageId())`.
- **`AdvancedMagnifyTool` resets on a stack of images of several sizes.** It
  compares the rows, the columns and the number of components of the image
  of `NEW_IMAGE` with the image before.
- **The magnify tools do nothing on a slide, a video, an ECG and a 3D
  viewport.** A loupe is a planar viewport, which does not draw what those
  show. `MagnifyTool` threw at the press there, and in the 6.0 betas up to
  beta.35 `AdvancedMagnifyTool` left an empty glass and an unhandled
  rejection. One use of 5.x is gone: there a glass of `AdvancedMagnifyTool` on
  a legacy 3D viewport was a 3D viewport too and magnified it. Zoom the 3D
  viewport instead. The press goes on to the other tools now, and no event
  tells of it: disable the button of a magnify tool while such a viewport is
  the active one. On a planar viewport nothing changes.
  `utilities.viewportSupportsDisplaySetAppearance(viewport)` is the check that
  the tools use.
- **The magnifying glasses show their viewport as it is drawn.** The loupe
  of `MagnifyTool` and each glass of `AdvancedMagnifyTool` are next planar
  viewports with the display sets of their viewport, overlays too, each
  with its appearance, and with the slice, the orientation, the rotation
  and the flips of the view. A glass also shows the labelmaps. The zoom and
  the place are as before: the loupe spans `1 / magnifySize` of the world
  height of the viewport, and a glass `1 / zoomFactor` of the width of the
  viewport over its own width. Differs: the legacy glass did not turn and
  flip with its viewport (measured on a legacy stack viewport turned and
  flipped, it showed the image unturned and unflipped; on a legacy volume
  viewport it took the rotation and not the flips), and it gave the
  appearance of the first volume only (read in the code). The legacy loupe
  showed the image of a stack alone, without the overlays of a fusion. The
  loupe and the glasses keep the stretch of their viewport (a `scale` of two
  different values, a `fitAspect` scale mode or a display area that
  stretches): one pixel spans the same world height as before, and its
  world width keeps the ratio of the viewport. The legacy loupe and glass
  dropped it: on a legacy stack viewport with `setAspectRatio([2, 1])` they
  showed the image unstretched.
- **`VolumeRotateTool` requests an interactive render** on planar viewports.
  During repeated rotation of an oblique GPU MIP, the source samples twice
  per voxel. After 150 ms without another step, it requests a redraw at the
  usual eight samples per voxel. A single step, an axis-aligned view and
  segmentation overlays keep their usual sampling. For a screenshot, let
  the rotation settle and check the final render. Normal `viewport.render()`
  calls do not start a preview.
- **`MIPJumpToClickTool` works where the clicked viewport cuts its slice
  from a volume,** as a MIP slab does, and moves every planar viewport among
  its targets to the brightest point. Clicked where the viewport draws its
  images, it has no volume to search and throws an error.
- **`CrosshairsTool` and `VolumeCroppingControlTool` leave a viewport that
  reset itself.** On its `CAMERA_RESET` they reset the views of the other
  viewports of their group, and not that one again, so
  `viewport.resetViewState({ resetOrientation: false })` keeps its
  orientation. The legacy tools reset it again with its orientation, and the
  legacy volume viewport did not keep an orientation on that reset anyway.
  `resetCroppingSpheres(element)` takes the element of a viewport that it
  leaves; without one it resets every view, as before.
- **Crop lines belong to one crop box.** `VolumeCroppingControlTool` works with
  the `VolumeCroppingTool` of its own tool group, or with the only other tool
  group that has one. Two boxes in one display used to move each other's lines.
  With several boxes and the lines in tool groups of their own, name the box:
  `toolGroup.addTool(VolumeCroppingControlTool.toolName, { sourceToolGroupId })`.
  The detail of both cropping events has the `toolGroupId` of the box.
- **A brush edits a segmentation in world coordinates.** A pane initially
  selects its only eligible segmentation. If two arrive together, choose the
  target with
  `context.forViewport(viewport).configure({ activeSegmentationId })`. The
  selected segment belongs to that mask. On a stretched image the brush uses
  the view scale to keep a round cursor. It maps positions into the target
  grid and samples threshold values in the reference data, including for
  different voxel grids. A dynamic threshold stroke follows the same
  sampling logic on Canvas and WebGL. Changing the image renderer cannot
  choose an edit target. A missing or ambiguous frame prevents the edit. Use
  the same physical position, phase and radius when comparing stored results
  across renderers. A stroke, an eraser and the scissors follow the
  [overwrite
  mode](./6-display-layer.md#edit-a-segment-from-the-application), and each
  gesture is one undo step. While you draw, the paint shows, and so does a
  neighbor that keeps its voxels. The voxels are stored once, on release, so
  `SEGMENTATION_DATA_MODIFIED` fires once for a stroke. Removing small
  islands takes back only what the stroke added. In 5.x it could erase older
  parts of the segment.
- **Discard cancelled fills.** `floodFill3dSliceLazy` checks `isCancelled` before
  it starts, before processing each voxel and after every wait, including the
  first slice load. Once the callback returns `true`, the fill stops reading
  images. Its result may contain only part of the region.
- **A worker of your own can still interpolate a labelmap.** If you register one
  as `interpolation`, `interpolate` gives it `{ mask, geometry, configuration }`
  of the whole series, and it answers with a mask of the same size. With a value
  other than 0 and 1 `interpolate` rejects, also when another segment holds that
  voxel.
- **The region window tool reads the right pixels.** `WindowLevelRegionTool`
  measures the region that you drew, on colour images and turned views too.
  A region without pixels changes nothing. An oblique slice stays as it is,
  with a warning. A window drag on a PET stack in SUV moves in SUV steps
  again, as in 5.x. One in Bq/mL does not.
- **A colorbar shows the window that is drawn,** on the CPU and in 3D too. It
  sets a window only when the user drags it, so a stack keeps the window of
  each image.
- **The eraser and `removeAllAnnotations()` remove a magnifying glass,** as in
  5.x. A glass comes back when its pane is opened again under the same IDs.
  Turning the magnifier off removes the glasses of its own tool group only.
- **`playClip` takes every option of each call.** An option that you leave out
  keeps its last value on that viewport, also after `stopClip`.
  `reverse: true` plays backwards at any rate. `reverse: false` goes forward
  again.
- **Region tools clean up.** `RegionSegmentTool`, `RegionSegmentPlusTool` and
  `WholeBodySegmentTool` leave only their result in the cache. If you call a
  GrowCut runner yourself, you own the labelmap that it returns: remove its
  volume and its images. A subclass that overrides `getGrowCutLabelmap`
  returns a new volume for each run.
- **`utilities.AnnotationMultiSlice` of the tools** sets a range of images
  of a stack, a range of slices of a volume in its acquisition orientation
  or in another orientation, and a range of frames of a video, on the next
  viewports. An annotation over a range of images of a stack shows on every
  image of the range, as on the legacy stack viewport.
- **A range of slices counts however the viewport draws.** An annotation with a
  range (a `multiSliceReference` in its metadata, which `AnnotationMultiSlice`
  sets, or a view reference made with `rangeEndSliceIndex`) shows on the
  slices of its range and not on the others, where the viewport draws its
  images and where it cuts the slice from the volume of the images. A range
  of images shows on the slices that show those images, in the acquisition
  plane however it is drawn. A range of slices of a reformat
  names no images: it counts in the slices of that plane of that volume, so
  it shows on those slices of a viewport that shows the volume in that plane,
  and in no other plane. The viewport decides such an annotation by its
  reference, as for its images, so it needs the frame of reference of the
  viewport. An annotation without a range is drawn by where it lies, also
  where the viewport draws the images (see
  [An annotation shows on the slices where it lies](#an-annotation-shows-on-the-slices-where-it-lies)).
  In 5.x the tools drew every annotation on a volume by where it
  lies, on the legacy volume viewport as on a next viewport in volume mode,
  so a range did not spread it over the slices: it showed only on the slice
  where it lies.
- **The zoom and pan tools go through `viewportProjection`** on a next
  viewport. On a 3D viewport the zoom limits of the zoom tool apply and the
  zoom goes to the mouse, the zoom and pan synchronizer moves a 3D target,
  and the VOI synchronizer reaches a 3D target, which it finds by display set
  id, by volume or as its source. On a whole slide viewport the limits are factors against the fit
  too. On an ECG and on a whole slide viewport a wheel step or a drag of the
  zoom tool zooms by another amount than on the legacy viewports, which the
  tool zoomed through their camera.
- **The `PanTool` options `ignoreX`, `ignoreY`, `ignoreZ` and
  `limitToViewport` work on a next viewport,** as on the legacy viewports.
  With an ignored axis the picture moves by the canvas delta of the world
  delta of the drag with that axis at zero. With `limitToViewport` a drag
  that would take the picture out of the canvas, or uncover the canvas when
  the picture is zoomed in, does not move it. In 5.x the four options did
  nothing on a next viewport. Differs: the limit reads the move with the
  ignored axes at zero, so with `ignoreX` a drag right and down moves a
  picture that touches the right edge down. The legacy viewports read the
  whole drag and did not move it.
- **A zoom keeps a stretch.** On a planar viewport with a scale pair, the
  zoom tool, the zoom and pan synchronizer and the undo of a zoom multiply
  both axes.
- **The tools no longer fall back to the legacy members of a viewport.**
  `ZoomTool` zooms and pans only through `viewportProjection` (no
  `getCamera` or `setCamera`). The view framing, camera position and
  zoom and pan synchronizers read and write only through
  `viewportProjection` (no `getViewPresentation` or `setViewPresentation`).
  The slab thickness synchronizer reads and writes only the appearance of
  display sets (no `getSlabThickness` or `setSlabThickness`). A labelmap on
  a viewport that shows a volume is mounted only as an overlay display set
  (no `addVolumes`, and edge projection no longer puts the labelmap into the
  volume actor as a second component), and an old labelmap actor goes with
  `removeDisplaySet` (no `removeActors`). Every 6.0 viewport already took these
  paths. A viewport class of the application, registered with
  `registerViewportType`, that has only the legacy members gets nothing
  from these tools.
- **`SegmentationIntersectionTool` draws its lines.** On each planar
  viewport of its tool group it draws the closed lines where the surfaces of
  segmentations cut the slice on display, filled with its `opacity`, in the
  colour of each segment, and the lines follow a scroll. The lines of a
  segment are one SVG path filled with the even-odd rule, so the cavity of a
  hollow segment is not filled. The surfaces are those of the frame of
  reference of the planar viewport that a viewport shows as its Surface
  representation, such as a 3D viewport beside the planar viewports of an
  MPR, of a visible representation and segment. A surface is of the frame
  of reference of its geometry (`frameOfReferenceUID` of
  `cache.getGeometry(geometryId).data`), or, when the geometry has none, of
  the viewport that shows it; a surface of another frame of reference is
  not cut. A tool group whose viewports have several frames of reference
  gets lines in each of them (one annotation of the tool for each frame).
  The cut of a plane is made on its first draw and made again when a
  surface gets other points or polys arrays, or arrays of another length.
  It is kept by the plane (its normal and its position along the normal),
  so a viewport that shows another series of the same frame of reference
  at the same slice index gets the cut of its own plane. When a viewport
  draws a Surface representation, as after new surface data or a change of
  its visibility, the viewports of the tool group draw their lines again,
  with no other draw request. They do the same when a Surface
  representation is removed from a viewport, so the lines of a surface that
  no viewport shows any more go, and the tool drops the cuts it kept for
  it. Once no tool group has the tool enabled, it drops every cut it kept,
  and cuts again when it is enabled. A 3D viewport of the tool group gets no
  line. A camera change of a viewport of the group (a pan, a zoom, an orbit
  of a 3D viewport) draws that viewport again and not the others, whose
  lines follow their own slices; 5.x asked every viewport of the group for
  a draw on each camera change. In 5.x the tool read
  `clippingFilter` of each actor entry, which nothing set, and drew no line.
  The example `surfaceRendering` shows it.

## The viewport type that a tool gets

This is for authors of tools outside the repository.
`enabledElement.viewport`, `renderingEngine.getViewport(viewportId)` and
`renderingEngine.getViewports()` give a `Types.IViewport`: the interface of a
viewport of any family, with the members that every family has. In 5.x the
enabled element typed its viewport as `Types.IStackViewport |
Types.IVolumeViewport`, also when it was a 3D, video, whole slide or ECG
viewport. A TypeScript tool that calls a member of one family on it, such as
`getCurrentImageId`, `getImageData`, `getActors` or `canvas`, gets a compile
error. Narrow first:

```ts
const { viewport } = enabledElement;

if (utilities.viewportSupportsDisplaySetAppearance(viewport)) {
  const displaySetId = viewport.getSourceDisplaySetId();
}

if (utilities.viewportSupportsImageSlices(viewport)) {
  const imageId = viewport.getCurrentImageId();
}

if (viewport.type === Enums.ViewportType.PLANAR) {
  const planar = viewport as PlanarViewport;
}
```

Or ask the rendering engine for the class:
`renderingEngine.getViewport<PlanarViewport>(viewportId)`. A JavaScript tool
behaves as before: a planar member called on a 3D viewport fails at run time,
as it did in 5.x. The 5.x guard of a next viewport is gone: every viewport
is one, see [Functions of the core package](./3-api-map.md#functions-of-the-core-package).

## Smaller changes

- **Vertex buffers carry 256 spare bytes.** Each vertex buffer that a
  Cornerstone render window uploads allocates 256 bytes after its data, and
  no draw reads them. Samsung's ANGLE on Vulkan on the Galaxy S24 with
  Exynos (Xclipse GPU) reads the last vertex of a buffer as zeros for every
  attribute after the position, so one triangle of each image quad sampled
  its diagonal and drew vertical bands over the image and its masks. With
  the spare bytes the last vertex reads whole. vtk.js actors of the
  application in a planar viewport get the same padding.
- **A stack layer with no opacity ramp has an opacity function of 1.** On
  the GPU backend the vtk.js actor of a stack whose appearance has no
  opacity ramp (`colormap.opacityMapping` or `colormap.threshold`) has an
  opacity function of 1 for every value, one for each actor
  (`actor.getProperty().getScalarOpacity(0)`, the points `[0, 1, 1, 1]`),
  where the stack viewport of 5.x gave none. vtk.js keeps
  one opacity texture per opacity function, and made a new one, a table of
  1,024 values, at every new image of a layer with none, without deleting
  the one before; a scroll through a stack now makes no opacity texture.
  The pixels are the same: vtk.js draws a layer with no function with a
  table of 1. An opacity ramp of a colormap and the opacity function of a
  labelmap stay as they are. Code that reads the function of the actor gets
  that function in place of none, and
  `utilities.colormap.findMatchingColormap` of such an actor gives
  `opacityMapping` with the two points of 1 beside the name, where it gave
  the name alone. Read a ramp from the appearance:

  ```ts
  // Before: a layer without an opacity ramp had no opacity function
  const hasRamp = !!actor.getProperty().getScalarOpacity(0);

  // After: the ramp is in the appearance of the display set
  const { colormap } = viewport.getDisplaySetAppearance(displaySetId) ?? {};
  const hasRamp = !!(colormap?.opacityMapping?.length || colormap?.threshold);
  ```

- **`cache.setPartialImage` keeps the better image.** It never replaces the
  image of a cache entry by one of a worse `ImageQualityStatus` (an image
  without one counts as full resolution). A copy of another frame
  (`FAR_REPLICATE`, `ADJACENT_REPLICATE`) is worse than any data of the frame
  itself, and replaces only a worse image; data of the frame itself also
  replaces an image of its own quality, as a decode again. A refused image
  leaves the entry as it was. It returns whether it took the image. In
  5.x, the call replaced an image regardless of quality and returned
  nothing, so callers checked first.

  ```ts
  // Before
  if ((cache.getImageQuality(imageId) ?? 0) < copy.imageQualityStatus) {
    cache.setPartialImage(imageId, copy);
    deliver(imageId, copy);
  }

  // After
  if (cache.setPartialImage(imageId, copy)) {
    deliver(imageId, copy);
  }
  ```

- **A planar viewport that draws on the CPU is drawn in its resize.** On a
  device with WebGL, a planar viewport whose display sets are drawn on the
  CPU (`renderBackend: 'cpu'`) draws them again in `renderingEngine.resize()`
  when its canvas changed size, which clears it, so no frame shows the
  cleared canvas. A resize draws once,
  also when a listener of its `CAMERA_MODIFIED` draws the view (the sync of
  a labelmap given as images). The fine sample of a volume at rest comes 100 ms after
  the last resize of a drag, as after a pan. The example `cpuResizeFlash`
  shows the time that the canvas stays blank.
- **The web worker manager makes an instance of a worker when a task needs
  it.** `registerWorker(name, workerFn, { maxWorkerInstances })` makes no
  worker; `executeTask` makes an instance when no instance is idle and fewer
  than `maxWorkerInstances` exist, and makes again an instance that ended on
  idle. A task goes to the instance with the fewest tasks in flight, read by
  the index of each instance (an instance after one that had ended was read
  with the load of another), and among instances with none to one that
  exists before one to make. `workerRegistry[name].instances` holds `null`
  for an instance that does not exist. 5.x made every instance at
  registration and gave a tie to the first instance. The option
  `createInstances` of `registerWorker` says when the instances are made:
  `'onFirstTask'` (the default), `'atRegistration'` (as 5.x), or
  `'whenIdle'`, at the first idle period of the main thread after the
  registration, so that they start before their first task without adding
  to the start-up of the page; a task that comes first makes the instance
  it needs at once. The decode workers of the DICOM image loader are made
  when idle: made at the first image, they started with the first frames of
  the first load, which reached the cache about 80 ms later than on 5.18.3
  in OHIF's TMTV mode.

  ```ts
  getWebWorkerManager().registerWorker('myDecoder', () => new Worker(url), {
    maxWorkerInstances: 3,
    createInstances: 'whenIdle',
  });
  ```

- **Empty rendering pool slots no longer reserve WebGL contexts.** A slot
  acquires a context when used. Call `renderingEngine.destroy()` when the
  engine is no longer needed. It releases its private contexts through
  `WEBGL_lose_context` where available. Safari on iPhone and iPad can
  still count a released context and evict a live one. If another window
  has released a context, Cornerstone requests restoration once during
  the existing two-second wait. The restored panes redraw their current
  view. The pool size still limits concurrency.

- **The capability profile measures what only a draw needs at its first
  use.** `init()` opens one WebGL2 context for `getRenderingCapabilities()`
  (WebGL2, the size limits, the renderer string) and releases it. The texture
  formats (`norm16`, `float`, `halfFloat` and their linear filtering), unless
  they are stored for the renderer from an earlier page load, and
  `webglCanvasCopy` are measured at the first read of any of them, or in the
  first idle periods after `init()` unless the render backend is `'cpu'`,
  once, each on a context of its own. The answers are the same. `init()`
  took 15 to 20 ms on a first visit, most of it in those probes; it takes
  about 6 ms. `detectRenderingCapabilities()`
  returns a profile measured the same way, so code that counts probe runs or
  reads the stored formats right after it reads a format answer first.

- **A scroll of a stack with a labelmap no longer checks every labelmap
  image.** The labelmap images of each image of the stack come from a map
  that is made once for the image ids of the stack and of the labelmap, and
  made again when one of them changes (another stack, a labelmap image added
  to or taken from a layer, the segmentation removed); a scroll looks its
  image up. The renderer maintains this mapping. Remove calls to
  `segmentation.state.updateLabelmapSegmentationImageReferences`. With a
  labelmap of 300 images, a step of a scroll read the metadata 4,503 times
  and checked 300 references; it reads 18 times and checks one, as with a
  labelmap of 10 images. A scroll of a stack of 300 images of 512 by 512
  with a labelmap of 300 images takes 18.6 ms from the scroll to the draw
  instead of 26 ms in Chrome on a recent Mac, and 18.5 ms instead of 43 ms
  when a read of the metadata costs 2 µs.
- **Destroying a tool group disables its tools.**
  `ToolGroupManager.destroyToolGroup` (and `ToolGroupManager.destroy`) calls
  `onSetToolDisabled` of each tool of the group that is enabled, passive or
  active, without the mode event and the render of `setToolDisabled`. A tool
  removes its listeners there, so a tool group made again under the same id
  no longer reaches the tools of the old one: the crosshairs, the trackball,
  the cropping, the orientation controller and the orientation marker kept
  one or two listeners on `eventTarget` for each tool group that was
  destroyed, and the orientation marker kept its markers drawn. A disable
  that throws, as one that restores the view of a viewport whose volume the
  cache no longer holds, is logged, and the destroy goes on.
- **A synchronizer has one `ELEMENT_DISABLED` listener**, on `eventTarget`,
  while it has viewports. It added one more at each `add` and `remove`, on
  the element or on `eventTarget` (after five layout rounds of OHIF, 85 on
  `eventTarget` and 58 on the element of one pane), and none of them took a
  viewport out. A viewport that is only a target is now taken out when its
  element is disabled, and `destroy()` removes the listeners of every
  viewport, where it skipped every other one.
- **A stack prefetch goes with its element.** When the element of a viewport
  is disabled, by `renderingEngine.disableElement` or by the destroy of its
  rendering engine, `stackPrefetch` and `stackContextPrefetch` drop the
  listeners, the timer, the state and the queued requests that they keep for
  it, so an application no longer calls `disable(element)` before it
  destroys a viewport (a call after it does nothing), and
  `stackPrefetch.disable(element)` takes out the queued requests of that
  element only, where it cleared every prefetch request of the pool, the
  loads of the volumes with them.
- **`viewport.type` is the plain string.** A planar viewport has the type
  `'planar'` where a 5.x next viewport had `'planarNext'`, and the other
  families have `'volume3d'`, `'video'`, `'wholeSlide'` and `'ecg'` in place
  of `'volume3dNext'`, `'videoNext'`, `'wholeSlideNext'` and `'ecgNext'`. A
  comparison with `ViewportType.PLANAR` holds. Code that compares
  `viewport.type` with the string `'planarNext'`, or stores it and reads it
  back, changes to `'planar'`: 6.0 takes no 5.x type string. The `viewportType` of a projection snapshot is the same plain
  string. See [Viewport types](./3-api-map.md#viewport-types).
- **Reset the whole viewport or just one part.** `viewport.reset()`
  restores the view and the appearance of every mounted image source.
  It leaves the data, other viewports and tool presentation intact.
  With fused CT and PET use `resetDisplaySetAppearance(ptId)` to reset
  PET alone. Use `resetViewState()` to restore framing, including pan,
  zoom, orientation and flips on a planar viewport. The planar reset keeps
  the current slice and resets the dimension group override by default.
  Pass `{ resetDimensionGroup: false }` to `resetViewState` to keep it.
  A viewport reset leaves the crosshair tool's center alone. Reset that
  tool separately if the application wants both actions. Creation options
  remain available in `defaultOptions`. There is no `setOptions()`.
- **`isDestroyed` in place of `isDisabled`.** `viewport.isDestroyed` is true
  after `disableElement`, on every family, and it is read only. A next
  viewport has no `isDisabled`.
- **`suppressEvents` is an option.** `viewport.defaultOptions.suppressEvents`
  holds it. A planar and a 3D viewport also keep the field. A video, a whole
  slide and an ECG viewport do not.
- **The slice questions answer for a stack and for a volume.** The slice on
  display, the planes of the slices and a jump to a world point are functions
  that take the viewport, and the acquisition plane is
  `viewport.isInAcquisitionPlane()`; each works in both modes. See
  [the map](./3-api-map.md#members-of-the-volume-viewport-only).
- **A resize keeps the view** of a video and an ECG viewport. The legacy
  viewports fitted the picture again.
- **`renderingEngine.resize(immediate, keepCamera)` reads `keepCamera` for
  the planar and the 3D viewports.** With `keepCamera` false each of them
  fits its view to its new size (`resetViewStateForResize()`), as the
  legacy viewports did; in 5.x the next viewports kept their view. A planar
  viewport resets as `resetViewState()` does and keeps its slice: the
  legacy volume viewport also went to its middle slice and kept its
  rotation. With `keepCamera` true, the default, a 3D viewport keeps its
  camera and its parallel scale, as the legacy 3D viewport did, and a
  planar viewport keeps its parallel scale and its focal point, as the
  legacy stack and volume viewports did: across a change of the width the
  image keeps its size in pixels and its distance from the centre, across a
  change of the height it scales with the canvas, and the zoom and the pan
  read after the resize are against the fit of the new size. The 5.x next
  viewports kept their zoom against the fit and their pan as a share of the
  canvas instead. A planar view with a display area, or with a scale mode
  other than `fit` (`fitAspect`), fits the new size again, as the legacy
  viewports applied their display area again. A planar viewport fires one
  `CAMERA_MODIFIED` for a resize that changes its zoom or its pan; the
  legacy viewports fired several for each resize.
- **`isReferenceViewable` takes the points of an annotation** in the option
  `points`, and the annotation filter of the tools passes the handle points
  of each annotation. A viewport that shows a part of its world in several
  places uses them.
- **The annotation filter of the tools asks the viewport one check for all
  the annotations of a draw.** `viewport.getReferenceViewableCheck()` gives
  a function (`Types.ReferenceViewableCheck`) that answers
  `isReferenceViewable(viewReference, options)` for the view as it is when
  the check is made. It reads the facts of the view (the drawn image or
  slice, its plane and its frame of reference) once, so a filter of 2,000
  annotations reads them once and not 2,000 times, and calls the metadata
  provider a number of times that does not depend on the annotations.
  `isReferenceViewable` is that check for one reference. A check does not
  follow the view: make a new one after a scroll. A viewport class that
  decides references in its own way overrides `getReferenceViewableCheck`;
  one that overrides only `isReferenceViewable` changes a single call and
  not what the tools draw:

  ```ts
  class MyViewport extends PlanarViewport {
    getReferenceViewableCheck() {
      const isViewable = super.getReferenceViewableCheck();

      return (viewRef, options) =>
        isMine(viewRef) && isViewable(viewRef, options);
    }
  }
  ```

  Build this predicate once per view and reuse it across annotations.
  The legacy 5.x stack viewport checked the image ID alone.

- **16-bit textures:** a scale error of up to one grey level at a normal
  window is fixed on GPUs with 16-bit normalised textures.
- **`AnnotationMultiSlice.setViewportFrameRange`** sets the range. It passed
  two numbers where the viewport takes an array.
- **`rendering.planar.cpuVolume.useViewportSamplingForLinear`** has no effect.
  There is one sampler for the CPU and the GPU.
- **A segment without voxels does not stop the first surface conversion.**
  polySeg makes the surface of each segment of a labelmap that has voxels,
  and none for a listed segment without voxels: no geometry and no entry in
  the geometry map of the Surface representation. Its surface comes at the
  update after it gets voxels. In 5.x one such segment made the whole
  conversion reject ("Surface must have non-empty points array"), so no
  segment showed a surface.
- **`utilities.segmentation.getUniqueSegmentIndices` of the tools reads the
  voxels of a labelmap.** It follows the source of the segmentation, so a
  contour segmentation gives the segments that have contours. For a labelmap
  segmentation it gives the segments that have at least one voxel, in every
  labelmap of the segmentation, for a labelmap given as images and for one
  given as a volume. A 4D labelmap gives the segments of the dimension group
  on display. In 5.x it gave the segment list (`segmentation.segments`): a
  segment stayed after an undo, an erase or `clearSegmentValue` took its
  last voxel, a segment came as soon as it was made active, and a labelmap
  added without a segment list gave none. A 5.x application that read a
  segment from this call after an undo now finds it gone. Read
  `segmentation.segments` for the list. Brush previews are separate from
  committed voxels. Label 255 is available for a segment. Each call reads
  the voxels, even after an unannounced write. The cost was about 20 ms for
  a labelmap of 512 x 512 x 300 voxels, where 5.x kept the answer until the
  next `SEGMENTATION_DATA_MODIFIED`. Keep the answer for a loop rather than
  calling it on each step. A brush stroke costs what it did.
- **A surface that polySeg converts has the frame of reference of the
  series.** A surface converted from a labelmap gets the frame of reference
  of the labelmap: of its volume or its images, or of the images that it
  was made from (the images of the volume that it or its labelmap volume
  references, its `referencedImageIds`, or the `referencedImageId` of each
  of its images), or, when those images have none, the name that
  `utilities.getImagesFrameOfReferenceUID` makes up for them. The surface of
  a segment converted from contours gets the frame of reference of the
  annotations of that segment. It is the frame of reference of
  the representation that polySeg converts: a segmentation with contours
  and a labelmap has its surfaces converted from the contours, so they take
  the frame of reference of the contours, and a surface that the update
  after an edit of the labelmap adds takes the one of the labelmap. The
  `frameOfReferenceUID` of the
  surface (`cache.getGeometry(geometryId).data`) names it. A 3D viewport
  that shows only such surfaces takes it, so it matches the planar
  viewports of the series, and `SegmentationIntersectionTool` cuts its
  surfaces. In 5.x every converted surface had the frame of reference
  `'test-frameOfReferenceUID'`.
- **A Surface representation works without polySeg.** Without the polySeg
  add-on, a change of the data of a segmentation that has a Surface
  representation with surfaces of the application leaves those surfaces as
  they are. In 5.x it threw an uncaught `TypeError` about 300 ms after
  `SEGMENTATION_DATA_MODIFIED`.
- **`cache.purgeCache()` keeps the geometries, as in 5.x.** It removes the
  images and the volumes. A surface or a contour geometry stays until
  `cache.removeGeometryLoadObject(geometryId)` removes it, which fires
  `GEOMETRY_CACHE_GEOMETRY_REMOVED`. No member lists the geometries of the
  cache. The `geometryIds` of the Surface and Contour data of a segmentation
  name those that it uses.
- **A volume keeps the voxels of shared images.** `volume.destroy()` no
  longer blanks a stack or another volume that uses the same images, and it
  leaves a newer volume with the same ID alone.
- **A new local volume can take the ID of one that you removed.**
  `createLocalVolume` replaces the old slices when nothing uses them. Otherwise
  it throws and changes nothing.
- **Each slice of a local volume has its own place.** The `imagePlaneModule` of
  the images of `createLocalVolume` gives the position of the slice and
  `spacingBetweenSlices`. Before, every slice had the position of the first.
- **A PET volume over cached images knows that it is in SUV.**
  `createAndCacheVolumeFromImages` sets `scaling` and `isPreScaled` when the
  loader turned every image into SUV. So an ROI reads `SUV` there, and the
  default window is 0 to 5, as on a volume that loads its images itself. One
  image without a factor is enough, and neither kind of volume has a `scaling`.
- **The image ID of a local file is never used again.**
  `wadouri.fileManager.purge()` started again at `dicomfile:0`, and the next file
  showed the picture and the pixel size of the earlier one, also in 5.x. Use the
  ID that `add` returns, and do not build one from an index. Images of a removed
  file that are still open keep working. Loading the ID of a removed file that
  was never read rejects.
- **Close a local or a WADO-URI file with its metadata.** The `NATURALIZED`
  metadata of a Part 10 file hold all its pixels. Neither
  `wadouri.fileManager.remove()` and `purge()` nor `cache.purgeCache()` clear
  them, because an open image needs them. As IDs are not used again, an
  application that opens and closes local files has to call
  `utilities.clearTypedCacheData(Enums.MetadataModules.NATURALIZED, imageId)` of
  `@cornerstonejs/metadata` for each image that it closes, or
  `utilities.clearCacheData()` when it closes everything.
- **The `NATURALIZED` metadata of a Part 10 file use the names of DICOMweb.** Five
  attributes had another name when they came from a file, so the modules did not
  find them: a PET that was opened as a file got no SUV factor and kept its stored
  values. Code that reads them from the metadata of a file has to use the new
  name, which DICOMweb instances always had:
  `RadiopharmaceuticalInformationSequence` is `RadiopharmaceuticalInfo`,
  `SmallestImagePixelValue` and `LargestImagePixelValue` are `SmallestPixelValue`
  and `LargestPixelValue`, and `ReferencePixelPhysicalValueX` and `Y` of an
  ultrasound region are `ReferencePhysicalPixelValueX` and `Y`.
- **The units of a PET say what its SUV factor needs.** The default
  `scalingModule` needs the injected dose for values in Bq/mL only. A PET in g/mL
  (`GML`) is in SUV already, and a Philips PET in counts (`CNTS`) takes the factor
  of its private group, (7053,1000), or (7053,1009) with a dose. Before, such an
  image had no factor when one of ten attributes was missing, and a Philips image
  in counts never had one. The result for `GML` and for (7053,1000) has `suvbw`
  only. A provider of the application still comes first.
- **Clearing `NATURALIZED` for an image ID clears the whole file.** The ID can be
  that of the file or of any frame, and what was derived for each frame goes too.
  Before, the metadata of the frames stayed, with the pixels, and the ID of a
  frame did not clear the file.
- **Metadata that are cleared while they load stay cleared.** The promise of
  `addDicomPart10Instance` still gives the instance, but it is not stored, and an
  image load that waits for it rejects. This holds for `clearCacheData()` too,
  which the `init` of the DICOM image loader calls: add metadata after `init`.
- **`renderingEngine.hasBeenDestroyed` is a getter** that gives the right
  answer. It was always `undefined` on an engine that you made yourself. It
  has no setter, and neither has `offscreenMultiRenderWindow`.
- **A target size works in the DICOM loader.** `targetBuffer.rows` and
  `columns` resize colour images too. `scalingType: 'bilinear'` smooths grey
  images, and `'replicate'` repeats pixels.
- **A planar viewport whose volume left the cache gives its frame of
  reference.** The cache deletes the image data of a volume that it removes
  (`cache.purgeCache()`, `cache.removeVolumeLoadObject(volumeId)`). A planar
  viewport that still cuts its slices from such a volume resolves no view,
  so `getFrameOfReferenceUID()` gives the frame of reference of its data,
  `getImageData()` gives `undefined`, and the pane keeps its last picture
  until the volume is mounted again. A layer on a 3D texture empties at its
  next draw. Applications can still purge the cache before destroying their
  tool groups.
- **`segmentation.getLabelmapImageIds(segmentationId)` is typed
  `string[] | undefined`,** what it gives: the labelmap image ids, or
  undefined for a segmentation without a labelmap. In 5.x it was declared
  `string | undefined` and gave the array too, so code that typed the result
  as a string compiles no more and needs no other change.
- **`init` takes only the keys that the application sets, in TypeScript.**
  `debug` is optional in the configuration type, so
  `init({ rendering: { planar: { renderBackend: 'cpu' } } })` compiles. In
  5.x the type required `debug`, and such a call did not compile.
- **New:** `utilities.runDrawSelfTest()` draws a known image and reads it
  back, to tell whether the device draws 16-bit data right.
