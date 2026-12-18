---
id: index
title: For humans
summary: Compare the 5.x and 6.0 APIs for a CT viewer, from switching planes to deciding where a measurement appears.
---

# For humans

A reader scrolls through a CT, stops on a lesion and clicks **Sagittal**.
What should your button do?

In 5.x, if you started with a stack viewport, switching planes meant
converting it to a volume viewport. The helper returned a replacement
viewport. Code holding the original object had to get the new one.

```ts title="5.x"
import { Enums, utilities } from '@cornerstonejs/core';

const sagittal = await utilities.convertStackToVolumeViewport({
  viewport: stackViewport,
  options: { orientation: Enums.OrientationAxis.SAGITTAL },
});
```

In 6.0 the same **planar viewport** handles both views. Once it has a
series with suitable geometry, the button changes the plane in place.

```ts title="6.0"
import { Enums } from '@cornerstonejs/core';

viewport.setOrientation(Enums.OrientationAxis.SAGITTAL);
```

![The 5.x stack workflow replaces the viewport. The 6.0 workflow keeps one viewport and changes its plane.](./diagrams/planes.svg)

[Try it on a CT](pathname:///live-examples/basicPlanar.html). Load the full
series, scroll to a landmark and change the plane. The same viewport keeps
the selected location. A 3D rendering of the whole volume still has a
dedicated viewport.

## Inside the viewer

Each page compares the same task in 5.x and 6.0. The snippets for a
version share their imports and variables within that page.

1. **[Open a series and change planes](./1-viewports.md)** — Register a
   series once and show it in two panes. Replace two slice listeners with one.
2. **[Control the image and compare phases](./2-rendering.md)** — Change
   the PET window without moving the CT, keep a reference phase still
   during playback, [copy the view to a pane of another size](./2-rendering.md#view-state-vs-framing)
   and see what changed in GPU memory.
3. **[Show measurements and masks](./3-display.md)** — Decide whether a CT
   length appears on PET, hide one segment in one pane, export hidden
   measurements and [use the same calls for annotations and segments](./3-display.md#get-the-finding-or-the-pane-then-act-on-it).
4. **[Edit a segmentation](./4-editing.md)** — Choose a brush target,
   inspect a preview from another plane and undo a rejection. See what
   smooth outlines and faster PolySeg conversions change.

## Start the migration

The [codemods](../index.md#run-the-codemods) can update calls throughout a
viewer. Use the examples here to decide what the reader should see when
the report asks for a choice. The [agent workflow](../for-agents/index.md)
covers the patch, individual API replacements and checks to run before
shipping.
