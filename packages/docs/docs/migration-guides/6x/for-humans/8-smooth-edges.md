---
id: smooth-edges
title: Smooth edges
summary: Draw the boundary of a labelmap as a smooth curve on a slice. The stored labels, the measured volume and the export stay the same.
---

# Smooth edges

A labelmap stores one label per voxel. Drawn on a slice, its boundary is a
staircase of voxel edges. In 6.0 a viewport can draw that boundary as a
smooth curve instead. It changes the picture, not the data.

![On the left the labeled cells are drawn with a stepped edge, the default. On the right the same cells are drawn with a smooth edge and the fill follows it. A dashed line marks the stored labels, the same in both.](./diagrams/outline.svg)

## A display choice, off by default

`smoothEdges` is a field of the labelmap style. It is off unless you turn
it on, so a viewport shows the voxels as they are stored. Turn it on as
wide or as narrow as you need:

```ts
// Smooth every labelmap in every viewport
segmentation.setDefaultStyle('Labelmap', { smoothEdges: true });

// Smooth every labelmap in this viewport
view.setDefaultStyle('Labelmap', { smoothEdges: true });

// Smooth one segmentation in every viewport
mask.display.setStyle({ smoothEdges: true });
```

`mask.display.forViewport(viewport)` makes the same choice for one
segmentation in one viewport. A segment has no choice of its own: the
whole labelmap is smooth or not, so neighboring segments share one
boundary. A segment style with `smoothEdges` throws.

## What changes and what does not

The viewport draws the fill and the outline of the labelmap along the
same smooth boundary. A single voxel and a line one voxel wide stay
visible, and neighboring segments meet without a gap. The GPU and the CPU
draw the same boundary.

The stored labels do not change, so neither do the measured volume, the
statistics or the exported mask. The brush and the eraser work on the
stored voxels as before. Turning smoothing on or off adds no undo step.

## Slices only

Smoothing applies where a viewport draws the labelmap as a 2D slice, on
the GPU or on the CPU. A labelmap cut from a 3D texture keeps its stepped
edges. On the GPU that happens while the viewport shows a slab, such as a
maximum intensity projection: the labelmap is projected through the same
slab, from a 3D texture.

[Try “Smooth axial mask”](pathname:///live-examples/labelmapSegmentationTools.html):
paint a stroke, turn smoothing on, then widen the axial slab and watch the
readout say how the mask is drawn.
