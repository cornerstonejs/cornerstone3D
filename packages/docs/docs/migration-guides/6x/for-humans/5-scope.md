---
id: scope
title: Viewport scope
summary: Each viewport's scope decides which annotations and segmentations appear in it, and each viewport or app sets its default segmentation representation.
---

# Viewport scope

## Explicit rules instead of viewport classes

In 5.x, visibility depended on viewport type: stack viewports showed annotations
only for the current image, volume viewports showed every annotation in the
frame of reference, and segmentations had to be added manually to every viewport
id.

With one planar viewport in 6.0, Cornerstone audited real clinical layouts—prior
vs. current studies, 4D comparisons, PET/CT fusion, and multi-reader
adjudication—and replaced those ad-hoc behaviors with **viewport scope**.

## Default scope

`context.forViewport(viewport)` returns a viewport's display controller (shown
as `view` below). Its `scope` decides which findings belong in that viewport;
each finding's visibility eye then controls whether it is shown.

| Finding                                        | Shown by default in viewports matching |
| ---------------------------------------------- | -------------------------------------- |
| Annotation or measurement                      | Same **display set**                   |
| Segmentation (labelmap, contours, or surfaces) | Same **frame of reference**            |

For 4D data, both also require the same dimension group. Findings never cross
between different frames of reference.

![A length drawn on the CT shows on the CT and on the fusion, not on the PET. A segmentation made on the CT shows in all three viewports.](./diagrams/scope.svg)

A length drawn on CT appears on CT and CT/PET fusion, not on PET alone. A
segmentation added once appears automatically in every planar viewport sharing
its frame of reference—including PET and viewports opened later—resliced to each
viewport's plane.

## Configure scope per viewport or app-wide

Override scope on any viewport (for example, from a hanging protocol) without
affecting other viewports. Passing rules for `annotation` or `segmentation`
replaces only that kind's rules.

```ts
// Show CT measurements on PET for the same dimension group
view.scope.configure({
  annotation: { dimensionGroup: 'same' },
});

// Restore the application's starting scope
view.scope.reset();
```

```ts
// Keep each segmentation on the display set it was created from
view.scope.configure({
  segmentation: { displaySet: 'same', dimensionGroup: 'same' },
});
```

Set application-wide defaults once at startup:

```ts
// Start every viewport with custom default scope rules
init({
  display: { scope: { annotation: { dimensionGroup: 'same' } } },
});
```

## Custom scope keys and multi-reader collections

Applications can register domain keys alongside `displaySet` and
`dimensionGroup`:

```ts
// Register an application key (for example, cardiac phase)
display.addScopeKey('cardiacPhase', cardiacPhaseOf);

// Show annotations matching both display set and cardiac phase
view.scope.configure({
  annotation: { displaySet: 'same', cardiacPhase: 'same' },
});
```

For multi-reader or adjudication layouts, findings belong to a named
**collection** (`default` if omitted), and each viewport picks which collections
are read-only (`'view'`) or editable (`'edit'`):

```ts
// Adjudication pane: view two readers, edit the consensus
view.configure({
  collections: {
    alice: 'view',
    bob: 'view',
    consensus: 'edit',
  },
});
```

## Default segmentation representation

In 5.x, you wired each segmentation into every viewport individually:

```ts title="5.x"
// Repeat per viewport and choose the representation each time
segmentation.addSegmentationRepresentations(viewportId, [
  {
    segmentationId: 'organs',
    type: SegmentationRepresentations.Labelmap,
  },
]);
```

In 6.0, add the segmentation once. Every eligible planar viewport draws it using
its source representation (`'source'`, the type the data came with). A 3D
viewport shows segmentations as **surfaces only**: a segmentation that arrives
as a surface draws automatically, a labelmap or contour needs `'Surface'` chosen
(PolySeg converts it on demand), and `'Labelmap'` is refused in 3D.

```ts
// Add once; every eligible planar viewport draws it
segmentation.addSegmentations([{ segmentationId: 'organs', representation }]);
```

In a thick slab or a MIP view a labelmap shows across the slab, while
contours show only on their own slice, as in 5.x.

Set application defaults per viewport type at startup, or override a single
viewport:

```ts
// Source type on planar viewports; surfaces in 3D
init({
  display: {
    defaultRepresentation: {
      planar: 'source',
      volume3d: 'Surface',
    },
  },
});
```

```ts
// Draw all segmentations as surfaces in this 3D viewport
view.configure({ defaultRepresentation: 'Surface' });

// Follow the application default again
view.resetDefaultRepresentation();
```

A representation chosen on an individual segmentation wins over both the
viewport default and the application default.
