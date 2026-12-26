---
id: segment-index
title: Segment Index
summary: System for selecting which segment to edit within a segmentation, allowing tools to target specific segments identified by their index
---

# Segment Index

When drawing with segmentation tools, you can specify which segment index to use. Below, we have used the SegmentIndex API to change the `segmentIndex` to draw the second segment.

<div style={{textAlign: 'center', maxWidth: '500px'}}>

![](../../../assets/segment-index.png)

</div>

Selecting an index changes the brush target for this segmentation.
Choosing an unused positive index defers creation until the first
successful edit. Undo of that edit removes the segment again. Use
`segmentation.addSegment` to show a named, empty row
immediately. A segment index identifies a segment even when its pixels
move to a different [labelmap layer](./locking.md#overlapping-segments).

A mask with 8-bit images is not limited to 255 segments. The library adds a
layer for the next ones, so `addSegment` can return 256. Do not add one
yourself. If you read mask images, look up the
[layer and the label](./state.md#working-with-stored-data) of the segment.

## API

```js
import { segmentation } from '@cornerstonejs/tools';

// get active segment index for the segmentation Id
segmentation.segmentIndex.getActiveSegmentIndex(segmentationId);

// set active segment index for the segmentation Id
segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, segmentIndex);
```
