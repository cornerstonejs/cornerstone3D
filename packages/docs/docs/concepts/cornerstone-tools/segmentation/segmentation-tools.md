---
id: segmentation-tools
title: Segmentation Tools
summary: Collection of interactive tools for creating and modifying segmentations, including brushes, scissors, and threshold-based tools that work in 2D and 3D views
---

# Segmentation Tools

`Cornerstone3DTools` provides a set of tools to modify segmentations. These include
the `BrushTool`, Scissors (such as `RectangleScissor`, `CircleScissor`, `SphereScissor`),
and `RectangleRoiThresholdTool`. We will cover each tool in more detail below.

:::note Tip
All Segmentation tools can edit the segmentation in all planes (axial, coronal, sagittal and oblique).
:::

All of them store a stroke in the same way:

- The stroke is drawn while the button is held. The stored voxels change once,
  when it is released. `SEGMENTATION_DATA_MODIFIED` fires once then, not for
  each move of the pointer.
- One stroke is one undo step, with everything it took from other segments.
- Escape or `context.forViewport(viewport).cancel()` drops an open stroke, and
  nothing was stored.
- [`overwriteMode` and locks](./locking.md) decide which other segments may
  lose voxels.

## Brush Tool

`BrushTool` is the most commonly used tool for segmentation. It allows you to draw
segmentations by clicking and dragging (as seen below).

To use this tool, you need to add it to your toolGroup like any other tools. Read more
on how to activate a tool in [Tools](../tools.md#adding-tools) and [ToolGroup](../toolGroups.md#toolgroup-creation-and-tool-addition) sections.

![](../../../assets/brush-tool.gif)

### Erasing

The brush erases with the strategies `ERASE_INSIDE_CIRCLE` and
`ERASE_INSIDE_SPHERE`. An eraser clears more than the selected segment:

| `overwriteMode`   | The eraser clears               |
| ----------------- | ------------------------------- |
| `'all'` (default) | Every unlocked segment under it |
| `'visible'`       | Every visible unlocked segment  |
| `'none'`          | The selected segment only       |

`segmentation.setOverwriteMode` [changes the mode](./locking.md#choose-which-segments-an-edit-may-overwrite)
for the next stroke.

To erase one segment from your code, whatever the mode, use
`segmentation.modifySegment(segment, 'remove', region)`.

### Previews

With `preview: { enabled: true }` in the tool configuration, a stroke stays a
proposal until the user accepts it. The panes already show what Accept will
store. See [Undo and previews](../../../migration-guides/6x/for-humans/11-undo-and-previews.md).

## Rectangle Scissor Tool

`RectangleScissorTool` can be used to create a rectangular segmentation.

![](../../../assets/rectangle-scissor.gif)

## Circle Scissor Tool

`CircleScissorTool` can be used to create a circular segmentation.

![](../../../assets/circle-scissor.gif)

## Sphere Scissor Tool

`SphereScissorTool` can be used to create a spherical segmentation. It draws a 3D
sphere around the mouse pointer.

![](../../../assets/sphere-scissor.gif)

## Threshold Tool

`RectangleROIThresholdTool` can be used to create a segmentation by thresholding the drawn
area by the user.

(in images below, a certain threshold is set to create a segmentation)

![](../../../assets/threshold-segmentation-tool.gif)
