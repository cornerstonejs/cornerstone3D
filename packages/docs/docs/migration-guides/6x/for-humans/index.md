---
id: index
title: For humans
summary: What held Cornerstone back before 6.0, with a link from each limit to the page that explains the decision 6.0 made about it.
---

# What held Cornerstone back before 6.0

Cornerstone 6.0 breaks the 5.x API on purpose. Each break answers a limit
that viewers met in 5.x and earlier. This page names those limits. The pages
after it take one decision at a time and explain why it was made.

## Two kinds of viewport

A 5.x viewer chose between a **stack viewport**, which showed the acquired
images one at a time, and a **volume viewport**, which showed a plane cut
through a volume. They loaded data differently: a stack viewport took a list
of image ids, a volume viewport a volume built from them. To show another
plane in a stack viewport, the application converted it into a volume
viewport (`utilities.convertStackToVolumeViewport`), and the code that held
the old viewport had to find the new one.

See [Display sets](./1-display-sets.md) and
[Planar viewport](./2-planar-viewport.md).

## Measurements and masks split by viewport kind

Whether a measurement appeared depended on the kind of viewport. A stack
viewport showed the annotations of the image on screen. A volume viewport
showed any annotation of the same frame of reference that lay in its slice.

Masks had a stack form, a list of label images, and a volume form, with
helpers to convert between the two (`convertStackToVolumeLabelmap`,
`convertVolumeToStackLabelmap`). To show a mask, the application added it to
each viewport with `addSegmentationRepresentations(viewportId, …)`, and set
the color and visibility of a segment per viewport id. Annotations had other
functions for the same jobs. Nothing in a viewport said which findings it
should show, so a layout that compares a current and a prior study, or two
readers, had no place to state that rule. On screen, the boundary of a
labelmap showed the steps of its voxels.

See [Viewport scope](./5-scope.md),
[One API for annotations and segmentations](./6-annotations-and-segmentations.md),
[Measurements and statistics](./7-measurements.md) and
[Smooth edges](./8-smooth-edges.md).

## Memory and the size of a 3D texture

To show one slice, a volume viewport uploaded the whole series to the GPU as
one 3D texture. In a measured layout of ten viewports with CT, PET and fusion,
the image textures took **335.6 MiB**. A series larger than the 3D texture
size of the GPU could not be shown in MPR as acquired: 5.x could only fit it
with lossy downsampling, which changes the pixels the reader sees.

See [Planar viewport](./2-planar-viewport.md) and
[Dimension groups and memory](./3-dimension-groups.md).

## Phones and tablets

Phones and tablets have less GPU memory, and some report limits they do not
keep. Some Android devices report a 3D texture size of 2048 or more but draw
only 256 values per axis, so a volume can turn into a gray image or the page
can lose its WebGL context. iOS stops a tab that runs out of GPU memory, without
an event. 5.x could detect these failures and downsample volumes, but MPR
still needed a 3D texture of the whole series.

See [Planar viewport](./2-planar-viewport.md).

## 4D and dimension groups

Only volume viewports handled 4D series, and the dimension group belonged to
the volume. Changing it in one viewport changed every viewport of that volume,
so two viewports could not compare two dimension groups of one series. Each
change also rewrote the whole 3D texture: in a measured 4D viewport, five
changes uploaded 300 planes to show one slice.

See [Dimension groups and memory](./3-dimension-groups.md).

## The camera

Navigation went through a 3D camera: position, focal point, view up,
parallel scale. For a 2D image many cameras give the same picture. Beside the
camera, a view reference described the slice and a view presentation the
zoom and pan: three overlapping ways to read and set one view.

See [Camera and view state](./4-view-state.md).

## PolySeg

Conversions between contours, labelmaps and surfaces ran in ICR's PolySeg
package, `@icr/polyseg-wasm` 0.4.0, a WebAssembly build kept outside
Cornerstone. In a recorded comparison on an Apple M4 Max, turning one body
outline into a surface took **2.4 seconds**.

See [PolySeg optimizations](./9-polyseg.md).
