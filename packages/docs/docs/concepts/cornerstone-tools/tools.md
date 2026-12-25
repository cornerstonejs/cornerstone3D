---
id: tools
title: Tools
summary: Collection of interactive components for image manipulation, annotation, and segmentation that operate in 3D space with shared annotations across viewports
---

## Introduction

A tool is an uninstantiated class that implements at least the `BaseTool` interface.
Tools can be configured via their constructor. To use a tool, one must:

- Add the uninstantiated tool using the library's top level `addTool` function
- Add that same tool, by name, to a ToolGroup

Here we will introduce several concepts about tools (annotation and segmentation tools)
inside `Cornerstone3DTools`.

## Tools

### Manipulation Tools

`Cornerstone3DTools` provides a set of tools that can be used to manipulate the
images in the viewports. These include:

- enabling zooming in and out of the image (`ZoomTool`)
- performing panning and navigation of the image (`PanTool`)
- scrolling through the image (`StackScrollTool`)
- manipulating the windowLevel of the image (`WindowLevelTool`)

### Annotation Tools

`Cornerstone3DTools` provide a set of annotation tools. You can use these tools
to create and edit annotations for use cases such as:

- Measuring distance between two points (Length Tool)
- Measuring height between two points (Height Tool)
- Measuring width and length for a structure (Bidirectional Tool)
- Measuring area and statistics for a rectangular area (RectangleRoi Tool)
- Measuring volume and statistics for a ellipsoid (EllipseRoi Tool)
- Getting the underlying value for a voxel (Probe Tool)

Below, you can see a screenshot of the annotation tools that are available in `Cornerstone3DTools`.

<div style={{textAlign: 'center'}}>

![](../../assets/annotation-tools.png)

</div>

### Dynamic tool statistics

`Cornerstone3DTools` is capable of calculating dynamic statistics based on the modality of the volume being rendered. For instance, for CT volumes a `ProbeTool` will give Hounsfield Units and for PET it will calculate SUV stats, if the PET has a valid SUV factor. Lengths are in mm if the image states its pixel size, and in pixels otherwise.

<div style={{textAlign: 'center', width:'85%'}}>

![](../../assets/dynamic-stats.png)

</div>

### Annotation sharing in Frame of Reference

Annotations are stored in the physical space of the patient, so one annotation can
show in several viewports. By default it shows in the viewports with the display
set that it was drawn on. A length on a CT shows on the CT in any plane and on a
CT/PET fusion, and not on the PET alone. To share annotations across all series of
a frame of reference, change the
[scope of the viewport](../../migration-guides/6x/for-humans/5-scope.md).

### Segmentation Tools

`Cornerstone3DTools` has brushes, scissors, thresholds and contour tools. See
[Segmentation Tools](./segmentation/segmentation-tools.md).

### All tools

Each name is an export of `@cornerstonejs/tools`. The
[live examples](/docs/examples) show most of them.

| For                           | Tools                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Moving through the images     | `StackScrollTool`, `PanTool`, `ZoomTool`, `PlanarRotateTool`, `MIPJumpToClickTool`                                                         |
| Contrast                      | `WindowLevelTool`, `WindowLevelRegionTool`                                                                                                 |
| Turning a volume              | `TrackballRotateTool`, `VolumeRotateTool`, `OrientationControllerTool`                                                                     |
| Cropping a volume             | `VolumeCroppingTool`, `VolumeCroppingControlTool`                                                                                          |
| Finding a place in all planes | `CrosshairsTool`, `SliceIntersectionTool`, `ReferenceLinesTool`, `ReferenceCursors`, `WorldCrosshairTool`                                  |
| A closer look                 | `MagnifyTool`, `AdvancedMagnifyTool`                                                                                                       |
| Marks over the image          | `OrientationMarkerTool`, `ScaleOverlayTool`, `OverlayGridTool`                                                                             |
| Distances and angles          | `LengthTool`, `HeightTool`, `BidirectionalTool`, `AngleTool`, `CobbAngleTool`, `UltrasoundDirectionalTool`                                 |
| Regions with statistics       | `RectangleROITool`, `EllipticalROITool`, `CircleROITool`, `PlanarFreehandROITool`, `SplineROITool`, `LivewireContourTool`                  |
| Values at a point             | `ProbeTool`, `DragProbeTool`                                                                                                               |
| Notes                         | `ArrowAnnotateTool`, `LabelTool`, `KeyImageTool`                                                                                           |
| Changing annotations          | `EraserTool`, `SculptorTool`                                                                                                               |
| Special fields                | `ETDRSGridTool`, `UltrasoundPleuraBLineTool`, `VideoRedactionTool`                                                                         |
| Painting a mask               | `BrushTool`, `PaintFillTool`, `RectangleScissorsTool`, `CircleScissorsTool`, `SphereScissorsTool`                                          |
| A mask from a threshold       | `RectangleROIThresholdTool`, `RectangleROIStartEndThresholdTool`, `CircleROIStartEndThresholdTool`                                         |
| A mask from a click or a box  | `ClickSegmentTool`, `RegionSegmentTool`, `RegionSegmentPlusTool`, `WholeBodySegmentTool`                                                   |
| Contours of a segment         | `PlanarFreehandContourSegmentationTool`, `SplineContourSegmentationTool`, `LivewireContourSegmentationTool`, `LabelMapEditWithContourTool` |
| Reading a segment             | `SegmentSelectTool`, `SegmentLabelTool`, `SegmentBidirectionalTool`, `SegmentationIntersectionTool`                                        |

<details>

<summary>How tools work internally</summary>

The mouse and the keyboard fire events. These events are captured and normalized by
`Cornerstone3DTools`. The normalized events are then fired and handled by
tools either as `mouseDown`, `mouseDrag` and `mouseUp` events.

</details>

<div style={{textAlign: 'center', width:'85%'}}>

![](../../assets/segmentation-tools-intro.png)

</div>

## Adding Tools

The `Cornerstone3DTools` library comes packaged with several common tools. All implement either
the `BaseTool` or `AnnotationTool`. In order to be able to use the tools, you must
first add them to the `Cornerstone3DTools`. You can do this by using the `addTool` function.

```js
import * as csTools3d from '@cornerstonejs/tools';

const { PanTool, ProbeTool, ZoomTool, LengthTool } = csTools3d;

csTools3d.addTool(PanTool);
csTools3d.addTool(ZoomTool);
csTools3d.addTool(LengthTool);
csTools3d.addTool(ProbeTool);
```

:::note warning
Adding a tool to the library will only let the library know about the tool.
It will not automatically add the tool to any tool groups, nor will it
instantiate the tool for usage.

:::

## Tool Modes

Tools (in their toolGroup) can be in one of four modes. Each mode impacts how the tool responds to
interactions.

> There should never be two active tools with the same binding

**A tool that you only add to a group is disabled.** So the measurements of a tool do not
show until you give it a mode. For measurements that were loaded or drawn before, make
the tool passive:

```js
toolGroup.addTool(LengthTool.toolName);
toolGroup.setToolPassive(LengthTool.toolName);
```

<table>
  <tbody>
  <tr>
    <td>Tool Mode</td>
    <td>Description</td>
  </tr>
  <tr>
    <td>Active</td>
    <td>
      <ul>
        <li>Tools with active bindings will respond to interactions</li>
        <li>If the tool is an annotation tool, click events not over existing annotations
  will create a new annotation.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td>Passive</td>
    <td>
      <ul>
        <li>If the tool is an annotation tool, if it's handle or line is selected, it
    can be moved and repositioned.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td>Enabled</td>
    <td>
      <ul>
        <li>The tool will render, but cannot be interacted with.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td>Disabled (default)</td>
    <td>
      <ul>
        <li>The tool will not render. No interaction is possible.</li>
        <li>The contours of a segmentation still draw, as a labelmap does.
  Hide them with the segmentation's eye.</li>
      </ul>
    </td>
  </tr>
  </tbody>
</table>

### Annotation in stretched viewport

The tool prioritizes physical distance in World Coordinates.
The **Circle ROI** is defined by a center point and a radius. If the viewport is stretched, the tool will automatically render as an ellipse. This ensures that if you draw a circle in stretched view, it still represents a true physical circle in patient's body.

### Segmentation Circular Brush Cursor in stretched viewport

When you move your mouse, the tool calculates the cursor shape in Canvas Coordinates. It draws a circle with a radius defined in pixels. The cursor remains a perfect circle even if the image behind it is stretched 2x vertically.

### Segmentation Circular/Sphere Brush/Eraser/Scissor Tools in stretched viewport

The tool maps the Canvas-space circle to the underlying image pixels. The brush should draw perfect circles, not ellipses, regardless of image stretching. When the image is stretched or shrunk, the drawn segments should stretch or shrink proportionally with the image.
