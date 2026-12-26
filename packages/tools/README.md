# @cornerstonejs/tools

Cornerstone is a set of JavaScript libraries that can be used to build web-based medical imaging applications. It provides a framework to build radiology applications such as the [OHIF Viewer](https://ohif.org/).

This library, _@cornerstonejs/tools_, provides manipulation, annotation, and segmentation tools as well as a tool framework for building interactive imaging applications.

## Edit a segment

Brushes and your own code use one editor. It takes care of locks, overlap, all viewports and Undo.

```ts
import type { Types } from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';

/** `result` has one value for each voxel of the CT: 1 inside and 0 outside. */
async function proposeLiver(
  viewport: Types.IViewport,
  ct: Types.IImageVolume,
  result: Uint8Array
) {
  const liver = segmentation.get('organs')?.segment(1);
  if (!liver) return false;
  return segmentation.modifySegment(
    liver,
    'set', // or 'add' or 'remove'
    { grid: ct, data: result },
    { viewport, preview: true }
  );
}

// The buttons of the user
const accept = (viewport: Types.IViewport) =>
  segmentation.getPreview(viewport)?.accept();
const reject = (viewport: Types.IViewport) =>
  segmentation.getPreview(viewport)?.reject();
```

- `modifySegments` changes several segments as one action, for a model that finds several organs.
- For slow work, pass a function in place of `{ grid, data }`. It gets a copy of the mask and an abort signal, and a result that is out of date is refused.
- `utilities.HistoryMemo.DefaultHistoryMemo` of `@cornerstonejs/core` undoes and redoes strokes, predictions, contours and measurements in the order in which they were made.

You can find the Cornerstone documentation [on the website](https://cornerstonejs.org/), with a [guide to editing segments](https://www.cornerstonejs.org/docs/migration-guides/6x/for-humans/edit-segments) and [live examples](https://www.cornerstonejs.org/docs/examples).
