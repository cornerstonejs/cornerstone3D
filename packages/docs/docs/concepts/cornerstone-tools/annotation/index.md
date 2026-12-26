---
id: index
title: Annotations
summary: Core concept in Cornerstone3DTools for managing interactive medical image measurements and markups, with APIs for state management, selection, locking, and styling
---

import DocCardList from '@theme/DocCardList';
import {useCurrentSidebarCategory} from '@docusaurus/theme-common';

# Annotations

An annotation is a stored drawing. A measurement is an annotation such
as a Length with geometry, a source reference and computed statistics.
A segmentation can also own contour annotations. Use `view.list('annotation')`
for standalone drawings and `view.list('contour')` for segment contours. `annotation.state` stores the records, `annotation.selection`
manages selection and the viewport context determines which records belong in it.

```ts
import { annotation, context } from '@cornerstonejs/tools';

const view = context.forViewport(viewport);
const rows = view.list('annotation');
for (const { target } of rows) {
  const record = annotation.state.getAnnotation(target.annotationUID);
  console.log(record?.metadata?.toolName);
}
```

Read [annotation state](./state.md) to import data and
[the display guide](../../../migration-guides/6x/for-agents/6-display-layer.md)
to compare readers, display sets and phases.

To store annotations as a DICOM SR, see
[Save and Load Measurements](../../../how-to-guides/save-and-load-measurements.md). For the SR header, see
[The writer of the object](../segmentation/saving.md#the-writer-of-the-object).

<DocCardList items={useCurrentSidebarCategory().items}/>
