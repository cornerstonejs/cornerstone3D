---
id: save-and-load-a-segmentation
title: Save and Load a Segmentation
summary: Write a labelmap segmentation as a DICOM SEG file, and show a DICOM SEG file on its series, with the adapters package
---

# Save and Load a Segmentation

DICOM stores a mask as a SEG object. The adapters package writes and reads it:

```bash
npm install @cornerstonejs/adapters@beta @dcmjs-org/dcmjs @dcmjs-org/legacy
```

Give the adapters the same version as the other `@cornerstonejs` packages. The code on this
page imports the two `@dcmjs-org` packages itself. With Yarn, add `@dcmjs-org/core` too.

## Save

This function gives the SEG dataset of a segmentation, such as the one of the
[segmentation tutorial](../tutorials/basic-segmentation-tools.md):

```js title="src/createSeg.js"
import { adaptersSEG } from '@cornerstonejs/adapters';
import { cache, imageLoader, metaData } from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';

const { Segmentation } = adaptersSEG.Cornerstone3D;
const tissue = {
  CodeValue: '85756007',
  CodingSchemeDesignator: 'SCT',
  CodeMeaning: 'Tissue',
};

/** Makes the DICOM SEG dataset of a labelmap segmentation. */
export async function createSeg(segmentationId) {
  const { representationData, segments } =
    segmentation.state.getSegmentation(segmentationId);
  const { imageIds, volumeId } = representationData.Labelmap;
  const masks = (imageIds ?? cache.getVolume(volumeId).imageIds).map((id) =>
    cache.getImage(id)
  );
  // The SEG takes its geometry from the images, so all of them have to be there
  const sources = await Promise.all(
    masks.map((mask) => imageLoader.loadAndCacheImage(mask.referencedImageId))
  );
  const labelmaps2D = masks.map((mask) => {
    const pixelData = mask.voxelManager.getScalarData();

    return {
      pixelData,
      rows: mask.rows,
      columns: mask.columns,
      segmentsOnLabelmap: [...new Set(pixelData)].filter((value) => value > 0),
    };
  });
  const segmentsOnLabelmap = [
    ...new Set(labelmaps2D.flatMap((slice) => slice.segmentsOnLabelmap)),
  ];
  const metadata = [];

  for (const index of segmentsOnLabelmap) {
    metadata[index] = {
      SegmentNumber: index,
      SegmentLabel: segments[index].label,
      SegmentAlgorithmType: 'MANUAL',
      SegmentedPropertyCategoryCodeSequence: tissue,
      SegmentedPropertyTypeCodeSequence: tissue,
    };
  }

  return Segmentation.generateSegmentation(
    sources,
    { segmentsOnLabelmap, metadata, labelmaps2D },
    metaData
  ).dataset;
}
```

- The two `Segmented Property` codes say what a segment is. `Tissue` is the most
  general answer. Give each segment its own code if you know it.
- `metadata` has the entry of a segment at the index of the segment.
- The function writes one layer of masks. If your users can paint
  [overlapping segments](../concepts/cornerstone-tools/segmentation/locking.md#overlapping-segments),
  pass a list with one such object for each layer.

Write the dataset into a file, to store it or to let the user download it:

```js
import { datasetToDict } from '@dcmjs-org/legacy';

const dataset = await createSeg('MY_SEGMENTATION_ID');
const file = new Blob([datasetToDict(dataset).write()], {
  type: 'application/dicom',
});
```

To write a new revision of a stored SEG, and to name your application as its writer, see
[Saving and Replacing](../concepts/cornerstone-tools/segmentation/saving.md).

## Load

A SEG names the images that it was drawn on. Load the metadata of that series first, and
pass its image ids:

```js title="src/loadSeg.js"
import { adaptersSEG } from '@cornerstonejs/adapters';
import { metaData } from '@cornerstonejs/core';
import { wadouri } from '@cornerstonejs/dicom-image-loader';
import { utilities } from '@cornerstonejs/metadata';
import { Enums, segmentation } from '@cornerstonejs/tools';

const { Segmentation } = adaptersSEG.Cornerstone3D;

/** Adds the segments of a DICOM SEG file, drawn on the images `sourceImageIds`. */
export async function loadSeg(file, sourceImageIds, segmentationId) {
  const imageId = wadouri.fileManager.add(file);
  const instance = await utilities.addDicomPart10Instance(
    imageId,
    await file.arrayBuffer()
  );
  const frameCount = Number(instance.NumberOfFrames ?? 1);
  const { labelMapImages, segMetadata } =
    await Segmentation.createFromDicomSegImageId(sourceImageIds, imageId, {
      metadataProvider: metaData,
      frameImageIds: Array.from({ length: frameCount }, (_, i) =>
        frameCount > 1 ? `${imageId}?frame=${i + 1}` : imageId
      ),
    });
  const segments = {};

  for (const segment of segMetadata.data) {
    if (segment?.SegmentNumber > 0) {
      segments[segment.SegmentNumber] = { label: segment.SegmentLabel };
    }
  }

  segmentation.addSegmentations([
    {
      segmentationId,
      segments,
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { imageIds: labelMapImages.flat().map((image) => image.imageId) },
      },
    },
  ]);
}
```

Every viewport that shows the series, or another one in its frame of reference, now draws
the segments. The colors are those of the palette.

A SEG can name a color for each segment, as a CIELab value. To show that color, convert it,
and add it as `color` next to the `label` of the segment:

```js
import { data } from '@dcmjs-org/dcmjs';

const lab = segment.RecommendedDisplayCIELabValue;
const color =
  lab && data.Colors.dicomlab2RGB(lab).map((value) => Math.round(value * 255));
```

## Other objects

- [Contours (RTSTRUCT)](./save-and-load-contours.md)
- [Measurements (SR)](./save-and-load-measurements.md)
