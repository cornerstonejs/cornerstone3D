---
id: config
title: Styles and colors
summary: Configure segmentation styles, colors, visibility and highlights per viewport.
---

# Segmentation styles and colors

Use `display` for all viewports and `display.forViewport` for one viewport.
Here the shared labelmap opacity is 35%. One lesion is blue and outlined
more strongly on the comparison pane.

```ts
import { display } from '@cornerstonejs/tools';

const view = display.forViewport(viewport);
const liver = { segmentationId: 'liver' };
const lesion = { ...liver, segmentIndex: 2 };

display.setStyle('Labelmap', { fillAlpha: 0.35 });
view.setStyle(lesion, { color: [75, 145, 242] });
view.setStyle(lesion, { outlineWidth: 3 }, 'Labelmap');
const labelmapStyle = view.getStyle(lesion, 'Labelmap');
```

A representation name sets defaults for a representation. A target
selects a collection, a segmentation or a single segment. Supply a third
argument for settings specific to one representation of that target.

## Style hierarchy

Cornerstone starts from the representation defaults. It applies shared
settings, then viewport settings. At each level it applies representation
settings first, followed by collection, segmentation and segment settings
in that order. A target's representation-specific settings override that
target's general settings for the same property.

```ts
view.setStyle(liver, { renderOutline: true }, 'Contour');
view.setStyle(lesion, null, 'Labelmap');
view.setHighlight(lesion, { fillAlpha: 0.9 });
view.setHighlight(lesion, null);
```

Use `null` to remove a style. Use `view.resetStyles()` to reset all local
styles and keep visibility and scope. Highlights are temporary. They are
excluded from `getStyle` and presentation snapshots.

## Color management

For a persistent color on a segment use `segmentation.updateSegment`.
The view can override it for comparison. Read `view.getSegmentColor(lesion)`
for the resolved color and `display.defaultSegmentColor(2)` for the default
at index 2. When importing a palette, give each segment its color in
[the segmentation input](./state.md).

## Visibility and inactive segmentations

```ts
view.setVisible(liver, false);
view.setVisible(liver, null);
view.configure({ renderInactiveSegmentations: false });
```

Hiding the parent leaves segment eyes intact. Disabling inactive
segmentations suppresses inactive labelmaps and contours. Inspect
`view.list('segment')` for the rows that belong in the panel and
`view.inspect(lesion)?.reason` to explain a hidden item. See
[active segmentation](./active.md) and [locking](./locking.md).
