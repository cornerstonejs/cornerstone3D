---
id: measurements
title: Measurements and statistics
summary: Read annotation measurements and segment statistics directly from the finding objects, and separate data exports from viewport panels.
---

# Measurements and statistics

In 5.x, reading a measurement meant indexing `annotation.data.cachedStats` by an
internal `imageId:` or `volumeId:` key that changed depending on the viewport
type, while segment statistics came from a separate utility call.

```ts title="5.x"
// Index cachedStats by a viewport-specific target key
annotation.state.getAnnotation(lengthUID).data.cachedStats[targetId].length;

// Compute segment statistics through a separate utility
await utilities.segmentation.getStatistics({
  segmentationId: 'organs',
  segmentIndices: 1,
});
```

In 6.0, finding objects read their own values. Below, `length` is
`annotation.get(lengthUID)` and `kidney` is segment 1 of
`segmentation.get('organs')`.

## Read annotation measurements

```ts
// Every measured result for this annotation across targets
length.getMeasurements();

// Only results for the targets measured in this viewport
length.getMeasurements({ viewport });
```

Each entry includes `toolName`, `targetId`, and the tool's typed metrics (such
as `length` and `unit` for `Length`, or `area`, `areaUnit`, `mean`, `max`, and
`modalityUnit` for an ROI). Treat `targetId` as an opaque key—compare it rather
than parsing it.

- **Pure read:** never triggers recalculation; returns frozen copies (or `[]`
  when unmeasured or while handles have moved and wait for re-measurement).
- **Viewport-aware:** in fusion or 4D layouts, passing `{ viewport }` returns
  the targets measured in that viewport's layers and dimension group.
- **Independent of visibility:** hiding an annotation does not clear its values.
- **Custom tools:** each built-in tool implements a static `readMeasurement(stats)`
  hook; custom tools add the same hook to appear in `getMeasurements()` (or
  inherit their parent tool's hook).

## Compute segment statistics

```ts
// Compute statistics for this segment in a worker
await kidney.computeStatistics();

// Statistics for this viewport's dimension group or frame
await kidney.computeStatistics({ viewport });
```

The result contains `mean`, `max`, `min`, `stdDev`, and `count`—plus `volume` or
`area` where applicable, each with `{ value, unit }` (or `undefined` if there is
no data or the segment was removed before the worker finished). To compute
multiple segments in one batch, `utilities.segmentation.getStatistics` still
exists and now accepts an optional `viewport`.

## Separate exports from viewport panels

In 5.x, `annotation.state.getAnnotations('Length', element)` mixed up two
different questions: what is stored vs. what a viewport's panel should list. In
6.0 they are distinct calls:

```ts
// Stored data: every Length in a frame of reference
annotation.state.getAnnotations({
  toolName: 'Length',
  FrameOfReferenceUID,
});

// Viewport UI: rows belonging to this viewport
view.list('annotation');
```

Query the store for exports (add `collectionId` for a specific reader) so hidden
or off-slice measurements are never dropped; use `view.list('annotation')` for a
viewport's side panel.
