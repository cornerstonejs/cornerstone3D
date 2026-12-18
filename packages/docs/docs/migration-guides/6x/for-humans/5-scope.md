---
id: scope
title: Viewport scope
summary: The scope of each viewport decides which annotations and segmentations it shows. By default a measurement stays with its display set and a segmentation appears in the viewports of its frame of reference.
---

# Viewport scope

## The viewport class no longer decides

In 5.x the class of a viewport decided which measurements it showed. A
volume viewport drew every measurement of its frame of reference that lay
on its slice, including one drawn on another series. A stack viewport drew
only the measurements of the image on display. A segmentation appeared
only in the viewports it was added to, one call per viewport. So the
advice was "for the stack viewport do this, for the volume viewport do
that".

6.0 has one planar viewport for the acquisition plane, reformats and MPR.
With no class left to decide, the decision needed a rule of its own.

## What the audit found

Before choosing that rule, the Cornerstone team audited the workflows that
viewers build: current and prior, two dimension groups of one 4D series
side by side, segmentations and measurements on PET/CT, different display
sets of one frame of reference, adjudication and multi-reader work.

The audit found a large gap. Each kind of finding answered "does it show
here?" in its own way: a measurement by its frame of reference, a labelmap
or a surface by the viewports it was added to, a contour by both. Two
readers on one CT saw each other's measurements. Two viewports of one 4D
series showed the same dimension group. There was no rule per kind of
finding, for example to keep SUV measurements on the PET while the masks
cross to the CT, and no rule beyond the frame of reference.

## Each viewport has a scope

The answer is the scope of a viewport. `context.forViewport(viewport)`
returns the display of one viewport, called `view` on these pages. Its
`scope` holds the rules that decide which findings belong in that
viewport. The eye of a finding then decides whether it is shown there.

Every viewport starts with the same default scope:

| A finding                                                 | belongs in every viewport that shows |
| --------------------------------------------------------- | ------------------------------------ |
| a measurement or another annotation                       | its display set                      |
| a segmentation, drawn as a labelmap, contours or surfaces | its frame of reference               |

For 4D data both also need the same dimension group, and a finding never
appears in a viewport of another frame of reference.

![A length drawn on the CT shows on the CT and on the fusion, not on the PET. A segmentation made on the CT shows in all three viewports.](./diagrams/scope.svg)

So a length drawn on the CT appears on the CT and on a fusion that
contains the CT, and not on the PET alone. A segmentation appears in
every planar viewport of its frame of reference, the PET included,
resliced to the plane of each viewport, also in a viewport opened later.
This is what the community asked for: add a segmentation once and see it
everywhere it fits. A prior study keeps its findings to the viewports that
show it: its measurements by their display set, its segmentations by their
frame of reference, unless the two studies share one.
[See what appears where on PET/CT](pathname:///live-examples/petCtFusionScope.html).

## Change a scope

The scope is a setting of the viewport. Change it for the viewport that
needs something else, and leave the others alone.

```ts
// Let this PET viewport show the CT's measurements, same dimension group
view.scope.configure({ annotation: { dimensionGroup: 'same' } });

// Back to the scope the application started with
view.scope.reset();
```

The rules you pass for annotations or segmentations replace that kind's
rules, and the other kind keeps its own.

## A hanging protocol chooses the scope

A hanging protocol lays out the viewports, so it is the natural place to
choose each scope. For example, a layout that compares two MR series of
one frame of reference can keep each mask on its own series.

```ts
// Each segmentation only on the series it was made from
view.scope.configure({
  segmentation: { displaySet: 'same', dimensionGroup: 'same' },
});
```

To start every viewport with other rules, give them once to the `init` of
`@cornerstonejs/tools`.

```ts
// The scope every viewport starts with
init({ display: { scope: { annotation: { dimensionGroup: 'same' } } } });
```

## Add a key of your application

The display set and the dimension group are built in. An application can
add a key of its own, such as the cardiac phase of a dimension group.

```ts
// cardiacPhaseOf is the application's: 'systole' or 'diastole' for a place
display.addScopeKey('cardiacPhase', cardiacPhaseOf);

// Lengths of this display set, drawn in the same cardiac phase
view.scope.configure({
  annotation: { displaySet: 'same', cardiacPhase: 'same' },
});
```

Cornerstone asks the function about the finding and about the viewport,
and shows the finding where both answers are equal. A key can also
compare the two places itself, or test the stored finding, for example
who drew it. [Try custom scope rules](pathname:///live-examples/customScopeRules.html),
and see [Add application rules](../for-agents/6-display-layer.md#add-application-rules)
for the types.

## Readings of several readers

Multi-reader work and adjudication also need to know whose work a
viewport shows. Each finding belongs to one collection, chosen when it is
added, `default` when none is named. A viewport lists the collections it
shows, each to view or to edit.

```ts
// An adjudication viewport: both readings to view, the consensus to edit
view.configure({
  collections: { alice: 'view', bob: 'view', consensus: 'edit' },
});
```

See [One collection is enough for most applications](../for-agents/6-display-layer.md#one-collection-is-enough-for-most-applications).

## What a viewport draws a segmentation as

In 5.x the call that added a segmentation to a viewport also chose how it
was drawn.

```ts title="5.x"
// One call per viewport, each with its representation
segmentation.addSegmentationRepresentations(viewportId, [
  { segmentationId: 'organs', type: SegmentationRepresentations.Labelmap },
]);
```

In 6.0 the segmentation is added once. Every planar viewport whose scope
admits it draws it, as the representation it came with. Delete the calls
per viewport.

```ts
// Add once: every planar viewport of its frame of reference draws it
segmentation.addSegmentations([{ segmentationId: 'organs', representation }]);
```

A viewport that should draw something else gets a default of its own. A
3D viewport, with or without an image, draws a segmentation that came as
a surface by itself, and one that came as a labelmap or as contours only
when you choose how. The PolySeg add-on computes a surface that the data
does not have.

```ts
// This 3D viewport draws every segmentation as a surface
view.configure({ defaultRepresentation: 'Surface' });

// Follow the application default again
view.resetDefaultRepresentation();
```

The application default is set once, at startup, for each type of
viewport. A type you leave out draws each segmentation as it came.

```ts
// Planar viewports draw contours, 3D viewports draw surfaces
init({
  display: {
    defaultRepresentation: { planar: 'Contour', volume3d: 'Surface' },
  },
});
```

The value for 3D viewports is your choice for all of them: `'Surface'`
converts each labelmap and set of contours with PolySeg, and `'Labelmap'`
uploads a labelmap volume. One value without a type, such as
`defaultRepresentation: 'Contour'`, applies to every viewport, but a 3D
viewport skips `'Labelmap'` and `'Contour'`: that is a preference for
planar viewports. A choice for one segmentation, as in
[One API for annotations and segmentations](./6-annotations-and-segmentations.md),
wins over both defaults. The full order is in
[Choose the representation](../for-agents/6-display-layer.md#choose-the-representation).
