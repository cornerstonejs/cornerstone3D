---
title: Custom Tools
id: custom-tools
summary: Guide for creating custom annotation and manipulation tools by extending BaseTool or AnnotationTool classes in Cornerstone3D
---

# Custom Tools

A Cornerstone Tool is any class that implements or extends the interface defined
by the `BaseTool` or `AnnotationTool` abstract classes. Creating a custom tool
is as simple as:

```js
import { addTool, BaseTool } from '@cornerstonejs/tools';

class MyCustomTool extends BaseTool {
  static toolName = 'MyCustomTool';
  // ...
}

addTool(MyCustomTool);
```

## BaseTool

A base tool has a name, configuration, options, strategies, bindings, and more. Base
tools are often used to respond to user input and effect some change on the viewport
(like its camera). Example `BaseTool`s include:

- Pan
- PetThreshold
- StackScroll
- StackScrollMouseWheel
- WindowLevel
- Zoom

## AnnotationTool

An annotation tool often has "Annotations" that are tied to frame of reference. It has
additional methods that allow tools to indicate they should handle/capture an interaction.
This is most often used for "interactions near a handle" or "interactions near a
rendered tool line".

Annotation tools that are in the `Active` mode have an `addNewAnnotation` method
that's called when a mouse event is not captured. This allows the active tool to
create Annotations for the interaction. Example `AnnotationTool`s include:

- Bidirectional
- EllipticalROI
- CircleROI
- Length
- Probe
- RectangleROI
- PlanarFreehandROI

## React to a new image

Give your tool a method `onNewImage(evt)` if it draws something that belongs to
the slice, such as a line or a label. The library calls it when another image
shows. `onCameraModified(evt)` comes earlier on a stack: when the image is asked
for and the old one is still on the screen.

```js
import { BaseTool } from '@cornerstonejs/tools';

class SliceLabelTool extends BaseTool {
  static toolName = 'SliceLabel';

  onNewImage = (evt) => {
    const { cause, sliceIndex } = evt.detail;
    // The same image, only sharper
    if (cause === 'betterStage') return;
    this.showLabel(sliceIndex + 1);
  };
}
```

## Edit a segment from a tool

Do not write voxels yourself. Call
[`segmentation.modifySegment`](../migration-guides/6x/for-humans/10-edit-segments.md)
with the region that your tool found. Locks, overlap, previews and undo then
work as with a brush.

## Next steps

For next steps, you can:

- [Read how tools, tool groups and tool modes work](../concepts/cornerstone-tools/tools.md)
- [Give a brush a shape of your own](../concepts/cornerstone-tools/segmentation/cursor-strategies.md)
- [Explore the examples](pathname:///docs/examples)
