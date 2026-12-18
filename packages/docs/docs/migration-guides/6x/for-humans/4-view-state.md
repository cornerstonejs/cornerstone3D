---
id: view-state
title: Camera and view state
summary: Why one view state replaced the camera, and how a framing moves between viewports.
---

# Camera and view state

## The camera was the renderer's word, not the reader's

In 5.x an application moved a viewport through its camera: the camera of
the 3D renderer underneath, with a focal point, a position, a view plane
normal, a view up and a parallel scale in millimeters, plus flags for the
flips. That is the right description of a free 3D view, and the view state
of a 6.0 3D viewport is still a camera.

For a planar view it was the wrong abstraction. A reader chooses a plane,
a slice, a zoom, a pan, a rotation and flips. The camera stored them mixed
in a few vectors and a distance: in a volume viewport the slice was the
focal point along the normal, the pan the focal point across it, the zoom
the parallel scale. Changing one meant computing a new camera that kept the
others. A 5.x
volume viewport flipped the image by moving its camera to the other side
of the slice, which turned its view plane normal around. A copy of a camera
carried everything at once, the plane and the slice with the zoom, and
nothing in it said which dimension group was on screen.

```ts title="5.x"
// Zoom in by 2: halve a distance in millimeters read from the camera
viewport.setCamera({ parallelScale: viewport.getCamera().parallelScale / 2 });
```

## One view state, in the reader's words

A 6.0 viewport keeps one view state. A planar viewport's view state holds
the plane, the slice, the dimension group, the zoom against the fit, where
the image sits on the canvas, the rotation, the flips and the display area.
A change is a patch of the keys that change; Cornerstone computes the
camera from the view state when it draws.

```ts
// Flip the image; the plane, the slice and the zoom stay
viewport.setViewState({ flipHorizontal: true });
```

```ts
// Reset the plane, zoom, pan, rotation, flips and dimension group
viewport.resetViewState();
```

`getViewState()` gives the whole state, to store and restore on the same
viewport. Code that needs vectors can still read a camera,
`viewport.getResolvedView()?.toICamera()`, and a move to a place in space
is a view reference (`setViewReference`), as in 5.x.

## Framing comes from the view state

A view state belongs to its viewport. The place where the image sits is a
place on that canvas, and the zoom is measured against that viewport's fit.
`right.setViewState(left.getViewState())` copies the slice and the
dimension group too, and on a canvas of another size it can move the
anatomy away from the center.

**Framing** is the part of the view that another viewport can take: the
zoom and the pan against the fit, the rotation, the flips and the display
area. Cornerstone computes it from the view state, the fitted image and the
canvas size. The receiving viewport turns it back into a view state of its
own, so the view state stays the one state of each viewport.

Suppose two viewports show the same plane and slice of a 4D series. The
left one, 512 × 512, shows dimension group 10; the right one, 300 × 200,
shows dimension group 20. The reader zooms in on the left and wants the
same region on the right.

![A 512 × 512 viewport on dimension group 10 and a 300 × 200 viewport on dimension group 20 keep the same lesion at the center after the framing is copied. The wider viewport shows more on each side.](./diagrams/view-framing.svg)

```ts
// Give the right viewport the framing of the left one, at its own size
right.setViewFraming({ ...left.getViewFraming() });
```

The same point stays at the center of both, and the right viewport keeps
dimension group 20. This copies the view once; a synchronizer can repeat it
as the reader moves.
[Copy a framing between viewports](pathname:///live-examples/viewReferencePresentation.html).

This holds for viewports of the same series. Between other series, such as
a CT and a PET, a zoom against each fit gives another size; the camera
position synchronizer keeps one scale and one center, as
[a copy of the view between viewports](../for-agents/2-rendering-changes.md#a-copy-of-the-view-between-viewports)
explains.

A zoom changed in a copy of a framing is applied, and a zoom button passes
the zoom alone.

```ts
// The framing of the left viewport, at zoom 3
right.setViewFraming({ ...left.getViewFraming(), zoom: 3 });
```

```ts
// Zoom to 2 and keep the rest of the view
viewport.setViewFraming({ zoom: 2 });
```

A pan changed in a copy is not applied, because the pan in millimeters of
the copy wins; pass the pan alone. See
[display area and stretch](../for-agents/2-rendering-changes.md#display-area-and-stretch)
for the other keys of a framing.

In 5.x the legacy viewports called the framing view presentation.

```ts title="5.x"
// Copy the view presentation of the left viewport
right.setViewPresentation(left.getViewPresentation());
```

**Rule of thumb.** Use the view state to choose the plane, the slice and
the dimension group of a viewport, and to store and restore it. Use the
framing to share how the anatomy sits on screen with another viewport.
