---
id: index
title: Viewport Architecture
summary: Why the viewport architecture separates data loading, render paths, bindings, and view state
---

import DocCardList from '@theme/DocCardList';
import {useCurrentSidebarCategory} from '@docusaurus/theme-common';

# Viewport Architecture

This is the viewport architecture of Cornerstone3D 6.0: every viewport is of
a family of `BaseViewport`. It replaced the split
of 5.x between the legacy stack and volume viewport classes, CPU rendering, VTK
image rendering, VTK volume rendering, and segmentation overlays. The legacy
classes are gone in 6.0; the
[6.0 migration guide](../../../migration-guides/6x/index.md) says what replaces
each of their calls.

The old model worked, but the ownership boundaries were not clear enough.
Stack and volume viewports each had their own loading path, camera path,
properties path, actor path, and overlay path. CPU stack image rendering,
GPU image rendering, GPU volume rendering, and volume slice rendering solved
similar problems in different places. As features were added, behavior became
spread across viewport classes, mapper helpers, synchronizers, segmentation
display tools, and compatibility code.

That made common workflows harder than they needed to be:

- A stack image and a volume slice could represent the same plane but travel
  through different viewport APIs.
- Fusion overlays had to know whether the base viewport was stack-like,
  volume-like, CPU-backed, or VTK-backed.
- Segmentation labelmaps had separate paths for image actors, volume actors,
  and special overlay renderers.
- Camera fields were used both as user-facing navigation state and as renderer
  commands, which made ownership ambiguous.
- Adding a new render mode meant touching more viewport behavior than the
  renderer actually needed.

The architecture keeps the existing rendering power, but moves the ownership to a
smaller set of concepts.

## What Changed

The new shape is:

```text
logical data id
  -> DataProvider
  -> RenderPath
  -> ViewportDataBinding
  -> viewState + DisplaySetAppearance
  -> renderer command
```

The viewport owns navigation and binding order. The data provider owns logical
data lookup. A render path owns only the runtime implementation for one data
shape and internal render-path decision. A binding owns one mounted dataset in
the viewport.

For planar imaging, one `PlanarViewport` now shows the acquisition plane and
any reformat of a series, on the CPU or with VTK, as images or as slices cut
from their volume, behind the same clean API. The render path is inferred from dataset shape,
orientation, rendering configuration, and segmentation slice-rendering needs
instead of being passed by application code or hardwired into a separate stack
or volume viewport class.

## Source And Overlay Data

Every mounted dataset has a binding role:

- `source` is the active dataset that defines the view.
- `overlay` is drawn in the same view, aligned to the source.

`setDisplaySets()` makes the first entry the source by default and later
entries overlays. `addDisplaySet()` can explicitly add an overlay later. This
replaces a lot of the old "stack vs volume vs actor overlay" branching with
one binding model.

## Render Paths

Render paths are the rendering implementations. Planar render paths include CPU
image, CPU volume slice, VTK image, and VTK volume slice paths. Video, ECG, WSI,
and 3D viewports use the same controller pattern but provide their own render
paths and state models.

The important rule is that render paths do not own viewport navigation. They
receive state from the viewport and project it into renderer-specific commands.

## View State, Framing and Appearance

Three words name what a viewport keeps:

- The view state (`getViewState()`, `setViewState()`) is the navigation and
  the layout of the viewport in the terms of its family: the slice, the
  orientation, the anchors, the scale, the rotation and the flips.
- The framing (`getViewFraming()`, `setViewFraming()`, or
  `viewportProjection.getFraming()` and `withFraming()`) is the camera part
  of the view that another viewport can take: pan, zoom or scale, rotation,
  flips, and display area, measured against the fit. Setting a framing
  writes the view state.
- The appearance (`setDisplaySetAppearance()`, `resetDisplaySetAppearance()`)
  is the look of one display set in one viewport: VOI, opacity, colormap,
  blend mode, slab, interpolation, and visibility.
  `getDisplaySetAppearance()` gives what a caller set, and
  `getEffectiveDisplaySetAppearance()` what is drawn, the defaults of the
  data included.

This is what makes a CT source and PET overlay share the same view while still
having independent VOI, color, and opacity.

## Camera In Brief

The viewports prefer semantic state over durable VTK-style camera
fields. For planar, video, ECG, and WSI, the viewport state is the source of
truth and the runtime camera, canvas transform, media transform, signal
transform, or OpenLayers view is derived from it. The 3D viewport is
runtime-camera backed, but still participates in the projection service. The
legacy camera API (`getCamera`, `setCamera`) and the compatibility adapters of
5.x are gone in 6.0. The full camera contract is covered in the camera page.

<DocCardList items={useCurrentSidebarCategory().items}/>
