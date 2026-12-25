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
- **Always the sharp image:** when an image loads in stages, a value that was
  measured on a blurry stage is measured again on the final one.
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

The answer is also `undefined` for a dimension group that the mask does not
cover. During a cine over all groups that is normal, so check it:

```ts
const stats = await kidney.computeStatistics({ viewport });
if (stats?.volume) {
  panel.textContent = `${stats.volume.value} ${stats.volume.unit}`;
} else {
  panel.textContent = 'No mask in this phase';
}
```

If an image under the segment is not loaded yet, the calculation loads it.
The promise rejects when that fails. It never counts a missing image as 0.

## Units you can trust

**Print the unit that comes with the value.** Do not write mm³ or SUV yourself.

| The file says                                                | Lengths and areas                   | Volume of a segment |
| ------------------------------------------------------------ | ----------------------------------- | ------------------- |
| A pixel spacing and a slice depth                            | `mm`, `mm²`                         | `mm³`               |
| No pixel spacing, for example many X-rays, photos and videos | `px`, `px²`                         | `voxels`            |
| No depth, for example a single ultrasound image              | `mm`, `mm²` if the spacing is known | `voxels`            |

`utilities.getCalibratedPixelSize(imageId)` of core gives the pixel size in mm,
or `undefined` when nobody knows it.

If you have your own [metadata provider](../../../how-to-guides/custom-metadata-provider.md#tell-whether-the-pixel-size-is-known),
let its `imagePlaneModule` say `hasPixelSpacing`. A spacing of 1 can mean
"1 mm" or "unknown", and only you can tell them apart.

**SUV needs a valid factor, and the loader has to use it.** A PET without one keeps
the values of its file. They have the unit of the file, such as `BQML`, where a viewport draws
the acquired images, and read `raw` where it draws a volume.

- Register the factor before the images load. One that comes later changes no
  pixel, so the values stay in Bq/mL and say so.
- If only some images of a PET have a factor, an ROI has the unit of the slices
  that it reads. Across slices of both kinds the unit is `unknown`, also for a
  segment.
- `peakValue`, `peakPoint` and `lesionGlycolysis` are in the result only for SUV.
- `computeMetabolicStats` gives `tmtv` always. For a PET it gives `tlg` only in
  SUV, so check `tlg` before you show it. For any other image `tlg` is the plain
  sum of value times volume.

**A volume that you make yourself has to say what it holds.** Give it a
`metadata.Modality`. If the voxels of a PET are in SUV, say so:

```ts
pet.scaling = { PT: { suvbw } };
```

Without this line the values read `raw`, with no peak and no glycolysis.

### The SUV peak

The SUV peak is the mean value in a sphere of 1 cm³, taken from the source slices
at their real positions. Where the sphere lies depends on the data:

| The data                                                                                               | The sphere lies                                                           |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| **Complete:** evenly spaced slices, and a mask image for each of them                                  | Around each of the ten hottest voxels. The highest mean counts, as in 5.x |
| **Incomplete:** a slice is missing, the spacing is uneven, or the mask has images for only some slices | Around the hottest voxel, over the slices that exist                      |

The second rule gives the same value as the first, or a lower one. So the peak of
one lesion can change although nobody touched the lesion:

- when the mask gets images for the slices that had none;
- when one slice of the series is missing, also far away from the lesion.

**What counts is which slices exist, not what is loaded.** A complete series keeps
the first rule while its volume is not in the cache, also for one dimension
group of a 4D series. Opening an MPR or clearing the cache does not change the
peak. Cornerstone only has to know the series, from its display set or a
viewport. If your code measures without a viewer, register the display set
first. Otherwise a mask on some slices passes for a complete one.

To compare lesions by one rule, give the mask an image for every slice of the
series. An empty mask image counts. If a source slice itself is missing, compare
such a peak only with others from the same kind of data.

Two more things can differ from 5.x. Places outside the image do not count, so a
peak at the edge of the scan can be higher. And if a slice that the sphere needs
does not load, only the peak is missing from the result.

### Calibrated images

When the user calibrates an image, everything measured on that image uses the new
size: lengths, areas and a segment on that single image. A volume of
several slices keeps the size of its file, because one calibrated slice says
nothing about the others.

## The volume of a segment

Each slice counts with its own depth, taken from the positions of the images:

- **A missing slice is not filled in.** The slices beside a gap keep their
  normal depth, so the volume is that of the slices you have.
- **A real change of spacing counts.** In a series that goes from 5 mm to 10 mm
  steps, the later slices are 10 mm deep.
- **A single image** uses the slice thickness of its file, or else the spacing
  between slices that the file states.

:::note Every second slice missing
If a longer part of a series lacks every second slice, the positions look the
same as a wider spacing. Unless the file states its slice spacing or a slice
thickness that shows the difference, the wider gap is used and the volume is
too large there. Check such a series before you report a volume.
:::

A mask on a few slices, a mask on every slice, and a mask of a volume now
give the same volume. (Their [SUV peak](#the-suv-peak) can differ.) Numbers that you saved with 5.x can differ for series
with gaps, tilted series and coronal or sagittal scans.

## Values from a report

What you see after you load a report depends on the finding:

| The finding                                  | A viewport shows | The value of the report                                |
| -------------------------------------------- | ---------------- | ------------------------------------------------------ |
| Was measured on an acquired image            | What it measures | Is replaced when the image shows                       |
| Is stored in 3D, for example from a reformat | What it measures | Stays. `getMeasurements()` gives it next to the others |

To keep the value of the first kind, mark the finding as up to date before it is drawn:

```ts
const imported = annotation.state.getAnnotation(lengthUID);
if (imported) imported.invalidated = false;
```

A viewport that draws the acquired images then shows the value of the report. An MPR shows
what it measures itself, and does not replace that value. It is measured again when the user
moves the finding or calibrates the image. A new label does not change it.

To measure again on purpose, mark the finding as outdated:

```ts
const record = annotation.state.getAnnotation(lengthUID);
if (record) {
  record.invalidated = true;
  viewport.render();
}
```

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
