---
id: save-and-load-contours
title: Save and Load Contours
summary: Write a segmentation as a DICOM RTSTRUCT file, and show the structures of a DICOM RTSTRUCT file as contours on their series
---

# Save and Load Contours

DICOM stores the contours of structures in an RTSTRUCT. The adapters package writes it:

```bash
npm install @cornerstonejs/adapters@beta @dcmjs-org/legacy
```

Give the adapters the same version as the other `@cornerstonejs` packages. The code on this
page imports `@dcmjs-org/legacy` itself. With Yarn, add `@dcmjs-org/core` and
`@dcmjs-org/dcmjs` too.

## Save

One call makes the dataset of a segmentation:

```js title="src/createRtStruct.js"
import { adaptersRT } from '@cornerstonejs/adapters';
import { segmentation } from '@cornerstonejs/tools';

const { RTSS } = adaptersRT.Cornerstone3D;

/** Makes the DICOM RTSTRUCT of a segmentation. */
export async function createRtStruct(segmentationId) {
  return RTSS.generateRTSSFromRepresentation(
    segmentation.state.getSegmentation(segmentationId)
  );
}
```

- Contours are written as they are. A mask, such as the one of the
  [segmentation tutorial](../tutorials/basic-segmentation-tools.md), becomes contours around its
  voxels. Holes stay holes.
- Each segment is one structure, with its label and its color. The `label` of the segmentation names
  the structure set.
- The promise rejects if there is nothing to write.

Write the dataset into a file, to store it or to let the user download it:

```js
import { datasetToDict } from '@dcmjs-org/legacy';

const dataset = await createRtStruct('MY_SEGMENTATION_ID');
const file = new Blob([datasetToDict(dataset).write()], {
  type: 'application/dicom',
});
```

To write a new revision of a stored structure set, and to name your application as its writer, see
[Saving and Replacing](../concepts/cornerstone-tools/segmentation/saving.md).

## Load

The metadata package reads the file. Its structures become contour sets, and one segmentation holds
them. Load the metadata of the series first, and pass its image ids:

```js title="src/loadRtStruct.js"
import {
  Enums,
  geometryLoader,
  metaData,
  utilities as csUtils,
} from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/metadata';
import { Enums as csToolsEnums, segmentation } from '@cornerstonejs/tools';

/** [x, y, z, x, y, z, …] as a list of points. */
const toPoints = (data) =>
  Array.from({ length: data.length / 3 }, (_, i) => [
    Number(data[3 * i]),
    Number(data[3 * i + 1]),
    Number(data[3 * i + 2]),
  ]);

/**
 * Adds the structures of a DICOM RTSTRUCT file, drawn on the images `imageIds`,
 * and returns the ids of their contour sets.
 */
export async function loadRtStruct(file, imageIds, segmentationId) {
  const structureSet = await utilities.addDicomPart10Instance(
    `rtstruct:${csUtils.uuidv4()}`,
    await file.arrayBuffer()
  );
  const imageIdOf = new Map(
    imageIds.map((imageId) => [
      metaData.get('sopCommonModule', imageId).sopInstanceUID,
      imageId,
    ])
  );
  // A sequence is iterable, but not always an array
  const roiContours = [...structureSet.ROIContourSequence];
  const geometryIds = [];
  const segments = {};

  for (const roi of structureSet.StructureSetROISequence) {
    const contours = roiContours.find(
      ({ ReferencedROINumber }) => ReferencedROINumber === roi.ROINumber
    );

    // A structure can be named and have no contour
    if (!contours?.ContourSequence) continue;

    const segmentIndex = geometryIds.length + 1;
    const color = contours.ROIDisplayColor?.map(Number) ?? [255, 0, 0];
    const id = `${segmentationId}:${segmentIndex}`;

    await geometryLoader.createAndCacheGeometry(id, {
      type: Enums.GeometryType.CONTOUR,
      geometryData: {
        id,
        color,
        segmentIndex,
        frameOfReferenceUID: roi.ReferencedFrameOfReferenceUID,
        data: Array.from(contours.ContourSequence, (contour) => ({
          color,
          segmentIndex,
          type: contour.ContourGeometricType,
          points: toPoints(contour.ContourData),
          referencedImageId: imageIdOf.get(
            contour.ContourImageSequence?.[0]?.ReferencedSOPInstanceUID
          ),
        })),
      },
    });

    geometryIds.push(id);
    segments[segmentIndex] = { label: roi.ROIName, color };
  }

  segmentation.addSegmentations([
    {
      segmentationId,
      label: structureSet.StructureSetLabel,
      segments,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Contour,
        data: { geometryIds, referencedImageIds: imageIds },
      },
    },
  ]);

  return geometryIds;
}
```

Every viewport in the plane of the contours now draws them, with no tool and no tool group. To show
them in another plane, register the
[PolySeg add-on](../getting-started/vue-angular-react-vite.md#polyseg): it cuts each structure at the
slice on display. To edit them, add a
[contour tool](../concepts/cornerstone-tools/tools.md#all-tools).

When the user closes the study, remove the contour sets as well:

```js
import { cache } from '@cornerstonejs/core';
import { unload } from '@cornerstonejs/tools';

if (unload({ segmentationId })) {
  geometryIds.forEach((id) => cache.removeGeometryLoadObject(id));
}
```

## Read more

- [Contours, masks and geometry](../migration-guides/6x/for-humans/13-contours-and-geometry.md): what a
  conversion keeps, markers and open lines
- [Contour representation](../concepts/cornerstone-tools/segmentation/contour.md)
- [Save and Load a Segmentation](./save-and-load-a-segmentation.md), for a mask in every voxel
