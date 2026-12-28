---
id: config
title: Styles and colors
summary: Configure segmentation styles, colors, visibility and highlights per viewport.
---

# Segmentation styles and colors

Choose a default for present and future segmentations. Change an
individual segment for one viewport using its live display.

```ts
import { context, display, segmentation } from '@cornerstonejs/tools';

const view = context.forViewport(viewport);
const liver = segmentation.get('liver');
const lesion = liver?.segment(2);
if (!liver || !lesion) throw new Error('Load the segmentation first');

segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.35 });
view.setDefaultStyle('Labelmap', { renderOutline: true });
const local = lesion.display.forViewport(viewport);
local.setStyle({ color: [75, 145, 242] });
local.setStyle({ outlineWidth: 3 }, 'Labelmap');
const labelmapStyle = local.getStyle('Labelmap');
```

## Style hierarchy

A patch changes only the supplied fields. Each segment's local override
wins over its shared choice. A stored segment color takes precedence
over broader segmentation and viewport defaults. An item can specify
a property for a particular representation. That choice takes precedence
over its general style at the same level.

```ts
liver.display.setStyle({ renderOutline: true }, 'Contour');
local.resetStyle('outlineWidth', 'Labelmap');
local.setHighlight({ fillAlpha: 0.9 });
local.setHighlight(null);
```

Use `local.resetStyle()` to remove all local style choices on this segment.
Use `view.resetStyles()` to clear all local styles and keep visibility and
scope. Temporary highlights stay out of `getStyle()` and saved layouts.

## Color management

Use `local.getColor()` for the effective swatch and
`display.defaultSegmentColor(2)` for the fallback at index 2.
A display override is not data: Undo does not record it. An export that
reads `segment.display.getColor()` writes the shared display color if one
is set, else the stored color, else the palette color. A color set for
one viewport is not part of it. To change the stored color, update the
data. This is always one undo step, so use it for a choice of the user. Give
the colors that you load to `addSegmentations`, which takes no step.

```ts
const target = { segmentationId: 'liver', segmentIndex: 2 };
const changed = segmentation.updateSegment(
  target,
  { color: [38, 219, 180] },
  { viewport }
);
if (changed) local.resetStyle('color');
```

Keep shared palettes in the application. On import, give each segment its
stored color in [the segmentation input](./state.md).

## Visibility and inactive segmentations

```ts
const mask = liver.display.forViewport(viewport);
mask.setVisible(false);
mask.resetVisibility();
view.configure({ renderInactiveSegmentations: false });
```

Hiding a parent preserves its children's eyes. Disabling inactive
segmentations suppresses inactive labelmaps and contours. Choose the
active segmentation explicitly. Read `view.list('segment')` for panel
rows and `view.inspect(target)?.reason` to explain a hidden item.
See [active segmentation](./active.md) and [locking](./locking.md).
