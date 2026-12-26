---
id: index
title: Segmentations
summary: Core framework for medical image segmentation that decouples the underlying segmentation data from its visual representations like labelmaps, contours, and surfaces
---

import DocCardList from '@theme/DocCardList';
import {useCurrentSidebarCategory} from '@docusaurus/theme-common';

# Segmentations

A **segmentation** is one finding that a user loads, hides, locks or removes
as a whole, such as `organs`. A **segment** is one structure in it, such as
the liver. It has an index, a label and a color. Users paint and delete
segments.

The same segmentation can have a labelmap (one number for each voxel),
contours or a surface. Each viewport can choose its own representation.

![](../../../assets/segmentation-representation.png)

| You want to                                 | Page                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------ |
| Load a mask, add or rename a segment        | [State](./state.md)                                                                  |
| Store the result of an algorithm or a model | [Edit segments](../../../migration-guides/6x/for-humans/10-edit-segments.md)         |
| Show a proposal, and undo or redo           | [Undo and previews](../../../migration-guides/6x/for-humans/11-undo-and-previews.md) |
| Protect a segment, or allow overlap         | [Locking](./locking.md)                                                              |
| Change colors and outlines                  | [Styles and colors](./config.md)                                                     |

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
