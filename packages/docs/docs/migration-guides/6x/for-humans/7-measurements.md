---
id: measurements
title: Measurements and statistics
summary: Read the values of an annotation and the statistics of a segment from the objects themselves, and tell an export from the rows a viewport shows.
---

# Measurements and statistics

## Why the objects read their own values

In 5.x the values of an annotation sat in its stored data, in
`data.cachedStats`, under a key that named the image or volume the tool
had measured, such as `imageId:…` or `volumeId:…`. Which key held the
value depended on how the viewport drew the series, so an application had
to know the format of the key and pick a target itself. The statistics of
a segment came from a utility called with the segmentation ID and the
segment index.

```ts title="5.x"
// The length, under the ID of the image or volume the tool measured
annotation.state.getAnnotation(lengthUID).data.cachedStats[targetId].length;

// The statistics of segment 1
await utilities.segmentation.getStatistics({
  segmentationId: 'organs',
  segmentIndices: 1,
});
```

In 6.0 the objects from
[One API for annotations and segmentations](./6-annotations-and-segmentations.md)
read their own values. An annotation reports what its tool measured, and
a segment computes its statistics. A viewport only chooses which data to
read. Below, `length` is `annotation.get(lengthUID)` and `kidney` is
segment 1 of `segmentation.get('organs')`.

## The values of an annotation

```ts
// Every result of this length, one per image or volume its tool measured
length.getMeasurements();

// Only the results of the images or volumes this viewport measures
length.getMeasurements({ viewport });
```

Each result names its tool (`toolName`), its target (`targetId`) and the
values of that tool: `length` and `unit` for a Length; `area`,
`areaUnit`, `mean`, `max` and `modalityUnit` for a rectangle ROI. Checking
`toolName` tells TypeScript which values a result has. Compare a
`targetId`, but do not parse it.

- A read never calculates. It returns frozen copies of what the tool
  measured, and an empty list when nothing is measured yet.
- A result measured before the handles moved is not reported until the
  tool measures it again.
- With a viewport, the tool of the viewport's tool group chooses the
  targets with its own filters, as when it draws its text. A fusion
  viewport that measures the CT and the PET returns two results, and two
  viewports at dimension groups 10 and 20 each get the result of their
  group.
- Hiding an annotation leaves its results as they are.

## A tool reads its own results

`getMeasurements()` does not know how each tool stores its results. The
tool class tells it: each measurement tool of the library has a static
`readMeasurement(stats)` hook that turns one stored result into the values
it reports, or `undefined` while that result is incomplete. A custom tool
adds the same hook to take part, and without one its annotations report
no results. A tool that extends a library tool without a hook of its own
reports the values of its parent, under the parent's name. See
[Custom tools](../for-agents/6-display-layer.md#custom-tools) for the
types.

## The statistics of a segment

```ts
// The statistics of the kidney, computed by a worker
await kidney.computeStatistics();

// In the dimension group or video frame this viewport shows
await kidney.computeStatistics({ viewport });
```

The result holds `mean`, `max`, `min`, `stdDev` and `count`, and where
they apply `volume`, `area` and others, each with its `value` and `unit`.
It is `undefined` when there is no data, or when the segment was removed
or replaced before the result arrived. A viewport chooses the dimension
group or video frame to read and never changes the source of the
segmentation. For several segments at once, call
`utilities.segmentation.getStatistics` as in 5.x, now with an optional
`viewport`.

## An export is not a panel

The stored findings and the rows of a viewport's panel answer different
questions. In 5.x passing an element to `getAnnotations` selected the
frame of reference of its viewport, and the result included lengths that
were hidden or on other slices.

```ts title="5.x"
annotation.state.getAnnotations('Length', element);
```

In 6.0 the two questions have two calls.

```ts
// Every stored Length of a frame of reference: what an export needs
annotation.state.getAnnotations({ toolName: 'Length', FrameOfReferenceUID });

// The rows of this viewport's panel
view.list('annotation');
```

The store answers what was measured, whether it is hidden, on another
slice or in another collection. Add `collectionId` to the query for one
reading. The viewport answers what belongs in it, with `visible` and
`wouldDraw` for each row. Hiding a measurement changes its row and not the
export, so an export that filters on the eye or on the current slice
loses findings.
