---
id: state
title: State
summary: Add measurements, query stored annotations and remove a measurement family.
---

# Annotation state

Use `annotation.state` for stored data. A tool records its handles in world
coordinates, along with the tool name and the view reference used to create
the measurement. Each finding has one `collectionId`. If you only have one
reader, Cornerstone uses `default` for you.

## Annotation data

A probe, for example, has a single handle. The tool fills in details such
as the plane, frame of reference, referenced image and dimension group from
the current viewport. Keep these fields when importing or exporting data.

```ts
import { annotation } from '@cornerstonejs/tools';

const probe = annotation.state.getAnnotation(probeUID);
if (probe) {
  const { metadata, data, collectionId } = probe;
  console.log(collectionId, metadata?.referencedImageId, data.handles?.points);
}
```

## API

Use a query for stored annotations, including those on other slices.
All supplied fields must match. Omitting all fields returns every stored
annotation, including stored segmentation contours. Tool guides and
temporary MPR cuts stay outside these results. Omit unused filters.
A supplied `undefined` field is an error.

```ts
const { state } = annotation;
const query = {
  toolName: 'Length',
  collectionId: 'reader-a',
  FrameOfReferenceUID,
};
const lengths = state.getAnnotations(query);
const count = lengths.length;
```

To add a measurement from an enabled pane, pass the viewport. Cornerstone
checks the drawing destination. For an independent import, pass a collection
ID or omit the options for the default collection. Put the frame of reference
in `record.metadata.FrameOfReferenceUID`.

```ts
const uid = state.addAnnotation(record, { viewport });
if (uid) console.log(state.getAnnotation(uid));

const imported = state.addAnnotations(records, { collectionId: 'reader-a' });
```

An add returns its UID or `undefined` when refused. The batch form
validates all records before adding them and returns a list of UIDs.

```ts
const removed = state.removeAnnotation(probeUID, { recordHistory: true });
```

### Undo is your choice here

Applications use these calls to load a report and to carry out a wish of the
user. Cornerstone cannot tell the two apart, so a call takes an undo step only
with `recordHistory: true`:

| Call                                                                                                              | Undo step                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `addAnnotation(s)`, `updateAnnotationData`, `removeAnnotation`, `copyAnnotations`, `utilities.setAnnotationLabel` | Only with `recordHistory: true` |
| A drawing, an edit or a deletion with a tool                                                                      | Always                          |

Leave the option out for imported data. Segments are different: their commands
[always record](../segmentation/state.md#working-with-stored-data).

Removing a parent also removes its children. `removeAnnotations(query)`
checks all matching families first. An empty query matches the whole store.
Reserve `removeAllAnnotations()` for teardown. It releases protected
annotations too and retires history that depends on them. To close one
reading, call `unload({ collectionId })`. Independent edits remain undoable.

Positional selectors have been removed. For a panel that includes eligible
hidden or off-slice rows, use
[viewport display](./visibility.md). For persistence, see
[save and restore](./annotationManager.md).
