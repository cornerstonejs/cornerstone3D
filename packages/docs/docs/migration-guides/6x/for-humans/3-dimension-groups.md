---
id: dimension-groups
title: Dimension groups and memory
summary: Each viewport shows its own dimension group of a 4D series, without a texture of the whole volume.
---

# Dimension groups and memory

A 4D series is split into dimension groups: by time, or by another tag
such as the b-value, the echo or the cardiac trigger time. Each dimension
group is one volume of the series, numbered from 1.

## In 5.x the dimension group belonged to the volume

In 5.x a 4D series was a dynamic volume, and a viewport showed it as a
volume: a stack viewport had no dimension groups. The dimension group was a
property of the volume, shared by every viewport that showed it. Asking one
viewport for another dimension group wrote it to the volume, so every
viewport of the volume moved.

```ts title="5.x"
// Asking the right viewport for dimension group 20 moved the left one too
right.setViewReference({
  ...right.getViewReference(),
  dimensionGroupNumber: 20,
});
```

So two viewports of one volume could not show two dimension groups side by
side, or hold one still while the other played.

## Each viewport shows its own dimension group

In 6.0 the dimension group is part of the view state of each viewport. A
planar viewport shows the dynamic volume in the acquisition plane and in
any reformat, and a 3D viewport shows it too.

```ts
// The left viewport shows dimension group 10, the right one 20
left.setViewState({ dimensionGroupNumber: 10 });
right.setViewState({ dimensionGroupNumber: 20 });
```

The volume does not change, and neither do the other viewports. A number
that is not a dimension group of the series throws a `RangeError`. A
viewport that has no dimension group of its own follows the volume
(`volume.dimensionGroupNumber`), as every viewport did in 5.x, so a shared
playback still moves it.

```ts
// Follow the dimension group of the volume again
right.setViewState({ dimensionGroupNumber: undefined });
```

`resetViewState()` does the same, unless it gets
`{ resetDimensionGroup: false }`.
[Compare two dimension groups of a cardiac cine, row by row](pathname:///live-examples/dynamicCineComparison.html).
The agent guide has the
[events and view references of a dimension group](../for-agents/2-rendering-changes.md#the-dimension-group-of-a-dynamic-volume).

## Memory: no texture of the whole volume

A 5.x volume viewport held the dimension group on display on the GPU as a
3D texture of the whole volume. A change of dimension group refilled that
texture: every slice of the volume was uploaded again, for every change.

A planar viewport computes the slice on screen from the voxels of its
dimension group in memory, as the [planar viewport](./2-planar-viewport.md)
page explains. A change of dimension group uploads that one slice, and two
viewports on two dimension groups need no 3D texture at all. A slab deep
enough for a 3D texture is the exception: a viewport with a dimension group
of its own then has a 3D texture of its own, one dimension group in size.

Two controlled examples measured the WebGL image textures of 5.29.8 volume
viewports and 6.0 planar viewports in the default `'auto'` texture mode,
on the same synthetic data, in Chrome with SwiftShader on macOS:

![A ten-viewport PET/CT layout holds 335.6 MiB of image textures in 5.x and 29.9 MiB in 6.0. In one 4D viewport, each change of dimension group uploads 240 KiB in 5.x and 4 KiB in 6.0.](./diagrams/memory.svg)

- **Ten viewports of PET/CT.** A CT of 512 × 512 × 311 and a PET of
  144 × 144 × 311, shown axial, sagittal and coronal as CT, PET and fusion,
  plus one coronal PET maximum intensity projection through a 400 mm slab.
  In 5.x the viewports shared one full CT texture and one full PET texture:
  **335.6 MiB**. In 6.0 only the projection kept a full PET texture, and the
  other viewports used 2D textures: **29.9 MiB** in total.
- **One 4D viewport.** Twenty dimension groups of 64 × 64 × 60 samples of
  8 bits, with the slice held still while the dimension group changes. In
  5.x each change uploaded the 60 slices of a 240 KiB texture. In 6.0 each
  change uploaded one slice of **4 KiB**.

The first example measures the storage held, the second the data uploaded.
Neither counts decoded images, canvases or other browser memory; see
[what the memory examples measure](../for-agents/2-rendering-changes.md#what-the-memory-examples-measure).
