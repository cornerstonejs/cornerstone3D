---
id: segment-index
title: Segment Index
summary: System for selecting which segment to edit within a segmentation, allowing tools to target specific segments identified by their index
---

# Segment Index

When drawing with segmentation tools, you can specify which segment index to use. Below, we have used the SegmentIndex API to change the `segmentIndex` to draw the second segment.

<div style={{textAlign: 'center', width: '500px'}}>

![](../../../assets/segment-index.png)

</div>

Selecting an index changes the brush target for this segmentation.
Choosing an unused positive index defers creation until the first
successful edit. Use `segmentation.addSegment` to show a named, empty row
immediately. A segment index identifies a segment even when its pixels
move to a different [labelmap layer](./locking.md#overlapping-segments).

## API

```js
import { segmentation } from '@cornerstonejs/tools';

// get active segment index for the segmentation Id
segmentation.segmentIndex.getActiveSegmentIndex(segmentationId);

// set active segment index for the segmentation Id
segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, segmentIndex);
```
