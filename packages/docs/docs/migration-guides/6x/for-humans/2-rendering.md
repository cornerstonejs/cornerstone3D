---
id: rendering
title: Rendering, PET/CT and 4D
summary: Separate the view from image appearance, compare phases of one volume and see what a ten-pane PET/CT layout costs in texture memory.
---

# Rendering, PET/CT and 4D

A fusion viewer needs two independent controls. **Flip** should move
both layers together. **Window PET** should leave the CT alone. The
renderer can switch how it samples the images without changing either
control.

## Move the view or change a layer

In 5.x you changed the camera and passed a volume ID to `setProperties`.
Here `fusion` already shows CT and PET. The range is illustrative.

```ts title="5.x"
fusion.setCamera({ flipHorizontal: true });
fusion.setProperties({ voiRange: { lower: 0, upper: 8 } }, petVolumeId);
fusion.render();
```

In 6.0 use **view state** for the flip and address the PET **display set**
for its window. The ID is the one your app registered, even if the
renderer draws the current plane from a 2D texture.

```ts title="6.0"
fusion.setViewState({ flipHorizontal: true });
fusion.setDisplaySetAppearance(petDisplaySetId, {
  voiRange: { lower: 0, upper: 8 },
});
fusion.render();
```

A **Reset view** button can call `fusion.resetViewState()`. A **Reset PET**
button can call `fusion.resetDisplaySetAppearance(petDisplaySetId)`.
The first restores navigation, including the default plane and phase.
The second clears appearance overrides on PET, including its window.
If the reader wants to keep comparing the current phases, pass
`{ resetDimensionGroup: false }` to `resetViewState`.

## Hold one phase still

Mount the same dynamic series in two panes. In 5.x, setting a dimension
group through a volume viewport wrote to the shared volume. Asking for
phase 20 on the right could move the left as well.

```ts title="5.x"
left.setViewReference({ ...left.getViewReference(), dimensionGroupNumber: 10 });
right.setViewReference({
  ...right.getViewReference(),
  dimensionGroupNumber: 20,
});
```

In 6.0 each viewport can choose a phase independently. Use a series
with at least 20 groups. The group numbers start at one.

```ts title="6.0"
left.setViewState({ dimensionGroupNumber: 10 });
right.setViewState({ dimensionGroupNumber: 20 });
left.render();
right.render();
```

Now a slider for the right pane can change just its group. To let that
pane follow the volume during playback again, set its
`dimensionGroupNumber` to `undefined`. The left pane stays on 10.
[Try the two rows in the 4D example](pathname:///live-examples/dynamicCineComparison.html).

## View state vs framing

You are comparing two phases of the same scan. Both viewports show the
same plane and slice. The larger viewport on the left shows phase 10, the
smaller one on the right phase 20. You zoom in on the left and want to see
the same region on the right **without losing phase 20**.

![A 512 × 512 pane on phase 10 and a 300 × 200 pane on phase 20 keep the same lesion at the center after Copy framing. The wider pane shows more to each side.](./diagrams/view-framing.svg)

**View state** describes how one viewport is set up. In a planar viewport
it includes the plane, slice, phase and where the image sits on the
canvas. Use it to change the phase of one viewport.

```ts title="6.0"
right.setViewState({ dimensionGroupNumber: 20 });
```

Why not copy the whole state? `right.setViewState(left.getViewState())`
also copies phase 10. It can even move the anatomy away from the center:
a point a quarter of the way across a wide canvas sits at a different
distance from the center on a narrow one.

**Framing** describes how the image fits in the viewport: zoom, pan,
rotation and flips. Cornerstone calculates it from the current view. When
you apply it, the receiving viewport works out its own scale and position.
With matching image geometry and the same plane and slice, the two
viewports keep the same world point at the center, even at different
sizes.

In 5.x the legacy viewport called this _view presentation_.

```ts title="5.x"
right.setViewPresentation(left.getViewPresentation());
right.render();
```

In 6.0 copy the framing once both viewports are ready.

```ts title="6.0"
const framing = left.getViewFraming();
if (framing) {
  right.setViewFraming(framing);
  right.render();
}
```

The left viewport stays on phase 10 and the right on phase 20. Each keeps
its own window and level. This copies the view once; a synchronizer can
repeat it as the reader moves.

For a zoom button, pass just the property you want to change.

```ts title="6.0"
right.setViewFraming({ zoom: 2 });
```

**Rule of thumb.** Use view state to choose the phase or slice. Use
framing to share how the anatomy sits on screen. Use display set
appearance to change how the pixels look.

## PET/CT and 4D memory

A 5.x volume viewport could upload a full series to the GPU to show one
slice. In 6.0 the default `textureMode: 'auto'` can upload just the
plane on screen. A projection through a thick slab can still need a
3D texture. You can leave the choice to the renderer.

![Measured image texture storage dropped from 335.6 to 29.9 MiB for the PET/CT layout and from 240 to 4 KiB for one 4D pane.](./diagrams/memory.svg)

- **Ten-pane PET/CT.** The total metabolic tumor volume (TMTV) layout
  showed CT, PET and fusion in three planes plus a PET projection. Only
  the projection kept a full volume texture. Live image textures used
  **91% less space**. [Explore the layout](pathname:///live-examples/tmtv.html).
- **One 4D pane.** Hold one slice still and play five phase changes. For
  a 60-slice volume the number of slices uploaded fell from **300 to 5**.

These [controlled examples](../for-agents/2-rendering-changes.md#what-the-memory-examples-measure)
use synthetic data and measure WebGL image textures. Decoded images,
canvases and other browser allocations also use memory.

## Check the result on the devices you support

Try four panes on desktop or a tablet and two on a phone. Scroll to a
landmark, zoom and change the window. On a phone, pinch to zoom and
background the browser, then return. Check that the image, annotations
and mask are still aligned.

We tested desktop Chrome and WebKit, an iPhone in the iOS Simulator and
Android in the Pixel emulator. The [physical device suite](https://github.com/cornerstonejs/cornerstone3D/blob/5993fd82f0fb2b0da772c0b7ab2b8a1131000ce9/scripts/ci/mobile/README.md)
is a separate check for real phones and tablets.

The codemods can move a simple window setting. Check **which layer**
receives it in fusion, and check whether each phase control should
drive one pane or the shared volume.

Next, [choose where measurements and masks appear](./3-display.md).
