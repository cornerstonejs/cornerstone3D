---
id: view-state
title: Camera and view state
summary: Why one planar view state replaced the 3D camera, and how framing transfers across viewports of different sizes.
---

# Camera and view state

## Why the 3D camera was the wrong abstraction

In 5.x, planar navigation went through the underlying 3D renderer's camera:
position, focal point, view plane normal, view up, and `parallelScale` in
millimeters. That fits a free 3D viewport (whose view state in 6.0 is still a
camera), but for 2D slices it tangled slice position, pan, zoom, and flips into
overlapping vectors—with no field for the dimension group.

```ts title="5.x"
// Zoom in 2× by halving a camera distance in millimeters
viewport.setCamera({
  parallelScale: viewport.getCamera().parallelScale / 2,
});
```

## One view state in planar terms

A 6.0 planar viewport keeps **one view state**: plane, slice, dimension group,
zoom relative to fit, canvas position, rotation, flips, and display area. Patch
only the fields you want to change; Cornerstone derives the camera when drawing.
(Layer look—window/level, colormap, opacity, and slab—lives separately on
`setDisplaySetAppearance`.)

```ts
// Flip horizontally without changing plane, slice, or zoom
viewport.setViewState({ flipHorizontal: true });
```

```ts
// Reset plane, zoom, pan, rotation, flips, and dimension group
viewport.resetViewState();
```

**A reset keeps the slice.** The 5.x `resetCamera()` of a volume viewport also went
back to the middle slice. If your Reset button should do that, say so:

```ts
viewport.resetViewState();
await viewport.setImageIdIndex(Math.floor(viewport.getNumberOfSlices() / 2));
```

**A reset can keep the rotation.** To fit a turned image to the pane, as after
a turn by 90 degrees, reset everything but the rotation and the flips. The image
fits as it is turned, also after a resize:

```ts
viewport.resetViewState({ resetRotation: false, resetFlip: false });
```

Use `getViewState()` to save and restore the exact state of a viewport. Code
that still needs raw vectors can read `viewport.getResolvedView()?.toICamera()`,
and jumping to a 3D world point still uses `setViewReference`.

## Share how anatomy sits on screen with framing

A view state belongs to its own viewport—copying it verbatim would overwrite the
target's slice and dimension group and shift anatomy on a differently sized
canvas.

**Framing** (replacing 5.x `setViewPresentation`) extracts only the transferable
view: zoom and pan relative to fit, rotation, flips, and display area. The
receiving viewport maps that framing onto its own canvas size while keeping its
own slice and dimension group.

![A 512 × 512 viewport on dimension group 10 and a 300 × 200 viewport on dimension group 20 keep the same lesion centered after copying framing. The wider viewport shows more on each side.](./diagrams/view-framing.svg)

```ts
// Match the left viewport's zoom and center on the right
right.setViewFraming({ ...left.getViewFraming() });
```

```ts
// Copy the left viewport's framing at zoom 3
right.setViewFraming({ ...left.getViewFraming(), zoom: 3 });
```

```ts
// Set zoom directly while keeping the rest of the view
viewport.setViewFraming({ zoom: 2 });
```

Framing applies across viewports of the same series (to override pan, pass `pan`
alone rather than spreading a copied framing). Between different series such as
CT and PET, use the camera position synchronizer so physical scale and center
match.

## Jump to a finding

`setViewReference` shows the place of a finding. A finding from a DICOM SR often
says only where its points are and not which way is up. The viewport then takes
the axial, sagittal or coronal view that is closest, so the picture is never
turned by the angle of a drawn line.

```ts
if (viewport.isReferenceViewable(reference, { withNavigation: true })) {
  viewport.setViewReference(reference);
}
```

A **3D viewport** still has a camera. Give it only a direction, and it turns about
the point that it looks at, at the same distance:

```ts
threeDViewport.setViewState({ viewPlaneNormal: [0, -1, 0] });
```

**Rule of thumb:** use **view state** for plane, slice, dimension group, and
saving/restoring a viewport; use **framing** to transfer zoom, pan, rotation,
and flips between viewports.
