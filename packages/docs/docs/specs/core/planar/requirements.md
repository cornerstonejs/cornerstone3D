---
id: planar-requirements
title: Planar viewport requirements
summary: What a clinician must see and be able to do when Cornerstone3D shows acquired images, or a slice of their volume, in a planar viewport
---

# Planar viewport requirements

## Scope

This specification gives the user requirements of the planar viewport: the
view that shows one plane, as an acquired image or as a slice of the volume of
the images. It says what a clinician sees, and what a clinician can do. It
names no class, file or algorithm.

An "acquired image" is an image as the device recorded it. A "reconstruction"
is a slice that is cut out of the volume of the images, for example a sagittal
slice of an axial series. A "layer" is one of the display sets that a viewport
shows on top of each other; the first layer is the "base". The "fit" is the
view that shows the whole slice in the centre, as large as the viewport can
show it.

Related documents, which this document does not repeat:

- [Volume slice navigation](../volume-slice-navigation/requirements.md): which
  slices a view has, and on which slice it opens.
- [Viewport fidelity](../viewport-fidelity.md): how the clinician learns that a
  picture is reduced.
- [Viewport code design](../generic-viewport-code-design.md): the design of the
  code.

Change rule: change a requirement of this document only when the requirement
describes the behaviour wrongly, or when the intended behaviour for the
clinician changes. An implementation that is inconvenient is not a reason to
change a requirement.

## Opening and loading

- **PLANAR-U-1** A series opens on the fit, with the true shape of its pixels.
  Acquired images open on the first image, or on the image that the application
  names. The viewport shows no other image first.
- **PLANAR-U-2** While the next image loads, the image before stays on display.
  The clinician can still pan, zoom and change the window. A new measurement
  cannot start until the next image shows. When the clinician scrolls fast over
  images that are not loaded, the image where they stop does not wait for all
  those that passed by.
- **PLANAR-U-3** When an image cannot be loaded, the image before stays on
  display, and a new measurement cannot start on it. The clinician can go to
  other images, and can ask for the failed image again.
- **PLANAR-U-4** While a volume loads, a slice shows what has arrived for it,
  and becomes complete without an action of the clinician.
- **PLANAR-U-5** When the clinician opens other data, the picture on display
  stays until the new data is ready. It also stays when the new data cannot be
  opened. When the clinician opens data twice in a row, the viewport ends with
  the data that was opened last, and with nothing of the other.
- **PLANAR-U-6** When the last layer goes, the viewport is empty.

## Orientation and reconstruction

- **PLANAR-U-7** The clinician can see the plane of the acquisition, the axial,
  the sagittal and the coronal plane, and any oblique plane.
- **PLANAR-U-8** A viewport that shows acquired images changes to a
  reconstruction in place, when the clinician asks for another plane or for a
  slab. The picture on display stays until the reconstruction is ready.
- **PLANAR-U-9** That change keeps the position in the patient, the zoom, the
  pan, the rotation, the flips, the other layers, and a window that the
  clinician set. The window that the data has by itself can change once, see
  PLANAR-U-18.
- **PLANAR-U-10** Images that form no regular volume stay on display as
  acquired, whatever plane or slab is asked for. The application can know this
  before it offers another plane. The answer is the same in each viewport,
  whatever the others show.

## Zoom, pan, rotation and flips

- **PLANAR-U-11** The clinician can zoom and pan. A zoom at a point keeps that
  point in its place on the screen. A pan moves the picture with the pointer, at
  each magnification.
- **PLANAR-U-12** The clinician can rotate the picture clockwise by any angle,
  and flip it. A flip mirrors the picture as it shows on the screen, also when
  it is rotated.
- **PLANAR-U-13** The zoom, the pan, the rotation and the flips stay when the
  clinician scrolls.
- **PLANAR-U-14** A reset of the view gives the fit, with no rotation and no
  flip, in the plane that the application chose for the viewport. It keeps the
  slice position and the look of the picture. A reset never changes acquired
  images to a reconstruction.
- **PLANAR-U-15** The application can give a display area, the part of the image
  to show and its place in the viewport. When the application keeps it as the
  first view, a reset gives that display area in place of the fit. A pan or a
  zoom starts from the picture that the display area gave.
- **PLANAR-U-16** When the viewport gets another size, the point in the centre
  stays in the centre, and the viewport shows the same height of the patient. A
  display area is fitted to the new size. A viewport that is hidden and shown
  again has the view that it had.

## Window and colour

- **PLANAR-U-17** The clinician can set the window, invert the picture, choose a
  colour map, and sharpen or smooth the picture. What the clinician set stays
  on each slice until the clinician resets it.
- **PLANAR-U-18** Without a setting of the clinician, each acquired image shows
  with the window and the inversion of its own file. A volume shows with those
  of its middle image, on each slice and in each plane. An image whose file has
  no window shows the full range of its values.
- **PLANAR-U-19** A colour image shows in its own colours.

## Layers

- **PLANAR-U-20** A layer of another series, for example a PET over a CT, shows
  at its place in the patient, whatever the number and the spacing of its
  images. When slices are missing or uneven, each image shows within half a slice
  of the place where it was acquired, or within 1 mm where the slices are thinner
  than 2 mm. Where a layer has no data, as in a gap of
  its slices, the layer below shows. While the layer loads, it shows nothing
  rather than data of another slice. A layer that is turned a little against the
  base shows whole. A layer that cannot show a plane or a slab without made-up
  data does not show it, and the viewport says so.
- **PLANAR-U-21** Each layer has its own window, colours, opacity and slab, and
  can be hidden. A change of one layer does not change another, and does not
  move the view.
- **PLANAR-U-22** When a layer above the base goes, the slice and the view stay.
  When the base goes, the next layer becomes the base, and the view stays at its
  place.

## Slabs

- **PLANAR-U-23** The clinician can show a slab as the maximum, the minimum, the
  average or the sum of its values. The thickness is the full distance in
  millimetres, half on each side of the slice.
- **PLANAR-U-24** A slab shows everything that lies inside its thickness, in each
  plane, also at the sides of the volume. A thickness of zero shows the slice
  alone.

## Time points

- **PLANAR-U-25** Of a series with several time points, each viewport shows one.
  A viewport follows the time point of the series, or keeps one of its own
  without a change of the other viewports. A reset of the view makes it follow
  the series again.

## Masks and measurements

- **PLANAR-U-26** The mask of a segmentation shows over all images of the
  viewport, whichever came first. Each picture shows the mask of its own slice
  and time point, never of another one, also while the clinician scrolls. This
  holds for a mask of some of the slices or of the time points, and for a series
  with missing slices too. What is picked or painted is the mask that shows, and
  where none shows, nothing is changed. In a slab, the mask shows over the
  thickness of the slab.
- **PLANAR-U-27** A measurement stays on its place in the patient when the
  clinician zooms, pans, rotates or flips. It shows on the slices where it lies,
  the same for acquired images and for a reconstruction.

## Linked viewports

- **PLANAR-U-28** A place that one viewport shows can be shown in another
  viewport of the same patient coordinates, or stored and shown later: the same
  plane and the same slice position.
- **PLANAR-U-29** The application can link viewports by slice position, by zoom
  and pan, by window and by slab. Viewports that are linked by their whole view
  show the same place at the same size, also when their series have other
  extents. When one viewport gets other images, a linked viewport goes straight
  to their place, and to no other place on the way.

## Without a graphics processor

- **PLANAR-U-30** On a device without a graphics processor, the viewport shows
  acquired images and reconstructions with the same picture, and the clinician
  can use it in the same way.
- **PLANAR-U-31** When the browser takes the graphics processor away, the
  viewport goes on without it, and uses it again when it is back. The slice, the
  view, the look, the masks and the measurements stay.
