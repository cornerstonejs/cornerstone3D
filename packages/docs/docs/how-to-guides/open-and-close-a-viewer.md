---
id: open-and-close-a-viewer
title: Open and Close a Viewer
summary: Use Cornerstone3D in a component of React, Vue, Angular or Svelte - start the library once, clean up in the right order, leave during a load, and know what stays in the cache
---

# Open and Close a Viewer

An application with pages or components opens and closes its viewers many times. A
component framework also decides when that happens. Three things have a different
life, so keep them apart:

| What                               | Lives                                          |
| ---------------------------------- | ---------------------------------------------- |
| The library                        | From its first use until the page closes       |
| The study: images and metadata     | From the time the user opens it until its end  |
| The viewer: engine, tools, element | As long as the component that shows the viewer |

## Start once

Call the three `init` functions and `addTool` once for the whole application, not in
each component:

```js title="src/startCornerstone.js"
import { init as coreInit } from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import {
  init as cornerstoneToolsInit,
  addTool,
  LengthTool,
  StackScrollTool,
  WindowLevelTool,
} from '@cornerstonejs/tools';

let started = false;

export function startCornerstone() {
  if (started) return;
  started = true;

  coreInit();
  dicomImageLoaderInit();
  cornerstoneToolsInit();

  addTool(LengthTool);
  addTool(StackScrollTool);
  addTool(WindowLevelTool);
}
```

All three are synchronous. A second `init` of core or of the tools does nothing.
**A second `init` of the DICOM image loader empties the cache and the metadata**,
also for the viewers that are open. Their images are then gone.

## Load the study

Register the series once, under an id. Every viewer shows it by that id, and a
viewer that opens again needs no new request:

```js title="src/loadSeries.js"
import { displaySetRegistry } from '@cornerstonejs/core';
import { Enums, utilities } from '@cornerstonejs/metadata';
import { createImageIds } from './createImageIds.js';
import { startCornerstone } from './startCornerstone.js';

const { NATURALIZED } = Enums.MetadataModules;
const loads = new Map();

async function register(series) {
  startCornerstone();

  const imageIds = await createImageIds(series);

  displaySetRegistry.add(series.SeriesInstanceUID, { imageIds });
  return series.SeriesInstanceUID;
}

/** Registers a series as a display set once, and gives its id. */
export function loadSeries(series) {
  const id = series.SeriesInstanceUID;

  if (!loads.has(id)) {
    const load = register(series);

    loads.set(id, load);
    // After a failure, the next call tries again
    load.catch(() => loads.delete(id));
  }

  return loads.get(id);
}

/** Forgets a series and its metadata, after its viewers are closed. */
export function closeSeries(id) {
  const { imageIds = [] } = displaySetRegistry.get(id) ?? {};

  loads.delete(id);
  displaySetRegistry.remove(id);
  imageIds.forEach((imageId) =>
    utilities.clearTypedCacheData(NATURALIZED, imageId)
  );
}
```

`createImageIds` is the function of [Load Images](../tutorials/load-images.md).

## Open the viewer, and return what closes it

This function has no framework in it. It opens a viewer in an element, and gives
back the function that closes it:

```js title="src/openViewer.js"
import { RenderingEngine, Enums } from '@cornerstonejs/core';
import {
  Enums as csToolsEnums,
  LengthTool,
  StackScrollTool,
  ToolGroupManager,
  WindowLevelTool,
} from '@cornerstonejs/tools';

const { MouseBindings, KeyboardBindings } = csToolsEnums;

let count = 0;

export function openViewer(element, displaySetId, onError) {
  // Another id for each viewer, so that two of them can be open
  const id = `viewer-${count++}`;
  let closed = false;

  const renderingEngine = new RenderingEngine(id);
  renderingEngine.enableElement({
    viewportId: id,
    element,
    type: Enums.ViewportType.PLANAR,
  });

  const toolGroup = ToolGroupManager.createToolGroup(id);
  toolGroup.addTool(WindowLevelTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addTool(LengthTool.toolName);
  toolGroup.setToolActive(WindowLevelTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });
  toolGroup.setToolActive(LengthTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary,
        modifierKey: KeyboardBindings.Shift,
      },
    ],
  });
  toolGroup.addViewport(id, id);

  const resizeObserver = new ResizeObserver(() => renderingEngine.resize());
  resizeObserver.observe(element);

  renderingEngine
    .getViewport(id)
    .setDisplaySets({ displaySetId })
    .catch((error) => {
      // The user can leave while the images load. That is no error.
      if (!closed) onError(error);
    });

  return function close() {
    closed = true;
    resizeObserver.disconnect();
    ToolGroupManager.destroyToolGroup(id);
    renderingEngine.destroy();
  };
}
```

Close in this order: your own listeners and observers, the tool group, the
rendering engine. Do it also when the images are still loading.

:::note
A tool that is in the tool group but has no mode draws nothing. If the measurements
of an earlier visit have to show, give each measurement tool a mode, for example
`toolGroup.setToolPassive(LengthTool.toolName)`.
:::

## In a component

### React

```jsx title="src/Viewer.jsx"
import { useEffect, useRef, useState } from 'react';
import { openViewer } from './openViewer.js';

export function Viewer({ displaySetId }) {
  const elementRef = useRef(null);
  const [error, setError] = useState(null);

  useEffect(
    () => openViewer(elementRef.current, displaySetId, setError),
    [displaySetId]
  );

  return (
    <>
      {error && <p role="alert">The series could not be shown.</p>}
      <div
        ref={elementRef}
        style={{ width: 500, height: 500 }}
        onContextMenu={(event) => event.preventDefault()}
      />
    </>
  );
}
```

In development React runs each effect twice. That is fine here: the first viewer
closes before the second one opens.

The parent loads the study, and shows the viewer when the id is there. The `key` gives
another series a new viewer, without the error of the one before:

```jsx title="src/Study.jsx"
import { useEffect, useState } from 'react';
import { loadSeries } from './loadSeries.js';
import { Viewer } from './Viewer.jsx';

/** `series` has the three values that `createImageIds` takes. */
export function Study({ series }) {
  const [displaySetId, setDisplaySetId] = useState(null);

  useEffect(() => {
    let current = true;

    loadSeries(series)
      .then((id) => current && setDisplaySetId(id))
      .catch(console.error);

    return () => {
      current = false;
    };
  }, [series]);

  return (
    displaySetId && <Viewer key={displaySetId} displaySetId={displaySetId} />
  );
}
```

### Vue

```html title="src/Viewer.vue"
<script setup>
  import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue';
  import { openViewer } from './openViewer.js';

  const props = defineProps(['displaySetId']);
  const element = useTemplateRef('element');
  let close;

  onMounted(() => {
    close = openViewer(element.value, props.displaySetId, console.error);
  });
  onBeforeUnmount(() => close?.());
</script>

<template>
  <div
    ref="element"
    style="width: 500px; height: 500px"
    @contextmenu.prevent
  ></div>
</template>
```

This component opens its viewer once. Give it a `key` where you use it, so that another
series gets a new viewer. `displaySetId` is a `ref` that takes the result of
`loadSeries`:

```html
<Viewer
  v-if="displaySetId"
  :key="displaySetId"
  :display-set-id="displaySetId"
/>
```

Keep viewports, engines and volumes out of `ref()` and `reactive()`. Vue would wrap
them in proxies, which are not the objects that Cornerstone3D knows. Use a plain
variable or `shallowRef()`.

### Angular and Svelte

In Svelte, return the closing function from `onMount`. In Angular, pass it to
`onCleanup` of `afterRenderEffect`, and in an application with zone.js call
Cornerstone3D outside the zone. The
[example repositories](../getting-started/vue-angular-react-vite.md#examples) show
whole applications.

## What stays in memory

`renderingEngine.destroy()` frees the canvas and the GPU memory of its viewports.
It removes no data, so the next viewer opens at once. A volume that is still loading
goes on, and is complete when the user comes back. To cancel the load, call
`cache.getVolume(volumeId)?.cancelLoading()`, or remove the volume. The images that still
wait are then not asked for. Requests that are on their way go on, by default up to 200 at
the same time.

When the user closes the **study**, let go of its data:

| What stays                                     | How to let go                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| The display set and the metadata of its images | `closeSeries` above                                                                              |
| A volume                                       | `cache.removeVolumeLoadObject(volumeId)`                                                         |
| Images                                         | Nothing to do. A full cache removes the oldest ones, but never an image of a volume in the cache |
| Measurements                                   | `annotation.state.removeAllAnnotations()`                                                        |
| A segmentation, with its colors and history    | `unload({ segmentationId })`                                                                     |
| The mask volume that you made for it           | `cache.removeVolumeLoadObject(maskVolumeId)`, **after** `unload`                                 |
| Files of the user                              | [Three places](../migration-guides/6x/for-humans/12-loading-and-memory.md#close-local-files)     |

The mask volume is the one that is easy to forget. Without that line, the next
`createAndCacheDerivedLabelmapVolume` with the same id throws
`putVolumeSync: volumeId already in cache`:

```js
import { cache } from '@cornerstonejs/core';
import { unload } from '@cornerstonejs/tools';

if (unload({ segmentationId })) cache.removeVolumeLoadObject(maskVolumeId);
```

A viewport that shows a reformat makes a volume by itself, unless the registration
names one. To remove that volume later, name it when you register the display set:

```js
displaySetRegistry.add('ct', {
  imageIds,
  volumeId: 'cornerstoneStreamingImageVolume:ct',
});
```

If you leave out the part before the colon, the viewport adds it. The cache then has
the volume under `cornerstoneStreamingImageVolume:ct`, and not under `ct`.
