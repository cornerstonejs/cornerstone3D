---
id: for-humans
title: For humans
summary: See what changes in a 5.x viewer when you switch planes, compare PET and CT, play a 4D study or edit a mask.
---

# For humans

Open a CT, switch to a side view and compare it with PET. In 6.0 you
can keep the same viewport throughout. The viewer chooses **what to show**. Cornerstone
chooses **how to draw it**.

## One planar viewport

In 5.x, a viewer often started with a stack viewport. To show a side
view, the app switched to a volume viewport and had to preserve the
reader's position.

In 6.0, register the series once as a display set. A single **planar
viewport** can show the first image, scroll the series and reconstruct
a different plane when the slice geometry allows it. A 3D view of the
whole volume still has its own viewport.

![In a typical 5.x workflow the app switched from stack to volume. In 6.0 one planar viewport shows either plane at the selected location.](./diagrams/planes.svg)

[Load a CT and switch planes](pathname:///live-examples/basicPlanar.html)

## PET/CT and 4D memory

A 5.x volume viewport could upload the entire series to the GPU to show
one slice. In 6.0, the renderer usually sends just the plane you see.
A projection through the whole body can still use a full volume.

**PET/CT.** In a ten-pane total metabolic tumor volume (TMTV) layout,
the CT, PET and fusion views used individual slices. The PET projection
kept its 3D texture. Together, the image textures needed **91% less space**
in this example.

**4D.** Hold one slice still and play through five phase changes. In our
60-slice example, 5.x uploaded 300 slices. Version 6.0 uploaded **five**.
Each pane can also choose its own phase. You can pause one row on phase 10
while the other row keeps playing.

![Measured image texture storage dropped from 335.6 to 29.9 MiB for the PET/CT layout and from 240 to 4 KiB for a single 4D pane.](./diagrams/memory.svg)

These are [two controlled examples](./2-rendering-changes.md#what-the-memory-examples-measure)
using synthetic data. They measure WebGL image textures. The browser also
needs memory for the decoded images, canvases and other resources.

[Explore the PET/CT layout](pathname:///live-examples/tmtv.html) ·
[Compare two phases of a beating heart](pathname:///live-examples/dynamicCineComparison.html)

## Scope and visibility

In 5.x, a CT measurement could appear on a PET volume view that showed
the same location. Apps added segmentation representations to each
viewport separately.

In 6.0, a **scope** decides where a finding belongs. In the example below,
all three panes show the same slice in the same frame of reference and
phase. The ruler was drawn on CT. The green mask covers the same anatomy.

![CT and fusion show both the CT ruler and the mask. PET alone shows only the mask.](./diagrams/scope.svg)

- **Measurements** follow the source display set by default. Fusion
  contains CT, so the ruler appears there too.
- **Segmentations** can cross series when their geometry is compatible.
  This includes masks, contours and surfaces.
- **Both** respect the phase when the data identifies one. A PET/CT
  layout can also opt into sharing measurements across series.

The eye controls visibility within a pane. Hide the mask on PET and it
can stay visible on CT. The mask still belongs to the study and can be
exported.

[Try sharing measurements between phases](pathname:///live-examples/viewportDisplay.html)

## One shared mask

In 5.x, painting a stack of mask images and painting a volume often
needed separate setup. Now the brush uses the position in the patient
to find the voxel in the selected mask. Each pane draws its own slice
through that mask.

A preview belongs to the segmentation and its phase. Inspect it from
another plane or erase part of it before deciding. **Accept** writes the
correction to the mask. **Reject** leaves the mask as it was. With undo
history enabled, undoing either decision reopens the last preview.

[Edit one mask from three directions](pathname:///live-examples/genericLabelmapSegmentationTools.html)

### Smoother edges

You can soften the steps along a 2D labelmap boundary. The stored
labels, measured volume and exported mask stay the same. Smoothing is
off by default. Views that draw from a 3D texture keep discrete edges.

![The same labeled cells shown with a stepped edge on the left and a smooth edge on the right.](./diagrams/outline.svg)

[Try “Smooth axial mask” on a single slice](pathname:///live-examples/labelmapSegmentationTools.html)

### Faster PolySeg

PolySeg now ships with Cornerstone. For example, a viewer can take the
contours of a body outline and build a surface to show in 3D.

In one [PolySeg benchmark](https://github.com/cornerstonejs/cornerstone3D/blob/5993fd82f0fb2b0da772c0b7ab2b8a1131000ce9/packages/polymorphic-segmentation/benchmarks/OPTIMIZATION.md),
that conversion went from **2.44 seconds to 37 milliseconds** after
optimization. The comparison used the original port and the optimized
build on the same Mac. All 121 output checks matched. Timing depends on
the shape and the conversion.

[Time a conversion with a sample dataset](pathname:///live-examples/PolySegWasmConversions.html)

## Device checks

Try four panes on desktop and two on an iPhone or Android phone. Scroll one pane,
pinch to zoom on the phone, and check the same landmark in both panes.
Paint across an edge, undo the stroke and compare the outline at high
zoom. Repeat on a device your readers use.

We tested desktop Chrome and WebKit, iPhone in the iOS Simulator and
Android in the Pixel emulator. A separate [physical device suite](https://github.com/cornerstonejs/cornerstone3D/blob/5993fd82f0fb2b0da772c0b7ab2b8a1131000ce9/scripts/ci/mobile/README.md)
checks rendering on real phones and tablets. Thin outlines and mask
alignment are especially worth checking on hardware.

## Before you upgrade

Decide which measurements should cross series and how readers select a
mask when more than one is available. Give those decisions to the
[agent doing the upgrade](./for-agents.md) or start with the
[codemod commands](./index.md#run-the-codemods).
