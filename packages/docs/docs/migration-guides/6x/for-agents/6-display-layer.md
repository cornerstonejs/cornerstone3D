---
id: viewport-display
title: Annotations, segmentations and viewport display
summary: Choose which findings appear, keep two phases independent and edit a segmentation from more than one pane.
---

# Annotations, segmentations and viewport display

Review the [codemod report](./index.md#read-the-report) before changing
scope or edit targets. The human pages on [viewport scope](../for-humans/5-scope.md)
and [one API for annotations and segmentations](../for-humans/6-annotations-and-segmentations.md)
explain the choices that affect readers. Use the sections below to implement them.

A typical viewer needs no collection or scope setup. Register data once.
Cornerstone chooses compatible viewports as their contents change.

```ts
import {
  annotation,
  batch,
  collections,
  context,
  display,
  Enums,
  hotkeys,
  init as initTools,
  segmentation,
  setReadOnly,
  unload,
  type LiveSegment,
} from '@cornerstonejs/tools';
import { cache, utilities, type Types as CoreTypes } from '@cornerstonejs/core';

const left = context.forViewport(leftViewport);
const right = context.forViewport(rightViewport);
const liver = { segmentationId: 'liver' };
const lesion = { ...liver, segmentIndex: 2 };

// The labelmap images have already been derived from the source images.
segmentation.addSegmentations([
  {
    ...liver,
    segments: { 2: { label: 'Lesion', color: [38, 219, 180] } },
    activeSegmentIndex: 2,
    representation: {
      type: Enums.SegmentationRepresentations.Labelmap,
      data: { imageIds: labelmapImageIds, referencedImageIds: sourceImageIds },
    },
  },
]);

const liverHandle = segmentation.get(liver.segmentationId);
const lesionHandle = liverHandle?.segment(2);
if (!liverHandle || !lesionHandle) throw new Error('Mask import failed');

lesionHandle.display.forViewport(rightViewport).setVisible(false);
left.setDefaultStyle('Labelmap', { fillAlpha: 0.35 });
```

The stored data still includes segment 2. Its eye is closed on the right.
The left pane uses a translucent fill. The next examples use these same
two live viewports. Each example shows a separate choice an app can make.

| Task                                                        | Start here                                                                                                     |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Count or export all stored annotations that match a query   | `annotation.state.getAnnotations(query)`                                                                       |
| Offer an action on the active viewport                      | `context.forViewport(viewport)`                                                                                |
| Set a shared eye, style or representation                   | `item.display`                                                                                                 |
| Change this item in one viewport                            | `item.display.forViewport(viewport)`                                                                           |
| Register a scope key or inspect a record without a viewport | `display`                                                                                                      |
| Lock or edit the data                                       | `annotation.get(uid)` or `segmentation.get(id)` for locks, the state and segmentation functions for data edits |
| Read an item's IDs, label, results or statistics            | [The live handle](#read-an-item-and-its-measurements)                                                          |
| Upgrade from 5.x                                            | [Changed behavior and replacement calls](./7-display-migration.md)                                             |

## Choose what travels between panes

**A change from 5.x affects PET/CT.** A volume viewport in 5.x could
draw a CT Length on a PET slice in the same frame of reference. By default,
6.0 shows that Length on the CT and on a fusion pane that includes the CT.
It excludes the PET-only pane when the sources are distinct. A compatible
segmentation can still cross series.

| Source category | Built-in rule                                    | Applies to                                                                      |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------- |
| `annotation`    | `{ displaySet: 'same', dimensionGroup: 'same' }` | Length, ROI, text and other standalone annotations                              |
| `segmentation`  | `{ dimensionGroup: 'same' }`                     | Labelmaps, segmentation contours and surfaces with available source information |

A frame mismatch prevents display. Source rules can narrow this set. A
source rule alone cannot align different frames, transform an image or put
an off-slice drawing onto the current slice. All configured source rules
must match **one** layer in a fusion pane.

To compare CT measurements on a PET pane, remove the display set rule
on that pane and retain the phase check. The receiving pane then shows a
measurement on each of its slices that the points of the measurement
reach, whatever the spacing or slice order of the two grids (see
[An annotation shows on the slices where it lies](./2-rendering-changes.md#an-annotation-shows-on-the-slices-where-it-lies)).
An annotation that no point places, as a key image without a point, still
has to match its image.
Try [What appears where on PET/CT](pathname:///live-examples/petCtFusionScope.html).

```ts
right.scope.configure({ annotation: { dimensionGroup: 'same' } });
```

`view.scope` holds the scope of one live viewport. `view.configure()`
does not accept `scope`. To start an entire application this way,
supply the default once during tools initialization, before creating
viewports. This is an alternative to configuring each pane.

```ts
function initializePetCtViewer() {
  initTools({
    display: { scope: { default: { dimensionGroup: 'same' } } },
  });
}
```

`default` supplies the rule for both categories. A category in the same
call takes precedence and **replaces** that rule. Omitted categories keep
their previous choices when `default` is absent. To compare across phases
on the same series for annotations only, use
`{ annotation: { displaySet: 'same' } }`. To apply only the frame and
spatial checks for both, use `{ default: {} }`. Exclusions, collection
access, record filters and eyes still apply.

Keep the frame, image reference, display set and phase when importing
data. An item with only a frame has no known source to exclude.
The built-in source and phase rules allow missing evidence, including a
static series without a phase. Two image IDs for the same underlying URI
may match even after a change of loader. A custom key can require known
values. A surface from another frame needs alignment into the displayed
frame before it can be shown. Changing the UID alone does not align points.

### Keep phases 10 and 20 independent

Open the same dynamic volume with at least 20 groups in both panes.
Use the [dynamic volume scheme](./2-rendering-changes.md#the-dimension-group-of-a-dynamic-volume)
to group the frames on the first mount. Group numbers start at 1.

```ts
leftViewport.setViewState({ dimensionGroupNumber: 10 });
rightViewport.setViewState({ dimensionGroupNumber: 20 });
leftViewport.render();
rightViewport.render();
```

A pane with no fixed group follows the volume. A phase-specific item
follows its phase. A shared labelmap can appear across phases. Sampling,
painting and statistics follow the pane's displayed group. A mask without
images for that group shows nothing there, has no statistics and refuses
an edit. Undo targets the pixels of the original edit even if the viewer
has moved on.

### Add application rules

Use a **source** rule to compare an item's reference with a displayed
source. A comparator's `matches` callback also receives the finding's
`collectionId`. For example, a viewer can share a loaded report across
series while keeping local drawings on the source series. The pane still
needs access to the collection and a matching frame of reference.
Use `where` to test a stored record. An item can pass a study
rule and also have a particular reviewer without being copied into a
new collection. These declarations give TypeScript the setting type for
each key.

```ts
declare module '@cornerstonejs/tools' {
  interface SourceScopeKeys {
    study: 'same';
    compatibleView: number;
  }
  interface RecordScopeKeys {
    reviewer: string;
  }
}

type SourceInfo = {
  studyUID: string;
  localizer: boolean;
  widthMm: number;
};
const sources = new Map<string, SourceInfo>();
// Populate this from your own source metadata when registering a display set.
function source(id?: string) {
  return id ? sources.get(id) : undefined;
}

const removeStudy = display.addScopeKey(
  'study',
  ({ displaySetId }) => source(displaySetId)?.studyUID
);

const removeViewRule = display.addScopeKey('compatibleView', {
  validate: (value) => typeof value === 'number' && value > 0 && value <= 1,
  matches({ reference, target, sameSource }, minimum: number) {
    if (sameSource) return true;
    const a = source(reference.displaySetId);
    const b = source(target.displaySetId);
    if (!a || !b || a.localizer || b.localizer) return false;
    const ratio =
      Math.min(a.widthMm, b.widthMm) / Math.max(a.widthMm, b.widthMm);
    return ratio >= minimum;
  },
});

const removeReviewer = display.addScopeKey('reviewer', {
  annotation: (item, name: string) =>
    !!item.metadata &&
    'reviewer' in item.metadata &&
    item.metadata.reviewer === name,
});

right.scope.configure({
  segmentation: {
    study: 'same',
    compatibleView: 0.8,
    dimensionGroup: 'same',
  },
  where: { reviewer: 'alice' },
});
```

For `study: 'same'`, Cornerstone runs the resolver on each side and
compares two defined results. For `compatibleView`, the app implements
the comparison and chooses the threshold. This example rejects a
cross-series localizer explicitly. Pixel dimensions alone cannot
distinguish a scout from an axial CT. A low-resolution PET image can
cover the same physical width as a CT. Use your series classification
and geometry. Supply an image or volume lookup as well if your data
does not carry display set IDs.

A `where` rule can implement `annotation`, `segmentation`, `segment`
and `contour`. Each receives its record and the setting. An omitted
handler leaves that kind alone. A child still needs its parent to pass.
The example filters standalone annotations only. A blocked row reports
`reason: 'scope'` and `scopeKey`. Use `where: { reviewer: null }` to
clear that condition or `where: null` to clear all record conditions.
Register keys before using or restoring their settings. Keep resolvers
synchronous and free of side effects. The returned functions unregister
the keys when the app no longer uses them. Try
[Custom scope rules](pathname:///live-examples/customScopeRules.html).

### Hide a row or leave it out of one viewport

A hidden item stays in the list with a closed eye. An excluded item
leaves this viewport's list and is not drawn, picked or edited there.
For example, two viewports show the same CT. The reader leaves the liver
out on the left and keeps it on the right.

```ts
left.scope.exclude(liver);
left.scope.exclude({ annotationUID: 'a1' });

// Later, the usual rules decide again for the liver alone.
left.scope.reset(liver);
console.log(left.scope.get().exclude); // [{ annotationUID: 'a1' }]
```

Each call changes one exception, so two features never undo each
other's choices. Repeating a call is harmless and returns `false`. A
target names an annotation, a segmentation or a segment. A segmentation
contour uses its annotation UID. Excluding a segmentation also excludes
its segments and their contours, and resetting one segment leaves that
parent exclusion in place. After a reset the frame, the source and
`where` rules and the eye can still keep an item off screen.
`view.inspect(target)` explains a missing row with `reason` and
`scopeKey`.

`get()` returns a copy of the rules and exceptions in force. Changing the
copy has no effect. `reset()` without a target returns this viewport to
the initial scope, including the exceptions given to
`initTools({ display: { scope: { exclude } } })`. It leaves styles,
eyes, representations, collections and editing alone. Put scope changes
and other settings of one or more viewports in one `batch` to publish
them together.

Excluding the selected segmentation clears this viewport's brush target.
Nothing else is selected, and resetting the exclusion does not select it
again. Choose the next target with `left.configure({ activeSegmentationId })`.
A viewport that has never chosen still selects its only eligible mask.
A closed eye keeps the selection and refuses painting while hidden. A
"show all" built on `view.list()` rows never reaches an excluded item.

An exclusion belongs to this live viewport. It stays when the viewport
shows another series, and a new viewport starts with the initial scope.
When the left viewport changes from CT to PET, the app decides what it
should show: restore the layout saved for PET, restore the earlier CT
layout, or call `left.scope.reset()` to start again. `restore()` replaces
the whole list of exceptions. A new segmentation that reuses an ID does
not inherit an exclusion.

The 6.0 betas set the whole list with `view.configure({ scope: { exclude } })`.
Rewrite each such call by what it meant. Turning the list into a series
of `exclude` calls would keep the exceptions that the list used to drop.

## One collection is enough for most applications

Every stored finding belongs to one collection. A new pane starts with
`{ default: 'edit' }`. Use `editing: false` to make **the entire pane**
view-only, including its annotations, contours and masks.

```ts
right.configure({ editing: false });
right.configure({ editing: true });
```

Introduce named collections when work has independent owners or lifetimes.
Here the left pane edits Alice's reading and compares it with Bob's.
The right pane shows Bob's reading alone.

```ts
left.configure({ collections: { alice: 'edit', bob: 'view' } });
right.configure({ collections: { bob: 'edit' } });

const uid = annotation.state.addAnnotation(lengthRecord, {
  viewport: leftViewport,
});
if (uid) console.log(left.inspect({ annotationUID: uid })?.collectionId); // alice

// Two editable readings require a destination.
left.configure({
  collections: { alice: 'edit', bob: 'edit' },
  drawTo: 'alice',
});
```

- A collection map replaces the previous map. Add `default` if you want
  to include earlier work. An omitted collection has no row. An empty
  map excludes all. `'*': 'view'` supplies a fallback for unnamed entries.
  To exclude a specific collection, supply an explicit list without a wildcard.
- `view` allows display and navigation. `edit` allows interaction subject
  to pane editing and the data locks. There is no global collection map.
- `drawTo` chooses where to create a new standalone drawing. Without a
  preference, an editable `default` wins, then a single explicit editable
  collection. Check `view.drawTo` and `view.check('create')` when the
  choice is ambiguous. A segment's new contours belong to its segmentation.
- For a detached import, use `{ collectionId: 'alice' }`. Pass
  `{ viewport }` for an action from a pane. Editing an existing item never
  changes its collection. Restore the pane's earlier snapshot to return
  to the previous layout.

## Add the data once

A compatible viewport shows registered segmentations automatically.
A pane initially selects its **only eligible segmentation**, even if it
has several segments. The active segment index belongs to the segmentation.
Two viewports editing the same mask share that index.

The initial choice happens when you open the pane, add the data, or change
which segmentations qualify. You can save the layout immediately. Reading
`activeSegmentationId` or calling `snapshot()` never changes the selection.
A batch makes its choice after all settings apply. A refused batch leaves
the selection unchanged.

- Add A, then B. A remains selected.
- Add A and B together. Choose the brush target in each editable pane.
  Closing an eye leaves both candidates in the list.
- Hide the selected A. A stays selected and painting is blocked.
  Showing A makes it available again if editing is allowed.
- If A and B arrived together and you have made no choice, removing B
  selects A. An explicit clear or the loss of an active target leaves
  the brush unassigned.

When several masks arrive together and none is active, all use their
inactive style. They can look dimmer than in 5.x. To give both the same
fill opacity without selecting either, set both values.

```ts
left.setDefaultStyle('Labelmap', { fillAlpha: 0.4, fillAlphaInactive: 0.4 });
```

To clear the target, pass `{ activeSegmentationId: undefined }`.
Omitting the key in `configure` keeps the choice. A saved layout preserves
an explicit clear, even after JSON serialization. A layout saved before
the first mask arrives still allows the initial selection.
An unavailable target never redirects
a stroke to another mask. Listen for `CHANGE_REFUSED` to explain a
missing target to the user.

```ts
left.configure({ activeSegmentationId: 'liver' });
segmentation.segmentIndex.setActiveSegmentIndex('liver', 2);
const leftMask = liverHandle.display.forViewport(leftViewport);
const leftLesion = lesionHandle.display.forViewport(leftViewport);
leftMask.setRepresentation('Labelmap');
leftLesion.setStyle({ color: [225, 98, 60] });
left.setDefaultStyle({ toolName: 'Length' }, { color: 'cyan', lineWidth: 2 });
leftLesion.setHighlight({ fillAlpha: 0.8 });
leftLesion.setHighlight(null);
```

A brush edits its selected segmentation in world coordinates. The tools
check the phase, edit permissions, target grid and affected segments.
The renderer can reslice those pixels in another plane. A change of
texture mode, slab depth or rendering backend does not change the edit
target. A segment picker uses visible candidates in the originating
viewport. If the first hit is hidden, the picker continues through the
overlapping layers of that segmentation. A visible locked hit can be
identified. When no visible segment matches, the selection stays put.
A data lookup without a viewport ignores the eyes. A brush still respects
locks on the data it would overwrite.

Exactly halfway between two mask voxels, picking, single-slice painting and
mask rendering use the higher index in the mask's own grid. This also
applies in a reconstructed view. A layer can hold several mask images for
one source image, as a SEG with overlapping segments does. You can paint it
like any other layer. The edited segment then [gets a layer of its
own](#editing-overlapping-masks). A `check('paint', target)` with
`reason: 'representation'` means that the pane cannot edit this data, such
as a derived surface.

Use a CSS color name, hex, RGB or HSL string, or a numeric RGB or RGBA
array with channels from 0 to 255. Use `leftLesion.getColor()` for a
panel swatch that follows the representation. A temporary highlight
changes only rendering. Clear it with `setHighlight(null)`.

**One representation per segmentation per viewport.** In 5.x you could
attach a labelmap and a contour of the same segmentation to one pane.
`leftMask.setRepresentation('Contour')` switches from the mask to the
contour in that pane. Use labelmap fill and outline for a filled mask
with a border, or two panes to compare distinct representations.
Use `leftMask.resetRepresentation()` to follow the shared choice again.
The data must be available or computable by the installed conversion
add-on. Edit the source representation. A derived surface cannot be painted.

A 3D pane shows segmentations only as surfaces. It draws surface data by
itself, with or without an image. A labelmap or contours wait for
`'Surface'`, which converts them with the add-on. Until then `inspect()`
answers `visible: false` with `reason: 'representation'`. The pane refuses
`'Labelmap'` and `'Contour'` chosen for it, and skips a shared choice or
an application default of either, a preference for planar views, see
[Choose the representation](#choose-the-representation).
A 4D labelmap and the contours of a 4D series have one generated surface
for each dimension group.
A 3D pane has no slice on which to draw contour lines. Use
`renderInactiveSegmentations: false` for a pane that draws only the
active labelmap or contour.

After a mask edit, preview acceptance, undo or redo, Cornerstone rebuilds
the affected mesh the next time a viewport needs it. You can close the last
3D pane, keep editing and reopen it with the same
`setRepresentation('Surface')` call. Viewports showing the same group share
the conversion. Switching from group 10 to 20 and back can reuse both
meshes. Painting on group 10 invalidates its mesh alone. For a contour
segmentation the contours remain the source even when a derived labelmap
exists. An edit of the contours replaces the labelmap that a pane made from
them, so do not keep its volume or image IDs. Call
[`computeLabelmapData`](./7-display-migration.md#choose-a-mask-grid-for-conversion)
for data of your own. Hiding a segment, changing its color or rejecting a
preview keeps the existing mesh. You remain responsible for updating
independently supplied surfaces.

```ts
left.setDefaultStyle('Labelmap', {
  renderFill: true,
  renderOutline: true,
  smoothEdges: true,
});
```

`smoothEdges` smooths the boundary of a 2D labelmap slice. The default
is off. Any labelmap drawn from a 3D texture keeps discrete boundaries,
including a single slice with `textureMode: '3d'`. Use `renderOutline`
to control outlines independently.
The library chooses how to render the whole layer automatically.
Remove `useSliceRendering` from old configuration and styles. Use
`viewport.getRenderPlan()` to diagnose the selected renderer.
`smoothEdges` and `blendMode` apply to the whole labelmap. Use
`Types.DisplayStyle<'Labelmap'>` and `Types.DisplayStyle<Types.AnnotationTarget>`
from the **tools** package for typed patches. The stored labels, exported
mask and statistics remain unchanged.

A contour segmentation takes its look only from these styles, as a
labelmap does: color, outline, fill and `renderOnePointAsCrosshairs`, which
draws a contour of one point as a circle with a cross. Every viewport and
every tool group draws a segment the same. The configuration of a contour
tool no longer changes the look of a contour of a segmentation:
`fillOpacity` and `displayOnePointAsCrosshairs` of
`PlanarFreehandContourSegmentationTool`, `alwaysRenderOpenContourHandles`,
and the statistics text of `calculateStats` and `getTextLines` have no
effect on it. `calculateStats` still computes the statistics. The tool
keeps what shapes the outline, such as the resolution of a spline, and
what it draws while it edits: the handles, the preview of a contour being
drawn and, with the handles of a hovered contour, the connectors of
`showControlPointsConnectors` and the polyline of
`interpolation.showInterpolationPolyline`. A freehand, spline or livewire
ROI measures and keeps every key.

```ts
// 5.x: { fillOpacity: 0.2, displayOnePointAsCrosshairs: true } on the tool.
// fillOpacity filled every contour alike.
segmentation.setDefaultStyle('Contour', {
  fillAlpha: 0.2,
  fillAlphaInactive: 0.2,
  fillAlphaAutoGenerated: 0.2,
  renderOnePointAsCrosshairs: true,
});
right.setDefaultStyle('Contour', { renderFill: false }); // no fill in this pane
```

Use `viewport.getDisplaySets({ includeSegmentations: false })` to list
only image display sets. The default includes segmentation overlays.
For the default color at an index, use `display.defaultSegmentColor(index)`.
If you need the whole palette, replace `CONSTANTS.COLOR_LUT` with the
named import `COLOR_LUT` from `@cornerstonejs/tools/constants`.

Use `segmentation.addSegment` for a row that the user adds and
`segmentation.updateSegment` for a stored label or color. Each call is
[one undo step](#undo-and-redo). Give the rows, labels and colors that
your application loads to `addSegmentations` or `updateSegmentations`,
which take no step. A selected index need not have pixels yet.
Overlapping segments may use different labelmaps and label values.
Pass the public segment index to data operations. A mask with 8-bit
images can have more than 255 segments: `addSegment` returns 256 and the
library adds a layer for the next ones.

### Choose the representation

Each viewport draws one representation per segmentation. The first of
these choices that exists wins:

1. the mask's choice in this viewport, `leftMask.setRepresentation(type)`;
2. the mask's shared choice, `liverHandle.display.setRepresentation(type)`,
   which a 3D pane skips when it is `'Labelmap'` or `'Contour'`;
3. the viewport's own default, `left.configure({ defaultRepresentation })`;
4. the application default for the viewport's type,
   `initTools({ display: { defaultRepresentation } })`: one value for
   every viewport, which a 3D pane skips when it is `'Labelmap'` or
   `'Contour'`, or one value per viewport type;
5. the source type.

A 3D pane shows segmentations only as surfaces. It refuses `'Labelmap'`
and `'Contour'` at steps 1 and 3 and as the `volume3d` value of step 4:
`setRepresentation()`, `configure()`, `restore()` and `init()` throw
`A 3D viewport shows segmentations only as surfaces, not as Labelmap` and
change nothing, also in a `batch()`. The type of the `volume3d` value takes
only `'Surface'` and `'source'`, so TypeScript reports the other two where
they are written; the check at run time stays for JavaScript and saved
configuration. At step 2 and as a single value at step 4 they are choices
for planar panes, so a 3D pane skips them and goes on to the next step.

`'source'` is a value for the defaults only, and it draws the source
type. Omitting the application default is the same as `'source'`.
A viewport configured with `'source'` ignores a concrete application
default, while choices for a mask still win. A viewport without its own
default follows the application default as step 4 says, also when it
opens after the data. `setRepresentation()`, `inspect()`, stored data
and conversions always use a concrete type, and
`setRepresentation('source')` throws.

The source type is the type given to `addSegmentations`.
Without one it is a surface in a 3D pane, then the labelmap, contour
or surface that the data has. It never starts a conversion. A choice can:
when the data lacks the chosen type, the add-on computes it. A pane draws
a contour as it draws a labelmap or a surface, with or without a tool
group and whatever the mode of a contour tool. Hide it with the eye or
the scope. A tool group adds only editing: Cornerstone adds
`PlanarFreehandContourSegmentationTool` in passive mode to the tool group
of a pane that shows contours, so that the contours can be selected and
edited there.

A contour is drawn by the class of its tool, `metadata.toolName`. That
class must be registered with `addTool`, as in 5.x, or the contour draws
nowhere and `inspect()` answers `wouldDraw: false, reason: 'tool'` for it.
Register `SplineContourSegmentationTool` and
`LivewireContourSegmentationTool`, or call the tool group's
`addToolInstance` for a name of yours, before you restore contours drawn
with them. Imported RTSTRUCT contours, cuts and contours converted from a
labelmap or a surface use `PlanarFreehandContourSegmentationTool`, which
Cornerstone registers itself. A contour shows on its own slice only, also
in a thick slab or a MIP view, while a labelmap follows the slab, as in
5.x.

A contour draws in the SVG layer of the tools over the canvas, as an
annotation does, as in 5.x. It shows above every image and labelmap of
the pane, whatever their order. `blendMode` is a labelmap style, and a
Contour style refuses it. A capture of the canvas pixels, such as
`viewport.canvas.toDataURL()`, holds no contours: add the SVG layer,
`viewport.element.querySelector('.svg-layer')`, to the capture, as for
annotations.

```ts
// At startup, before any viewport. Each type without a value draws 'source'.
initTools({
  display: { defaultRepresentation: { planar: 'source', volume3d: 'Surface' } },
});
right.configure({ defaultRepresentation: 'Contour' }); // all masks, right pane
right.configure({ defaultRepresentation: 'source' }); // the source type again
right.resetDefaultRepresentation(); // follow the application default again
```

The application default takes one value per viewport type as an
object with the keys `planar`, `volume3d` and `video`, the types that
draw segmentations. A missing key draws `'source'`, and any other key
throws at `init`. A viewport's own default stays one value.

A single application default is a fallback, not a choice for a 3D pane.
A 3D pane skips a single default of `'Labelmap'` or `'Contour'`,
because it is a preference for planar views, and draws the source type
as if no default was set: it answers `inspect()`, mounts and converts
exactly as without one. A labelmap or contour source is then refused
with `reason: 'representation'`, and every 3D pane draws surface data,
with or without an image. A single default of `'Surface'` applies in
every 3D pane.

The `volume3d` value is the application's own choice for 3D panes, as
a default chosen for each of them would be. `volume3d: 'Surface'` draws
every segmentation as a surface and converts a labelmap or contours with
the add-on, also in a pane without an image. `volume3d: 'source'` draws
surface data only. A 3D pane never uploads a labelmap volume and never
asks the add-on for a labelmap or contours, so it allocates no labelmap
texture.

A 3D pane without an image has no frame of reference until the first
surface it mounts gives it one. Until then the frame does not limit its
scope, so it draws every surface segmentation that its other rules admit.
In an application with several frames, give such a pane an image, or
leave the other frames' segmentations out with
`view.scope.exclude({ segmentationId })` before they are drawn.

Keep only the choices that change something. A setter that restates the
default pins that viewport, so a later shared choice no longer reaches
it, and it adds an override to every saved layout. When you migrate a
5.x add call, delete it if its type is the one given to `addSegmentations`.
Keep a choice where a viewport draws another type, such as `'Surface'`
for labelmap or contour data in 3D: the viewport's default for all its
masks, or the mask's `setRepresentation(type)` for one mask.

`snapshot()` saves the viewport's own default, including `'source'`, and
never the application default. `restore()` brings back exactly that.
`resetDefaultRepresentation()` drops the viewport's own default, so it
follows the application default for its type again, as a viewport that
never set one, and changes nothing else. It returns `false` when the viewport has no
default of its own, and inside `batch()` it is staged with the other
changes. `restore({})` also drops the default, but it resets every other
setting of the viewport too.

A layout restored on a 3D pane is a choice for that pane: a
`'Labelmap'` or `'Contour'` in its default or its masks' choices throws,
as `configure()` does. `snapshot('effective')` of a 3D pane leaves out a
shared choice that it skips, so the pane restores its own layout. Migrate
a layout saved before 6.0 before you restore it on a 3D pane, as
[Restore an older layout on a 3D viewport](./7-display-migration.md#restore-an-older-layout-on-a-3d-viewport)
shows.

### Editing overlapping masks

Two binary masks can both use pixel value 1 and cover the same location.
Give each mask its own images. Each array below has one cached labelmap
image per source image, in the same order. Segment 7 edits layer `b`.
Segment 1 stays in layer `a`.

```ts
function addOverlappingMasks(first: string[], second: string[]) {
  const segmentationId = 'overlapping-masks';
  const layer = (labelmapId: string, imageIds: string[]) => ({
    labelmapId,
    storageKind: 'stack' as const,
    imageIds,
    referencedImageIds: sourceImageIds,
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 7: {} },
      activeSegmentIndex: 7,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          primaryLabelmapId: 'a',
          labelmaps: { a: layer('a', first), b: layer('b', second) },
          segmentBindings: {
            1: { labelmapId: 'a', labelValue: 1 },
            7: { labelmapId: 'b', labelValue: 1 },
          },
        },
      },
    },
  ]);
  left.configure({ activeSegmentationId: segmentationId });
  return left.check('paint', { segmentationId, segmentIndex: 7 });
}
```

The library makes layers too. When overlap is allowed, a segment moves to
its own layer as soon as a stroke or a preview covers a neighbor that keeps
its voxels. An edit of a layer with several mask images for one source image
does the same. Nothing changes on screen. Look the layer up again after an
edit if you read mask images yourself.

```ts
function layerOf(segmentationId: string, segmentIndex: number) {
  const record = segmentation.state.getSegmentation(segmentationId);
  const labelmap = record?.representationData.Labelmap;
  const binding = labelmap?.segmentBindings?.[segmentIndex];
  const layer = binding && labelmap?.labelmaps?.[binding.labelmapId];
  return layer && { imageIds: layer.imageIds, label: binding.labelValue };
}
```

`segmentation.helpers.getLabelValueForSegment(record, index)` gives only the
label, not its layer. For an index without a segment it gives the label that
the next edit would use. While no layer has a free one, as for segment 256
of an 8-bit mask, it gives the index itself. Those images cannot store it:
in a byte 256 becomes 0, which erases. Create the segment first, then write
the label of its binding to the images of its layer.

The 6.0 betas threw a `RangeError` there. Delete code that catches it, or
that counts to 255, to add a layer: `addSegment`, `copySegment` and the first
stroke at a new index add one. Another layer after that is one too many.
If you want a wide layer of your own, make it the primary one
(`primaryLabelmapId`) before the segment exists. New segments then go there,
and the library adds none.

### Check threshold boundaries when upgrading from 5.x

On matching grids, `thresholdVolumeByRange` and
`rectangleROIThresholdVolumeByRange` now **include both limits**. The same
arguments can select more voxels than in 5.x. For source values 99, 100,
101, 299, 300 and 301, a range of 100–300 used to select only 101 and 299.
It now selects 100, 101, 299 and 300. Use 100–100 to select only 100.

A value threshold requires a sample. A slice that had not arrived read
`null`, which counted as 0. So 5.x marked the whole slice when the range
included 0. A stored 0 still counts. With a source on another grid, one sample
in range is enough by default, whatever is missing beside it. With
`overlapType: 1` every overlapping sample has to be there and in range. With
several sources, each value threshold needs its own samples.

When one source has a value threshold, you can use a second source just to
limit the result to its grid. For example, pass `lower: -Infinity` and
`upper: Infinity` for CT alongside a PET threshold. The mask stays within
the CT extent even if the CT images have yet to load. If every range is
unbounded, missing samples still prevent a match.

The call does not report missing slices. When you need all of them, threshold after
[a load without missing images](./2-rendering-changes.md#a-load-can-end-without-all-images).

The limits are compared at the precision of the source pixels. In a
Float32 image, a range of 0.1–0.3 includes the stored Float32 values for
both endpoints. The adjacent values outside this range remain excluded.
Threshold brushes and previews use the same inclusive comparison. The
brush still reads the nearest source voxel. On different grids, volume
and rectangle thresholds still test any overlapping voxel by default or
all overlapping voxels with `overlapType: 1`.

With a source on another grid, a voxel of the mask is a box along the axes of the
mask, and it takes the samples between its corners. 5.x laid the box along the
axes of the patient, whatever the direction of the mask. On a sagittal or coronal
mask with unequal spacing, such as 1 x 1 x 4 mm, that marked voxels beside the
right ones and left others out. Nothing changes for an axial mask. As before, a
source that is tilted against the mask can add a sample that lies close beside the
voxel.

Try [Threshold a mask and update its surface](pathname:///live-examples/thresholdToSurface.html).

### Narrow a segment to a range of values

`thresholdSegmentationByRange` of 5.x was meant to keep the voxels of one
segment whose value is in a range and to clear the rest of that segment. It
changed nothing when the volume had the grid of the mask, and threw for another
grid. In 6.0 remove the voxels outside the range:

```ts
function keepInRange(
  segment: LiveSegment,
  ct: CoreTypes.IImageVolume,
  lower: number,
  upper: number
) {
  const { voxelManager } = ct;
  if (!voxelManager) throw new Error('The volume has no voxels');

  return segmentation.modifySegment(segment, 'remove', ({ mask }) =>
    mask.map((inside, index) => {
      const value = Number(voxelManager.getAtIndex(index));
      return inside && !(value >= lower && value <= upper) ? 1 : 0;
    })
  );
}
```

Other segments and empty voxels stay as they are in every `overwriteMode`, and
one Undo brings the segment back. The volume and the mask need the same grid.
For another grid, look up the value at the world position of each voxel, and
decide what a position outside the volume means.

Do not use `thresholdVolumeByRange` for this. It adds every voxel in the range
to the segment, also those of other segments, and leaves the voxels outside the
range in it. With `overwrite: true` it clears all other segments.

### Measure and export the selected phase

Pass the viewport through to the operation. A viewport can show group 20
while the volume's default remains group 10. In a layered mask, two
different segments can even have the same stored voxel value. Choose a
public segment index and let the library find the layer and voxel value.

```ts
import { utilities as tools } from '@cornerstonejs/tools';
import { adaptersRT } from '@cornerstonejs/adapters';

const mask = segmentation.state.getSegmentation(liver.segmentationId);
if (mask) {
  const result = await tools.segmentation.contourAndFindLargestBidirectional(
    mask,
    { viewport: rightViewport, segmentIndex: 2 }
  );
  if (result) {
    console.log(result.referencedImageId, result.maxMajor);
  }
  const sets = await tools.contours.generateContourSetsFromLabelmap({
    segmentation: mask,
    viewport: rightViewport,
    segmentIndices: [2],
  });
  if (sets.length) {
    const report = await adaptersRT.Cornerstone3D.RTSS.generateRTSSFromLabelmap(
      mask,
      { viewport: rightViewport }
    );
    console.log(report.ROIContourSequence);
  }
}
```

Use `segmentation` in the contour options. The old `segmentations`
field held one object. Omit `segmentIndices` to extract contours for
every non-empty segment. A labelmap export writes all non-empty segments
in the chosen phase. Hiding a segment leaves it in the export.

For a segmentation that may come from contours or a labelmap, use
`await adaptersRT.Cornerstone3D.RTSS.generateRTSSFromRepresentation(mask, { viewport })`.
It chooses the source representation. For stored contours, it preserves
the whole contour set and the image reference of each contour, including
when the pane has a different slice or phase. For labelmaps, `viewport`
chooses the phase as above. Both paths accept a `metadataProvider` with
a `get` method and use it for the header and image references.

For standalone threshold regions, pass the annotations first. The example
uses rectangles from one reading in the right pane. It includes regions
on other slices of that reading. A closed eye only hides a region on screen.

```ts
const regions = right
  .list('annotation')
  .filter((row) => row.collectionId === 'bob')
  .map((row) => annotation.state.getAnnotation(row.target.annotationUID))
  .filter(
    (region): region is NonNullable<typeof region> =>
      region?.metadata?.toolName === 'RectangleROIStartEndThreshold'
  );
if (regions.length) {
  const report =
    adaptersRT.Cornerstone3D.RTSS.generateRTSSFromAnnotations(regions);
  console.log(report.ROIContourSequence);
}
```

The adapter also accepts `RectangleROIThreshold` and
`CircleROIStartEndThreshold`. For an explicit list of stored segmentation
contours use `generateRTSSFromAnnotations(contours, { segmentation: mask })`.
Each contour must belong to that mask. The old positional form
`generateRTSSFromAnnotations(mask, contours, options)` is gone.

## Build a panel from the same decisions as the renderer

A stored record, a panel row and a mark on the current image answer
different questions.

```ts
const frame = leftViewport.getFrameOfReferenceUID();
const lengths = annotation.state.getAnnotations({
  toolName: 'Length',
  FrameOfReferenceUID: frame,
});
console.log(lengths.length); // Includes other collections and closed eyes.

function refresh() {
  for (const row of right.list('annotation')) {
    console.log(row.target.annotationUID, row.eye, row.visible, row.wouldDraw);
  }
}
const unsubscribe = right.subscribe(refresh);
refresh();
// Call unsubscribe() on unmount.
```

`right.subscribe(refresh)` calls `refresh` when a row of that viewport
may change, a scroll included. Unless the viewport has a `where`
condition, it skips the handle moves, drags and new statistics of an
annotation that the viewport leaves out. So a list of every stored item,
such as one built on `display.list()`, also needs
`display.subscribe(refresh)`. The shared subscription hears every change
of the stored data, and no change of the settings of one viewport.

`list` returns eligible rows for `'annotation'`, `'segmentation'`,
`'segment'` or `'contour'`. A segmentation contour belongs to the last
kind. A standalone freehand ROI belongs to the first. `inspect` also
explains why a known record was excluded. Guard an optional ID **before**
calling it. A well-formed target with no stored record returns `undefined`.
An invalid target can throw.

Read `item.display.forViewport(viewport).visible` for the item's own eye.
This corresponds to `row.eye`. Read `row.visible` or
`context.forViewport(viewport).inspect(target)?.visible` for visibility
after checking the parent and pane rules. Use `row.wouldDraw` to check
the current slice as well.

| Situation                         | `eligible` | `eye` | `visible` | `wouldDraw` | Typical `reason` |
| --------------------------------- | ---------- | ----- | --------- | ----------- | ---------------- |
| Length on the current slice       | true       | true  | true      | true        | none             |
| Length on a different slice       | true       | true  | true      | false       | `position`       |
| Its own eye is closed             | true       | false | false     | false       | `hidden`         |
| A parent eye is closed            | true       | true  | false     | false       | `hidden`         |
| Collection omitted from this pane | false      | true  | false     | false       | `collection`     |
| Wrong phase                       | false      | true  | false     | false       | `scope`          |
| Length tool not drawing here      | true       | true  | true      | false       | `tool`           |
| Spline contour, tool not added    | true       | true  | true      | false       | `tool`           |
| Segment, no contour can draw      | true       | true  | true      | false       | `tool`           |
| Segmentation, no contour can draw | true       | true  | true      | false       | `tool`           |

Each row assumes the other conditions pass. `wouldDraw` is a display
decision. Wait for a render event when you need completed pixels.
`tool` means that the pane's tool group lacks the annotation's tool or
holds it `Disabled`. A segmentation, its segments and its contours draw
in every pane, as labelmaps and surfaces do, whatever the tool group
holds. A contour of a segmentation gets `tool` only when the class of its
tool was never registered with `addTool`: then it draws nowhere. A
segmentation or segment shown as contours gets `tool` too when it has
contours and none of them can draw. One contour that can draw, as an
imported RTSTRUCT contour, keeps it drawn, and a segment without
contours keeps its answer. A reason found before the tool check stays:
`collection`, `scope`, `frameOfReference`, `hidden`, `inactive` or
`representation`. `position`, which only an annotation row has, comes
after `tool`. A segmentation or segment shown as a labelmap or a surface
does not check its contours.
Use the selected target and the actual action for button states.

```ts
function canJumpHere(annotationUID?: string) {
  if (!annotationUID) return false;
  const item = annotation.state.getAnnotation(annotationUID);
  return (
    !!item?.metadata &&
    left.inspect({ annotationUID })?.eligible === true &&
    leftViewport.isReferenceViewable(item.metadata, {
      withNavigation: true,
      withOrientation: false,
    })
  );
}

const paint = left.check('paint', lesion);
if (!paint.allowed) console.log(paint.reason);
```

Navigation to a hidden Length can leave its eye closed. Revealing it is
a separate action. An app still chooses which pane to use and whether it
may change the image source or orientation.

- Use `display.check('edit', target)` for data access independent of a pane.
- Use `view.check('create')`, `view.check('edit', target)`,
  `view.check('delete', target)` or `view.check('lock', target)` for that
  pane. Interactive editing checks presentation. Deleting a hidden item
  still requires membership and permission.
- Use `view.check('paint', segment)` or `view.check('addContour', segment)`
  on the actual segment. An editable segmentation can have a locked child.
- A rename dialog can stay valid after a scroll or a change of eye. Check
  `view.editing`, the row's `eligible` and `mode === 'edit'`, and
  `display.check('edit', target)`. Recheck the original pane, record and
  revision before saving. A reused ID alone cannot identify the original item.

## Set defaults, save a layout and reset a pane

Use defaults for present and future items. Tool groups manage
interaction. Collections manage membership and access. Neither owns a
color palette. Apply a particular item's eye, style or representation
on its live handle.

```ts
annotation.setDefaultStyle({ lineWidth: 2 });
annotation.setDefaultStyle('Length', { color: 'gold' });
segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.3 });

lesionHandle.display.setVisible(true);
const rightLesion = lesionHandle.display.forViewport(rightViewport);
rightLesion.resetVisibility();
rightLesion.setStyle({ fillAlpha: 0.4 }, 'Labelmap');
rightLesion.resetStyle('fillAlpha', 'Labelmap');

// One presentation batch can change several viewports.
const changed = batch(() => {
  leftLesion.setVisible(false);
  rightLesion.setVisible(true);
  right.setDefaultStyle('Labelmap', { fillAlpha: 0.2 });
});
if (!changed.ok) console.warn(changed);

const layout = right.snapshot();
right.restore({}); // Reset this pane.
right.restore(layout); // Replace its local choices.
```

Each property resolves independently. A local item value wins over
that item's shared value. A segment's stored color wins over broader
segmentation and viewport defaults. A patch to opacity keeps color
inheritance live. For annotations, `color` also supplies the text and
interaction colors unless explicitly customized. Use `resetStyle()` to
clear the item's overrides at this level, or name a field to clear just
that field. An open child eye cannot bypass a closed parent or scope.

Use `resetDefaultStyle` to remove a default for **one tool or representation**.
The viewport inherits the application value again, including future changes.
Omit the field to remove every default for that target at that level.
For the application, `'*'` addresses the general annotation defaults.
Each named tool keeps its own settings until you reset it by name.

```ts
left.setDefaultStyle({ toolName: 'Length' }, { lineWidth: 5, lineDash: '2,5' });
left.resetDefaultStyle({ toolName: 'Length' }, 'lineDash');
annotation.setDefaultStyle('Length', { lineDash: '6,4' });
// The left pane now uses dash 6,4 and keeps its width of 5.
left.resetDefaultStyle('Labelmap', 'fillAlpha');
left.resetDefaultStyle({ toolName: 'Length' }); // Also inherit width.

// Remove application defaults for these fields in every inheriting pane.
annotation.resetDefaultStyle('Length', 'lineDash');
annotation.setDefaultStyle({ lineWidth: 2 });
annotation.setDefaultStyle('Length', { lineWidth: 5 });
annotation.resetDefaultStyle('*'); // Length still has width 5.
annotation.resetDefaultStyle('Length'); // Length now inherits again.
segmentation.resetDefaultStyle('Labelmap', 'fillAlpha');
```

For a single annotation, segmentation or segment, use its display handle's
`resetStyle`. To clear all defaults **and individual style overrides** at one
level, use `left.resetStyles()` for one viewport or `display.resetStyles()`
for the application. These resets leave visibility and representation choices
alone. Try [Reset style defaults](pathname:///live-examples/resetDefaultStyle.html).

`snapshot()` saves local presentation and the resolved scope.
It also records a starting exception or `where` condition that the
viewport dropped, so a restore does not bring it back.
`snapshot('effective')` also includes shared presentation values.
Use the latter to freeze a look for comparison. Neither stores the
image data, findings, user locks, application protection, highlights or
pending previews. Apply current permissions after restoring a layout.

A snapshot remembers the identity of each loaded item it references.
Suppose you save a view-only pane with two hidden annotations.

- If you delete one, `restore()` skips that annotation. It restores the
  view-only pane and keeps the surviving annotation hidden. A missing
  edit target leaves the brush unassigned.
- If a new annotation now uses the deleted ID, `restore()` rejects the
  whole snapshot before changing the pane. It returns `false` and emits
  one `CHANGE_REFUSED` event with reason `noTarget`, the first affected
  target and the viewport and rendering engine IDs. Inside `batch()`, the
  whole batch is refused.
- Restore a pending brush selection **while the mask is still loading**.
  When that ID arrives, the pane selects it. If you wait until after
  loading to restore a snapshot with identities, the mask has no saved
  identity to verify. The whole restore then fails with `noTarget`. Take
  a fresh snapshot after loading to reuse the selection later.
- Visibility, style and exclusion settings saved before the item loaded
  can still apply by ID when it arrives.
- While Undo can bring a deleted item back, `snapshot()` keeps the
  item's local eye, style, representation and exclusion with its
  identity. Undo brings them back in each viewport whose layout still
  holds them. `restore()` replaces them like any other choice, so Undo
  never revives a choice from a layout that was replaced. Restoring the
  same layout, in any order, keeps them. `scope.reset()` drops a waiting
  exclusion.

Restoring an unchanged layout returns `false` without a refusal event.
An effective snapshot captures the eyes of all loaded items. Use
`snapshot()` for local changes. Serialization preserves the `identities` checks.
Handwritten settings without `identities` refer to items by ID alone.
Keep the tokens on saved snapshots to prevent accidental reuse of IDs.
After reloading a study, configure the new items explicitly.
When switching layouts, keep the original items loaded. Capture the
snapshot before disabling the viewport or synchronously in the
`ELEMENT_DISABLED` listener.

A binding belongs to one enabled viewport instance. After disabling and
recreating it, obtain a fresh binding and restore only the settings that
should travel with the layout. If you have IDs, use
`context.forViewport({ renderingEngineId, viewportId })`. Two engines
can each have a pane with the same viewport ID. Pass both IDs to
`getEnabledElementByIds` and `ToolGroupManager.getToolGroupForViewport`.

## Read an item and its measurements

The live handle that locks an item also reads it. The fields are
read-only. Change the data with the state and segmentation functions,
which check access and record Undo.

| Live handle                            | Read-only fields                                        | Reads                                                    |
| -------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| `annotation.get(uid)`                  | `annotationUID`, `toolName`, `label`                    | `getMeasurements()`, `getMeasurements({ viewport })`     |
| `segmentation.get(id)`                 | `segmentationId`, `label`, `activeSegmentIndex`         | `segment(index)`                                         |
| `segmentation.get(id)?.segment(index)` | `segmentationId`, `segmentIndex`, `segmentUID`, `label` | `computeStatistics()`, `computeStatistics({ viewport })` |

```ts
function showLength(annotationUID: string) {
  const line = annotation.get(annotationUID);
  if (!line) return;
  const results = line.getMeasurements();
  if (results.length !== 1) return;
  const [result] = results;
  if (result?.toolName === 'Length') {
    console.log(line.label, result.length, result.unit);
  }
}

function renameFindings(annotationUID: string, segmentationId: string) {
  annotation.state.updateAnnotationData(
    annotationUID,
    { label: 'Lesion 1' },
    { recordHistory: true }
  );
  // A segment edit is always one undo step.
  segmentation.updateSegment(
    { segmentationId, segmentIndex: 1 },
    { label: 'Liver' }
  );
}
```

A field reads the stored data of the handle's own item. An update shows
through the same handle, also one that replaces the stored segmentation.
After a removal the IDs stay and the other fields read `undefined`. A new
item with the same ID gets a new handle. Undo of the removal brings the
reads back. A label is read as stored: an empty label stays empty, and no
label is generated. `activeSegmentIndex` can name a segment that the first
stroke creates. Reading it creates and selects nothing. Read the raw records
with `annotation.state.getAnnotation(uid)` and
`segmentation.state.getSegmentation(id)`, for example for an export.

`getMeasurements()` returns one result per measured target, as frozen
copies. Each result has `toolName`, a `targetId` and the values of the
tool, such as `length` and `unit` for a Length, or `area`, `areaUnit`,
`mean`, `max` and `modalityUnit` for a rectangle ROI. Check `toolName`
before reading the values. Compare a `targetId`, but do not parse it.
A tool that keeps no measurements, such as `VideoRedactionTool`, whose
box hides part of a video, gives an empty list and no error.

- Without options, the list has every current result. With `{ viewport }`,
  it has the results of the targets that the viewport measures. The tool
  in the viewport's tool group chooses them with its configured filters,
  as when it draws its text. A viewport whose tool group lacks the tool
  uses the tool's defaults. Visibility, the active viewport and the order
  of the results never choose a target.
- An empty list means that nothing is measured. A result is left out while
  it is pending or incomplete, and when it was measured with other
  handles. A read never calculates. Show the target to let the tool
  measure it.
- A result that arrives with the annotation, such as a value from an
  imported report, belongs to its handles. It stays, also without its
  image, until the handles change, the image is calibrated, or your
  application sets `annotation.invalidated`. Pixels that arrive later do
  not replace it. A pane that shows the series as a volume stores its own
  result beside it, so the list can have both.
- An instance added with `addToolInstance` reports the values of its parent
  tool, under the parent's name. Register the tool with `addTool`, or the
  list is empty.

```ts
function compareROI(
  roiUID: string,
  ctViewport: CoreTypes.IViewport,
  petViewport: CoreTypes.IViewport,
  fusionViewport: CoreTypes.IViewport
) {
  const roi = annotation.get(roiUID);
  if (!roi) return;

  const all = roi.getMeasurements();
  const ct = roi.getMeasurements({ viewport: ctViewport });
  const pet = roi.getMeasurements({ viewport: petViewport });
  const fusion = roi.getMeasurements({ viewport: fusionViewport });

  roi.display.forViewport(ctViewport).setVisible(false);
  // Hiding the drawing leaves the CT results available.
  const stillMeasured = roi.getMeasurements({ viewport: ctViewport });
  return { all, ct, pet, fusion, stillMeasured };
}
```

A fusion viewport whose rectangle ROI measures CT and PET returns two
results. Two views of the same volume share its result. A filter that
selects nothing returns an empty list. For a dynamic volume, a viewport at
dimension group 10 and another at group 20 each select the result of their
group.

`computeStatistics()` returns the `NamedStatistics` of
`utilities.segmentation.getStatistics` for this segment. A viewport selects
the dimension group or the video frame that it shows, as in the utility. It
does not change the source volume of the segmentation. The result is
`undefined` when the utility has no data, as in a phase that the mask does
not cover, and when the segment is removed or replaced before the
calculation ends. Nothing starts for a removed segment. Show the [unit that
comes with each
value](./7-display-migration.md#check-units-and-segment-statistics). For
several segments, or one result for a group of segments, call the utility.

```ts
async function compareKidney(
  segmentationId: string,
  leftPane: CoreTypes.IViewport,
  rightPane: CoreTypes.IViewport
) {
  const organs = segmentation.get(segmentationId);
  const kidney = organs?.segment(1);
  if (!organs || !kidney) return;

  console.log(organs.label, organs.activeSegmentIndex);
  console.log(kidney.label, kidney.segmentUID, kidney.display.getColor());

  kidney.display.forViewport(leftPane).setVisible(false);
  const stats = await kidney.computeStatistics({ viewport: rightPane });
  if (stats?.mean) console.log(stats.mean.value, stats.mean.unit);
}
```

## Keep editing simple

For a user's lock button, get a live handle. The stored object returned
by a state query is the data. The handle exposes the actions for that
object's lifetime, even if a future import reuses the ID.

```ts
if (left.check('lock', lesion).allowed) {
  if (lesionHandle.isLocked) lesionHandle.unlock();
  else lesionHandle.lock();
}
if (uid) annotation.get(uid)?.lock();
collections.get('alice')?.lock();
```

A parent lock protects its children. Unlocking the parent preserves a
child's own lock. Users cannot override inherited locks on the child.
A batch that explicitly locks both a segmentation and one segment records
both choices in one undo step, in either order. Later, unlocking just
the segmentation leaves that segment locked. If the segmentation was
already locked, repeating that lock does not authorize changing a child.
Unlock the parent in the same batch to change a protected child.
A conflict or a protected target prevents the entire batch. Use a synchronous `batch` for a
selection and check its result.

```ts
function lockSelection(uids: string[]) {
  const result = batch(
    () => {
      for (const id of uids) {
        const item = annotation.get(id);
        if (!item) throw new Error('The selection changed');
        item.lock();
      }
    },
    { viewport: leftViewport }
  );
  if (!result.ok) console.log(result.reason, result.target);
  else console.log(result.changed);
}
```

All choices are checked before the first write. The callback sees the
starting state. A failed preflight leaves it unchanged. Put presentation
changes in a separate batch. A presentation batch refreshes each affected
display once and leaves undo history alone. Mixing domains, nesting,
unsupported writes and async callbacks are errors.

Resolve inputs **before** entering the batch. A native async callback is
refused before it starts. A regular function can schedule work and then
return a promise. The batch rejects that return value, but a timer or a
promise continuation can still write later, outside the batch.

```ts
async function lockAfterLoad(loadIds: () => Promise<string[]>) {
  const ids = await loadIds();
  lockSelection(ids); // The whole batch runs synchronously here.
}
```

### Protect an import or close it

A **user lock** is undoable. **Application protection** can cover a
signed report across every viewport and blocks changes from code.
It is outside undo history. A pane's `editing: false` affects only that
pane. Keep authorization checks in the application and storage service.

```ts
setReadOnly(liver, true);
const removed = segmentation.removeSegmentation(liver.segmentationId);
if (!removed) console.log('Kept the protected segmentation');
setReadOnly(liver, false); // The original user locks still apply.
```

Handle a `false` result from user deletes. This applies to
`annotation.state.removeAnnotation`, `removeAnnotations`,
`segmentation.removeSegment`, `removeSegmentation` and
`clearSegmentValue`. A protected child can block the whole operation.
Listen for `Enums.Events.CHANGE_REFUSED` for the refusal reason.

| Intent                               | Operation                                                                                       | Other panes and history                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Hide the drawings in one pane        | `leftMask.setVisible(false)`                                                                    | The row stays available. The data and history remain.                                            |
| Edit or delete                       | Use the data API with `{ viewport }`. Annotation calls also need `recordHistory: true` for Undo | Checks locks and pane access. An undoable edit follows the data.                                 |
| End the lifetime of a loaded dataset | `unload({ segmentationId: 'liver' })`                                                           | Removes this segmentation, its owned data and related work everywhere, including protected data. |

`unload` is an explicit application operation. Use it for a standalone
annotation, a segmentation or a collection. It requires no unlock and
cannot be undone. A segment or a child annotation is an edit of its owner.
Closing a pane alone should never unload its data.

```ts
function closeReading(collectionId: string) {
  return unload({ collectionId });
}
```

### Undo and redo

One history timeline spans the viewer. Each finished action is one step, in
the order in which the user saw it: a stroke, a prediction, a correction,
an Accept, a new segment, a contour command. Undo takes back the latest
step, whatever made it. Redo brings back the recorded result and runs no
model again.

For a stroke followed by a prediction, the first Undo removes the
prediction and the second one removes the stroke. A prediction is a step
even when nobody touches it, and it ends Redo. A hover, an unfinished
calculation and a request that was cancelled before a result showed take
no step.

| Call                                                                                                                                                                                                          | Undo step                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `modifySegment(s)`, `addSegment`, `removeSegment`, `copySegment`, `updateSegment` with a label or a color, `helpers.clearSegmentValue`, the threshold helpers, `growCut.run`, `interpolate`, contour commands | Always one. These calls have no `recordHistory` option        |
| `addAnnotation(s)`, `updateAnnotationData`, `removeAnnotation`, `copyAnnotations`, `setAnnotationLabel`, `hydrate` of an annotation tool                                                                      | Only with `recordHistory: true`                               |
| `addSegmentations`, `updateSegmentations`, `updateSegment` with statistics only, a direct voxel write                                                                                                         | None                                                          |
| `helpers.moveSegmentToPrivateLabelmap`, `helpers.convertStackToVolumeLabelmap`, `helpers.convertVolumeToStackLabelmap`                                                                                        | None. Nothing changes on screen, and earlier steps still work |

An application also loads and restores annotations with the calls of the
second row, so they record only when you ask. Pass `recordHistory: true`
for an action of the user, and leave it out for an import. `setSliceRange`
records a step unless you pass `recordHistory: false`.

Remove `recordHistory` from the calls of the first row. The `api-names`
codemod drops a literal `true` and reports every other value. JavaScript
ignores it, also when it is `false`, so a loading path that used these calls
without a step now gives the user something to undo.

**Writing voxels yourself.** You can write to a mask image directly and
report it. Undo then takes back only the voxels that are still the user's.
A step that your writes replaced completely takes no press. If you write
the value that a voxel already has, Undo cannot tell. Use
[`modifySegment`](#edit-a-segment-from-the-application) for a change that
the user should be able to undo.

```ts
function writeVoxels(imageId: string, indices: number[], label: number) {
  const pixels = cache.getImage(imageId)?.voxelManager;
  if (!pixels) return;
  for (const index of indices) pixels.setAtIndex(index, label);
  segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
    liver.segmentationId
  );
}
```

Unloading one collection retires
dependent undo and redo steps. An atomic step affecting two collections
retires as a whole. Independent steps keep their order. A deleted segment
comes back while only recorded steps reused its number. If your
application gives a mask other images, the steps that wrote to the old
images end. A read-only or locked segment holds the step until access
returns, and Undo does not skip to an older one. Changing the layout
leaves the timeline intact.

```ts
const history = utilities.HistoryMemo.DefaultHistoryMemo;
function undoOnce() {
  return history.undo();
}
```

Use `canUndo` and `canRedo` for toolbar state. `undo(3)` and `redo(3)`
apply up to three presses, including points of an unfinished drawing.
They return true if anything moved and stop at a refusal.

An application memo that refers to stored items can declare them as
`dependencies` with live handles. Change data in `restoreMemo` and send
your events in `onRestored`, which runs when the whole step is back.
`canRestore` can return `'superseded'` when nothing is left to restore.
An edit that a listener makes during Undo or Redo is a step of its own.

## Edit a segment from the application

Use `segmentation.modifySegment` for the result of an algorithm, a server
or a model. Tools use the same editor, so locks, overlap, layers and Undo
work alike. The target is the live segment, not a pair of IDs. A handle
whose segment was removed or replaced is refused, also when another
segment now has its number.

```ts
async function storeResult(ct: CoreTypes.IImageVolume, data: Uint8Array) {
  const tumor = segmentation.get('organs')?.segment(3);
  if (!tumor) return false;
  // 1 inside and 0 outside, one value for each voxel of the grid.
  return segmentation.modifySegment(tumor, 'set', { grid: ct, data });
}
```

| Operation  | The target segment                                   | Other segments                                                                       |
| ---------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `'add'`    | Gains the marked voxels and keeps the rest           | Lose marked voxels as `overwriteMode` allows, also where the target already had them |
| `'remove'` | Loses the marked voxels                              | Stay. It does not bring back a label that an earlier edit replaced. Undo does        |
| `'set'`    | Becomes exactly the given shape. The rest of it goes | As with `'add'`, for the whole new shape                                             |

`overwriteMode` says which other segments may lose voxels. The option of
the call wins, then the mode of the application, then `'all'`. The same rule
holds for brushes, scissors, predictions and your own edits. A locked segment
keeps its voxels in every mode.

- `'all'` takes voxels from every editable segment, hidden ones too.
- `'visible'` takes them only from segments that show in the viewport, so
  pass `viewport`. Without one the edit fails with an error. It reads the
  eyes and the scope of that moment.
- `'none'` keeps every other segment, so segments can overlap.

The eraser follows it too. With `'all'` it clears every editable segment
under it, on every layer. With `'visible'` it leaves the hidden ones, and
with `'none'` it clears only the selected segment. `modifySegment` with
`'remove'` always erases its target alone.

The application sets its mode with `segmentation.overwriteMode` of the tools
`init`, and changes it later with `segmentation.setOverwriteMode`:

```ts
function allowOverlap(allowed: boolean) {
  segmentation.setOverwriteMode(allowed ? 'none' : 'all');
  return segmentation.getOverwriteMode();
}
```

Another value throws a `RangeError` and changes nothing. The new mode holds
from the next edit. A stroke in progress, a running calculation and a preview
keep the mode that they began with, also after Undo and Redo. In a session of
AI markers that is the mode of its first request, until Accept or Reject.
Setting the mode is no undo step and sends no event.

For example, a tumor inside the liver takes its voxels from the liver
with `'all'`. With `'none'` the liver stays whole, and removing the tumor
later leaves no hole.

### Say where the voxels are

- **A volume.** `grid` is an image volume, or an object with the same
  `dimensions`, `origin`, `spacing` and `direction`. It has to match the
  grid of the mask.
- **Images.** `grid: { imageIds }` names source images in the order of the
  slices of your data: one image of a stack, an X-ray, or a series that is
  no regular volume. `'set'` replaces the shape on these images and keeps
  the others.
- **Runs.** Give `runs` in place of `data` for a small part of the grid:
  sorted `[start, end)` pairs of voxel indices. `'add'` and `'remove'` take
  them.

```ts
function paintOneImage(
  lesion: LiveSegment,
  imageId: string,
  start: number,
  end: number
) {
  return segmentation.modifySegment(
    lesion,
    'add',
    { grid: { imageIds: [imageId] }, runs: [start, end] },
    { overwriteMode: 'none' }
  );
}
```

In a 4D series `imageIds` also name the phase. For a volume grid pass the
`viewport` that shows the phase, or `dimensionGroupNumber`.

### Change several segments together

`modifySegments` takes one edit for each segment of the same segmentation
and phase. All of them are checked before the first write. The edits
apply in order, so the last one wins a shared voxel in the mode `'all'`.
The group is one undo step.

```ts
function storeOrgans(
  grid: CoreTypes.IImageVolume,
  liverMask: Uint8Array,
  spleenMask: Uint8Array
) {
  const organs = segmentation.get('organs');
  const liverSegment = organs?.segment(1);
  const spleenSegment = organs?.segment(2);
  if (!liverSegment || !spleenSegment) return Promise.resolve(false);
  return segmentation.modifySegments(
    [
      {
        target: liverSegment,
        operation: 'set',
        input: { grid, data: liverMask },
      },
      {
        target: spleenSegment,
        operation: 'set',
        input: { grid, data: spleenMask },
      },
    ],
    { viewport: leftViewport, preview: true }
  );
}
```

### Run slow work inside the call

Pass a function when the result needs time. It gets a private copy of the
segment, so a worker can take the buffer. The result is refused with
`changedWhileRunning` when any voxel of the segmentation changes meanwhile,
also one of another segment, layer or time point. A segment that is added or
removed, `updateSegmentations` on this segmentation, and a new label or color
of the target refuse it too. So does a pane that goes to another time point,
unless the call names its `dimensionGroupNumber`. Work that you start before
the call has no such check.

A mask can miss an image while the work runs, because your application still
loads it. The work takes that image as empty. If it is there with a mark in it
when the work ends, the result is refused. Load the mask completely before you
start work on it.

```ts
function smoothLesion(lesion: LiveSegment) {
  return segmentation.modifySegment(
    lesion,
    'set',
    ({ mask, dimensions, signal }) => smoothMask(mask, dimensions, signal),
    { viewport: leftViewport }
  );
}
```

Return a binary image with the size of `mask`, or `undefined` to cancel.
`signal` aborts when the user cancels. The input also has `imageIds`, one
for each slice, with `undefined` where a phase has no image. `origin`,
`spacing` and `direction` are missing for images that are no regular grid.
The second argument builds a mask of all other segments when you call it.

### Read the result

- `true`: the edit is stored, or its preview shows.
- `false`: nothing changed, or the edit was cancelled or refused. A refusal
  fires `CHANGE_REFUSED` with the reason.
- A rejected promise: the input is wrong, such as another grid, a value
  other than 0 and 1, or images of two phases.

An edit is stored as a whole or not at all. When the cache has no room for
a layer, the edit is refused with `representation`, and does not reject.
`copySegment`, `addSegment` and `moveSegmentToPrivateLabelmap` throw then.

| Reason                          | Meaning                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `noTarget`                      | The segment was removed or replaced. Get it again                                                                  |
| `locked`, `readOnly`            | The target, or every marked voxel, is protected                                                                    |
| `hidden`, `collection`, `scope` | The given viewport hides the segment or leaves it out. `scope` is also the answer when a 4D mask has no such phase |
| `imageUnavailable`              | The mask has no image for a marked slice of that phase                                                             |
| `representation`                | The source is a contour or a surface, or the cache has no room for another layer                                   |
| `changedWhileRunning`           | The voxels changed while your function ran                                                                         |
| `maskPending`                   | The user corrected the open preview, so a new prediction does not replace it. Accept or reject first               |

## Preview without changing stored pixels

The segmentation owns the preview for a phase. A matching reconstruction
can show it even when the original pane is closed. A preview has separate
rendering colors and never adds a synthetic segment to stored data. The
selected segmentation and phase of the supplied viewport determine which
preview you address.
Stored pixels, measurements, exports and conversions see committed content.
A preview can erase or paint a real segment numbered 255.

The brush setting controls whether a stroke edits the preview. With
preview disabled the stroke commits immediately, even with an AI result
pending in the same phase. Reject or Escape keeps the committed stroke.
Accept preserves the newer stroke where they overlap. Undo Accept restores
the pending preview and leaves the stroke in place. The stroke has its
own undo step. A preview brush that accepts a single click by itself makes
one step of the click and its acceptance.

An ordinary eraser trims a proposal even where the stored mask is empty.
Every pane showing that phase sees the correction. Accept omits the
erased region. Reject drops the proposal and keeps any edits the stroke
made to stored voxels. To work entirely inside the draft, enable brush
preview.

```ts
async function previewSmoothing(lesion: LiveSegment) {
  const ready = await segmentation.modifySegment(
    lesion,
    'set',
    ({ mask, dimensions, signal }) => smoothMask(mask, dimensions, signal),
    { viewport: leftViewport, preview: true }
  );
  return ready && !!segmentation.getPreview(leftViewport);
}

function finishPreview(accept: boolean) {
  const preview = segmentation.getPreview(leftViewport);
  if (!preview) return false;
  return accept ? preview.accept() : preview.reject();
}
```

Add `preview: true` to any [edit from the
application](#edit-a-segment-from-the-application). The panes show what
Accept will store, for every affected segment, with the `overwriteMode` of
the call. A new prediction replaces one that nobody touched, and Undo shows
the earlier one again. A prediction with corrections of the user stays until
they accept or reject it.

**Accept and Reject each record one decision** for
a published preview on that segmentation and phase. Undo reopens the corrected result, including
erasures and completed prompts, without running inference again. Ask for
a fresh handle with `segmentation.getPreview(viewport)` after Undo.
The old handle stays closed. Only Accept and its replay write stored
pixels or emit a mask data change. Accept also succeeds when the
corrections cancel out: it closes the preview, records the decision and
sends no data event.

A preview follows its segment when the library moves it to another layer,
through Undo and Redo too. If your application replaces the mask images or
the segment, the preview on them ends without a Reject. Other strokes and
phases remain available. Reacquire
the preview handle before acting on them. A stale handle cannot change
the replacement data.

**Locks count at the moment you look.** A segment that is locked while a
preview is open keeps its voxels, and the panes show that at once. Accept
stores exactly what the panes show. A prediction, or a preview from the
application, keeps the part that a lock holds back. That part shows when
the lock goes, also when the preview was made under the lock and after Undo
of an Accept that stored only a part. A brush is different: a stroke leaves
out what is locked while the user draws, for good. After a lock or an
unlock, call `getPreview(viewport)` again.

If a lock covers the whole preview or the target segment, Accept returns
`false` and the preview stays open. The same happens when the cache has no
room for the layer that an overlap needs: try again when there is room.
Redo stores what the Accept stored. History retains the changes needed to
reopen the preview until the entry is evicted or cleared.

| Decision | Undo                                               | Redo                                           |
| -------- | -------------------------------------------------- | ---------------------------------------------- |
| Accept   | Restore the previous pixels and reopen the preview | Commit the same edit and close the preview     |
| Reject   | Reopen the preview with stored pixels unchanged    | Close the preview with stored pixels unchanged |

For example, **Accept → Undo → Reject** replaces the earlier Redo with
a new decision. Undo now reopens the preview. Redo rejects it again.
To keep the result, reopen it and choose Accept. A stroke that erased
both pending and stored pixels still has its own Undo.

Connect Undo to its own button. Cancelling a request before the first
result arrives adds no step, so calling Undo automatically after a
cancellation could reverse an unrelated edit. If a newer result appeared
and you rejected it, a delayed prediction from an earlier request cannot
reopen the preview.

```ts
function onUndoClick() {
  if (!history.undo()) return;
  return segmentation.getPreview(leftViewport);
}
```

An editable pane can reject pending work even if the data was locked
after previewing. Accept needs a writable target. A view-only pane can do
neither. Use `left.cancel()` for Escape. Use `display.cancel({ collectionId })`
only to explicitly cancel that collection's work across panes. To preserve
finished previews on a layout change, release the old viewport normally.
Escape records Reject when it dismisses a published preview. Cancelling
an unfinished stroke or a request with no result, closing a pane and
unloading a collection create no Reject step. Unloading retires the
associated history. Clearing history keeps any open preview editable.
Undo while a marker request is still running takes the marker back.

For low-level cleanup, give `utilities.segmentation.IslandRemoval` from
the **tools** package a separate binary prediction. It modifies its input.
This keeps earlier brush strokes outside the operation. Large previews can
still block the main thread. Measure your own mask sizes before enabling
interactive updates on each slider tick.

## Connect navigation and input

`synchronizers.createImageSliceSynchronizer(name)` links compatible
displayed planes, including reconstructions without acquired image IDs.
It maps the slice center through the registration and chooses the nearest
target plane. Each viewport keeps its own pan, zoom, orientation,
dimension group and edit target. Panning or zooming alone leaves the
linked slice in place. Try [Link reconstructed slices](pathname:///live-examples/linkedReformats.html).

Choose one shortcut owner per viewer. A standalone viewer can opt in to
the built-in bindings. Bind once on the viewer container and dispose the
binding on unmount.

```ts
function attachShortcuts(viewer: HTMLElement) {
  return hotkeys.bind(viewer);
}

function attachCustomShortcuts(viewer: HTMLElement) {
  return hotkeys.bind(viewer, {
    ...hotkeys.defaults,
    'Mod+Shift+U': 'redo',
    r: ({ viewport }) => viewport.render(),
  });
}
```

The defaults include undo, redo, Enter to accept, Escape to cancel one
interaction and Backspace or Delete for the unfinished drawing. An app
with an existing shortcut manager calls these operations directly. Let a
focused editor or dialog consume its keys first. Offer Delete to the
drawing before deleting a selected annotation. Ignore repeat keydowns
for single actions.

```ts
function deleteSelected(event: KeyboardEvent, annotationUID: string) {
  if (event.repeat || annotation.removeLastPoint(leftViewport)) return;
  if (
    !annotation.state.removeAnnotation(annotationUID, {
      viewport: leftViewport,
      recordHistory: true,
    })
  )
    console.log('Annotation was kept');
}
```

Wait for `utilities.jumpToSlice` or `utilities.scroll` from
`@cornerstonejs/core` when loading another stack image. The requested
index changes immediately. The load can end in failure, and a newer jump
can supersede it. A viewport can still show the previous pixels while
its status is `LOADING` or `LOAD_FAILED`. In either case a drawing
check returns `{ allowed: false, reason: 'imageUnavailable' }`.
Retry the same index or navigate to a different image. Use `NEW_IMAGE`
to follow the actual source and `IMAGE_RENDERED` to follow drawing.

Pressing on a moving pane pauses playback before the drawing starts.
This includes playback in a linked pane or in a shared dynamic volume.
Pan, zoom and window level keep playing. When you write a synchronizer
that changes slice position, set `synchronizesPosition: true` in its options.
Listen for `utilities.cine.Events.CLIP_STOPPED` from the tools package on
the playing viewport's element to update your play button.

Use `annotation.state.setSliceRange(uid, { start, end }, { viewport })`
on a rectangle or circle threshold ROI. Pass either boundary or both
as world points or coordinates along the ROI axis. The range and its
handles move together in one undo step. The updated contour planes and
image references are ready for export as soon as the call returns, including
after undo or redo. Keep the source loaded to resolve new image references.
Saved annotations no longer keep
`metadata.enabledElement`. A user can close the original viewport. Pass
the viewport that initiated the edit. If you need a compatible pane for
navigation, `tools.getViewportForAnnotation(record)` returns a viewport
or `undefined`.

### Custom tools

- Extend `AnnotationDisplayTool` to draw findings, including linked text.
  Extend `AnnotationTool` for interactive geometry. In a custom tool,
  call `this.createMemo(element, record)` before editing and
  `this.doneEditMemo()` after the final change. For application edits
  use `annotation.state.updateAnnotationData` or
  `annotation.state.removeAnnotation` with `recordHistory: true`.
  The static `createAnnotationMemo` returns a pending step. A caller
  using it directly must check the result and push the memo to
  `utilities.HistoryMemo.DefaultHistoryMemo` from core only if
  `memo.commitMemo?.()` returns true. Then use Undo. Calling
  `restoreMemo()` yourself sends no event.
- Add `onNewImage(evt)` to a tool that follows the slice of a stack. The
  library calls it like `onCameraModified`. A stack fires the camera event
  when an image is asked for and `NEW_IMAGE` when it shows.
- A custom brush strategy marks voxels through the voxel manager of its
  operation data. The stroke stores them once, on release, with locks and
  `overwriteMode` applied. Remove `createMemo`, `segmentsLocked` and
  `overwriteSegmentIndices` from the strategy.
- A custom contour tool with `calculateStats` clears
  `annotation.invalidated` when it has measured.
- `cancelActiveManipulations(element)` keeps the last geometry of a simple
  measurement. Use `view.cancel()` to discard an unfinished drawing.
  For a new arrow or label, `getTextCallback(reply, detail)` receives
  `detail.signal`. Close the dialog when it aborts. A late reply cannot
  create a finding after cancellation.
- Draw temporary guides with `static annotationKind = 'toolState' as const`.
  A finished guide sends `ANNOTATION_COMPLETED` like a finding, but it adds no
  undo step and `getAnnotations` does not list it. For a guide,
  `this.createMemo` returns `true` and leaves `this.memo` empty. Test the
  answer, not `this.memo`, to decide whether the gesture may go on.
  Use `static viewportLocal = true` for guides tied to one pane. Add
  `static erasable = true` if the eraser and `removeAllAnnotations()`
  should remove them, as they remove a magnifying glass.
  The AI package exports `MarkerIncludeTool`, `MarkerExcludeTool` and
  `BoxPromptTool` for that purpose. Prompts belong to their pending mask. Undo
  and Redo bring them back with it and never run the model. A locked or hidden
  mask refuses a new prompt with `CHANGE_REFUSED`.
- For `getMeasurements()`, give a measuring tool a static
  `readMeasurement(stats)`. It receives one stored result and returns the
  values to report, or `undefined` while the result is incomplete. The
  results come from the `cachedStats` keys that name a target, which start
  with `imageId:`, `volumeId:`, `videoId:` or `frameOfReference:`. A
  subclass without its own `readMeasurement` reports the values and the
  name of its parent. Declare the values to narrow them in TypeScript.
  A result written outside the tool's calculation counts as current only
  while the annotation is not `invalidated`.

```ts
declare module '@cornerstonejs/tools' {
  interface CustomToolMeasurements {
    Thickness: { thickness: number; unit: string };
  }
}

/** Assign as `static readMeasurement = readThickness` on the tool. */
function readThickness(stats: Record<string, unknown>) {
  const { thickness, unit } = stats;
  return typeof thickness === 'number' && typeof unit === 'string'
    ? { thickness, unit }
    : undefined;
}

function logThickness(annotationUID: string) {
  for (const result of annotation.get(annotationUID)?.getMeasurements() ?? []) {
    if (result.toolName === 'Thickness') console.log(result.thickness);
  }
}
```
