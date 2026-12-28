---
id: state-management
title: State management
summary: Choose between stored data, item appearance and the contents of a viewport.
---

# State management

An annotation stores its points in world coordinates and its source in
`metadata`. A segmentation stores its segments and representation data.
Two viewports can display the same data differently.

To export all Length annotations in a frame of reference, query the store.
The result includes other slices and hidden annotations.

```ts
import { annotation, context } from '@cornerstonejs/tools';

const lengths = annotation.state.getAnnotations({
  toolName: 'Length',
  FrameOfReferenceUID,
});
```

For a panel next to one viewport, query the viewport context. The list
respects scope and collections. Use the live handle to change how a
particular annotation appears there.

```ts
const view = context.forViewport(viewport);
const rows = view.list('annotation');
for (const { target, visible } of rows) {
  console.log(target.annotationUID, visible);
}

const item = annotation.get(annotationUID);
item?.display.forViewport(viewport).setVisible(false);
```

Closing the eye leaves the stored data available for export. To actually
delete a record, use `annotation.state.removeAnnotation(annotationUID)`
and check the result. A lock can prevent removal.

See [annotation state](./annotation/state.md), [segmentation state](./segmentation/state.md)
and [viewport display](../../migration-guides/6x/for-agents/6-display-layer.md).
