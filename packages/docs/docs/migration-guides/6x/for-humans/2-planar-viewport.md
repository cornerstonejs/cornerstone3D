---
id: planar-viewport
title: Planar viewport
summary: One viewport for the acquisition plane and every reformat, rendered from 2D slices across desktops, tablets, and phones.
---

# Planar viewport

## One viewport for every plane

In 5.x, viewing a series in another plane meant replacing a stack viewport with
a volume viewport via `utilities.convertStackToVolumeViewport` and rebinding
anything holding the old instance.

```ts title="5.x"
// Replace the stack viewport with a volume viewport
await utilities.convertStackToVolumeViewport({
  viewport,
  options: { orientation: Enums.OrientationAxis.SAGITTAL },
});
```

In 6.0, **`ViewportType.PLANAR`** handles both the acquired images and every
reformat plane in place. The viewport object, its tools, and its display sets
stay intact.

```ts
// Switch the same viewport to the sagittal plane
viewport.setOrientation(Enums.OrientationAxis.SAGITTAL);
```

![In 5.x an application replaced a stack viewport with a volume viewport to move from the acquisition plane to a reformat. In 6.0 one planar viewport handles both in place using 2D textures by default.](./diagrams/planes.svg)

`enableElement` throws a descriptive error if a saved layout still passes
`'stack'`, `'orthographic'`, or `'perspective'`, pointing to `'planar'` (with an
orientation) or `'volume3d'` (with `parallelProjection: false`). Labelmaps also
work across every plane without converting between stack and volume forms.

### Acquisition or reformat

**Acquisition** is the plane in which the images were acquired. A **reformat**
is any other plane—axial, sagittal, coronal, or oblique—cut from the volume the
images form. New planar viewports open in the acquisition plane (on a tilted
series, axial is a reformat along patient axes).

```ts
// Return to the acquired image plane
viewport.setOrientation(Enums.OrientationAxis.ACQUISITION);
```

A turn lands on a slice, so the findings of that slice show at once. The point
in view can move by up to half a slice for that.

Any regular grid renders in any plane, including a single image (which appears
as a one-pixel line in an orthogonal plane). Series with uneven spacing, missing
slices, or duplicate positions stay in acquisition mode because a reformat would
be geometrically wrong; `viewport.canRenderOrientation(orientation)` checks this
up front.

The same holds for a layer, such as a PET over a CT. With missing or uneven
slices, it shows each image where it was acquired and nothing in between. A 5.x
volume viewport spread the images evenly, which showed slices in the wrong
place. In another plane such a layer does not show, and the viewport tells the
user. See
[A layer with missing or uneven slices](../for-agents/2-rendering-changes.md#a-layer-with-missing-or-uneven-slices).

## 2D textures by default, 3D only for deep slabs

Instead of uploading an entire series to the GPU as a 3D texture just to draw
one slice, a planar viewport keeps the series in CPU memory and computes only
the slice on screen:

- **Acquisition plane:** uploads the acquired image directly as a 2D texture.
- **Orthogonal reformats:** gathers one row per image from memory.
- **Oblique planes and thin slabs:** sampled on the CPU by a built-in
  WebAssembly reslicer (with a matching JavaScript fallback when WASM or SIMD is
  unavailable).

![By default the series stays in memory, the reslicer computes one slice, and the GPU draws a 2D texture. A slab deeper than 10 mm uploads a 3D texture where the device supports it and lets the GPU project the slab.](./diagrams/slice-paths.svg)

In the default `'auto'` texture mode, every single slice—and any slab up to
**10 mm** deep and **25 million** voxel samples (`rendering.planar.cpuSlab`)—is
drawn from a 2D texture. Deeper slabs (such as a thick maximum intensity
projection) switch to a 3D texture for fast GPU projection whenever the device
can hold the full volume without downsampling.

When you rotate a maximum intensity projection (MIP) with the wheel or by
dragging, each pixel can require thousands of samples through the volume.
For a continuous rotation, the GPU previews oblique views with fewer samples
along each ray. It redraws the final angle at full quality once motion stops.
A single wheel step uses full quality from the start.

```ts
// Default: 2D slice textures, 3D only for deep slabs
setTextureMode('auto');
```

```ts
// 20 mm MIP uses a 3D texture when the device supports it
viewport.setDisplaySetAppearance(displaySetId, {
  blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
  slabThickness: 20,
});
```

Because MPR no longer requires a 3D texture of the whole series, large studies
render at full voxel resolution instead of failing or falling back to lossy
downsampling.

- **Fusion:** each display set in a fusion viewport is sliced at the same plane
  and picks its own texture path independently.
- **Labelmaps:** drawn from 2D slices by default and projected from a 3D texture
  under a slab so the mask matches the projection.
- **Faithful opacity:** 6.0 applies `fillAlpha`, layer opacity, and windowing as
  configured (5.x volume viewports drew labelmap fills at roughly half of
  `fillAlpha` and dimmed opaque CT layers slightly).
- **When 3D textures still run:** deep slabs, labelmaps under slabs, reformatted
  color volumes, explicit `setTextureMode('3d')`, and 3D viewports.

## The image on the screen

A stack loads the next image while the user scrolls. In a fast scroll it does not
load every image that passes by, so the one where the user stops comes first.
Until an image arrives, the viewport keeps showing the image before. Pan, zoom
and window still work on it.
So for a moment there are two answers to "which image?":

| The image that you see                                                          | The image that was asked for                  |
| ------------------------------------------------------------------------------- | --------------------------------------------- |
| `getCurrentImageId()`, `getViewReference()`, `getImageData()`, all measurements | `getCurrentImageIdIndex()`, `getSliceIndex()` |

**Never combine an ID from the left with an index from the right.** In 5.x both
sides named the image that was asked for, so a tool could store the values of
the image before under the ID of the next one. Now nobody can draw while an
image is on its way.

```ts
// Both belong to the picture on the screen
const reference = viewport.getViewReference();
showCounter(viewport.getCurrentImageId(), reference.sliceIndex);
```

To work with the new image, wait for it:

```ts
await viewport.setImageIdIndex(40);
showCounter(viewport.getCurrentImageId(), 40);
```

If an image fails to load, the viewport stays on the image before, and
`viewportStatus` is `LOAD_FAILED`.

**A click belongs to the image under it.** The tools wait up to 0.4 s, because a
second click makes it a double click. If your code scrolls, turns the view or
changes the time point, the segment or the tool in that time, the click is applied
first. If its image is already gone, the click does nothing.

**While a volume loads,** a viewport draws each slice as it arrives. The picture
gets sharp about a tenth of a second after the last movement, also before the
load has ended.

## Windows and colors

- **A window needs two numbers.** `voiRange` with a missing or invalid end is
  ignored with a warning, and the image keeps its window.
- **A reset goes back to the look of the file,** for slices, volumes and
  surfaces. A color image without a window shows its own colors.
- **A mask has no window.** Style its [segmentation](./6-annotations-and-segmentations.md#same-calls-for-annotations-labelmaps-contours-and-segments).
  On the display set of a mask, only `visible` and `opacity` count.

## Rendering fallbacks

By default, a planar viewport keeps drawing when the GPU is missing or lost. 3D
viewports still need WebGL2.

### Without WebGL

In 5.x, without WebGL a volume viewport could not draw at all, and a stack
viewport drew only its image: no reformats, no fusion, no segmentation. On
high-density screens, annotations on that stack were also stored at the wrong
position.

In 6.0, a planar viewport draws on a 2D canvas when the browser has no WebGL2.
It draws the acquisition plane and every reformat (axial, sagittal, coronal, or
oblique), slabs, fusion, and labelmaps with their outlines, smooth edges, and
overlaps. The canvas shows the same picture as WebGL, and tools place points
correctly on high-density screens.

### When the GPU context is lost

Browsers take WebGL away from a page when GPU memory runs out, the graphics
driver resets, or too many WebGL contexts are open. In 5.x, Cornerstone only
reported the loss: the application had to handle it, and getting the GPU back
meant reloading the page.

In 6.0, the viewer recovers without a reload:

- **The context comes back:** Cornerstone drops the GPU objects of the lost
  context and draws again.
- **It stays lost for two seconds** while the page is visible: planar viewports
  draw on the canvas until it returns, then go back to WebGL.
- **A 3D texture fails to allocate,** or the context is lost while it
  allocates (for example for a deep slab): that volume is sampled on the CPU
  instead.
- **A WebGL draw fails while the context works,** for example because the driver
  does not compile a shader: `RENDER_PATH_ERROR` gives the error once, and that
  planar viewport draws on the canvas. The other viewports stay on WebGL.
- **An image is larger than the largest texture of the device,** for example
  4,280 pixels wide on a phone that allows 4,096: the canvas draws that stack at
  full resolution. In 5.x the viewport stayed empty.

`viewport.getRenderPlan()` gives the reason for a layer drawn on the canvas
(`noWebGL`, `contextLost` or `textureSize`), and `retryGpu()` (experimental) asks for the GPU
again, for example after other tabs freed GPU memory.

## Solved for phones and tablets

Mobile failures in 5.x came almost entirely from requiring full-series 3D
textures on tight GPU memory—some Android drivers report 2048+ texture edges yet
render only 256 per axis, and iOS terminates tabs on GPU out-of-memory without
warning.

6.0 solves rendering on phones and tablets by drawing planar views and MPR from
2D slice textures and handling float-texture filtering limits automatically.
When WebGL is missing or lost, planar views keep drawing on a 2D canvas (see
[Rendering fallbacks](#rendering-fallbacks)).

Memory still limits the size of a series: a CT of 2,464 slices of 512 × 512,
about 1.3 GB of decoded images, does not open in Safari on the iPhone we
tested, because the browser stops the tab at its memory limit.

Mobile rendering is checked at three levels:

- **Browser emulation, on every pull request that touches rendering:**
  Chromium phone (2 viewports) and tablet (4 viewports) touch layouts.
- **Simulators and emulator, when a maintainer starts the full run:** iPhone
  16 and iPad Pro 11-inch (M5) simulators with Safari; Android emulator (API
  36, Pixel 9 profile) with Chrome.
- **Real phones and tablets on BrowserStack, when a maintainer starts them:**
  iPhone 16 and iPad Pro with Safari; Pixel 9, Galaxy S24, Galaxy M32, and
  Pixel 6 with Chrome.

Tests render a chest CT with lung segmentation and verify pinch zoom, CT
windowing, mask alignment, smooth edges, and brush footprint against reference
frames.

To check your own device, open the
[rendering check](pathname:///live-examples/renderingCheck.html). It runs a
few rendering tests on the device, checks each picture by itself, and gives you
one zip file to attach to a GitHub issue.

For a fuller look at a device, open [/debug](pathname:///debug), start the
check and leave the page open until it is done. That takes a few minutes, or
longer on a slow device. Without asking anything, it checks WebGL, texture
formats, decoding and speed, and ends with a Markdown report to paste into an
issue. **Submit results** sends the run to the Cornerstone team and shows a
submission ID to name in the issue.

```ts
// Inspect how each layer is sampled and drawn here
viewport.getRenderPlan();
```

The names in the plan and their meaning are stable. A 6.x release can add new
values, so keep a default case in code that reads them.
