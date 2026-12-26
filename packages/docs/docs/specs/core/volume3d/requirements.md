---
id: volume3d-requirements
title: 3D viewport requirements
summary: What a clinician must see and be able to do when Cornerstone3D shows a volume or a surface in a 3D viewport
---

# 3D viewport requirements

## Scope

This specification gives the user requirements of the 3D viewport: what a
clinician sees, and what a clinician can do, in the view that shows a whole
volume, surfaces, or both. It names no class, file or algorithm. The "content"
is the volumes and the surfaces that the viewport shows. The "fit" is the view
with all of the content in the centre, as large as the viewport can show it
from that side.

The code design is in the
[Viewport code design](../generic-viewport-code-design.md). How the clinician
learns that a picture is reduced is in
[Viewport fidelity](../viewport-fidelity.md), and when a volume is reduced is in
[GPU device limits](../gpu-device-limits/requirements.md).

Change rule: change a requirement of this document only when the requirement
describes the behaviour wrongly, or when the intended behaviour for the
clinician changes. An implementation that is inconvenient is not a reason to
change a requirement.

## Opening

- **VOL3D-U-1** The viewport opens on the fit of its content, seen from the
  side that the application chose, for example from the front. A surface that
  shows alone opens in the same way.
- **VOL3D-U-2** By default the picture has no perspective: a structure has the
  same size at each depth. The application can choose perspective.
- **VOL3D-U-3** While a volume loads, the picture fills in as its images arrive.
- **VOL3D-U-4** When the clinician opens other data, the content on display
  stays until the new data is ready. It also stays when the new data cannot be
  opened. When the clinician opens data twice in a row, the viewport ends with
  the data that was opened last, and with nothing of the other.

## Navigation

- **VOL3D-U-5** The clinician can turn the content to see it from each side. A
  turn is about the centre of the view and does not change the magnification.
- **VOL3D-U-6** The clinician can zoom and pan. A zoom at a point keeps that
  point in its place on the screen. A pan moves the content with the pointer,
  at each magnification.
- **VOL3D-U-7** A reset of the view gives the fit again, seen from the side
  that shows now. It does not change the look of the content.
- **VOL3D-U-8** Without perspective, no part of the content disappears in front
  or at the back when the clinician turns, zooms or pans.
- **VOL3D-U-9** The viewport can show a marker that says from which side the
  clinician looks. The marker turns with the content.
- **VOL3D-U-10** The application can link 3D viewports. A turn, a zoom or a pan
  of one then shows in the others.

## Look

- **VOL3D-U-11** The clinician can choose a preset, for example for bone. A
  preset sets the colours, the opacity and the lighting together. The preset
  stays when the clinician then changes the window, inverts the colours or
  changes the opacity.
- **VOL3D-U-12** The clinician can set the window, invert the colours, choose a
  colour map, and fade the whole volume with one opacity. The application can
  also give an opacity for each value of the data, and a threshold below which
  nothing shows.
- **VOL3D-U-13** The clinician can choose how the volume is projected: as a
  solid volume, the default, or as the maximum, the minimum or the average of
  the values behind each point.
- **VOL3D-U-14** Each volume and each surface has its own look, and can be
  hidden. A change of one does not change another. A reset of the look gives
  back the look that the data has by itself, and does not move the view.

## Cropping

- **VOL3D-U-15** The clinician can crop the volume with a box that has handles on
  its sides and corners. What lies outside the box does not show. Lines on the
  slices of other viewports can show the same box and move it.
- **VOL3D-U-16** The clinician can hide the handles and keep the crop. With the
  crop off, the whole volume shows. With the crop on again, the box is where it
  was.

## Surfaces and segmentations

- **VOL3D-U-17** A segmentation shows as surfaces, one for each segment, in the
  colour of the segment. A new colour, a hidden segment and an edited shape
  show on the surface.
- **VOL3D-U-18** Surfaces show alone or together with a volume. The fit holds
  each visible surface, also one that reaches outside the volume.

## Time points

- **VOL3D-U-19** Of a series with several time points, the viewport shows one.
  The viewport follows the time point of the series, or keeps one of its own.
  A change of the time point does not move the view. A reset of the view makes
  the viewport follow the series again.

## Quality, size and limits

- **VOL3D-U-20** While the clinician moves the view, the picture can lose detail
  so that it follows the hand. The full detail is back when the movement ends.
- **VOL3D-U-21** When the viewport gets another size, the content keeps its
  shape, its side and its place in the centre. A viewport that is hidden and
  shown again has the view that it had.
- **VOL3D-U-22** When the graphics memory has no room for the volume, the
  viewport shows a reduced volume or no volume, and says so. It never shows
  another time point in its place.
- **VOL3D-U-23** The viewport needs the graphics processor. When the browser
  takes the processor away for a time, the last picture stays, and the viewport
  draws again with the same view when the processor is back.
