---
id: display
title: Measurements and masks
summary: Decide where a CT measurement appears, hide one segment on PET, keep hidden records in an export and use the same calls for annotations and segments.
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
tied only to a specific image still requires that image. [Try sharing measurements across phases](pathname:///live-examples/viewportDisplay.html). [See what appears where on PET/CT](pathname:///live-examples/petCtFusionScope.html).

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
Contours draw like labelmaps and surfaces, with or without a tool group.
In 5.x a pane drew them only through the contour tool of its tool group,
so disabling that tool hid them. In 6.0 close the eye instead.

```ts title="6.0"
// This 3D pane draws the mask as a surface. Other panes keep the labelmap.
context
  .forViewport(threeDViewport)
  .configure({ defaultRepresentation: 'Surface' });
```

`init({ display: { defaultRepresentation } })` sets the default for every
pane at startup. A pane's own default wins over it, and `'auto'` gives a
pane the automatic choice back. `view.resetDefaultRepresentation()` makes
the pane follow the startup default again. A choice for one mask,
`mask.display.setRepresentation(type)`, wins over both. A 3D pane skips an
application default of `'Labelmap'` or `'Contour'`, because it is a
preference for planar panes, and selects automatically. It uploads a
labelmap volume only when you choose `'Labelmap'` for that pane or that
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

## Get the finding or the pane, then act on it

### Style, hide and lock

In 5.x an annotation and a segment had different functions for the same
job. Two of the segment functions also needed a viewport ID.

```ts title="5.x"
annotation.config.style.setAnnotationStyles(lengthUID, { color: 'yellow' });
annotation.visibility.setAnnotationVisibility(lengthUID, false);
annotation.locking.setAnnotationLocked(lengthUID, true);

segmentation.config.color.setSegmentIndexColor(
  ctViewport.id,
  'organs',
  1,
  [255, 255, 0, 255]
);
segmentation.config.visibility.setSegmentIndexVisibility(
  ctViewport.id,
  { segmentationId: 'organs' },
  1,
  false
);
segmentation.segmentLocking.setSegmentIndexLocked('organs', 1, true);
```

In 6.0 you get the finding as an object and make the same calls on it.
`annotation.get(uid)` returns an annotation, `segmentation.get(id)` a
segmentation, and its `segment(index)` one segment.

```ts title="6.0"
function styleHideAndLock(lengthUID: string) {
  const length = annotation.get(lengthUID);
  const kidney = segmentation.get('organs')?.segment(1);
  if (!length || !kidney) return;

  length.display.setStyle({ color: 'yellow' });
  kidney.display.setStyle({ color: 'yellow' });
  length.display.setVisible(false);
  kidney.display.setVisible(false);
  length.lock();
  kidney.lock();
}
```

`display` and `display.forViewport(viewport)` work as in
[Hide one segment in one pane](#hide-one-segment-in-one-pane). A default
for every finding of a kind is one call too:
`annotation.setDefaultStyle('Length', style)` or
`segmentation.setDefaultStyle('Labelmap', style)`.

### Read a finding

In 5.x you read a length from `data.cachedStats`, keyed by a target ID.
In 6.0 the same objects read their label and IDs, the values an
annotation measured and the statistics of a segment.

```ts title="6.0"
async function report(lengthUID: string) {
  const length = annotation.get(lengthUID);
  const kidney = segmentation.get('organs')?.segment(1);
  if (!length || !kidney) return;

  console.log(length.toolName, length.label, kidney.segmentUID, kidney.label);
  for (const result of length.getMeasurements({ viewport: ctViewport })) {
    if (result.toolName === 'Length') console.log(result.length, result.unit);
  }
  const stats = await kidney.computeStatistics({ viewport: ctViewport });
  console.log(stats?.volume?.value, stats?.volume?.unit);
}
```

### Configure and inspect one pane

In 5.x each setting and list of a pane was its own function that took
the viewport ID.

```ts title="5.x"
segmentation.activeSegmentation.setActiveSegmentation(ctViewport.id, 'organs');
segmentation.config.style.setRenderInactiveSegmentations(ctViewport.id, false);
const masks = segmentation.state.getSegmentationRepresentations(ctViewport.id);
```

In 6.0 `context.forViewport(viewport)` gives you one object for the
pane. `configure` changes its settings and `scope` decides what belongs
in it, as in [Where a measurement appears](#where-a-measurement-appears).
`list` gives the rows of its panel, and `inspect` tells why one finding
is or is not shown.

```ts title="6.0"
const view = context.forViewport(ctViewport);
view.configure({
  activeSegmentationId: 'organs',
  renderInactiveSegmentations: false,
});
const masks = view.list('segmentation');
const lesions = view.inspect({ segmentationId: 'lesions' });
if (lesions && !lesions.visible) console.log(lesions.reason);
```

Next, [edit one mask from multiple views](./4-editing.md).
