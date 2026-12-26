---
id: smooth-edges
title: Smooth edges
summary: Draw a labelmap's boundary as a smooth curve on 2D slices without altering stored voxels, volume, or exports.
---

# Smooth edges

Because a labelmap stores one label per voxel, its boundary normally renders as
a staircase of voxel edges. In 6.0 you can render that boundary as a smooth
curve instead—changing only the display, never the underlying data.

![On the left the labeled cells are drawn with a stepped edge, the default. On the right the same cells are drawn with a smooth edge and the fill follows it. A dashed line marks the stored labels, identical in both.](./diagrams/outline.svg)

## Opt in at any display level

`smoothEdges` is a labelmap style field, off by default so viewports show raw
stored voxels until requested. Turn it on globally, per viewport, or per
segmentation:

```ts
// Smooth every labelmap app-wide
segmentation.setDefaultStyle('Labelmap', { smoothEdges: true });

// Smooth every labelmap in this viewport
view.setDefaultStyle('Labelmap', { smoothEdges: true });

// Smooth one segmentation everywhere
mask.display.setStyle({ smoothEdges: true });
```

Use `mask.display.forViewport(viewport).setStyle({ smoothEdges: true })` to
enable it for one segmentation in one viewport. `smoothEdges` cannot be set on a
single segment (setting it there throws), ensuring neighboring segments always
meet along a shared boundary without gaps.

## Display only, slices only

- **Data stays untouched:** stored labels, volume/statistics calculations,
  exports, and brush/eraser editing operate on the original voxels, and toggling
  `smoothEdges` adds no undo step.
- **Consistent across backends:** fill and outline follow the same smooth curve
  on both GPU and CPU rendering, and single-voxel structures stay visible.
- **2D slice rendering only:** smoothing runs wherever a labelmap is rendered as
  a 2D slice; thick slabs projected from a 3D texture keep stepped voxel edges.
