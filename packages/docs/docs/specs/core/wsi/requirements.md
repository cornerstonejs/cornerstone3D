---
id: wsi-requirements
title: Whole slide viewport requirements
summary: What a clinician must see and be able to do when Cornerstone3D shows a whole slide image
---

# Whole slide viewport requirements

## Scope

This specification gives the user requirements of the whole slide viewport: what
a clinician sees, and what a clinician can do, with a digital slide of
pathology. It names no class, file or algorithm. The "fit" is the view that
shows the whole slide in the centre, as large as the viewport can show it.

A slide has no frames and no slices, so there is nothing to scroll through. The
viewport is made for one slide.

The code design is in the
[Viewport code design](../generic-viewport-code-design.md).

Change rule: change a requirement of this document only when the requirement
describes the behaviour wrongly, or when the intended behaviour for the
clinician changes. An implementation that is inconvenient is not a reason to
change a requirement.

## Opening and loading

- **WSI-U-1** A slide opens on the fit, in the orientation that its file gives.
  Another slide in the same viewport does so too: nothing of the zoom, the place
  and the rotation of the slide before is left.
- **WSI-U-2** The viewport shows the parts of the slide as they arrive, and loads
  more detail when the clinician zooms in. The application can know when
  everything that belongs to the view is drawn.
- **WSI-U-3** When the description of a slide cannot be read, the application
  gets an error, and the viewport shows no slide. The viewport can then open
  another slide.
- **WSI-U-16** When a part of the picture cannot be loaded, the application learns
  which part. The rest of the slide shows. When no part can be loaded, the
  viewport does not say that it shows the slide.
- **WSI-U-19** When another slide starts to load, the slide before leaves the
  viewport at once, also when the other one then does not load. The clinician
  never sees one slide while the viewport is about another one.
- **WSI-U-4** The viewport shows a small overview of the slide with the part on
  display, a scale bar, and the position of the pointer on the slide. Work with
  the pointer in the overview does not draw on the slide.

## Zoom, pan and rotation

- **WSI-U-5** The clinician can zoom in from the fit. A zoom at a point keeps that
  point in its place on the screen. The slide gets no smaller than the fit.
- **WSI-U-20** The zoom in ends where one pixel of the slide is 32 pixels wide on
  the screen, whichever way the clinician or the application zooms. The point
  under the pointer stays in its place there too, and a pan keeps the zoom. A
  slide with so few pixels that it needs more to fill the viewport ends at the
  fit. The pixels of the screen are those that the application lays its pages
  out in, not the finer ones of a display with a high density, so a pixel of the
  slide gets as large for the eye on each display.
- **WSI-U-6** The clinician can pan. The slide moves with the pointer at each
  magnification and rotation, and stops at its edges.
- **WSI-U-7** The clinician can rotate the slide by any angle, about the centre of
  the viewport. The rotation counts from the orientation of the file. A turned
  slide shows no border, so it can show larger while it is turned. With the turn
  back it has the size that it had, unless the viewport got another size
  meanwhile.
- **WSI-U-18** A reset of the view goes back to the fit, in the orientation of the
  file, whatever the zoom, the pan and the rotation were, and whatever size the
  viewport has now.
- **WSI-U-8** When the viewport gets another size, the point in the centre stays
  in the centre, and the tissue keeps its size on the screen. In a viewport that
  is larger than the slide, the slide grows to the fit. A viewport that is
  hidden and shown again has the view that it had.
- **WSI-U-14** A viewport that is linked to a slide follows it, whichever way the
  clinician moves the slide: with a tool, the mouse wheel, a trackpad, the
  fingers or the overview.
- **WSI-U-15** One gesture does one thing: a gesture that draws or measures does
  not also move the slide, and a zoom does not count twice.

## Stored views

- **WSI-U-9** The application can store the view of a slide, with its place, zoom
  and rotation, and show it again later, also in another viewport. The same
  point of the tissue is then in the centre, at the same zoom against the fit
  and the same rotation, also in a viewport of another size.

## Window and colour

- **WSI-U-10** The clinician can set the window and balance the white. A narrower
  window gives more contrast. The setting holds for that viewport only.

## Measurements

- **WSI-U-11** A measurement stays on its place on the tissue when the clinician
  zooms, pans or rotates, and when the viewport gets another size. It lies over
  the slide.
- **WSI-U-12** A measurement of a slide shows in each viewport that shows the same
  slide.
- **WSI-U-13** A length is in millimetres and an area in square millimetres, from
  the size of the slide in its file. A measurement gives sizes and no pixel
  values.
- **WSI-U-17** The application can bring a measurement of the slide to the middle
  of the viewport, at the magnification that the clinician has.
