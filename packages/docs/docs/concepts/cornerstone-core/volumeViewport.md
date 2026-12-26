---
id: volumeViewport
title: Volumes in a Planar Viewport
summary: Cornerstone3D 6.0 has no volume viewport class. A planar viewport shows a reformat of a series in any orientation, oblique planes, slabs and MPR layouts
---

# Volumes in a Planar Viewport

Cornerstone3D 6.0 has no volume viewport class. A planar viewport
(`ViewportType.PLANAR`) shows a reformat when the mount, or
`defaultOptions`, names an orientation other than `ACQUISITION` (`AXIAL`,
`SAGITTAL`, `CORONAL`, a reformat name or view vectors): it cuts the slice
from the volume of the images of a display set. There is no mode to choose.
In the acquisition plane the viewport decides by itself whether it draws the
images or cuts the slice from their volume, and the picture is the same, so
there is nothing to call for a volume there. A volume in 3D is shown by a 3D
viewport (`ViewportType.VOLUME_3D`). See
[Planar viewport](./viewports.md#planar-viewport) and
[3D Viewport](./viewports.md#3d-viewport).

For an upgrade from the volume viewport of 5.x, see the
[6.0 migration guide](../../migration-guides/6x/index.md).
