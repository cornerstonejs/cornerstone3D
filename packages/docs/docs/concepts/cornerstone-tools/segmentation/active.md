---
id: active-segmentation
title: Active segmentation
summary: Choose the segmentation for a pane and the segment for a segmentation.
---

# Active segmentation

The active segmentation determines which data receives an edit from this
pane. A new pane selects its sole eligible segmentation. When more than
one arrives together, choose the target explicitly. Visibility and locks
do not change the candidate count. Adding a second mask preserves the
first selection.

```ts
import { context, segmentation } from '@cornerstonejs/tools';

const left = context.forViewport(leftViewport);
const initial = left.snapshot();
const right = context.forViewport(rightViewport);
left.configure({ activeSegmentationId: 'liver' });
right.configure({ activeSegmentationId: 'kidney' });

const id = left.activeSegmentationId;
const record = id && segmentation.state.getSegmentation(id);
```

A missing or ineligible target leaves the pane without a usable selection.
There is no fallback to another segmentation. Closing the selected mask's
eye keeps the selection and blocks painting. Leaving the mask out of the
pane with `left.scope.exclude({ segmentationId: 'liver' })` clears it, and
`left.scope.reset({ segmentationId: 'liver' })` does not select it again.
Use `left.configure({ activeSegmentationId: undefined })` to clear it
explicitly. Use `left.restore(initial)` to restore an earlier layout.

The [segment index](./segmentIndex.md) belongs to the segmentation. Two
panes can edit the same selected segment at different dimension groups.
Before enabling the brush, check the intended target in the current pane.

```ts
const target = { segmentationId: 'liver', segmentIndex: 2 };
segmentation.segmentIndex.setActiveSegmentIndex(
  target.segmentationId,
  target.segmentIndex
);
const result = left.check('paint', target);
if (!result.allowed) console.log(result.reason);
```

See [choosing scopes and phases](../../../migration-guides/6x/for-agents/6-display-layer.md).
