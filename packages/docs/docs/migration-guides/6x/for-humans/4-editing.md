---
id: editing
title: Edit a segmentation
summary: Share one mask across planes, choose an edit target and undo a rejected preview. Smooth the display without changing the stored labels.
---

# Edit a segmentation

Draw in the acquired plane and check the result in a sagittal pane.
The brush maps the pointer's world position into the selected mask's
grid. Each viewport draws its own slice through the edited data. The
two views can use different rendering paths.

## Add one mask to two panes

Suppose the app has already registered a labelmap named `organs`. In
5.x it also added a representation to each viewport.

```ts title="5.x"
import { Enums, segmentation } from '@cornerstonejs/tools';

for (const viewport of [left, right]) {
  await segmentation.addSegmentationRepresentations(viewport.id, [
    {
      segmentationId: 'organs',
      type: Enums.SegmentationRepresentations.Labelmap,
    },
  ]);
}
```

In 6.0 registration is enough for compatible panes with the default
scope. You can drop that loop. If the right pane should show a contour
instead, change just that pane. Here the segmentation has both
representations available.

```ts title="6.0"
import { context, segmentation } from '@cornerstonejs/tools';

const organs = segmentation.get('organs');
if (!organs) throw new Error('Load the segmentation first');
organs.display.forViewport(right).setRepresentation('Contour');
```

A pane shows one representation of a segmentation at a time. To draw
a filled mask and its outline together, keep the labelmap and turn on
its outline. To compare the actual contour with the labelmap, use two
panes.

## Choose what the brush edits

A 6.0 pane initially selects its sole eligible segmentation. If the app
offers several, select the mask the reader chose. Closing an eye should
never silently switch the brush to another mask.

```ts title="5.x"
segmentation.activeSegmentation.setActiveSegmentation(left.id, 'organs');
segmentation.segmentIndex.setActiveSegmentIndex('organs', 1);
```

```ts title="6.0"
const view = context.forViewport(left);
view.configure({ activeSegmentationId: 'organs' });
segmentation.segmentIndex.setActiveSegmentIndex('organs', 1);
```

The **viewport** chooses the segmentation. The **segmentation** keeps
the active segment index. If both panes edit `organs`, changing that
index selects the same segment in both.

[Paint one mask from three directions](pathname:///live-examples/genericLabelmapSegmentationTools.html)

## Reject a preview and bring it back

In 5.x the toolbar needed the brush tool and the element where the
reader painted.

```ts title="5.x"
function finishPreview(accept: boolean) {
  if (accept) brush.acceptPreview(left.element);
  else brush.rejectPreview(left.element);
}
```

In 6.0 the preview belongs to the segmentation and its phase. The
toolbar can retrieve the pending result from a compatible pane,
whether a brush or an algorithm produced it.

```ts title="6.0"
import { utilities } from '@cornerstonejs/core';

function finishPreview(accept: boolean) {
  const preview = segmentation.getPreview(left);
  if (!preview) return false;
  return accept ? preview.accept() : preview.reject();
}

function undoLastAction() {
  return utilities.HistoryMemo.DefaultHistoryMemo.undo();
}
```

With history enabled, **Reject → Undo** reopens the last published
preview, including corrections. **Accept → Undo** also restores the
previous stored pixels. After Undo, call `segmentation.getPreview(left)`
again to get the current handle. An old handle stays closed.

[Try Reject, Undo and Accept](pathname:///live-examples/viewportDisplay.html)

## Smooth the outline

```ts title="6.0"
view.setDefaultStyle('Labelmap', {
  renderFill: true,
  renderOutline: true,
  smoothEdges: true,
});
```

![The same labeled cells drawn with a stepped edge on the left and a smooth edge on the right.](./diagrams/outline.svg)

This changes how the pane draws the boundary of a 2D labelmap slice.
The stored labels, measured volume and exported mask stay the same.
Smoothing defaults to off. Paths using a 3D texture keep discrete edges.

[Try “Smooth axial mask”](pathname:///live-examples/labelmapSegmentationTools.html)

## Convert a contour to a surface

PolySeg ships with Cornerstone. If a viewer needs the contour as a 3D
surface, that conversion can be expensive. In one [PolySeg benchmark](https://github.com/cornerstonejs/cornerstone3D/blob/5993fd82f0fb2b0da772c0b7ab2b8a1131000ce9/packages/polymorphic-segmentation/benchmarks/OPTIMIZATION.md)
a body outline took **2.44 seconds** with the original port and **37
milliseconds** with the optimized build on the same Mac. All 121 output
checks matched. Timing varies with the shape and conversion.

[Time a sample conversion](pathname:///live-examples/PolySegWasmConversions.html)

The codemods can update some representation calls. Verify the result
with [two viewports](../for-agents/5-two-viewport-example.md), including
where an imported mask appears and what a reader can edit.
[Run the full migration](../index.md#run-the-codemods).
