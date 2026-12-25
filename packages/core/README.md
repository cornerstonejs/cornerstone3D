# @cornerstonejs/core

Cornerstone is a set of JavaScript libraries that can be used to build web-based medical imaging applications. It provides a framework to build radiology applications such as the [OHIF Viewer](https://ohif.org/).

This library, _@cornerstonejs/core_, provides CPU and GPU-based rendering support, image/volume loading API, and caching utilities.

## Show a series

Register the images once as a display set, and show it in as many viewports as you like. The viewport creates and loads the volume that another plane needs.

```ts
import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  init,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { init as initDicomImageLoader } from '@cornerstonejs/dicom-image-loader';

// Once, when the application starts
init();
initDicomImageLoader();

async function showSeries(element: HTMLDivElement, imageIds: string[]) {
  displaySetRegistry.add('ct', { imageIds });

  const engine = new RenderingEngine('viewer');
  engine.enableElement({
    viewportId: 'pane',
    element,
    type: Enums.ViewportType.PLANAR,
  });
  const viewport = engine.getViewport<PlanarViewport>('pane');
  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: Enums.OrientationAxis.SAGITTAL },
  });
  viewport.render();
}
```

[Load Images](https://www.cornerstonejs.org/docs/tutorials/load-images) shows how to get the image ids. You can find the Cornerstone documentation [on the website](https://cornerstonejs.org/), with [tutorials](https://www.cornerstonejs.org/docs/tutorials/intro) and [live examples](https://www.cornerstonejs.org/docs/examples).
