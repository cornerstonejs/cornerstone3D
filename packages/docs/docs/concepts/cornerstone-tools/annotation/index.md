---
id: index
title: Annotations
summary: Core concept in Cornerstone3DTools for managing interactive medical image measurements and markups, with APIs for state management, selection, locking, and styling
---

import DocCardList from '@theme/DocCardList';
import {useCurrentSidebarCategory} from '@docusaurus/theme-common';

# Annotations

A measurement records geometry, its source reference and any computed
statistics. `annotation.state` stores the records, `annotation.selection`
manages selection and `display` decides which ones belong in a viewport.

```ts
import { annotation, display } from '@cornerstonejs/tools';

const view = display.forViewport(viewport);
const rows = view.list('measurement');
for (const { target } of rows) {
  const record = annotation.state.getAnnotation(target.annotationUID);
  console.log(record?.metadata?.toolName);
}
```

Read [annotation state](./state.md) to import data and
[the display guide](../../../migration-guides/6x/6-display-layer.md)
to compare readers, display sets and phases.

To store annotations as a DICOM SR, use `MeasurementReport.generateReport` of
`@cornerstonejs/adapters`. For the SR header, see
[The writer of the object](../segmentation/saving.md#the-writer-of-the-object).

<DocCardList items={useCurrentSidebarCategory().items}/>
