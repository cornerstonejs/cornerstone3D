---
id: dimension-groups
title: Dimension groups and memory
summary: Each viewport selects its own dimension group of a 4D series independently, uploading only the visible slice.
---

# Dimension groups and memory

A 4D series splits into 1-based **dimension groups**—by time point, b-value,
echo, or cardiac trigger time. Each group is one 3D volume of the series.

## Independent dimension groups per viewport

In 5.x, only volume viewports handled 4D data, and the active dimension group
belonged to the shared volume. Changing it in one viewport moved every other
viewport showing that volume, so side-by-side phase comparison was impossible.

```ts title="5.x"
// Changing the right viewport also moved the left one
right.setViewReference({
  ...right.getViewReference(),
  dimensionGroupNumber: 20,
});
```

In 6.0, `dimensionGroupNumber` belongs to each viewport's view state—on both
planar viewports (acquisition and reformats) and 3D viewports.

```ts
// Compare two phases of the same 4D series side by side
left.setViewState({ dimensionGroupNumber: 10 });
right.setViewState({ dimensionGroupNumber: 20 });
```

Changing one viewport leaves the shared volume and all sibling viewports alone
(out-of-range group numbers throw a `RangeError`). A viewport with no group of
its own still follows `volume.dimensionGroupNumber`, so synchronized cine
playback works without extra wiring.

```ts
// Follow the shared volume's dimension group again
right.setViewState({ dimensionGroupNumber: undefined });
```

`resetViewState()` also returns the viewport to the volume's group unless called
with `{ resetDimensionGroup: false }`.

## Memory: no texture of the whole volume

In 5.x, every dimension group change re-uploaded the entire 3D texture to the
GPU. In 6.0, a planar viewport slices the requested dimension group in CPU
memory and uploads only the **one visible slice** as a 2D texture. (A slab deep
enough to need a 3D texture is the only exception: a viewport pinned to its own
dimension group allocates a 3D texture for that group.)

Two controlled benchmarks compared 5.29.8 volume viewports against 6.0 planar
viewports (`'auto'` mode) on identical synthetic data in Chrome:

![A ten-viewport PET/CT layout holds 335.6 MiB of image textures in 5.x and 29.9 MiB in 6.0. In one 4D viewport, each change of dimension group uploads 240 KiB in 5.x and 4 KiB in 6.0.](./diagrams/memory.svg)

- **Ten-viewport PET/CT layout** (CT 512 × 512 × 311, PET 144 × 144 × 311 across
  axial, sagittal, coronal, fusion, plus one 400 mm coronal PET MIP): GPU image
  textures dropped from **335.6 MiB** in 5.x to **29.9 MiB** in 6.0—only the
  deep PET MIP kept a 3D texture.
- **Single 4D viewport** (20 groups of 64 × 64 × 60 8-bit voxels, stepping
  groups on a fixed slice): GPU upload per step dropped from **240 KiB** (all 60
  slices) to **4 KiB** (one slice).

The first figure measures GPU texture memory held; the second measures GPU
upload per step (excluding decoded CPU frames and browser overhead).
