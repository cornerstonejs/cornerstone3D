---
id: volume-slice-navigation-implementation
title: Volume slice navigation implementation
summary: How the planar and legacy volume viewports place the slices of a volume
---

# Volume slice navigation implementation

## Scope

This specification gives the implementation requirements for the slice
positions of a volume. Each requirement cites the user requirement of the
[volume slice navigation requirements](./requirements.md) that it satisfies.

Change rule: change a requirement of this document freely when a better
approach appears, on the condition that the cited user requirements still
hold.

## Terms

- `n` — the unit view-plane normal.
- `min`, `max` — the minimum and the maximum of `n · c` over the voxel centres
  `c` at the corners of the volume. `range = max - min`.
- `s` — the slice step.
- `M` — the index of the last slice.

## Requirements

- **VSN-I-1** (VSN-U-1, VSN-U-2) The step `s` is the L1 thickness of one voxel
  along `n`: `s = Σᵢ |n · aᵢ| · spacingᵢ`, where `aᵢ` are the voxel axes
  (`getVoxelThicknessAlongNormal`). The default of
  `rendering.sliceStepMeasure` is `'l1'`. A voxel is a box with the width `s`
  along `n`, so planes at the distance `s` cut each voxel at most once.
  VSN-I-2 puts the planes so that they cut each voxel once.
- **VSN-I-2** (VSN-U-1, VSN-U-3, VSN-U-5) The slice `k` is at the depth
  `start + k·s`, for `k = 0..M`. The grid comes from the first of these
  three grids that is good:
  1. The centred grid: `M = round(range / s)` and
     `start = min + (range - M·s) / 2`.
  2. The other centred grid: `M` one more or one less, so that the planes move
     `s / 2` and the grid stays centred.
  3. The grid with the best offset (see below).

  A grid is good when each voxel centre is at least `s / 16` from the edge of
  its cut: the distance from the centre to the nearest plane is at most
  `s / 2 - s / 16`. A plane at exactly `s / 2` from a centre only touches the
  voxel on an edge, and no slice shows that voxel.

  The voxel centre depths, modulo `s`, form groups. The axis `i` adds
  `|n · aᵢ| · spacingᵢ` for each voxel (`getVoxelDepthSteps`). The best offset
  is `s / 2` from the middle of the largest gap between two adjacent groups.
  That offset puts each plane as near as possible to all of the groups. When
  no grid is good, the grid with the best offset replaces the centred grids
  only if it is at least `s / 16` better.

  With the best offset, slice 0 is the first plane above `min - s / 2`, and
  slice `M` is the last plane below `max + s / 2`.

- **VSN-I-3** (VSN-U-1) A clamp of a slice depth uses `[start, start + M·s]`,
  not `[min, max]`. A clamp to `min` or to `max` moves an end slice off the
  grid, and then two slices cut some voxels.
- **VSN-I-4** (VSN-U-1, VSN-U-5) The planar viewport and the legacy volume
  viewport use the same grid and the same index:
  `k = round((depth - start) / s)`, clamped to `[0, M]`. This applies to the
  scroll, to the snap of the focal point, to the slice index that a viewport
  reports, and to the initial slice. The initial slice is
  `k = floor((M + 1) / 2)`, counted in view order from `min`. When `M` is even,
  that slice passes through the centre of the volume. When `M` is odd, it is
  `s / 2` past the centre. The legacy reset of the camera goes to the same
  slice. For an even number of acquired images and a normal against the voxel
  axis, the reset slice is one slice away from the reset slice of earlier
  versions.
- **VSN-I-5** (VSN-U-4) When `n` is parallel to a voxel axis, the L1 thickness
  equals the L2 spacing and `range / s` is an integer. Then `start = min`, and
  the grid is the acquired images. All voxel centres are in one depth group,
  so VSN-I-2 always keeps the centred grid, and the grid of an axis-aligned
  view does not change.
- **VSN-I-6** (VSN-U-1, VSN-U-5) One shared helper, `getVolumeSliceGrid` in
  `packages/core/src/utilities`, gives `start`, `M` and the index for both
  viewports. `getSliceStep` in the same file reads
  `rendering.sliceStepMeasure`. `getSliceRange` gives `voxelDepthSteps` with
  the range, so each caller gives the same depth groups. No viewport computes
  the grid on its own.
- **VSN-I-7** (VSN-U-1, VSN-U-2) A depth belongs to one slice, with a
  half-open range: the slice `k` holds the depths `d` with
  `start + k·s - s / 2 ≤ d < start + k·s + s / 2`. `getSliceGridIndex` rounds
  a tie up, so it uses this range. Every conversion from a depth to a slice
  uses the same range. The render of one slice does not need a slab for this
  rule. The rule matters where a value comes from the voxels at a depth, for
  example the trilinear interpolation of a pixel value. That interpolation
  must use the voxels of the same half-open range.

## Limits

- A plane can cut a voxel in a small corner only. In that case the cut can be
  smaller than one screen pixel, and the rendered slice can fail to show the
  voxel at a low zoom. VSN-U-1 is a statement about the depth of the slices,
  not about the screen sampling. VSN-I-2 keeps each centre at least `s / 16`
  inside its cut when a good grid exists.
- The grid with the best offset is not centred. Then VSN-U-5 does not hold
  exactly: the first slice and the last slice are at different distances
  from the centre of the volume. Example: an in-plane normal at 45° on a grid
  of 5 × 5 voxels. Both centred grids touch one diagonal of voxels on an edge
  only, so VSN-U-1 and VSN-U-5 cannot both hold for that volume.
- Only the first 16 voxels of each axis give the depth groups. A pattern that
  repeats after more than 16 voxels has groups closer than `s / 16`. Then no
  offset is clearly better than the centred grid.
- The CPU sampler and the vtk.js shader break a tie of the nearest voxel in
  opposite directions. The CPU sampler gives voxel `i` the range
  `(i - 0.5, i + 0.5]`, and the shader gives `[i - 0.5, i + 0.5)`. The VSN-I-2
  grid keeps the planes off the voxel edges, so this difference does not
  change which voxels a slice cuts. It can still change the voxel at a sample
  point that is exactly on a voxel face in the plane.
- With `rendering.sliceStepMeasure: 'l2'`, the grid stays centred, but the
  step is shorter than one voxel for an oblique normal. Then VSN-U-1 and
  VSN-U-2 do not hold.
- `round` at exactly `range / s = j + 0.5` is a tie. Either result keeps the
  end slices `s / 4` inside the corner voxels, so the tie does not matter.
