---
id: planar-viewport
title: Planar viewport
summary: One viewport for the acquisition plane and every reformat, drawn from 2D slices on desktops, tablets and phones.
---

# Planar viewport

## One viewport for every plane

In 5.x a viewer had two kinds of viewport. A stack viewport showed the
images as they were acquired. A volume viewport showed a volume in any
plane. To show another plane of a stack, an application replaced the stack
viewport with a volume viewport: the element was enabled again with a new
viewport object, and code that held the old object had to fetch the new
one.

```ts title="5.x"
// Replace the stack viewport with a volume viewport to show another plane
await utilities.convertStackToVolumeViewport({
  viewport,
  options: { orientation: Enums.OrientationAxis.SAGITTAL },
});
```

6.0 has one planar viewport (`ViewportType.PLANAR`) for the acquisition
plane and every reformat. It changes the plane in place: the same object,
the same tools and the same display sets.

```ts
// Show the sagittal plane in the same viewport
viewport.setOrientation(Enums.OrientationAxis.SAGITTAL);
```

![In 5.x an application replaced a stack viewport with a volume viewport to go from the acquisition plane to a reformat. In 6.0 one planar viewport shows both.](./diagrams/planes.svg)

A saved layout that names a removed type needs a new one. `enableElement`
throws for `'stack'`, `'orthographic'` and `'perspective'`, with a message
that names the replacement: `'planar'`, with an orientation for a layout
that was orthographic, or `'volume3d'` with `parallelProjection: false` for
one that was perspective.

A labelmap needs no conversion when the plane changes either. A planar
viewport draws and edits a labelmap of images or of a volume on any plane,
so a call to `convertStackToVolumeLabelmap` can go.

### Acquisition or reformat

**Acquisition** is the plane in which the images were acquired. A
**reformat** is any other plane, cut from the volume that the images form:
axial, sagittal, coronal or oblique. A new planar viewport starts in the
acquisition plane, where a 5.x volume viewport without options started
axial. On a tilted series the two differ, and axial is a reformat along the
patient axes.

```ts
// Return to the plane of the acquired images
viewport.setOrientation(Enums.OrientationAxis.ACQUISITION);
```

A reformat needs images that form a regular grid. A series with uneven
slice spacing, a missing slice or two images at one position stays in its
acquisition plane by default, because a reformat of it would be wrong;
`viewport.canRenderOrientation(orientation)` says so before the call. One
image counts as a grid of one slice: another plane of it is a line one
pixel wide.
[Load one image, then the series, and change the plane](pathname:///live-examples/basicPlanar.html).

## Underneath, the viewport computes the slice it shows

A 5.x volume viewport sent the whole series to the GPU as one 3D texture,
and the GPU cut the slice on screen out of it. A planar viewport keeps the
series in memory and computes only the slice on screen:

- In the acquisition plane, the slice is an acquired image, uploaded as it
  is.
- The two other planes of the voxel grid, sagittal and coronal for an axial
  series, are gathered from the images, one row per image.
- An oblique plane or a slab is sampled on the CPU. A small WebAssembly
  reslicer built into core (`packages/core/wasm/reslice/`) runs its inner
  loops. Where a browser blocks WebAssembly or lacks its SIMD instructions,
  plain JavaScript gives the same values, more slowly for some slabs.

The GPU then draws that one slice from a 2D texture. The details are in
[how the CPU cuts the slice](../for-agents/2-rendering-changes.md#how-the-cpu-cuts-the-slice-of-a-volume)
and [the WebAssembly module](../for-agents/2-rendering-changes.md#the-webassembly-module-of-the-cpu-sampler).

![By default the series stays in memory, the reslicer computes one slice and the GPU draws it from a 2D texture. A slab deeper than 10 mm sends the whole series to the GPU as a 3D texture, and the GPU projects the slab.](./diagrams/slice-paths.svg)

## 2D textures by default

The texture mode `'auto'` is the default. A slice without a slab is
computed as above and drawn from a 2D texture. So is a slab, such as a
maximum intensity projection, up to 10 mm deep and 25 million voxel
samples. A deeper or larger slab uses a 3D texture, which the GPU projects
faster at every frame. Both limits are settings
(`rendering.planar.cpuSlab`).

```ts
// Let Cornerstone choose: 2D textures, and a 3D texture for deep slabs
setTextureMode('auto');
```

```ts
// A 20 mm maximum intensity projection uses a 3D texture where it can
viewport.setDisplaySetAppearance(displaySetId, {
  blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
  slabThickness: 20,
});
```

A 3D texture is used only when the device can draw it exactly. When the
series is larger than the largest 3D texture of the device, when the GPU
settings would reduce it, when its 3D texture failed earlier on the page,
or when the device cannot filter a floating point 3D texture (Safari on
iOS), the CPU projects even a deep slab.

This is why very large studies now open in MPR. In 5.x a reformat on the
GPU needed a 3D texture of the whole series. With the default settings 5.x
asked for it at full size, and on a device that could not draw a texture
that large the viewport could show a uniform gray image or lose its WebGL
context. The way around was lossy downsampling, a reduced image. In 6.0 a
slice needs no 3D texture, and it is computed from the voxels in memory,
not from a reduced copy.

**Fusion is drawn the same way.** A PET/CT fusion is two display sets in
one viewport, and each is cut at the same plane. Each layer chooses its
texture on its own. A test checks that a PET drawn with the color map of
the examples matches what the legacy volume viewport drew.

**The picture follows the settings.** A 5.x volume viewport drew a
labelmap fill at about half of its `fillAlpha` (0.5 looked like 0.26), a
layer with a numeric opacity, such as a PET, weaker than that opacity, and
an opaque CT a little darker than its window. 6.0 draws each as set, so
masks look stronger and a CT a little brighter than in 5.x.
[Rendering changes](../for-agents/2-rendering-changes.md#a-labelmap-fill-is-drawn-with-the-configured-alpha)
gives the values that bring the old look back.

**Labelmaps follow the image.** Without a slab a labelmap is cut at the
plane of the image and drawn from a 2D slice too. Under a slab it is
projected from a 3D texture, so that the mask matches the projection.

A 3D texture is still used for a deeper slab, for a labelmap under a slab,
for a reformat of a color volume, when the application asks for one and the
device can draw it (`setTextureMode('3d')`), and by the 3D viewport. See
[slab texture selection](../for-agents/2-rendering-changes.md#slab-texture-selection)
and [choose a texture mode](../for-agents/2-rendering-changes.md#choose-a-texture-mode).

## The look of each display set

In 5.x a viewport had property calls: `setProperties` set the window, the
colormap or the invert, `getProperties` read them and `resetProperties`
cleared them. In a fusion, a volume id chose the volume. In 6.0 the look is
the **appearance** of one display set in one viewport. Every viewport sets
it by the display set id, and the same display set in another viewport
keeps its own.

```ts
// Window the PET of this fusion; the CT keeps its own window
viewport.setDisplaySetAppearance(petDisplaySetId, {
  voiRange: { lower: 0, upper: 5 },
});

// Without an id, the call sets the display set mounted first
viewport.setDisplaySetAppearance({ invert: true });

// What the PET is drawn with, its defaults included
viewport.getEffectiveDisplaySetAppearance(petDisplaySetId);

// Back to the defaults of the PET
viewport.resetDisplaySetAppearance(petDisplaySetId);
```

The other property calls of 5.x are keys of the appearance too, such as a
slab (`setSlabThickness`, `setBlendMode`) and the window of a video or a
slide (`setVOI`). The default properties are gone: the application keeps
its own default and sets it.
[The keys of setProperties](../for-agents/3-api-map.md#the-keys-of-setproperties)
lists every key.

## Phones and tablets

6.0 solves rendering on phones and tablets. On these devices the 3D texture
was the weak point: some Android devices report a 3D texture size of 2048
or more and draw only 256 per axis, and iOS stops a tab that runs out of
GPU memory without an event. A planar viewport shows every plane without a
3D texture of the series, and a device without WebGL draws the slices on a
2D canvas.

The repository tests it on these devices:

- **Real phones and tablets**, through BrowserStack: iPhone 16 and iPad Pro
  with Safari; Pixel 9, Galaxy S24, Galaxy M32 and Pixel 6 with Chrome.
- **Simulators and an emulator:** the iPhone 16 and iPad Pro 11-inch (M5)
  simulators with Safari, and an Android emulator (API 36, Pixel 9 profile)
  with Chrome.
- **Browser emulation:** Chromium in a phone frame with two viewports and
  a tablet frame with four, with touch.

The runs draw a public chest CT with its lung segmentation, and test
pinch zoom, the display of a mask and smooth edges. A separate step
compares the frames with the source: the CT window, the label shapes and
colors, the viewports that must not change and the brush footprint.

The browser emulation runs on every pull request that changes rendering
code. The simulators and the real devices run when the repository turns
them on (`MOBILE_EMULATORS`, `MOBILE_DEVICE_CHECKS`); the real devices
start from a comment on a pull request (`/run mobile smoke` for the three
phones, `/run mobile all` for all six) and run weekly. The setup is in
`scripts/ci/mobile/README.md`.

Check your viewer on the devices you support. Use four viewports on a
desktop or a tablet and two on a phone. Scroll to a landmark, zoom and
change the window. On a phone, pinch to zoom and put the browser in the
background, then come back. The image, the annotations and the mask must
stay aligned.

```ts
// How this device reads and draws each layer, and why
viewport.getRenderPlan();
```
