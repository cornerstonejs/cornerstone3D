---
id: index
title: Segmentations
summary: Core framework for medical image segmentation that decouples the underlying segmentation data from its visual representations like labelmaps, contours, and surfaces
---

import DocCardList from '@theme/DocCardList';
import {useCurrentSidebarCategory} from '@docusaurus/theme-common';

# Segmentations

A segmentation can represent several structures. A segment is one of those
structures. The same segmentation can have a labelmap, contours or a
surface. Each viewport can choose its own representation.

![](../../../assets/segmentation-representation.png)

## API

Add the data once through [segmentation state](./state.md).
Use `context.forViewport` to list eligible data and select a segmentation
for editing. Use the segmentation or segment's `display` to control its
visibility, style and appearance in a specific viewport.

```ts
import { context, segmentation } from '@cornerstonejs/tools';

const view = context.forViewport(viewport);
const rows = view.list('segmentation');
for (const { target, representation } of rows) {
  const data = segmentation.state.getSegmentation(target.segmentationId);
  console.log(data?.label, representation);
}
```

See [the display guide](../../../migration-guides/6x/for-agents/6-display-layer.md)
for phase comparisons, panels and preview handling.

<DocCardList items={useCurrentSidebarCategory().items}/>
