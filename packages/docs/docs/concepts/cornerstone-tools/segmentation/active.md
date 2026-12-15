---
id: active-segmentation
title: Active segmentation
summary: Choose the segmentation for a pane and the segment for a segmentation.
---

# Active segmentation

The active segmentation determines which data receives an edit from this
pane. If you have one editable segmentation you can start painting. With
several, select it explicitly.

```ts
import { display, segmentation } from '@cornerstonejs/tools';

const left = display.forViewport(leftViewport);
const initial = left.snapshot();
const right = display.forViewport(rightViewport);
left.configure({ activeSegmentationId: 'liver' });
right.configure({ activeSegmentationId: 'kidney' });

const id = left.activeSegmentationId;
const record = id && segmentation.state.getSegmentation(id);
```

When the requested segmentation is unavailable the pane looks for an
eligible visible segmentation. The result can be `undefined`. Closing the
eye of the explicitly selected segmentation keeps the selection so a stroke
cannot silently edit a different mask. Use `left.restore(initial)` to return the pane to its previous settings, including the original choice.

The [segment index](./segmentIndex.md) belongs to the segmentation. Two
panes can edit the same selected segment at different dimension groups.
Before enabling the brush, check the intended target in the current pane.

```ts
const target = { segmentationId: 'liver', segmentIndex: 2 };
segmentation.segmentIndex.setActiveSegmentIndex(target.segmentationId, target.segmentIndex);
const result = left.check('paint', target);
if (!result.allowed) console.log(result.reason);
```

See [choosing scopes and phases](../../../migration-guides/6x/6-display-layer.md).
