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

async function showSeries(element: HTMLDivElement, imageIds: string[]) {
  await init();
  await initDicomImageLoader();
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

You can find the Cornerstone documentation [on the website](https://cornerstonejs.org/), with a [tutorial](https://www.cornerstonejs.org/docs/tutorials/render-a-series) and [live examples](https://www.cornerstonejs.org/docs/examples).
