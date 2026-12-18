---
id: annotations-and-segmentations
title: One API for annotations and segmentations
summary: Work with annotations, segmentations, and segments through one consistent object API—everywhere or in a single viewport.
---

# One API for annotations and segmentations

In 5.x, annotations and segments had completely separate APIs: annotation
visibility and styles applied globally by UID, while segment color and
visibility required a `viewportId`, `segmentationId`, and `segmentIndex`, and
contour segmentations depended on a tool group just to draw.

In 6.0, every finding is a live object with the same calls for styling,
visibility, and locking—globally or per viewport.

## Get a finding object

```ts
// Get an annotation by its UID
annotation.get(lengthUID);

// Get a segmentation by its id, and segment 1 inside it
segmentation.get('organs');
mask.segment(1);
```

Below, `length` is that annotation, `mask` is the segmentation, and `kidney` is
segment 1 (`undefined` if missing). Each object also exposes read-only fields
(`length.toolName`, `length.label`, `kidney.segmentUID`,
`mask.activeSegmentIndex`) while stored mutations continue to go through the
state functions with undo support.

## Same calls for annotations and segments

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
// Set color everywhere
length.display.setStyle({ color: 'yellow' });
kidney.display.setStyle({ color: 'yellow' });

// Hide everywhere
length.display.setVisible(false);
kidney.display.setVisible(false);

// Lock against edits (unlock() lifts the lock)
length.lock();
kidney.lock();
```

`mask.display.setVisible(false)` and `mask.lock()` apply to all segments of a
segmentation at once.

## Override in one viewport

Every finding supports `display.forViewport(viewport)` for per-viewport style
and visibility—including annotations, which had no per-viewport eye in 5.x.

```ts
// Hide the kidney only in the PET viewport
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
// Default style for all Length annotations
annotation.setDefaultStyle('Length', { color: 'gold' });

// Default style for all labelmaps app-wide
segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.3 });

// Default labelmap style in this viewport only
view.setDefaultStyle('Labelmap', { fillAlpha: 0.5 });
```

## Contour segmentations behave like any segmentation

A segmentation drawn as contours now behaves **exactly** like a labelmap or a
surface: it draws in every viewport its scope allows, **with or without a tool
group**, and its appearance comes **only from the display styles**. Tool groups
are only needed for interactive editing.

```ts
// Render this segmentation as contours in this viewport
mask.display.forViewport(viewport).setRepresentation('Contour');

// Hide it in this viewport
mask.display.forViewport(viewport).setVisible(false);
```

Each viewport renders one representation of a segmentation at a time (for a
filled mask with a border, keep `'Labelmap'` with outline rendering enabled).

A contour segmentation takes its look from the display styles, as a
labelmap does, never from the contour tool. In 5.x the tool's settings,
such as the `fillOpacity` of the freehand contour tool, changed how the
contours looked, so two tool groups could draw one segment differently.
Now every viewport draws it the same.

```ts
// Every contour segmentation, in every viewport
segmentation.setDefaultStyle('Contour', { fillAlpha: 0.2 });

// A contour of one point, such as an RTSTRUCT marker, as a cross
mask.display.setStyle({ renderOnePointAsCrosshairs: true }, 'Contour');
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

Finally, tools no longer bind keyboard shortcuts on their own; opt in once if
you want Cornerstone's defaults:

```ts
// Bind default undo, redo, accept, cancel, and remove-point
hotkeys.bind(viewerElement);
```
