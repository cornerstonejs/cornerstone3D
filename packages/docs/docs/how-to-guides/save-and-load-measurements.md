---
id: save-and-load-measurements
title: Save and Load Measurements
summary: Write measurements as a DICOM SR file, and show the measurements of a DICOM SR file on their series, with the adapters package
---

# Save and Load Measurements

DICOM stores measurements in a structured report (SR). The adapters package writes and reads
it:

```bash
npm install @cornerstonejs/adapters@beta @dcmjs-org/legacy
```

Give the adapters the same version as the other `@cornerstonejs` packages. The code on this
page imports `@dcmjs-org/legacy` itself. With Yarn, add `@dcmjs-org/core` and
`@dcmjs-org/dcmjs` too.

## Save

This function gives the SR dataset of all measurements, such as those of the
[annotation tutorial](../tutorials/basic-annotation-tool.md):

```js title="src/createReport.js"
import { adaptersSR, NO_IMAGE_ID } from '@cornerstonejs/adapters';
import { metaData } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';

const { MeasurementReport } = adaptersSR.Cornerstone3D;

/** Makes the DICOM SR of the measurements, and names the tools that it leaves out. */
export function createReport() {
  const byImage = {};
  const leftOut = new Set();

  for (const record of annotation.state.getAnnotations({})) {
    const { toolName, referencedImageId } = record.metadata;

    // The contours of a segmentation belong into an RTSTRUCT
    if (record.data.segmentation) continue;

    if (!MeasurementReport.measurementAdapterByToolType.has(toolName)) {
      leftOut.add(toolName);
      continue;
    }

    // A measurement on a reformat lies on no image
    const byTool = (byImage[referencedImageId ?? NO_IMAGE_ID] ??= {});

    (byTool[toolName] ??= { data: [] }).data.push(record);
  }

  const { dataset } = MeasurementReport.generateReport(byImage, metaData, {});

  return { dataset, leftOut: [...leftOut] };
}
```

- The report has the points, the label and the values of each measurement. On a reformat, the
  points are stored in 3D.
- There are adapters for the lengths, the angles, the regions, the arrow, the probe and the key
  image. Others, such as `HeightTool`, have none. The adapters leave them out
  **without a message**, so tell the user what `leftOut` names.
- Do not call it without a measurement.

Write the dataset into a file, to store it or to let the user download it:

```js
import { datasetToDict } from '@dcmjs-org/legacy';

const { dataset } = createReport();
const file = new Blob([datasetToDict(dataset).write()], {
  type: 'application/dicom',
});
```

To write a new revision of a stored report, and to name your application as its writer, see
[Saving and Replacing](../concepts/cornerstone-tools/segmentation/saving.md).

## Load

A report names the images that were measured. Load the metadata of that series first, and pass
its image ids:

```js title="src/loadReport.js"
import { adaptersSR } from '@cornerstonejs/adapters';
import { metaData, utilities as csUtils } from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/metadata';
import { annotation } from '@cornerstonejs/tools';

const { MeasurementReport } = adaptersSR.Cornerstone3D;

/** Adds the measurements of a DICOM SR file, made on the images `imageIds`. */
export async function loadReport(file, imageIds) {
  const report = await utilities.addDicomPart10Instance(
    `report:${csUtils.uuidv4()}`,
    await file.arrayBuffer()
  );
  const imageIdOf = {};

  for (const imageId of imageIds) {
    const { sopInstanceUID } = metaData.get('sopCommonModule', imageId);
    const frame = imageId.match(/(?:\/frames\/|[?&]frame=)(\d+)/)?.[1] ?? 1;

    imageIdOf[`${sopInstanceUID}:${frame}`] = imageId;
  }

  const byTool = MeasurementReport.generateToolState(
    report,
    imageIdOf,
    metaData
  );

  return Object.values(byTool)
    .flat()
    .map((measurement) =>
      annotation.state.addAnnotation(measurement.annotation)
    );
}
```

The function returns the ids of the annotations. To see them, each tool has to be registered with
`addTool`, and [needs a mode](../concepts/cornerstone-tools/tools.md#tool-modes) in the tool group
of the viewport, for example `toolGroup.setToolPassive('Length')`.

**Which values show?** A measurement on an acquired image is measured again from the pixels when
its image shows, and that replaces the values of the report. To keep them, say that they are up
to date, before you add the annotation:

```js
measurement.annotation.invalidated = false;
```

They then stay until the user moves the measurement. A viewport that draws the acquired images
shows them. A viewport that cuts its slice from a volume shows what it measures there.

A measurement in 3D keeps the values of the report, and each viewport shows what it measures.
`getMeasurements()` gives both.

A report of another application can hold measurements that no adapter knows. These are left out,
with a warning in the console if one cannot be read. The function reads reports with the
template TID 1500, and throws for others.

## Read more

- [Save and restore measurements](../concepts/cornerstone-tools/annotation/annotationManager.md) as
  plain data, without DICOM
- [Read the values of a measurement](../migration-guides/6x/for-humans/7-measurements.md#read-annotation-measurements)
- [Save and Load Contours](./save-and-load-contours.md)
