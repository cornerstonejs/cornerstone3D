---
id: annotations-and-segmentations
title: One API for annotations and segmentations
summary: Get an annotation, a segmentation or a segment as an object, and change its display everywhere or in one viewport with the same calls.
---

# One API for annotations and segmentations

## Why one API

In 5.x an annotation and a segment did the same jobs through different
functions. The style, eye and lock of an annotation took its UID and
applied in every viewport. The color and eye of a segment took a viewport
ID, a segmentation ID and a segment index, and its lock took no viewport.
A contour segmentation was half segmentation and half annotation: its
contours were annotations, drawn by the contour tool of the viewport's
tool group.

In 6.0 every finding is an object with the same calls. Get it once,
change its display everywhere or in one viewport, and lock it. A contour
segmentation is displayed like any other segmentation.

## Get the finding as an object

```ts
// An annotation, by its UID
annotation.get(lengthUID);

// A segmentation, by its ID, and its segment 1
segmentation.get('organs');
mask.segment(1);
```

On this page `length` is that annotation, `mask` the segmentation and
`kidney` its segment 1. A missing finding gives `undefined`. The object
also reads its finding, such as `length.toolName`, `length.label`,
`kidney.segmentUID` or `mask.activeSegmentIndex`, and its values, see
[Measurements and statistics](./7-measurements.md). These fields are
read-only. The state and segmentation functions still change the stored
data, with their checks and Undo.

## The same calls for both

```ts title="5.x"
// An annotation: by its UID, the same in every viewport
annotation.config.style.setAnnotationStyles(lengthUID, { color: 'yellow' });
annotation.visibility.setAnnotationVisibility(lengthUID, false);
annotation.locking.setAnnotationLocked(lengthUID, true);

// A segment: by viewport, segmentation and segment index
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
// Color
length.display.setStyle({ color: 'yellow' });
kidney.display.setStyle({ color: 'yellow' });

// Hide everywhere
length.display.setVisible(false);
kidney.display.setVisible(false);

// Lock against edits
length.lock();
kidney.lock();
```

The segmentation has the same calls: `mask.display.setVisible(false)`
hides all its segments, and `mask.lock()` protects them all. `unlock()`
lifts a lock.

## In one viewport

The `display.forViewport(viewport)` of a finding gives the same calls for
one viewport. In 5.x an annotation had no eye per viewport, and the color
and eye of a segment needed the viewport ID.

```ts
// Hide the kidney on the PET viewport only
kidney.display.forViewport(petViewport).setVisible(false);

// The color the reader sees there, for a legend
kidney.display.forViewport(petViewport).getColor();

// Follow the shared eye again
kidney.display.forViewport(petViewport).resetVisibility();
```

A closed eye hides a finding. It stays in the list of the viewport and
remains the edit target if it was one. The eye never shows a finding that
does not belong in the viewport by its [scope](./5-scope.md).

## Defaults of a kind

A default styles every finding of a kind, in the whole application or in
one viewport. `view` is the display of one viewport,
`context.forViewport(viewport)`.

```ts
// Every Length, in every viewport
annotation.setDefaultStyle('Length', { color: 'gold' });

// Every labelmap, in every viewport
segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.3 });

// Every labelmap in this viewport
view.setDefaultStyle('Labelmap', { fillAlpha: 0.5 });
```

A style set on one finding wins over these defaults. The full order is in
the [agent guide](../for-agents/6-display-layer.md#set-defaults-save-a-layout-and-reset-a-pane).

## Contour segmentations are segmentations

In 5.x the contours of a segmentation were drawn by the contour tool of
the viewport's tool group, which Cornerstone added there in passive mode.
A viewport in no tool group drew no contours, and disabling that tool hid
them, while labelmaps and surfaces still drew.

In 6.0 a contour segmentation draws like a labelmap or a surface: in
every planar viewport its scope admits, with or without a tool group. Its
eye hides it. A tool group adds only editing. Cornerstone still adds the
freehand contour tool in passive mode to the tool group of a viewport that
shows contours, so that they can be selected and edited there.

```ts
// Draw this segmentation as contours in this viewport
mask.display.forViewport(viewport).setRepresentation('Contour');

// Hide its contours in this viewport
mask.display.forViewport(viewport).setVisible(false);
```

A viewport draws one representation of a segmentation at a time. For a
filled mask with an outline, keep the labelmap and turn on its outline.

## The viewport object

The display of one viewport replaces the 5.x functions that took a
viewport ID.

```ts title="5.x"
segmentation.activeSegmentation.setActiveSegmentation(viewportId, 'organs');
segmentation.state.getSegmentationRepresentations(viewportId);
```

```ts
// The segmentation this viewport edits
view.configure({ activeSegmentationId: 'organs' });

// The rows of this viewport's segmentation panel
view.list('segmentation');

// Why one finding is or is not drawn here
view.inspect({ segmentationId: 'lesions' });
```

A row of `list` and the answer of `inspect` say whether the finding
belongs in the viewport (`eligible`), whether it is shown (`visible`),
whether it would be drawn on the current slice (`wouldDraw`), and why not
(`reason`), for example `hidden` or `scope`.

## The viewport chooses, the segmentation keeps the index

A viewport chooses the segmentation it edits. One that has not chosen yet
selects its only eligible segmentation by itself. With several, the
application chooses. The segmentation keeps its active segment index, so
every viewport that edits `organs` paints the same segment.

```ts
// Paint segment 2 in every viewport that edits organs
segmentation.segmentIndex.setActiveSegmentIndex('organs', 2);
```

Closing an eye never moves the brush to another segmentation. Painting a
hidden segmentation is refused until its eye opens.

## A preview belongs to the segmentation

In 5.x the brush tool held the preview, and accepting it needed the
element where the reader painted.

```ts title="5.x"
brush.acceptPreview(element);
brush.rejectPreview(element);
```

In 6.0 the preview belongs to the segmentation and its dimension group,
whether a brush or an algorithm made it. Every viewport that edits that
segmentation at that dimension group reaches it, also after the viewport
where it was painted has closed.

```ts
// Accept or reject the preview of the segmentation this viewport edits
segmentation.getPreview(viewport)?.accept();
segmentation.getPreview(viewport)?.reject();

// Undo reopens the preview; after Accept it also restores the old pixels
utilities.HistoryMemo.DefaultHistoryMemo.undo();
```

After Undo, call `getPreview` again: an old handle stays closed.
[Try Reject, Undo and Accept](pathname:///live-examples/viewportDisplay.html).

## Shortcuts belong to the application

In 5.x the Length tool bound Z and Y to undo and redo by itself. In 6.0 no
tool binds a key. Turn on the default set, or keep your own shortcut
manager.

```ts
// Undo, redo, accept (Enter), cancel (Escape), remove the last point
hotkeys.bind(viewerElement);
```
