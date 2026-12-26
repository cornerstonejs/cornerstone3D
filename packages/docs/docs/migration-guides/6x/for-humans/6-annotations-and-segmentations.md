---
id: annotations-and-segmentations
title: One API for annotations and segmentations
summary: Work with annotations, labelmap segmentations, contour segmentations, and individual segments through one consistent object API—everywhere or in a single viewport.
---

# One API for annotations and segmentations

In 5.x, annotations, labelmaps, contours, and segments each had separate APIs:
annotation visibility and styles applied globally by UID, segment color and
visibility required a `viewportId`, `segmentationId`, and `segmentIndex`, and
contour segmentations depended on a tool group just to draw.

In 6.0, **every finding**—an annotation, a labelmap segmentation, a contour
segmentation, or a single segment—is a live object with the exact same
`.display` and locking calls, globally or in one viewport.

## Get any finding as an object

```ts
// An annotation (for example, a Length)
annotation.get(lengthUID);

// A labelmap segmentation, and one segment inside it
segmentation.get('organs');
organs.segment(1);

// A contour segmentation
segmentation.get('tumorContours');
```

Below, `length` is that `Length` annotation, `organs` is the labelmap
segmentation, `contours` is the contour segmentation, and `kidney` is segment 1
of `organs` (`undefined` if missing). Each object also exposes read-only fields
(`length.toolName`, `length.label`, `kidney.segmentUID`,
`organs.activeSegmentIndex`).

Changes to the data itself go through commands: `segmentation.updateSegment`
for a label, [`segmentation.modifySegment`](./10-edit-segments.md) for voxels and
`annotation.state.updateAnnotationData` for a drawing. They check locks and work
with [undo](./11-undo-and-previews.md).

## Same calls for annotations, labelmaps, contours, and segments

```ts title="5.x"
// Annotations: global by UID
annotation.config.style.setAnnotationStyles(lengthUID, {
  color: 'yellow',
});
annotation.visibility.setAnnotationVisibility(lengthUID, false);
annotation.locking.setAnnotationLocked(lengthUID, true);

// Segments: separate color, visibility, and locking APIs
segmentation.config.color.setSegmentIndexColor(
  viewportId,
  'organs',
  1,
  [255, 255, 0, 255]
);
segmentation.config.visibility.setSegmentIndexVisibility(
  viewportId,
  { segmentationId: 'organs' },
  1,
  false
);
segmentation.segmentLocking.setSegmentIndexLocked('organs', 1, true);
```

```ts
// Style and color: same .display API for all four
length.display.setStyle({ color: 'yellow', lineWidth: 2 });
organs.display.setStyle({ fillAlpha: 0.4, renderOutline: true });
contours.display.setStyle({
  color: 'yellow',
  fillAlpha: 0.2,
  outlineWidth: 2,
});
kidney.display.setStyle({ color: 'yellow' });

// Hide any of them everywhere with the same call
length.display.setVisible(false);
organs.display.setVisible(false);
contours.display.setVisible(false);
kidney.display.setVisible(false);

// Lock any of them against edits (unlock() lifts the lock)
length.lock();
organs.lock();
contours.lock();
kidney.lock();
```

On a segmentation (`organs` or `contours`), `display.setVisible(false)` and
`lock()` apply to all of its segments at once.

## Override in one viewport

Every finding—annotations, labelmaps, contours, and segments—supports
`display.forViewport(viewport)` for per-viewport style, color, and visibility
(in 5.x, annotations had no per-viewport eye).

```ts
// Hide a Length, contours, or one segment on PET only
length.display.forViewport(petViewport).setVisible(false);
contours.display.forViewport(petViewport).setVisible(false);
kidney.display.forViewport(petViewport).setVisible(false);

// Read the effective color drawn there (for example, in a legend)
kidney.display.forViewport(petViewport).getColor();

// Follow the shared visibility eye again
kidney.display.forViewport(petViewport).resetVisibility();
```

Hiding a finding keeps it eligible and preserves it as the edit target, and an
open eye never overrides a viewport's scope.

## Default styles by kind

Set shared defaults app-wide or per viewport (`view` is
`context.forViewport(viewport)`). Per-finding styles always win over defaults.

```ts
// Defaults for Length annotations, labelmaps, and contours
annotation.setDefaultStyle('Length', { color: 'gold' });
segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.3 });
segmentation.setDefaultStyle('Contour', {
  fillAlpha: 0.2,
  outlineWidth: 2,
});

// Override labelmap style in this viewport only
view.setDefaultStyle('Labelmap', { fillAlpha: 0.5 });
```

## Contour segmentations behave like any segmentation

A segmentation drawn as contours behaves **exactly** like any other
segmentation: it draws in every viewport its scope allows, **with or without a
tool group**, and its look—**fill, outline, line width, and color**—comes **only
from these display styles**, never from a contour tool's settings. Tool groups
add interactive editing only.

```ts
// Render this segmentation as contours in this viewport
organs.display.forViewport(viewport).setRepresentation('Contour');

// Style its contours in this viewport through .display
organs.display
  .forViewport(viewport)
  .setStyle({ fillAlpha: 0.2, outlineWidth: 2 });
```

Each viewport renders one representation of a segmentation at a time (for a
filled mask with a border, keep `'Labelmap'` with outline rendering enabled).

In 5.x the contour tool's settings, such as its `fillOpacity`, changed
the look, so two tool groups could draw one segment differently. Now every
viewport draws it the same.

```ts
// Every contour segmentation, in every viewport
segmentation.setDefaultStyle('Contour', { fillAlpha: 0.2 });

// A contour of one point, such as an RTSTRUCT marker, as a cross
organs.display.setStyle({ renderOnePointAsCrosshairs: true }, 'Contour');
```

Two things stay as in 5.x. A contour drawn with the spline or livewire
contour tool needs that tool registered with `addTool`, or it is drawn
nowhere and `view.inspect()` says `reason: 'tool'`. Imported RTSTRUCT
contours need nothing. And a contour shows on its own slice only, also in
a thick slab or a MIP view, where a labelmap follows the slab.

## Active editing, listing, and previews

The viewport display controller replaces the 5.x functions that took a
`viewportId`:

```ts
// Choose which segmentation this viewport edits
view.configure({ activeSegmentationId: 'organs' });

// List segmentations for this viewport's panel
view.list('segmentation');

// Inspect why one segmentation is or is not shown here
view.inspect({ segmentationId: 'lesions' });
```

A viewport with only one eligible segmentation activates it automatically; the
segmentation itself owns `activeSegmentIndex` so every viewport editing
`organs` paints the same segment:

```ts
// Paint segment 2 across every viewport editing organs
segmentation.segmentIndex.setActiveSegmentIndex('organs', 2);
```

Previews now belong to the segmentation and its dimension group rather than the
brush tool element, so any viewport editing that segmentation can accept or
reject them—even if the original viewport closed:

```ts
// Accept or reject the active segmentation preview
segmentation.getPreview(viewport)?.accept();
segmentation.getPreview(viewport)?.reject();

// Undo reopens a preview or restores accepted pixels
utilities.HistoryMemo.DefaultHistoryMemo.undo();
```

Call `getPreview` again after `undo()` because the previous handle closes.
[Undo and previews](./11-undo-and-previews.md) explains which actions take a step.

Finally, tools no longer bind keyboard shortcuts on their own; opt in once if
you want Cornerstone's defaults:

```ts
// Bind default undo, redo, accept, cancel, and remove-point
hotkeys.bind(viewerElement);
```
