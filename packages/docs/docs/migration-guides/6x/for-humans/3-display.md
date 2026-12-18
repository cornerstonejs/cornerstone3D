---
id: display
title: Measurements and masks
summary: Decide where a CT measurement appears, hide one segment on PET and keep hidden records in an export.
---

# Measurements and masks

A reader draws a length on CT. You have CT, PET and fusion panes open
at the same location and phase. A segmentation also covers the lesion.
Which panes should show each finding?

## Where a measurement appears

In a typical 5.x volume viewer the length could appear on all three
panes because they share a frame of reference and the measurement lies
on the displayed slice. In 6.0 a measurement that identifies its CT
source appears on CT and fusion by default. Fusion contains the CT
display set. The PET-only pane does not.

![CT and fusion show the CT length and the mask. PET alone shows only the mask.](./diagrams/scope.svg)

**Scope** determines which findings belong in a viewport. Annotations
such as lengths and standalone ROIs normally follow their source display
set. Segmentations, including contours and surfaces, can cross series.
Both respect the dimension group when the data identifies one.

If you want the 5.x PET/CT behavior, relax the source rule for the PET
pane and keep the phase check.

```ts title="6.0"
import { annotation, context, segmentation } from '@cornerstonejs/tools';

const pet = context.forViewport(petViewport);
pet.scope.configure({ annotation: { dimensionGroup: 'same' } });
```

The frame of reference and slice still have to match. A measurement
tied only to a specific image still requires that image. [Try sharing measurements across phases](pathname:///live-examples/viewportDisplay.html).

## Show a mask without adding it to each pane

In 5.x a viewport drew a segmentation only after you added a
representation to that viewport.

```ts title="5.x"
await segmentation.addSegmentationRepresentations(ctViewport.id, [
  { segmentationId: 'organs', type: SegmentationRepresentations.Labelmap },
]);
```

In 6.0 you add the data once. Every pane whose scope admits it draws it,
including a pane opened later, as the representation you added. Delete
the 5.x call. Set a default only where a pane should draw something else.

```ts title="6.0"
// This 3D pane draws the mask as a surface. Other panes keep the labelmap.
context
  .forViewport(threeDViewport)
  .configure({ defaultRepresentation: 'Surface' });
```

`init({ display: { defaultRepresentation } })` sets the default for every
pane at startup. A pane's own default wins over it, and `'auto'` gives a
pane the automatic choice back. A choice for one mask,
`mask.display.setRepresentation(type)`, wins over both. A 3D pane uploads
a labelmap volume only when you choose `'Labelmap'` for that pane or that
mask. See the [order of these choices](../for-agents/6-display-layer.md#choose-the-representation).

## Hide one segment in one pane

The kidney is segment 1 of `organs`. The reader wants to hide just that
segment on PET while keeping it visible on CT. In 5.x the visibility
and color functions each needed the viewport and the segment IDs.

```ts title="5.x"
import { annotation, segmentation } from '@cornerstonejs/tools';

const kidneyColor = segmentation.config.color.getSegmentIndexColor(
  petViewport.id,
  'organs',
  1
);
segmentation.config.visibility.setSegmentIndexVisibility(
  petViewport.id,
  { segmentationId: 'organs' },
  1,
  false
);
```

In 6.0 get the segment once. Its `display` holds the shared presentation.
`forViewport` gives you the presentation in one pane. The same object
can tell the legend which color the reader sees and close the eye.

```ts title="6.0"
const kidney = segmentation.get('organs')?.segment(1);
if (!kidney) throw new Error('Missing kidney segment');

const onPet = kidney.display.forViewport(petViewport);
const kidneyColor = onPet.getColor();
onPet.setVisible(false);
```

Use `onPet.resetVisibility()` to follow the shared eye again. Calling
`onPet.setVisible(true)` would instead leave a local choice in place.
The eye never adds a finding that the scope excludes.

## Hide a mask or leave it out of a pane

In 5.x, removing a representation took the mask out of one viewport.
If it was the active mask, another mask could become active.

```ts title="5.x"
segmentation.removeSegmentationRepresentation(ctViewport.id, {
  segmentationId: 'organs',
});
```

In 6.0 the mask appears wherever its scope allows, so decide what the
reader means. Hiding keeps the row and the brush target, and painting
is refused until the eye opens. Excluding takes the row out of this
pane only. If the mask was active, the pane has no target afterwards, so
choose the next one yourself.

```ts title="6.0"
const organs = segmentation.get('organs');
if (!organs) throw new Error('Missing organs');
const onCt = organs.display.forViewport(ctViewport);
onCt.setVisible(false); // hide: the row and the brush target stay

const ct = context.forViewport(ctViewport);
const target = { segmentationId: 'organs' };
ct.scope.exclude(target); // leave it out of this pane only
ct.configure({ activeSegmentationId: 'lesions' });
ct.scope.reset(target); // the usual rules decide again
```

## Export everything the reader measured

In 5.x passing an element to `getAnnotations` selected the frame of
reference. The result could include lengths that were hidden or on
other slices.

```ts title="5.x"
const lengths = annotation.state.getAnnotations('Length', ctViewport.element);
```

In 6.0 ask the store explicitly for the export. Ask the viewport for
its panel rows. Hiding a measurement can change a row's visibility
without changing the export.

```ts title="6.0"
const lengths = annotation.state.getAnnotations({
  toolName: 'Length',
  FrameOfReferenceUID: ctViewport.getFrameOfReferenceUID(),
});

const rows = context.forViewport(ctViewport).list('annotation');
```

`rows` contains eligible annotations of all tools in that viewport.
Use `row.visible` for visibility or `row.wouldDraw` for the current
slice. An export that filters on either can lose findings.

The [codemod report](../for-agents/index.md#read-the-report) flags calls
where it cannot tell whether a panel needs eligible items or an export
needs stored data. Test both with a hidden length and another on a
different slice.

Next, [edit one mask from multiple views](./4-editing.md).
