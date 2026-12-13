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
annotation, including segmentation contours and tool state.

```ts
const { state } = annotation;
const query = { toolName: 'Length', collectionId: 'reader-a', FrameOfReferenceUID };
const lengths = state.getAnnotations(query);
const count = state.getNumberOfAnnotations(query);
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

Removing a parent also removes its children. `removeAnnotations(query)`
checks all matching families first. An empty query matches the whole store.
Reserve `removeAllAnnotations()` for teardown. It releases protected
annotations too and clears shared undo history.

The tool form `state.getAnnotations(toolName, element)` uses the enabled
viewport. For a panel that includes hidden or off-slice rows, use
[viewport display](./visibility.md). For persistence, see
[save and restore](./annotationManager.md).
