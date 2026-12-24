---
id: next-viewports-only
title: Migrating viewports
summary: Replace 5.x viewport classes and compatibility adapters. Register a display set once and choose a plane in each viewport.
---

# Migrating viewports

The [codemods](./3-api-map.md#what-the-codemods-handle) handle common
viewport inputs and loading calls. Use this page to review the generated
display set IDs, the owner of each registration and the initial plane.
[Why viewports take display sets](../for-humans/1-display-sets.md).

Cornerstone3D 5.x offered a legacy API and an opt-in generic viewport API.
Some applications used `rendering.useGenericViewport` to try the generic
implementation through [compatibility adapters](../../5x/2-generic-viewport.md).

In 6.0, use `PlanarViewport` for both acquired images and reconstructions.
Remove the compatibility switch and the old adapters. Volume rendering,
video, whole slide and ECG each keep a dedicated viewport type.

- For the call that replaces one legacy call, see
  [Every legacy call and what replaces it](./3-api-map.md).
- For the order of the work, see
  [The upgrade, step by step](./4-upgrade-step-by-step.md).

## What is removed

- **The legacy viewport classes:** `Viewport`, `StackViewport`,
  `BaseVolumeViewport`, `VolumeViewport`, the legacy `VolumeViewport3D` (also
  exported as `LegacyVolumeViewport3D` in 5.x), and the legacy
  `VideoViewport`, `WSIViewport` and `ECGViewport`. The names
  `VolumeViewport3D`, `VideoViewport`, `WSIViewport` and `ECGViewport` stay,
  for the next classes: see [The viewport types](#the-viewport-types).
- **The compatibility adapters** that 5.x creates for a legacy viewport type
  when `rendering.useGenericViewport` is on.
- **`rendering.useGenericViewport` and `getUseGenericViewport()`.** There is
  nothing to switch. A configuration that still sets the key is ignored.
- **The legacy viewport types:** `ViewportType.STACK`,
  `ViewportType.ORTHOGRAPHIC` and `ViewportType.PERSPECTIVE`, with their
  strings `'stack'`, `'orthographic'` and `'perspective'`.
  `enableElement` and `setViewports` throw an `Error` for each of the
  three strings, before the engine changes anything, and the message names
  the type to use, for example
  `ViewportType 'stack' was removed in Cornerstone3D 6.0: use ViewportType.PLANAR (a planar viewport shows a stack or a volume)`.
  A saved layout or hanging protocol that stores one of these strings fails
  at load with that message: store the planar type instead (with an
  orientation in `defaultOptions` for `'orthographic'`), or the 3D type with
  `parallelProjection: false` for `'perspective'`. `viewport.requestedType`
  is gone with them: `viewport.type` is the type of the viewport. A
  `resolveClass` given to `registerViewportType` gets `{ type }`, without
  `requestedType`.
- **The word "next" in the type names.** The five types that remain get plain
  names; the 5.x `_NEXT` names and `*Next` strings are gone. See
  [The viewport types](#the-viewport-types).
- **The legacy viewport API:** `setStack`, `setVolumes`, `addVolumes`,
  `setProperties`, `getProperties`, `getCamera`, `setCamera`, `resetCamera`,
  `getViewPresentation`, `setViewPresentation`, and the actor methods of the
  legacy planar viewports. [The map](./3-api-map.md) gives the replacement of
  each member.
- **Helpers that exist for the legacy API.** They are gone from the core:
  `setVolumesForViewports` and `addVolumesToViewports` (call
  `viewport.setDisplaySets` or `viewport.addDisplaySet` on each viewport),
  `utilities.convertStackToVolumeViewport` and
  `utilities.convertVolumeToStackViewport` (nothing to call: a planar
  viewport moves from its images to their volume in place by itself when it
  is asked for another plane or a slab, and draws the same picture in the
  plane of the images either way), the guards
  `utilities.viewportSupportsStackCompatibility` and
  `utilities.viewportSupportsVolumeCompatibility` with their types
  `StackCompatibilityViewport` and `VolumeCompatibilityViewport` (test
  `viewport.type`; `viewport.getRenderPlan()` says how a planar viewport
  draws),
  `utilities.getVolumeViewportScrollInfo`,
  `utilities.getImageSliceDataForVolumeViewport` and
  `utilities.getVolumeSliceRangeInfo` (ask `viewport.getNumberOfSlices()` and
  `viewport.getCurrentImageIdIndex()`), `scrollVolume` of
  `@cornerstonejs/core/utilities/scroll` (call `utilities.scroll`), and
  `utilities.getImageLegacy` (read
  `cache.getImage(viewport.getCurrentImageId())`). The legacy member
  `getVtkDisplayCoords` of a volume viewport is the function
  `utilities.getVtkDisplayCoords(viewport, canvasPoint)`.
- **The legacy types:** `Types.IStackViewport`, `Types.IVolumeViewport`,
  `Types.IBaseVolumeViewport`, `Types.IVideoViewport`, `Types.IWSIViewport`,
  `Types.IECGViewport` and the `*ViewportProperties` types.
  `Types.IViewport` is the interface of a viewport of any family, and its
  5.x next name `Types.IGenericViewport` is gone: see
  [Classes and TypeScript types](./3-api-map.md#classes-and-typescript-types).
- **Events that 6.0 replaced or removed:** `STACK_NEW_IMAGE` and
  `VOLUME_NEW_IMAGE` (listen to `NEW_IMAGE`), `VIEWPORT_NEW_IMAGE_SET` and
  `VOLUME_VIEWPORT_NEW_VOLUME` (listen to `DISPLAY_SETS_CHANGED`),
  `VOI_MODIFIED` and `COLORMAP_MODIFIED` (listen to
  `DISPLAY_SET_APPEARANCE_CHANGED`), `STACK_SCROLL_OUT_OF_BOUNDS` and
  `VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS` (listen to `SCROLL_OUT_OF_BOUNDS`),
  `PRE_STACK_NEW_IMAGE`, `STACK_VIEWPORT_SCROLL`, `VOLUME_VIEWPORT_SCROLL` and
  `DISPLAY_AREA_MODIFIED` (listen to `CAMERA_MODIFIED`, and to `NEW_IMAGE` for
  the image that shows), and `PRESET_MODIFIED` (read the `preset` key of the
  appearance), with their detail types. [Events](./3-api-map.md#events) has
  the row of each.
- **The CPU rendering setting:** `rendering.useCPURendering` with
  `setUseCPURendering`, `resetUseCPURendering` and
  `getShouldUseCPURendering`. The render plan picks
  the CPU path by itself. The detection of a device without WebGL at `init()`
  is internal now: on such a device the rendering engines make no WebGL
  context and `'auto'` draws on the CPU. A planar viewport then draws itself,
  and its `getUseCustomRenderingPipeline()` gives `true`, as the 5.x stack
  viewport did on such a device. A 3D viewport needs WebGL: its
  `enableElement` throws there. To force the CPU on the planar
  viewports, set `rendering.planar.renderBackend` to `'cpu'`, or call
  `setRenderBackend('cpu')`. A rendering engine made, or a planar viewport
  mounted, while the backend is `'cpu'` then makes no WebGL context until a
  viewport draws through WebGL (a 3D viewport, a display set drawn on the
  GPU), as the 5.x stack viewport made none with `useCPURendering`. To pin
  one display set, pass `renderBackend: 'cpu'` to its mount, as
  [MPR on the CPU](pathname:///live-examples/mprCpuBackend.html) does. In
  place of `getShouldUseCPURendering()` read
  `getEffectiveRenderBackend() === 'cpu'`, or `draw` (`'canvas'`) in
  `viewport.getRenderPlan()`. In place of `setUseCPURendering(false)` and
  `resetUseCPURendering()` call `setRenderBackend('auto')`.
  `setUseCPURendering(true)` turned off the GPU settings presets
  (`gpuSettingsForRender()` gave `undefined`); `setRenderBackend('cpu')`
  does not, because a 3D viewport and a layer pinned to the GPU still draw
  on the GPU. Only a device without WebGL renders with no preset.
  `setUseCPURendering()` also marked the library initialized, so code that
  called it in place of `init()` must call `init()`: `setRenderBackend()`
  does not mark it. `rendering.useLegacyCameraFOV` stays: the 3D viewport
  reads it.
- **A labelmap drawn as a volume in a 3D viewport.** The legacy 3D viewport
  drew a Labelmap representation added to it as a volume, with the maximum
  intensity blend. A 3D viewport shows segmentations only as surfaces.
  Choose `'Surface'` for it, and the PolySeg add-on converts the labelmap:
  `mask.display.forViewport(viewport).setRepresentation('Surface')`, or
  `display: { defaultRepresentation: { volume3d: 'Surface' } }` at `init` for
  every 3D viewport. `'Labelmap'` and `'Contour'` chosen for a 3D viewport
  throw. See
  [Choose the representation](./6-display-layer.md#choose-the-representation).

## The viewport types

A stack viewport and an orthographic viewport become the planar type. The
other families keep one type each.
[Viewport types](./3-api-map.md#viewport-types) has the table from each 5.x
type to its 6.0 type.

The types have plain names, and this is in the code: `PLANAR` (`'planar'`),
`VOLUME_3D` (`'volume3d'`), `VIDEO` (`'video'`), `WHOLE_SLIDE`
(`'wholeSlide'`) and `ECG` (`'ecg'`). `VOLUME_3D`, `VIDEO`, `WHOLE_SLIDE` and
`ECG` keep their 5.x names and strings and now mean the next viewport of
that family. `viewport.type` is the plain string.

The 5.x next names of the types and of the classes are gone in 6.0, with
no alias: [Viewport types](./3-api-map.md#viewport-types) and
[Classes and TypeScript types](./3-api-map.md#classes-and-typescript-types)
name each one and its plain name, and the codemod renames them. A stored 5.x
type string given to `enableElement` or `setViewports` throws a message that
names the plain type. The classes have their plain names: `VolumeViewport3D`,
`VideoViewport`, `WSIViewport` and `ECGViewport`, and their base class is
`BaseViewport`.

The context pool rendering engine of 5.x spread the stack viewports over its
WebGL contexts (`rendering.webGlContextCount`). In 6.0 every planar and 3D
viewport draws through the first context of the pool: a planar viewport can
show a volume at any time after it is enabled, and the texture of a volume
is shared by every viewport that shows it: drawn from two contexts, it is
uploaded again at every switch between them.

A `PERSPECTIVE` viewport becomes a 3D viewport with
`parallelProjection: false` in its options. See
[3D viewports](./2-rendering-changes.md#3d-viewports) for what the legacy type
drew.

## One planar viewport for stacks and volumes

Use `PlanarViewport` in place of both `StackViewport` and the orthographic
`VolumeViewport`. Choose a plane when creating the viewport or mounting a
display set. This example preserves the 5.x orthographic default.

```ts
renderingEngine.enableElement({
  viewportId,
  element,
  type: Enums.ViewportType.PLANAR,
  defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
});

const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

viewport.getRenderPlan();
```

There is no public stack or volume mode. The optional `getRenderPlan()`
call explains how the renderer samples and draws each layer. Use it for
diagnostics. Remove `instanceof StackViewport` or `ViewportType.STACK`
branches that do the same work on a planar viewport. Use `viewport.type`
to distinguish a planar viewport from a 3D, video, whole-slide or ECG
viewport. The [API map](./3-api-map.md#how-a-pane-draws-is-hidden) lists
the readers of the mode that 6.0 took out of the API.

Omit the orientation or choose `ACQUISITION` to start on the acquired
images. Choose a named plane or view vectors for a reconstruction.
A change of plane or slab can make the viewport sample a volume in place.

## A display set is registered once

Register the series in `displaySetRegistry` with an ID chosen by the app.
Here `acquisitionViewport` and `mprViewport` are two planar viewports.
Each can show a different plane of the same display set.

```ts
import { displaySetRegistry } from '@cornerstonejs/core';

displaySetRegistry.add(displaySetId, {
  imageIds,
});

await acquisitionViewport.setDisplaySets({
  displaySetId,
  options: { initialImageIdIndex: 0 },
});
await mprViewport.setDisplaySets({
  displaySetId,
  options: { orientation: Enums.OrientationAxis.SAGITTAL },
});
```

- **With an orientation other than `ACQUISITION` on the mount** (or in the
  options of the viewport) a planar viewport draws a cut of the volume of the
  images, also when that orientation is the plane of the images.
- **With no orientation, or `ACQUISITION`,** it draws the images, and a cut
  of their volume for a slab of the mount when the images form one. A
  `volumeId` names the volume and does not choose; see
  [A volume id names a volume, the orientation of the mount chooses](#a-volume-id-names-a-volume-the-orientation-of-the-mount-chooses).

The registered object is a `DisplaySetDescriptor`. It has no `kind`: the
viewport family that mounts the display set and the fields of the descriptor
decide how its data is loaded. What each family reads:

| Viewport      | Registered descriptor                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Planar        | `{ imageIds }`, with a `volumeId` to name the volume; `{ volumeId }` for a volume of the cache                                     |
| 3D            | `{ imageIds }`, with a `volumeId` to name the volume; `{ volumeId }` for a volume of the cache                                     |
| 3D, a surface | `{ geometryId }`, or nothing: the `displaySetId` is then the id of a geometry of the cache, shown as a surface                     |
| Video         | `{ imageId }`, or pass the image id as `displaySetId`                                                                              |
| ECG           | `{ imageId }`, or pass the image id as `displaySetId`                                                                              |
| Whole slide   | `{ imageIds, options: { webClient } }`, or `{ imageIds, webClient }`, or `{ imageIds }` with a `WADO_WEB_CLIENT` metadata provider |

- **One registration serves a planar and a 3D viewport.** A volume that both
  show is registered once, with its `imageIds`: a planar viewport in a
  reformat and a 3D viewport make the same volume id from them
  (`utilities.getDefaultVolumeId(imageIds)`), so they share one volume of the
  cache. A `volumeId` in the registration names the volume instead.
- **A descriptor that a family cannot read fails the mount** with a message
  that names what the family needs, such as
  `[VideoViewport] The display set "ct" has no imageId, which a VideoViewport needs to show it`.
  An id that nothing is registered under fails a planar, 3D volume or whole
  slide mount with
  `[PlanarViewport] No display set is registered under "ct": register it with displaySetRegistry.add(displaySetId, descriptor)`.
- **The id of a surface** is the key that was given to
  `geometryLoader.loadAndCacheGeometry`, not `geometry.id`. For a mesh loaded
  from a URL `geometry.id` is the URL without its scheme, and
  `addDisplaySet(geometry.id, ...)` throws.
- **Data that is not known at the start**, such as a file that the user
  drops or a series picked from a list, is registered when it is loaded,
  under a new id for each load. `add` under an id that is registered
  replaces the entry. `displaySetRegistry.get(displaySetId)`,
  `has(displaySetId)`, `remove(displaySetId)` and `clear()` read and drop
  entries.

**Give the application ownership of registration.** Initialize metadata
and loaders before registering display sets. Register each logical image
list once and give a different list its own ID even if the first image is
identical. Share one ID between consumers of the same data. A cache purge
or closing one viewport is insufficient to establish the end of a reading.
When the last consumer closes, the owner can release its descriptor.

```ts
function registerSeries(displaySetId: string, imageIds: string[]) {
  if (displaySetRegistry.has(displaySetId))
    throw new Error('ID already in use');
  const descriptor = { imageIds };
  displaySetRegistry.add(displaySetId, descriptor);
  return () => {
    if (displaySetRegistry.get(displaySetId) === descriptor) {
      displaySetRegistry.remove(displaySetId);
    }
  };
}
```

Keep the returned function with the reading. The identity check protects
a newer registration with a reused ID. Avoid clearing the whole registry
when another reading is active.

The first entry of `setDisplaySets` is the source. The others are overlays:

```ts
await viewport.setDisplaySets(
  { displaySetId: ctId, options: { orientation } },
  { displaySetId: ptId }
);

viewport.setDisplaySetAppearance(ptId, {
  colormap: { name: 'hsv' },
  opacity: 0.4,
});
```

`viewport.addDisplaySet(displaySetId, { role: 'overlay' })` adds one overlay,
and `viewport.removeDisplaySet(displaySetId)` removes a display set. Each of
these calls fires `DISPLAY_SETS_CHANGED` once when it commits, see
[Events and image loading of a planar viewport](./2-rendering-changes.md#events-and-image-loading-of-a-planar-viewport).

The pages under
[Viewport Architecture](../../../concepts/cornerstone-core/generic-viewport/migration.md)
show these with code before and after.

### What one viewport wants is said on its mount

Register the image IDs and optional volume ID once with `displaySetRegistry`.
Pass `role`, `orientation`, `renderBackend`, `textureMode`, `volumeId`,
`initialImageIdIndex`, `initialViewReference` and `appearance` on the
planar viewport's mount. A 3D mount accepts `role`, `volumeId` and
`appearance`.

This pane opens on image index 40 with its own window and a 20 mm slab.

```ts
displaySetRegistry.add('ct', { imageIds, volumeId });

await viewport.setDisplaySets({
  displaySetId: 'ct',
  options: {
    initialImageIdIndex: 40,
    appearance: { voiRange: { lower: -160, upper: 240 }, slabThickness: 20 },
  },
});
```

Two panes can use the same registration. The left pane opens at image
index 40. The right pane shows a sagittal reconstruction.

```ts
displaySetRegistry.add('ct', { imageIds });

await leftViewport.setDisplaySets({
  displaySetId: 'ct',
  options: { initialImageIdIndex: 40 },
});
await rightViewport.setDisplaySets({
  displaySetId: 'ct',
  options: { orientation: Enums.OrientationAxis.SAGITTAL },
});
```

The two viewports take the view references of each other by image and by
plane, see
[Events and image loading of a planar viewport](./2-rendering-changes.md#events-and-image-loading-of-a-planar-viewport).

- **`initialImageIdIndex` is a mount option.** It indexes the registered
  image ids: in the acquisition plane, the image to show, whether the
  viewport draws it or cuts it from the volume of the images. A planar mount of a descriptor that still has it fails with
  `[PlanarViewport] The display set "ct" is registered with initialImageIdIndex, which is a mount option: remove it from the descriptor and pass it on the mount, setDisplaySets({ displaySetId, options: { initialImageIdIndex } })`.
  It fails, and does not warn, because a descriptor is shared by every
  viewport: an index left in it would open each viewport on another image
  than the one the application asked for, and nothing else would show it.
- **`initialViewReference` is judged against the view that the mount
  shows.** The source starts at the reference when the mounted viewport would
  take it with `isReferenceViewable(reference, { withNavigation: true })`,
  and goes where `setViewReference(reference)` on the mounted viewport would
  go: the orientation of the mount options and the slices of that
  orientation count, not the acquired images: a stored reference of sagittal
  slice 300 of a 512 x 512 x 262 CT starts a sagittal mount on slice 300. A
  reference that the mounted viewport would not take, as one of another
  orientation, is ignored with a warning and the mount shows its default
  slice.
- **The start of a pane that mounts with others.** A mount that should start
  where another pane of its group will be, before that pane is mounted (the
  panes of a layout mount at the same time), takes the slice grid of the
  other pane's view from `utilities.getVolumeSliceGrid`: the volume (in the
  cache, or its image ids with their `imagePlaneModule` metadata) and the
  orientation give the number of slices, the step, the default slice and the
  point of each slice, by the code that the viewport runs. A view reference
  of it starts the mount on the slice nearest to that point:

  ```ts
  const ctGrid = utilities.getVolumeSliceGrid({
    imageIds: ctImageIds,
    orientation: Enums.OrientationAxis.AXIAL,
  });

  await ptViewport.setDisplaySets({
    displaySetId: 'pt',
    options: {
      orientation: Enums.OrientationAxis.AXIAL,
      initialViewReference: ctGrid.getViewReference(),
    },
  });
  ```

- **`appearance` is the appearance from the first draw.** It merges over the
  overrides set before the mount (a `colormap` one level deep, as
  `setDisplaySetAppearance` merges it). The mount draws once with it and
  fires `DISPLAY_SET_APPEARANCE_CHANGED` once, with cause `'mount'` and the
  overrides of the mount. With `setDisplaySetAppearance` after the mount the
  viewport drew twice, fired a second event with cause `'edit'`, and a slab
  remounted the render path. A slab in `appearance` chooses the render path
  of the first draw, and the mount shows a volume for it. A 3D,
  a video, an ECG and a whole slide viewport take `appearance` on their
  mounts too, each with the keys of its own appearance (a video its
  `playbackRate`, `loop`, `muted`, `objectFit`; an ECG its `lineWidth`,
  `showGrid`; a slide its `voiRange` and `averageWhite`).
- **A mount reads the registration once.** The image ids, the volume id, the
  mode and whether the display set is the labelmap of a segmentation are read
  at the mount and kept with it. A display set that is registered again or
  removed after the mount does not change a viewport that shows it, also
  through a switch of the render backend, a slab and an orientation check,
  until the viewport mounts it again. The next mount reads the registration
  as it is then.
- **`getDisplaySets()` gives the options of each mount**, not only the role,
  on every viewport family: for each mounted display set, in mount order, its
  id, its role and the options that it is mounted with, resolved, so that
  `other.setDisplaySets(...viewport.getDisplaySets())` on a viewport of the
  same family shows the same layers of the same data, with
  `getDisplaySetAppearance(displaySetId)` for the look. `appearance` is not
  among the options: the mount applied it once.
  - Planar (`PlanarMountOptions`): the options that the mount was given, with
    the role that the display set has now and, on the volume path, the id of
    the volume that it shows. They have no `mode`, and they do not say
    whether the viewport moved from its images to the volume after its mount:
    a copy shows the same picture either way.
  - 3D (`Volume3DMountOptions`): the role and, for a volume, the `volumeId`
    of the volume that it shows (the volume of the mount option, else of the
    registration, else the default id of its images). A copy loads no volume
    a second time. A surface has no `volumeId`.
  - Video (`VideoMountOptions`): the role and the `frameNumber` that the
    mount was given. The images drawn over a video (`addImages`) are not
    display sets: `getActors()` lists them.
  - ECG (`ECGMountOptions`): the role and the `multiplexGroupIndex` that the
    waveform shows, the default group of the instance when the mount named
    none.
  - Whole slide (`WSIMountOptions`): the role.

  The mounts of the video, ECG and whole slide viewports take `role` now, as
  the planar and 3D mounts do: without it the first entry is the source and
  the others overlays, as before.

  ```ts
  const layers = viewport.getDisplaySets().map(({ displaySetId, options }) => ({
    displaySetId,
    options: {
      ...options,
      appearance: viewport.getDisplaySetAppearance(displaySetId),
    },
  }));

  await capture.setDisplaySets(...layers);
  ```

- **A `setDisplaySets` that mounts the source again keeps the labelmaps of a
  segmentation only when the source stays the same and is drawn the same
  way.** The same display set mounted from its images where it was a volume,
  or as a volume where it was drawn from its images, drops them, as another
  source does. A move in place (a turn, a slab) keeps them.
- **A mount that has no data names it.** An id that nothing is registered
  under fails with
  `[PlanarViewport] No display set is registered under "ct": register it with displaySetRegistry.add(displaySetId, descriptor)`,
  and a display set registered with a `volumeId` and no image ids whose
  volume is not in the cache with
  `[PlanarViewport] The display set "pmap" names the volume "<volumeId>" and no imageIds, and the cache does not hold that volume: create the volume before the mount, or register the imageIds`.
- The `api-names` step moves
  `initialImageIdIndex` from a registered literal to the options of every
  planar mount of the display set in the same file, and reports the
  registration as manual when it cannot:
  `initialImageIdIndex is a mount option in 6.0, and a planar viewport refuses a descriptor that has it: remove it from the descriptor and pass it on each planar mount, setDisplaySets({ displaySetId, options: { initialImageIdIndex } }) or addDisplaySet(displaySetId, { initialImageIdIndex })`.
  The step from 5.x writes `setStack(imageIds, index)` as a registration of
  the image ids and a mount with `initialImageIdIndex`.

### A volume id names a volume, the orientation of the mount chooses

A planar viewport has no public stack or volume mode. The `volumeId`
identifies data. The requested orientation determines the plane to
display. When an operation needs a reconstruction, the viewport can
create it in place from a regular series.

From 5.x, a volume viewport with a named orientation:

```ts
// 5.x
renderingEngine.enableElement({
  viewportId,
  type: Enums.ViewportType.ORTHOGRAPHIC,
  element,
  defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
});
await viewport.setVolumes([{ volumeId }]);

// 6.0
renderingEngine.enableElement({
  viewportId,
  type: Enums.ViewportType.PLANAR,
  element,
  defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
});
displaySetRegistry.add('ct', { imageIds, volumeId });
await viewport.setDisplaySets({ displaySetId: 'ct' });
```

From 5.x, a volume viewport with no orientation, or `ACQUISITION`:

```ts
// 5.x
await viewport.setVolumes([{ volumeId }]);

// 6.0: the same picture, the viewport decides whether it draws the images
displaySetRegistry.add('ct', { imageIds, volumeId });
await viewport.setDisplaySets({ displaySetId: 'ct' });
```

- **The rule of the mount.** A planar viewport draws the images of a display
  set unless one of these holds, and then it draws cuts of the volume of the
  images (in the render plan `reslice` is `'none'` in the plane of the
  images, as for the images,
  `'gather'` or `'resample'` in another plane, and `'texture3d'` for a
  slab):
  - the display set is registered with a `volumeId` and no image ids;
  - the orientation of the mount, else of the options of the viewport, is
    anything but `ACQUISITION`: `AXIAL`, `SAGITTAL`, `CORONAL`, a reformat
    name or view vectors, **also when that plane is the plane of the
    images**;
  - `appearance: { slabThickness }` of the mount asks for a slab;
  - the volume of the display set is a dynamic (4D) volume of the cache.

  The last three need images that form a volume
  (`utilities.isValidVolume`). A named plane on images that form none draws
  the images when it is their plane, and the mount fails otherwise, as
  before. A 3D viewport has no such choice.

- **Check explicit orientations.** A 5.x stack viewport ignored
  `defaultOptions.orientation`. In 6.0, `AXIAL` requests an anatomical
  plane even for an axial acquisition. Cornerstone loads the series,
  orders slices by position and fires `NEW_IMAGE` for each slice. To
  browse the source images in their original order, omit the orientation
  from both the viewport defaults and the mount, or request `ACQUISITION`.

  ```ts
  await viewport.setDisplaySets({
    displaySetId,
    options: { orientation: Enums.OrientationAxis.ACQUISITION },
  });
  ```

  The `viewport-types` step removes a literal orientation from a 5.x
  `STACK` input it recognizes and flags the change for review. Check
  values passed through variables and spreads yourself.

- **A viewport can reconstruct in place.** A change of orientation through
  `setOrientation`, `setViewState` or `setViewReference` can request a
  different plane. Setting a positive `slabThickness` through
  `setDisplaySetAppearance` or using crosshairs can also trigger
  reconstruction. The application does not need to mount the series again.

  The move is one pass of the in-place remount. The volume is created and
  the load of every image of the series starts (the volume reads the images
  of the cache, so there is no second copy). The viewport keeps the image on
  display by its position (a volume sorts its slices by position, so the
  index of the image can be another), the zoom, the pan, the rotation and
  the flips, the window, invert and VOI LUT function that the user or the
  application set, and its overlays, labelmaps, annotations and tool group.
  Where none was set, the window, the invert and the VOI LUT function become
  those of the middle image of the volume, once (see
  [One window for a pane drawn from its volume](./2-rendering-changes.md#one-window-for-a-pane-drawn-from-its-volume)).
  An overlay mounted from its image ids (a layer of another series) is on
  its own volume from its mount, whatever the path of the source
  ([A layer of another series is placed by its position](./2-rendering-changes.md#a-layer-of-another-series-is-placed-by-its-position)),
  so it does not move. No empty pane
  is drawn. `RENDERING_PIPELINE_CHANGED` fires once, `CAMERA_MODIFIED` when
  the view changed, and `RENDER_PLAN_CHANGED` for each display set whose
  entry of the render plan changed: a move to another plane or for a slab
  changes its `reslice`, a move in the plane of the images does not (it reads
  `'none'` on the images and on the volume). The move goes one way: the display set stays on the volume
  until the next `setDisplaySets`. `resetViewState()` never moves a
  viewport: a source that draws its images goes back to the plane of its
  images, also when the options of the viewport name another plane.

- **`setViewState` and `setOrientation` are synchronous, the volume is
  not.** When the call returns, `getViewState().orientation` is the
  orientation that was asked for and the pane still shows the picture it
  showed; the camera of `getResolvedView()` is still that of the images. The
  pane draws the new plane when the volume is mounted: wait for the
  `RENDER_PLAN_CHANGED` that a plane read another way than the images
  (`'gather'`, `'resample'`) fires.
- **Images that form no regular grid stay images.** The move is not asked
  for by the application, so it is stricter than the mount: it needs images that form a
  valid volume with every image at its own position and every gap between
  two neighbouring slices within 20% of the slice spacing (uneven spacing, a
  missing slice and two images at one position are refused), or a named volume
  with a grid of its own, as one that the application resampled. A volume of
  those images that another viewport or the application put in the cache does
  not count: its slices lie at the wrong places. For other images the call
  changes nothing, the viewport warns once, and
  `canRenderOrientation(orientation)` and `isReferenceViewable(reference, { withOrientation: true })`
  answer `false` for another plane. The crosshairs still move such a pane to its image nearest
  to their centre, and do not turn it.
- **How a pane draws can change while a display set is mounted.** The
  render plan tells a move to another plane or to a slab. It does not tell a
  move in the plane of the images: a volume there reads `reslice: 'none'`,
  as the images do, and draws the same picture. `getDisplaySets()` gives the
  options of the mount with no `mode`, and does not say whether the viewport
  moved since.
- **Two volumes of one display set.** The mount options take a `volumeId`
  too. It wins over the one of the registration, so two panes can show a
  reduced and the full volume of one display set:

  ```ts
  await fullViewport.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: Enums.OrientationAxis.AXIAL },
  });
  await reducedViewport.setDisplaySets({
    displaySetId: 'ct',
    options: {
      orientation: Enums.OrientationAxis.AXIAL,
      volumeId: reducedVolumeId,
    },
  });
  ```

  The order is: the `volumeId` of the mount, then of the registration, then
  `utilities.getDefaultVolumeId(imageIds)`. A viewport that draws the images
  does not read the `volumeId` of the mount until it moves to the volume,
  which then shows that volume. A 3D viewport takes it the same way
  (`volumeViewport3D.setDisplaySets({ displaySetId, options: { volumeId } })`).

- **One default ID.** Planar reconstructions, 3D viewports and segmentation
  tools use `utilities.getDefaultVolumeId(imageIds)` when you omit the
  volume ID. Supply `volumeId` explicitly if other code looks up that
  volume by a specific ID.
- **A volume with no image ids.** `displaySetRegistry.add(displaySetId, { volumeId })`
  mounts a volume of the cache, such as a parametric map or a labelmap
  volume, on a planar viewport (as a volume) and on a 3D viewport. The
  volume must be in the cache at the mount.
- **Other volume loaders and other schemes keep working.** Give the id of a
  dynamic volume (`cornerstoneStreamingDynamicImageVolume:...`), of a NIfTI
  volume or of a scheme of the application, such as
  `${volumeLoaderSchema}:${displaySetInstanceUID}`, at registration or on
  the mount. A series or a NIfTI file with several dimension groups needs
  the dynamic scheme. As a 3D volume its mount fails, see [Images decide
  whether a volume is 3D or
  4D](./2-rendering-changes.md#images-decide-whether-a-volume-is-3d-or-4d).

### One store for display sets

`displaySetRegistry` keeps the display sets in the `DISPLAY_SET` module of
the metadata cache of `@cornerstonejs/metadata`. `@cornerstonejs/core`
exports the same object, so an application that has no other use for core,
such as the display set service of a viewer, adds its display sets from
`@cornerstonejs/metadata`. The metadata cache and the viewports then read the
same object: `stored` below is `displaySet`.

```ts
import { displaySetRegistry, Enums, metaData } from '@cornerstonejs/metadata';

displaySetRegistry.add(displaySet.displaySetInstanceUID, displaySet);

const stored = metaData.getTyped(
  Enums.MetadataModules.DISPLAY_SET,
  displaySet.displaySetInstanceUID
);

await viewport.setDisplaySets({
  displaySetId: displaySet.displaySetInstanceUID,
});
```

- **The registry keeps the object itself.** It does not copy it and does not
  change it: an OHIF display set keeps its `displaySetInstanceUID` and gets no
  `displaySetId`. A change that the application makes to the object is seen
  by the next mount. A second `add` under the id replaces the object.
- **`displaySetId` of a descriptor must be its id.**
  `displaySetRegistry.add('a', { displaySetId: 'b' })` throws.
- **Only an added id is a display set id.** A value that the application
  writes into the `DISPLAY_SET` module with `utilities.setCacheData` or
  `metaData.addTyped` is not a registration, and a viewport does not mount
  it.
- **`registerDisplaySetMetadata(imageIds, displaySet)`** registers an
  `IDisplaySet` under its `displaySetId`, and stores it under its image ids
  too, so that `metaData.get(MetadataModules.DISPLAY_SET, imageId)` finds it.
  `displaySetRegistry.get(imageId)` and `has(imageId)` give nothing for such
  an image id, and `setDisplaySets({ displaySetId: imageId })` fails.
  `displaySetRegistry.remove(displaySetId)` and `clear()` remove these image
  id entries with the display set. An image id that another registered
  display set shares then gives that display set.
- **A video or an ECG viewport shows** the `imageId` of the descriptor, else
  the `imageId` of its `instance` (an OHIF display set), else the first of
  its `underlyingImageIds` (an `IDisplaySet`).
- **`cache.purgeCache()` keeps the registrations.** It removes the images
  and the volumes; a mount after it loads them again.
- **`utilities.clearCacheData()` of `@cornerstonejs/metadata` removes every
  registration**, as it clears the whole metadata cache. The DICOM image
  loader's `init` calls it: register display sets after that `init`.

Register an existing application display set once under its own ID.

```ts
import { displaySetRegistry } from '@cornerstonejs/metadata';

displaySetRegistry.add(displaySet.displaySetInstanceUID, displaySet);
```

A second `add` under the id would now replace the display set itself with
the descriptor, for the viewer and for the viewports.

### Display set identifiers

Use `displaySetRegistry` to register and look up a display set.
Read `displaySetId` from a view reference and pass the same ID to
`removeDisplaySet`.

```ts
import { displaySetRegistry } from '@cornerstonejs/core';

displaySetRegistry.add('ct', { imageIds, volumeId });
displaySetRegistry.add('video', { imageId: videoImageId });

const ct = displaySetRegistry.get('ct');
const shown = viewport.getViewReference().displaySetId;

viewport.removeDisplaySet('video');
```

- **The registry is not a metadata provider.**
  `metaData.get('genericViewportDisplaySet', displaySetId)` gives undefined;
  call `displaySetRegistry.get(displaySetId)`.
- **A descriptor is an object.** `add(displaySetId, imageId)` becomes
  `add(displaySetId, { imageId })`, and `add(displaySetId, imageIds)` becomes
  `add(displaySetId, { imageIds })`.
- **The id of a display set is `displaySetId` everywhere**: in a view
  reference, a render plan layer, the detail of `RENDER_PLAN_CHANGED` and of
  `RENDER_PATH_ERROR`, the `rendering` of the whole slide viewport's
  `IMAGE_RENDERED`, a stack input of `addImages`, and a projection request
  and snapshot. `viewport.getSourceDataId()` is
  `viewport.getSourceDisplaySetId()`.
- **Persisted application data needs a separate check.** If a saved
  reference uses `dataId` for a display set, migrate that key when you
  load the reference. Source codemods do not rewrite persisted records.

## Four things on a viewport

A next viewport holds four things. Each legacy call maps to one of them.

| What            | Calls                                                                                                                 | Replaces                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Display sets    | `setDisplaySets`, `addDisplaySet`, `removeDisplaySet`, `getDisplaySets`                                               | `setStack`, `setVolumes`, `addVolumes`, `setVideo`       |
| An appearance   | `setDisplaySetAppearance`, `getDisplaySetAppearance`, `getEffectiveDisplaySetAppearance`, `resetDisplaySetAppearance` | `setProperties`, `getProperties`, `resetProperties`      |
| A view state    | `setViewState`, `updateViewState`, `getViewState`, `resetViewState`                                                   | `setCamera`, `getCamera`, `resetCamera`, `flip`          |
| View references | `getViewReference`, `setViewReference`, `isReferenceViewable`                                                         | A camera focal point that was set to move through slices |

Zoom and pan are read and written as the framing of the view, in one form
for every family. A question about the data on display is a member of a
planar and a 3D viewport where the viewport answers it from what it mounted
(`getVolumeIds`, `getScalarRange`, `getDisplaySetIdForVolumeId`,
`isInAcquisitionPlane`, see
[Viewport queries](./2-rendering-changes.md#viewport-queries)), and a function
of `utilities` that takes the viewport otherwise, such as
`utilities.getCurrentSliceData(viewport)`.

### View state, framing and appearance

Three words name what a viewport keeps of a view. The **view state**
(`getViewState`, `setViewState`) is the navigation and the layout in the terms
of the family: the slice, the orientation, the anchors, the scale, the rotation
and the flips. The **framing** (`getViewFraming`, `setViewFraming`, and
`viewportProjection.getFraming` and `withFraming`) is the camera part of the
view that another viewport of any size can take: pan, zoom, rotation, flips and
display area, against the fit, and on a planar viewport the scale mode and the
scale of the fit (`scaleMode`, `fitScale`); setting it writes the view state.
The **appearance** (`setDisplaySetAppearance`, `resetDisplaySetAppearance`) is
the look of one display set in one viewport: the window, the colormap, the
opacity, the slab, the interpolation, the visibility.
`getDisplaySetAppearance` gives what a caller set, and
`getEffectiveDisplaySetAppearance` what is drawn, the defaults of the data
included. See the lookup tables for
[Framing names](./3-api-map.md#framing-names) and
[Appearance names](./3-api-map.md#appearance-names).

## What comes over and what does not

The new viewports do not rebuild the legacy API. A feature comes over when it
fits the new shape: a key of an appearance or of the view state.

Carried over, in the new shape:

- the sharpening and smoothing of the stack and volume viewports, as the
  `sharpening` and `smoothing` keys of an appearance;
- a preset, a colormap and a blend mode of a 3D viewport, as keys of its
  appearance;
- a perspective camera, on a 3D viewport with `parallelProjection: false`;
- a surface in a 3D viewport, as a display set;
- vtk.js actors and widgets of the application in a slice viewport, as props
  of `viewport.getRenderer()` and through `viewport.addWidget()`, as on a 3D
  viewport;
- a stretched picture, as the scale pair of the view state of a planar
  viewport;
- the frame range of a video, as a key of its view state;
- the images over a video (`addImages`), which now draw a labelmap over the
  video, frame by frame: no 5.x release showed one.

Not carried over:

- default properties (`setDefaultProperties` and its family);
- a `callback` and an `actorUID` on a volume or stack input;
- a preset on a slice viewport;
- a display area and an aspect ratio on a 3D viewport;
- options that change after creation (`options`, `setOptions`, `reset`) on
  every viewport;
- a stored initial camera: `storeAsInitialCamera` of a display area only
  names the display area that `resetViewState()` shows.

[Rendering changes](./2-rendering-changes.md) has the call for each one.
