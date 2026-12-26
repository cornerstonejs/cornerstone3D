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

## Open a series as 3D or as 4D

A 3D volume has one image for each slice. If you give the images of several
dimension groups to a 3D volume, 6.0 refuses them and names the number of
groups. Otherwise the groups would be stacked on top of each other: 5 slices of
2 mm and 3 groups would look like 15 thin slices, with wrong distances.

Split the images first, and then choose:

```ts
const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);

// All groups: the scheme of the 4D volume
displaySetRegistry.add('perfusion', {
  imageIds,
  volumeId: 'cornerstoneStreamingDynamicImageVolume:perfusion',
});

// Or a single group: a plain 3D volume
displaySetRegistry.add('first', { imageIds: imageIdGroups[0] });
```

Cornerstone can refuse only what the headers tell. Files whose headers have
not arrived, or groups without a known tag, still pass as one 3D series.

**Jump to another group** with `dimensionGroupNumber`. An image ID alone does
not move a viewport to another group:

```ts
right.setViewReference({
  ...right.getViewReference(),
  dimensionGroupNumber: 12,
});
```

## Groups that load, and groups with gaps

- **A viewport waits only for its own group.** Group 10 shows as soon as its
  images are there, while group 20 still loads.
- **A group can miss a slice.** The missing slice stays empty, and no viewport
  fills it with a slice of another group. A mask does the same.
- **Calculations over time need complete groups.** A sum or a mean over groups
  with a missing slice used to give a wrong number. Now it throws. Leave out
  the groups that are not complete:

```ts
const complete = Array.from(
  { length: volume.numDimensionGroups },
  (_, i) => i + 1
).filter((group) => volume.isDimensionGroupLoaded?.(group));

if (complete.length > 1) {
  const mean = toolUtilities.dynamicVolume.generateImageFromTimeData(
    volume,
    Enums.GenerateImageType.AVERAGE,
    { dimensionGroupNumbers: complete }
  );
}
```

- **Curves under a mask have the right coordinates.** `getDataInTime` returns
  the values of each voxel of a mask, and the voxel itself. If the mask had
  another grid than the 4D volume, 5.x named the same voxel in every row. Now
  each row names its own. And if you ask for a group twice, you get its value
  twice, where 5.x added the two up.
- **Masks belong to a group too.** A brush paints the group on display. Your
  own code says which group it means, see
  [Say where the voxels are](./10-edit-segments.md#say-where-the-voxels-are).

## Memory: no texture of the whole volume

In 5.x, every dimension group change re-uploaded the entire 3D texture to the
GPU. In 6.0, a planar viewport slices the requested dimension group in CPU
memory and uploads only the **one visible slice** as a 2D texture. (A slab deep
enough to need a 3D texture is the only exception: a viewport pinned to its own
dimension group allocates a 3D texture for that group.)

That 3D texture gets a dimension group once, and later only the slices that
change. Scrolling a slab or changing its window uploads nothing. If your
application edits a 4D volume, call `modified()` after writing to the voxels.

```ts
if (volume.voxelManager) {
  volume.voxelManager.setAtIJK(40, 60, 12, 0);
  volume.modified();
  left.render();
}
```

Tell each volume that has the image. A 3D volume that you made from the images of
one dimension group shares their voxels with the 4D volume, but neither hears of
a write through the other, or through the cached image itself.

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
