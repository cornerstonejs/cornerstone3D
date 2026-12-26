---
id: display-migration
title: Migrate a viewer from 5.x
summary: Check imports, counts, panel actions, protected data, contour holes, keyboard shortcuts and exports.
---

# Migrate a viewer from 5.x

Start with the [complete codemod workflow](./index.md#preview-all-eight-codemods).
Use the [API map](./3-api-map.md#what-the-codemods-handle) for individual
calls and this page to check the resulting workflows.
Run the viewer with a study that has two related series, an imported report
and an editable segmentation. Compare the result with 5.x before accepting
the migration. A successful build can still leave a panel empty or an
export incomplete.

## Before you compare screenshots

Use the same plane, group, window and effective image quality. The default
[oblique navigation step](./2-rendering-changes.md#the-slice-grid-of-a-volume-view)
changed to `'l1'`. This affects slice counts. Sampling inside a slab is
a separate calculation. Check [how the progressive loader rounds the
middle index](./2-rendering-changes.md#the-default-window-of-a-streaming-volume)
and wait for the final image quality before comparing the default VOI.
Use `viewport.reset()` for framing and all mounted sources,
`viewport.resetViewState()` for framing, and
`viewport.resetDisplaySetAppearance(displaySetId)` for one layer.

## Same name, changed behavior

Each check below can be run in that viewer. The
[example migration](#try-the-example-viewer) exercises several of these
changes together.

| API                                                                                                                               | 5.x                                                                                                                         | 6.0                                                                                                                                                                                                                                                                                    | Migration and check                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `annotation.state.addAnnotation`                                                                                                  | Adding by frame could fire one event per matching tool-group viewport. The default manager could append the same UID twice. | One `ANNOTATION_ADDED` per addition. A duplicate UID throws before insertion.                                                                                                                                                                                                          | [Subscribe to both events](#import-without-duplicate-rows). Open a second pane, add once and expect one row. Retry the UID and expect the original record to remain.         |
| `LengthTool.hydrate`                                                                                                              | Callers often used the event and ignored the return value.                                                                  | Read `result?.annotationUID` on the returned annotation. Other tools have their own signatures.                                                                                                                                                                                        | [Hydrate in a live viewport](#import-without-duplicate-rows). Compare the ID with the event and check both origin IDs.                                                       |
| `annotation.state.getAllAnnotations`                                                                                              | An annotation could represent one hole. Tool guides could appear in state.                                                  | One region includes its holes. Temporary guides and projected cuts do not count as stored findings.                                                                                                                                                                                    | [Import a region with two holes](#convert-a-contour-with-holes). Expect one row and two inner boundaries.                                                                    |
| `annotation.state.removeAnnotation`, `segmentation.removeSegment`, `removeSegmentation`, `segmentation.helpers.clearSegmentValue` | Code could delete locked data.                                                                                              | A protected record or affected child can block the operation.                                                                                                                                                                                                                          | [Check the result](#delete-restore-or-close-a-study). Lock a segment and try to delete the segmentation. Expect `false` and the original data.                               |
| `annotation.state.removeAllAnnotations`, `segmentation.removeAllSegmentations`                                                    | Bulk cleanup could remove locked entries.                                                                                   | These release data, including protected data, and retire history that depends on it. The first also removes magnifying glasses, which `getAllAnnotations` does not list.                                                                                                               | Use only for teardown. Make an independent edit in the other store first. Its Undo must still work.                                                                          |
| `segmentation.addSegmentations`                                                                                                   | An application installed each representation on each pane.                                                                  | Registration displays compatible data. The sole eligible segmentation becomes the initial target. With multiple candidates, choose the target with `context.forViewport(viewport).configure({ activeSegmentationId: id })`. Each viewport chooses one representation per segmentation. | Switch one pane to `'Contour'`. The other pane keeps its labelmap. To compare them use [two panes](./6-display-layer.md#add-the-data-once).                                  |
| `annotation.state.getAnnotation`                                                                                                  | A contour's child UIDs could point to cutouts.                                                                              | Lookup uses the region owner. A legacy hole UID is absent.                                                                                                                                                                                                                             | Keep the import mapping if a report references old child UIDs. [Inspect every ring](#convert-a-contour-with-holes) in the export.                                            |
| `ToolGroup.setToolActive`                                                                                                         | Some tools supplied their own Z and Y actions.                                                                              | Activating a tool supplies no application-wide undo shortcuts.                                                                                                                                                                                                                         | [Bind once per viewer](./6-display-layer.md#connect-navigation-and-input) or keep the application's commands. Activate two tools and verify one keystroke consumes one edit. |
| `ToolGroup.setToolDisabled` for a contour segmentation tool, a viewport in no tool group                                          | Contours drew only through the tool of the viewport's tool group. Disabling it hid them; with no tool group none drew.      | A segmentation draws its contours in every viewport that shows it, as it draws a labelmap or a surface, whatever the tool group holds. A tool group adds only editing.                                                                                                                 | Hide contours with the eye or the scope. Disable the tool, or open a viewport in no tool group, and expect the contours to stay.                                             |
| `ToolGroup.setToolConfiguration` of a contour segmentation tool with `fillOpacity` or another key that changes the look           | The tool's configuration changed how contours looked. Two tool groups could draw one segment differently.                   | A contour of a segmentation takes its look only from the display styles, as a labelmap does. The tool keeps what shapes the outline and what it draws while it edits. A freehand ROI keeps every key.                                                                                  | Set the look with `segmentation.setDefaultStyle('Contour', style)`. Change the tool's `fillOpacity` and expect no change.                                                    |
| `SEGMENTATION_RENDERED` for a Contour representation                                                                              | It fired when the image rendered, before the annotation render drew the contours of that render.                            | It fires once the annotation render has drawn the contours of that render. A labelmap or a surface fires it when the image has rendered, as before. Cuts for another plane can still arrive later.                                                                                     | Count the contour's SVG nodes in the listener and expect them there.                                                                                                         |

**Other differences to check.** A 5.x volume pane could show a CT Length
on a PET-only pane in the same frame. [The default scope](./6-display-layer.md#choose-what-travels-between-panes)
now checks the annotation source and dimension group. For a 3D surface,
a different frame of reference also prevents display. Transform the
geometry into the displayed frame before registering it. Never fix a
coordinate mismatch by changing the frame UID alone.

**Representations.** A 5.x add call chose the representation of one
viewport. In 6.0 every compatible viewport draws the type given to
`addSegmentations`. The codemod removes each simple add call and leaves
a comment in its place that names the type it added. For a labelmap or
contours on a 3D viewport a third line names
`setRepresentation('Surface')`, and begins "If this is a 3D viewport"
where the file does not tell the viewport's type. Delete the comment
once the viewport is checked, and each add call the codemod reported
that restates that type. Keep a choice
only where a viewport draws another type: `view.configure({ defaultRepresentation })`
for all masks in that viewport, or the mask's `setRepresentation(type)`
for one mask. A 3D viewport shows segmentations only as surfaces. One that
showed a 5.x labelmap volume needs `'Surface'` chosen, which converts the
labelmap with the add-on, and `'Labelmap'` or `'Contour'` chosen for it
throws. When every 3D viewport should show surfaces, give the 3D type
that application default instead:
`display: { defaultRepresentation: { volume3d: 'Surface' } }`. A 3D
viewport draws surface data by itself, with or without an image, and
skips a shared choice or a single application default of `'Labelmap'` or
`'Contour'`, preferences for planar views, so it needs no `'source'` of
its own to keep showing surfaces. Do not add
`display: { defaultRepresentation: 'source' }` or the built-in scope to
`init`: they are the defaults. Check a viewport that opens after the data
and a saved layout. See [Choose the representation](./6-display-layer.md#choose-the-representation).

### Other retained calls to check

| 5.x pattern                                                                                      | 6.0 behavior and check                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read a missing annotation or parent and immediately use its fields                               | Guard `getAnnotation` and `getParentAnnotation`. Both can return `undefined`. Verify a saved link after closing a reading.                                                                                                                                                                                                                                                                                  |
| Use `annotation.selection.deselectAnnotation` with one UID                                       | One UID still works. You can also pass an array. Check that other selected rows stay selected.                                                                                                                                                                                                                                                                                                              |
| Ignore `segmentation.addSegmentations`, `updateSegmentations` or `addRepresentationData` results | Check the returned boolean before updating a panel. Attempt a protected edit and verify the old data remains. A duplicate segmentation ID throws.                                                                                                                                                                                                                                                           |
| Convert a labelmap between images and a volume when a viewport changes plane or backend          | Delete the call: a viewport draws and edits either form on any plane and backend. `segmentation.helpers.convertStackToVolumeLabelmap` and `convertVolumeToStackLabelmap` change segmentation state; await their boolean. The first gives `false` while the headers that name the phases are missing: call it again later. `computeVolumeLabelmapFromStack` and `computeStackLabelmapFromVolume` return data |
| Treat `utilities.contourSegmentation.getContourHolesData` as a list of annotation links          | Each cutout has a `holeId` and canvas `polyline`. The owner supplies the annotation. [Convert old links](#convert-a-contour-with-holes) and check the ring count.                                                                                                                                                                                                                                           |
| Assume all contour, threshold and label edits succeed                                            | Check `false` from `utilities.setAnnotationLabel`, the `AnnotationMultiSlice` range setters, `segmentation.utilities.smoothContours`, `decimateContours`, `removeContourHoles`, `removeContourIslands`, `removeCompleteContourAnnotation` and the threshold helpers. Verify a locked edit leaves geometry unchanged. Each success is one undo step.                                                         |
| Ignore the destination of a contour operation                                                    | `copyContourSegment`, `convertContourSegmentationAnnotation`, `intersect`, `subtract`, `xor` and `segmentation.utilities.convertContourHoles` return the segment index or `false`. Check the returned index before selecting it.                                                                                                                                                                            |
| Read pixels from a segmentation without a pane                                                   | Pass the viewport to volume lookup, thresholds, statistics and `getUniqueSegmentIndices` when a pane can show a different phase. Check groups 10 and 20 separately. `getLabelmapImageIds` returns an array or `undefined`. `copySegment` takes `dimensionGroupNumber` to copy one phase of a labelmap or a contour segment, and copies every phase without it.                                              |

### Replace a worker only after handling its tasks

In 5.x a replacement could leave the previous worker running. In 6.0,
`registerWorker(name, createWorker, { overwrite: true })` terminates the
previous worker and rejects its running tasks. Await their results first
if you need them. Otherwise handle the rejected promises. An ordinary
registration without `overwrite` keeps the existing worker.

### Carry the 5.29 VOI APIs forward

Use `getVOILUTState()` on a planar or volume 3D viewport for the current
source. Supply a display set ID or volume ID to inspect one layer of a
fusion. A missing layer returns `undefined`. The optional second argument
on a planar viewport evaluates a proposed appearance against the image's
defaults. It leaves the live transfer function unchanged. The result uses
the legacy field `VOILUTFunction`. The appearance uses `voiLUTFunction`.

```ts
import {
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';

function checkVoi(
  viewport: PlanarViewport,
  sourceId: string,
  image: Types.IImage
) {
  const current = viewport.getVOILUTState(sourceId);
  const proposed = viewport.getVOILUTState(sourceId, {
    useVOILUTSequence: false,
  });
  const { data, width, height } = utilities.renderToImageDataCPU(image);
  return { current, proposed, data, width, height };
}
```

### Read VOI for the source that changed

On `DISPLAY_SET_APPEARANCE_CHANGED` read `detail.effective.voiRange` for
the window. The old `detail.VOILUTFunction` and
`detail.voiLUTSequenceApplied` described the transfer function in use.
Call `getVOILUTState(detail.displaySetId)` on the affected viewport. A
window and a function alone cannot describe an applied sequence. For the
old `invertStateChanged` check `changedKeys` and the cause. A mount reports
every effective key.

```ts
function readTransfer(
  viewport: PlanarViewport,
  event: Types.EventTypes.DisplaySetAppearanceChangedEvent
) {
  const { detail } = event;
  if (
    detail.viewportId !== viewport.id ||
    detail.renderingEngineId !== viewport.renderingEngineId
  )
    return;
  const state = viewport.getVOILUTState(detail.displaySetId);
  if (!state) return;
  return {
    range: detail.effective.voiRange,
    fn: state.VOILUTFunction,
    sequence: state.voiLUTSequenceApplied,
    invertChanged:
      detail.cause !== 'mount' && detail.changedKeys.includes('invert'),
  };
}
```

The CPU utility renders the image to RGBA bytes without a canvas. It does
not capture overlays or a viewport's camera. Check a LUT sequence, a
zero-width window, a fractional rescale and a PET image against your 5.x
reference. Align direct vtk.js imports with [the core dependency](./4-upgrade-step-by-step.md#direct-rendering-and-adapter-dependencies). Review imports of `dcmjs` in applications
that work with the scoped `@dcmjs-org` packages in adapters.

## Removed signatures and exports

- The tools package no longer exports `CONSTANTS` at its root. Use
  `display.defaultSegmentColor(index)` for a single default or import
  `COLOR_LUT` from `@cornerstonejs/tools/constants` for the palette.
- Replace `getAnnotations(toolName, element)` and `removeAnnotations(toolName, element)`
  with [object queries](#count-and-export-the-stored-records). Use `.length`
  in place of `getNumberOfAnnotations`. Passing an element to **add** an
  annotation is still supported.
- Use the root package, `@cornerstonejs/tools/annotation` or
  `@cornerstonejs/tools/segmentation`. Deep imports such as
  `@cornerstonejs/tools/annotation/annotationState` and
  `@cornerstonejs/tools/segmentation/getSegmentation` fail with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, including in dynamic imports and re-exports.
  Only two deeper segmentation entry points remain explicit exports,
  `segmentation/helpers/getSegmentationActor` and
  `segmentation/labelmapModel/labelmapPrimaryLayerFields`.
- Replace `createAndAddContourSegmentationsFromClippedSurfaces` and
  `computeContourData` with [explicit contour conversion](#work-with-projected-contours).
- For the remaining replacements see [the API map](./3-api-map.md).
  In particular, use display events for changes to presentation and
  rendered events for completion.

## Import without duplicate rows

Use the UID as the row key. A batch import through `addAnnotations`,
a snapshot restore or a segmentation contour import publishes one
`ANNOTATIONS_ADDED` for a nonempty batch. Subscribe before importing.
Handle removals when replacing an earlier set of records.

```ts
import { eventTarget } from '@cornerstonejs/core';
import {
  annotation,
  batch,
  context,
  Enums,
  LengthTool,
  segmentation,
  unload,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';

function observeRows(upsert: (record: ToolTypes.Annotation) => void) {
  const { ANNOTATION_ADDED, ANNOTATIONS_ADDED } = Enums.Events;
  function single(event: Event) {
    const { detail } = event as ToolTypes.EventTypes.AnnotationAddedEventType;
    // A detached import can omit both origin IDs.
    console.log(detail.viewportId, detail.renderingEngineId);
    upsert(detail.annotation);
  }
  function many(event: Event) {
    const { detail } = event as ToolTypes.EventTypes.AnnotationsAddedEventType;
    console.log(detail.collectionIds);
    detail.annotations.forEach(upsert);
  }
  eventTarget.addEventListener(ANNOTATION_ADDED, single);
  eventTarget.addEventListener(ANNOTATIONS_ADDED, many);
  return () => {
    eventTarget.removeEventListener(ANNOTATION_ADDED, single);
    eventTarget.removeEventListener(ANNOTATIONS_ADDED, many);
  };
}

function importLength(viewport: Types.IViewport, points: Types.Point3[]) {
  const result = LengthTool.hydrate(viewport, points, { readOnly: true });
  return result?.annotationUID;
}
```

There is one annotation store. Normalize your application's records
before calling `annotation.state.addAnnotations`. Keep stable UIDs and
validate the source metadata. A scope rule controls presentation. It
cannot preprocess or reject every tool-created record before insertion.
There is no replacement hook for a custom 5.x annotation manager.

## Count and export the stored records

Choose the extent of an export explicitly. This query includes hidden
findings across the whole frame, even on another series or slice. Add
`collectionId` to restrict the export to one reading. Omit unused keys.
An explicitly missing value such as `{ collectionId: undefined }` is
rejected to avoid widening a delete. Use `view.list` for
a panel that follows a pane's collection and scope.

```ts
function lengths(viewport: Types.IViewport) {
  const FrameOfReferenceUID = viewport.getFrameOfReferenceUID();
  if (!FrameOfReferenceUID) return [];
  const records = annotation.state.getAnnotations({
    toolName: 'Length',
    FrameOfReferenceUID,
  });
  console.log(records.length);
  return records;
}
```

Draw a Length on each of two series in one frame, then a third Length
and close its eye. A frame export should contain all three. A panel may
show fewer. A disabled viewport or missing frame should never turn an
intended frame export into an unrestricted query.

## Hide masks and leave measurements alone

A pane with `collections: {}` excludes **all** collections. It also
excludes annotations. For a "hide masks" command, close the eyes of
just the eligible segmentations. They remain in the panel and in state.

```ts
function masks(viewport: Types.IViewport) {
  const view = context.forViewport(viewport);
  return {
    hide() {
      return batch(() => {
        for (const { target } of view.list('segmentation')) {
          segmentation
            .get(target.segmentationId)
            ?.display.forViewport(viewport)
            .setVisible(false);
        }
      }).ok;
    },
    showOne(segmentationId: string, segmentIndex: number) {
      const mask = segmentation.get(segmentationId);
      const segment = mask?.segment(segmentIndex);
      if (!mask || !segment) return false;
      return batch(() => {
        mask.display.forViewport(viewport).setVisible(true);
        segment.display.forViewport(viewport).setVisible(true);
      }).ok;
    },
    showAll(segmentationId: string) {
      const mask = segmentation.get(segmentationId);
      if (!mask) return false;
      const indices = Object.keys(
        segmentation.state.getSegmentation(segmentationId)?.segments ?? {}
      );
      return batch(() => {
        mask.display.forViewport(viewport).setVisible(true);
        for (const index of indices) {
          mask
            .segment(Number(index))
            ?.display.forViewport(viewport)
            .setVisible(true);
        }
      }).ok;
    },
    inspect(annotationUID?: string) {
      return annotationUID ? view.inspect({ annotationUID }) : undefined;
    },
  };
}
```

Pass a valid ID before using optional chaining. An invalid target can
throw before the call returns. `eye` is the item's own visibility switch.
`visible` includes its parent and the pane's filters. `wouldDraw` also
accounts for the current image and renderer. Showing one segment opens
its parent's eye and leaves sibling eyes unchanged. Siblings whose eyes
were already open can therefore reappear. Keep one sibling explicitly
hidden to test this.

For the old **Remove from viewport** action, leave the mask out with
`context.forViewport(viewport).scope.exclude({ segmentationId })`.
`scope.reset({ segmentationId })` brings it back, and the eye only hides
it. A 5.x removal could make another mask active. In 6.0 excluding the
active mask clears that viewport's brush target and selects nothing
else. Choose the next target with `configure({ activeSegmentationId })`.
See [hide a row or leave it out of one viewport](./6-display-layer.md#hide-a-row-or-leave-it-out-of-one-viewport).
Neither the eye nor an exclusion changes the data.

### Replace a style or initialize an eye

Choose the level explicitly. Use `annotation.getDefaultStyle()` for
the application default. Set tool and representation defaults with
`annotation.setDefaultStyle('Length', style)` or
`segmentation.setDefaultStyle('Labelmap', style)`. For one viewport use
`view.setDefaultStyle({ toolName: 'Length' }, style)`. ToolGroup styles
and collection colors no longer cascade.

```ts
function importHidden(record: ToolTypes.Annotation) {
  return annotation.state.addAnnotation(record, { visible: false });
}

function replaceStroke(uid: string) {
  const item = annotation.get(uid);
  if (!item) return false;
  return batch(() => {
    item.display.resetStyle();
    item.display.setStyle({ color: 'gold' });
  }).ok;
}
```

For an additive patch, omit the reset. Direct writes to stored
`annotation.isVisible`, `annotation.isLocked` or `segment.locked` throw
in strict mode. Use the live handle's `lock()` or `unlock()`. Use
`item.display.setVisible(false)` for all inheriting panes or
`item.display.forViewport(viewport).setVisible(false)` for one.
A local `resetVisibility()` resumes the latest shared choice.
An optional lookup before import would silently miss the change.

## Delete, restore or close a study

If you saved a layout while the brush target was loading, restore the
layout before that mask arrives. After it loads, Cornerstone checks the
mask's identity. A snapshot taken while the mask was pending lacks that
identity, so `restore()` rejects the whole layout. See
[saving a layout](./6-display-layer.md#set-defaults-save-a-layout-and-reset-a-pane).

Save and restore standalone annotations. Save the segmentation separately
for any contours it owns. Use a user delete for an edit. A locked child can block deletion of its
whole family. A protected match can block the entire query. Restore can
also fail if it would replace protected data. Keep the panel in sync with
the result and listen for `CHANGE_REFUSED` for the reason.

```ts
function deleteLength(viewport: Types.IViewport, annotationUID: string) {
  return annotation.state.removeAnnotation(annotationUID, {
    viewport,
    recordHistory: true,
  });
}

function clearLengths(collectionId: string) {
  const query = { collectionId, toolName: 'Length' };
  const snapshot = annotation.state.save(query);
  if (!annotation.state.removeAnnotations(query)) return false;
  // The application owns this saved copy. Bulk deletion has no Undo step.
  return () => {
    if (!annotation.state.restore(snapshot)) {
      console.warn('The reading could not be restored.');
    }
  };
}

function closeReading(collectionId: string) {
  return unload({ collectionId });
}
```

Use `unload` when the data's lifetime ends. It removes that reading from
all panes, including protected data. It also retires dependent history.
An unrelated reading keeps its Undo and Redo. Use `item.display.forViewport(viewport).setVisible(false)` to
hide a drawing in one pane. Never use unload as a fallback for a refused
user edit.

### Restore an older layout on a 3D viewport

A layout saved before 6.0 can give a 3D viewport `'Labelmap'` or
`'Contour'`, as its own default or as a mask's choice. A 3D viewport shows
segmentations only as surfaces, so `restore()` throws for that layout and
keeps the viewport as it was. Migrate the layout before you restore it:
choose `'Surface'` where the PolySeg add-on is registered to convert, or
drop the choice. Then tell the user about each segmentation that the
viewport still cannot show: `inspect()` and `list()` give it
`reason: 'representation'`. A planar viewport takes the layout as it is.

```ts
import { Enums as CoreEnums } from '@cornerstonejs/core';

function restoreOlderLayout(
  viewport: Types.IViewport,
  layout: ToolTypes.DisplaySnapshot,
  canConvert: boolean
) {
  const view = context.forViewport(viewport);
  if (viewport.type !== CoreEnums.ViewportType.VOLUME_3D) {
    return view.restore(layout) ? [] : false;
  }
  // Without the add-on, drop the choice: the next one in order applies.
  const surface = canConvert ? 'Surface' : undefined;
  const ownDefault = layout.defaultRepresentation;
  const migrated: ToolTypes.DisplaySnapshot = {
    ...layout,
    defaultRepresentation:
      ownDefault === 'Labelmap' || ownDefault === 'Contour'
        ? surface
        : ownDefault,
    overrides: layout.overrides?.map((entry) =>
      entry.representation === 'Labelmap' || entry.representation === 'Contour'
        ? { ...entry, representation: surface }
        : entry
    ),
  };
  if (!view.restore(migrated)) return false;
  const rows = view.list('segmentation');
  const notShown = rows.filter(({ reason }) => reason === 'representation');
  return notShown.map(({ target }) => target.segmentationId);
}
```

`restoreOlderLayout` returns the segmentations to tell the user about, or
`false` when `restore()` refused the layout for another reason. Without
the migration `restore()` keeps throwing, so a layout from an unknown
source fails where you can see it.

## Convert a contour with holes

In 5.x a hole could be a child annotation. Import the old family together
and translate any saved references. In 6.0 the region owns the outer ring
and every cutout. An island inside a hole is another region. Load it
separately. Resolve missing links, independent labels or protection and
incompatible source planes before converting.

```ts
function convert(records: ToolTypes.Annotations, oldChildUID: string) {
  const { annotationUIDs, holes } =
    annotation.state.importLegacyAnnotations(records);
  const link = holes.get(oldChildUID);
  if (!link) return;
  const { annotationUID, holeId } = link;
  const region = annotation.state.getAnnotation(annotationUID)?.data.contour;
  console.log(annotationUIDs.length, region?.holes?.length);
  // Keep the owner UID and resolve the live handle when the user edits.
  return {
    cut(points: Types.Point3[]) {
      const contour = annotation.get(annotationUID)?.contour;
      return contour?.closed && contour.addHole(points);
    },
    fill() {
      return annotation.get(annotationUID)?.contour?.fillHole(holeId);
    },
  };
}
```

`addHole` takes world points and returns the new local hole ID or
`false`. A hole has no separate row, lock, collection or eye. Export the
outer `polyline` **and** every entry of `holes`. With an outer ring and
two cutouts, expect one stored region, two holes and no child records.
Delete it with `recordHistory: true` and undo once. Verify both cutouts
in the restored region and the exported geometry. When exporting RT
Structure Sets follow the [DICOM contour rules](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.8.6.html).
Keep the referenced image and phase of each ring when available. A
missing reference may be inferred when there is one unambiguous source
on the plane.

When a labelmap has uneven slice spacing, contour and RT Structure Set
export trace each committed mask image on its own plane. The export keeps
the image reference, layer and selected phase. For example, with frames at
0, 2, 4, 6 and 12 mm, the last ring stays at 12 mm. A previously opened
MPR does not move it. Keep those mask images in the cache during export.
Generating a 3D surface still requires a suitable volume grid.

### Check contours from masks and RT Structure Sets

Compare a file that 5.x exported with one from 6.0. These points differ.

- **Outlines go around the voxels.** They are half a voxel larger on each
  side than in 5.x, and a segment of one voxel has a contour. Export and
  import give every voxel back. The largest bidirectional grows with them:
  12.04 mm for 9 x 9 voxels of 1 mm, where 5.x gave 11.31 mm.
- **A cavity stays a cavity.** A mask with a hole gives
  `CLOSEDPLANAR_XOR` contours, and a mask at the image border gives a
  closed contour. In DICOM one such contour makes its whole ROI XOR. The
  export refuses a marker or an open line in the same ROI, so give it a
  segment of its own.
- **Markers and lines keep their type.** `POINT`, `OPEN_PLANAR` and
  `OPEN_NONPLANAR` (`Enums.ContourType` of core) come back from an import
  with `contour.closed` false and `contour.geometricType`, and go out the
  same. Set `renderOnePointAsCrosshairs: true` in the Contour style to see
  a marker.
- **An open contour encloses nothing.** It has no fill and gives no voxels.
  5.x filled every contour. Pieces that 5.x wrote for a mask at the image
  border still count as a region.
- **Coordinates move a little.** The export writes four decimals. The import
  puts a closed contour onto its image, which moves it by up to 0.01 mm, or
  0.09 mm in a file with one decimal. To tell whether a user edited a
  contour, compare it with the imported annotation, not with the file.
- **Long contours lose no shape.** Above 64 KB the export leaves out points
  inside straight runs. A contour from a mask no longer repeats its first
  point. If you write contour items yourself, use
  `AnnotationToPointData.contourData(points, closed)` from
  `utilities.contours` of the tools package.
- **A broken SEG rejects.** `createLabelmapsFromDICOMBuffer` rejects with the
  error of a bad frame and removes the images it made. It could wait for
  ever. Catch it and tell the user.
- **A very large bitmap SEG keeps its voxels.** With `BitsAllocated` 1 and more
  than 2,147,483,648 pixels in one file, which is from frame 8,193 of 512 x 512
  on, some older versions lose marks or put them into other frames, without an
  error: when they save, and when they read all frames from one uncompressed
  buffer. 5.29.8 is one of them. Nothing to change in your code.
  A correct file that was read wrong can be imported again. A file of that size
  that such a version wrote can lack voxels for good: export it again if you
  still have the original segmentation.

A cut through a stored spline or livewire outline makes it a freehand
contour, and Undo gives the spline back with its control points. It needs
`PlanarFreehandContourSegmentationTool`, which Cornerstone registers when a
pane shows contours. A cut inside a hole leaves the spline as it is.
Interpolated contours belong to the step of the drawing that made them, so
Undo and Redo move them together and send no
`ANNOTATION_INTERPOLATION_PROCESS_COMPLETED`.

### Recalculate and exchange ROI measurements

Compared with 5.x, Freehand, Spline and Livewire ROIs subtract inner ring
areas. Freehand also includes the inner edges in its perimeter and excludes
the cutout pixels from its intensity statistics. For a 10 × 10 mm region
with a 2 × 2 mm cutout, expect 96 mm² and a Freehand perimeter of 48 mm.
Spline and Livewire supply area. Do not assume they populate the Freehand
intensity or perimeter fields. Recompute old cached measurements when
comparing the results.

For DICOM SR, the Cornerstone adapters encode a closed path with each
cutout traversed in the opposite direction. Each connecting edge is
retraced so it contributes no area. A `99CS3D` text item records ring
lengths and traversal directions for editing after import. This item is
a Cornerstone convention. Readers that ignore it may interpret or edit
the shape differently. Check your receiving system with a known cutout.
Separate legacy measurements stay separate even if one encloses another.
See the DICOM definitions of [2D graphics](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.18.6.html)
and [3D graphics](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.18.9.html).

A second optional `99CS3D` item, `HoleControls`, preserves each hole's
control points and spline type for editing in Cornerstone. Older reports
without this item still import the rings. A missing or degenerate ring
does not shift the editing information onto a different hole.

### Check image references when importing contours

For an RT Structure Set, supply the referenced images and, when known,
the intended dimension group. A ring on the same slice in groups 10 and
20 cannot identify a phase by geometry alone. Without a reference or
group it stays unassigned and can appear in both compatible phases.
Reversing the source list has no effect.

If the named image cannot contain the contour, Cornerstone warns and
corrects the image only when one plane in the same phase matches.
Otherwise it retains the supplied reference. Each import summarizes the
corrected and unresolved references in one warning. It lists their
one-based positions in input order across contour sets and groups
consecutive positions into ranges. Review the unresolved references
before re-exporting. Check an outer ring and its hole together.

### Check units and segment statistics

The numbers below are right now and can differ from 5.x. Measure a known
study again before you compare saved values.

- **Lengths say mm only when mm is known.** That needs a pixel spacing in the
  file or a calibration by the user. Otherwise the units are `px` and `px²`,
  as on the 5.x stack viewport. If your application has its own metadata
  provider, return `hasPixelSpacing` in the `imagePlaneModule`. Without it a
  real spacing of 1 x 1 mm can read as pixels.
  `utilities.getCalibratedPixelSize(imageId)` of core gives the size in mm,
  or `undefined`.
- **SUV needs a factor that the loader used.** A PET whose factor is 0 or not
  finite says the unit of its file. So does a PET whose factor you registered
  after its images were loaded, because that changes no pixel: register the
  `scalingModule` first, or drop the images from the cache and load them again.
- **A PET with a factor for only some of its images has no common unit.**
  `volume.scaling` says SUV only when every image is in SUV. An ROI or a
  threshold ROI has the unit of the slices that it reads: `SUV`, `raw`, or
  `unknown` across both kinds. A segment does the same, with the unit of the
  file instead of `raw`. In 5.x the first factor counted for all slices. A tool
  of your own that calls `AnnotationTool.isSuvScaled` for such a volume gets
  `false`.
- **`peakValue`, `peakPoint` and `lesionGlycolysis` exist only for SUV.** They
  are optional in `Types.NamedStatistics`. `peakPoint.value` is the center of
  the sphere in the patient. Without a pixel size in mm there is no peak.
- **An empty segment has no `maxLPS` and no `minLPS`.** They were there with the
  value `null`. Read them as `stats.maxLPS?.value`.
- **A volume that your application makes says what its values are.** Set
  `metadata.Modality` in `createLocalVolume`, and set `volume.scaling` when the
  voxels of a PET are in SUV. Without it, `mean.unit` is `raw`, and there is no
  peak, no glycolysis and no `tlg`. ROI tools follow the same rule.
- **The volume of a segment follows the slice positions.** A missing slice is
  not filled in, and a single image uses the thickness of its file. Without
  a depth or a pixel spacing (US, MG, DX, video) the volume is a number of
  `voxels`. Show `volume.unit` and do not assume mm³.
- **The SUV peak** is the mean in a sphere of 1 cm³. In a regular volume it is
  the highest one around the ten hottest voxels, as in 5.x. When slices are
  missing or uneven, or the mask has images for some slices only, it is the
  sphere around the hottest voxel, over the slices that exist. The sphere is
  measured in mm and skips places outside the image. If a slice that it needs
  does not load, only the peak is missing.
- **A phase without a mask has no statistics.** The result is `undefined`.
- **A location** in `maxIJKs` is `pointLPS`. The third index of `pointIJK` is
  0 when a mask is measured image by image.
- **An image under the segment that has not arrived is loaded.** The promise
  rejects when it does not load. It used to count as 0.
- **`utilities.segmentation.computeMetabolicStats`** gives no `tlg` for a PET
  that is not in SUV, and rejects without a size in mm. It now measures
  series with missing slices too. For another or an unknown modality `tlg` is
  the plain sum of value times volume, and nothing says that it is SUV·mL.
- **A rectangle or a circle on a stack** keeps its result under `imageId:`,
  also when a volume of the series exists.
- **Start and end threshold ROIs** use the voxel axis along which the scan is
  stacked, so coronal and sagittal series give other values than in 5.x.

```ts
/** For a volume of `createLocalVolume` whose voxels are in SUV already. */
function markAsSuv(pet: Types.IImageVolume, suvbw: number) {
  pet.scaling = { PT: { suvbw } };
}
```

```ts
async function volumeText(viewport: Types.IViewport, segmentationId: string) {
  const segment = segmentation.get(segmentationId)?.segment(1);
  const stats = await segment?.computeStatistics({ viewport });
  if (!stats?.volume) return 'No mask in this phase';
  return `${stats.volume.value} ${stats.volume.unit}`;
}
```

Values that came with a report stay until the user changes the finding or
calibrates the image. New pixels do not replace them. A new label does not
measure the finding again.

### Recheck statistics for all imported 2D SR measurements

Provide the image plane metadata for the exact referenced frame. These
measurements are an exception to the rule above. When
Cornerstone recovers the plane, it marks the cached statistics for
recalculation, including for square pixels. The report values can still
be present before the first render. Compare the results after the tool
recalculates them from image pixels. With cross-series scope enabled,
check a coplanar slice and a different slice. If the plane cannot be
established, the measurement stays restricted to its reference image.

### Check 2D SR on non-square pixels

`utilities.worldToImageCoords` and `utilities.imageToWorldCoords` now use
column spacing for x and row spacing for y. The first pixel center stays
at `[0.5, 0.5]`. This corrects 2D SR import and export. Square pixels
and world coordinates in SCOORD3D are unchanged.

Cornerstone cannot tell which convention produced an existing SR.
If you know an older Cornerstone exporter swapped the two spacings,
prefer re-exporting from the original world points. If only the old 2D
coordinates remain, use the original frame's positive spacings to correct
each affected point once, before converting it to world coordinates.

```ts
function correctKnownSwappedSpacing(
  [x, y]: Types.Point2,
  [row, column]: Types.Point2
): Types.Point2 {
  return [((x - 0.5) * row) / column + 0.5, ((y - 0.5) * column) / row + 0.5];
}
```

With spacing `[0.7, 0.9]`, an affected point near `[3.07143, 2.83333]`
becomes `[2.5, 3.5]`. Applying this conversion to an already correct
report would move the measurement.

## Resolve brush events to labelmap frames

On acquired frames with uneven spacing or a shifted slice, the sphere
brush intersects the real mask planes in the selected phase. Each plane
uses its own origin, orientation and pixel spacing. A 3 mm brush centered
at 6 mm reaches the 4 and 6 mm planes of the example above. It leaves
the gap empty. One Undo reverses the entire stroke across those images.
When no common slice numbering exists, refresh the affected mask as a
whole. See [preview and history](./6-display-layer.md#preview-without-changing-stored-pixels)
for Accept, Reject and storage replacement.

`SEGMENTATION_DATA_MODIFIED` fires once for a stroke, when the button is
released. The panes draw the stroke before that. A cancelled stroke fires
nothing. The event reports zero-based `modifiedSlicesToUse`
in the edited labelmap's spatial grid. A stroke reports its own changes.
For example, if the 16 image IDs arrived in reverse order, slice 0 can
be the last input image. A sagittal brush can change several grid slices.
Use the volume for the edited layer and, in 4D, the event's phase.

```ts
import { utilities as toolUtilities } from '@cornerstonejs/tools';

function editedMaskFrames(
  detail: ToolTypes.EventTypes.SegmentationDataModifiedEventDetail
) {
  if (detail.voxelsUnchanged) return [];
  const {
    segmentationId,
    segmentIndex,
    dimensionGroupNumber,
    modifiedSlicesToUse,
  } = detail;
  const grid = toolUtilities.segmentation.getOrCreateSegmentationVolume(
    segmentationId,
    segmentIndex
  );
  if (!grid || !modifiedSlicesToUse) return undefined;
  // One entry for each slice, undefined where the phase has no image.
  const phase =
    dimensionGroupNumber !== undefined && 'numDimensionGroups' in grid
      ? (grid as Types.IDynamicImageVolume).getDimensionGroupSliceImageIds?.(
          dimensionGroupNumber
        )
      : undefined;
  const ids = phase ?? grid.imageIds;
  return modifiedSlicesToUse.map((k) => ids[k]);
}
```

If the event has no slice list or the layer has no regular volume,
refresh from the segmentation as a whole. The list is missing while the
mask has no volume, as on a stack that nothing has reconstructed, and when
an edit changed different slices on several layers. A local in-memory grid
can also have no image IDs. The indices still identify its voxel slices.

## Keep ordered lists and shared palettes in the app

The same UID can appear in several app-owned lists. Decide whether Next
stops at the last record or wraps to the first. Resolve saved UIDs against
the store again after an unload.

```ts
function nextInList(ids: string[], current: string, wrap = false) {
  const index = ids.indexOf(current);
  if (index < 0) return;
  return ids[index + 1] ?? (wrap ? ids[0] : undefined);
}

const colors = new Map<number, Types.RGB>([[1, [225, 98, 60]]]);

function applyColors(segmentationIds: string[]) {
  for (const segmentationId of segmentationIds) {
    for (const [segmentIndex, color] of colors) {
      segmentation.updateSegment({ segmentationId, segmentIndex }, { color });
    }
  }
}
```

An application owns its palette. Applying it to the data changes the
stored color. Each changed color is one undo step, so use this for a
choice of the user. For data that you load, put the colors into
`addSegmentations`, which takes no step. SEG export reads the stored
color, with a palette fallback, independently of viewport and selection.
For a screen-only override, get the segment with
`segmentation.get(id)?.segment(index)`, then call
`segment.display.forViewport(viewport).setStyle({ color })`.
Use `resetStyle('color')` at the same level to inherit again.
A temporary `setHighlight` does not affect the stored or exported color.

## Work with projected contours

MPR cuts are temporary. `segmentation.getContourCutsState(viewport, segmentationId)`
reports `'pending'` or `'complete'`. A completed job may have skipped
segments or produced no cuts on this slice. Check `detail.failedSegmentIndices`
on the completion event to identify segments without a usable result.
Subscribe before requesting cuts if you need those indices. The status
query alone reports completion. Generated cuts stay out of `getAnnotations`
and the source UID map.

Use a display subscription to update a panel. Use a separate callback for
the render event if you need the segmentation and representation type for
a rendered frame. For projected contours, listen for completion on this
engine and viewport, and check for an already completed result. This example
observes subsequent completions too. Dispose it on viewport replacement.

```ts
function watchContours(
  viewport: Types.IViewport,
  segmentationId: string,
  refresh: () => void,
  completed: (failedSegmentIndices?: number[]) => void
) {
  const { SEGMENTATION_RENDERED, SEGMENTATION_CONTOUR_CUTS_COMPLETED } =
    Enums.Events;
  const stop = context.forViewport(viewport).subscribe(refresh);
  function samePane(
    detail:
      | ToolTypes.EventTypes.SegmentationRenderedEventDetail
      | ToolTypes.EventTypes.SegmentationContourCutsCompletedEventDetail
  ) {
    return (
      detail.viewportId === viewport.id &&
      detail.renderingEngineId === viewport.renderingEngineId &&
      detail.segmentationId === segmentationId
    );
  }
  function rendered(event: Event) {
    const { detail } =
      event as ToolTypes.EventTypes.SegmentationRenderedEventType;
    if (samePane(detail)) console.log(detail.type);
  }
  function ready(event: Event) {
    const { detail } =
      event as ToolTypes.EventTypes.SegmentationContourCutsCompletedEventType;
    if (samePane(detail)) completed(detail.failedSegmentIndices);
  }
  eventTarget.addEventListener(SEGMENTATION_RENDERED, rendered);
  eventTarget.addEventListener(SEGMENTATION_CONTOUR_CUTS_COMPLETED, ready);
  if (
    segmentation.getContourCutsState(viewport, segmentationId) === 'complete'
  ) {
    completed();
  }
  return () => {
    stop();
    eventTarget.removeEventListener(SEGMENTATION_RENDERED, rendered);
    eventTarget.removeEventListener(SEGMENTATION_CONTOUR_CUTS_COMPLETED, ready);
  };
}
```

To derive geometry separately, use `polySeg.computeContourCuts` on a
supported source and `polySeg.createContourAnnotations` to build records.
Only add them with `annotation.state.addAnnotations` if you want stored
copies. A derived copy has its own lifetime and can become stale.

Here `sourceId` identifies a surface or labelmap. `targetId` identifies a
separate writable contour segmentation. The viewport supplies the cutting
planes. Each closed region is one annotation with any holes on
`data.contour.holes`. An open cut stays open.

```ts
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';

async function saveSections(
  sourceId: string,
  targetId: string,
  viewport: Types.IViewport
) {
  const cuts = await polySeg.computeContourCuts(sourceId, { viewport });
  const contours = polySeg.createContourAnnotations(cuts, {
    viewport,
    segmentationId: targetId,
  });
  return annotation.state.addAnnotations(contours);
}
```

A viewport with no cutting planes gives an empty map. The builder returns
an empty array when there are no matching cuts. The source and its current
representation stay unchanged.

## Choose a mask grid for conversion

A conversion can use the segmentation's source geometry even when another
series is the primary image in a fusion. Use `{ viewport }` to resolve
the current dimension group. To create a mask on a particular reference,
supply a loaded volume or the ordered frames explicitly. Use the same
`polySeg` import as in the previous example.

```ts
async function rasterizeOnCT(segmentationId: string, volumeId: string) {
  const mask = await polySeg.computeLabelmapData(segmentationId, {
    reference: { volumeId },
  });
  if (!mask) return; // The source changed during conversion.
  // A volume gives its ID. A stack and a named phase give image IDs.
  return 'imageIds' in mask && mask.imageIds
    ? { imageIds: mask.imageIds }
    : { volumeId: 'volumeId' in mask ? mask.volumeId : undefined };
}
```

Contours of a 4D series are converted phase by phase, and never merged.
Pass the `viewport` that shows the phase, or `dimensionGroupNumber`. If
nothing says which phase you mean, the call rejects and names the option.
The same holds for `computeSurfaceData`. A result that you asked for
belongs to you. The masks and surfaces that the display makes for itself
come and go with the contours.

For irregular acquisitions use `reference: { imageIds }`. The result refers
to cached mask data. Display choices stay independent of this calculation.
On a contour conversion failure, check `detail.error` on
`WEB_WORKER_PROGRESS` and handle the rejected promise. The event describes
the failed task and may have no segment ID. A failure on one contour can
reject the entire conversion. Keep the source data until the operation
succeeds. A missing label produces empty geometry.

On a tilted or turned series a contour fills one layer: the voxels that
its plane goes through. In 5.x an axial contour on a series tilted by 10
degrees filled a slab with about six times the voxels, and a contour on a
series turned within its slice lost voxels. Volumes from such conversions
change. Stored labelmaps stay as they are.

## Read surface coordinates without copying

`Types.SurfaceData.points` accepts a plain array, `Float32Array` or
`Float64Array`. Connectivity in `polys` can also be a `Uint32Array`.
When iterating, accept `ArrayLike<number>` in your helper. If your code
needs to push or splice, make a private copy with `Array.from` first.

## Try the example viewer

In the Cornerstone3D checkout, `packages/codemods/test/viewer` contains
the same small viewer at three stages. `before.ts` uses the 5.x public
API. `automatic.ts` records the output of the pinned CLI. `after.ts`
includes the manual choices above. `packages/codemods/test/editor` has the
same three stages for a small editor: a Reset button, undo steps, loaded
names, a preview and a 4D NIfTI file. Run these checks after building the
packages.

```sh
node --test packages/codemods/test/runner.test.mjs
pnpm run test:display-api
```

Run `tests/vitest-browser/migrateViewer.browser.test.ts` and
`migrateEditor.browser.test.ts` with the browser suite. The first one tests
the viewer. It opens a signed Length and an editable two-segment mask.
Verify that hiding masks leaves the Length alone, one segment can be
reopened without revealing a hidden sibling, a hidden Length remains in the
export, and the protected import survives Undo and a user delete. Closing
that import explicitly releases it. A 5.x lock alone allowed code to delete
the prior record. The migrated viewer makes that lifetime choice explicit.
