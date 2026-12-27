# Cornerstone3D 5.x to 6.0 API names

The last step in `@cornerstonejs/cornerstone3d-6` handles API names,
including the generic viewport APIs that 5.x offered as an option.

## Usage

[Install the versioned runner](../README.md#usage) and run the entire
workflow on the 5.x application. Review the report and patch before
applying the changes.

```sh
./node_modules/.bin/cornerstone-migrate --dry-run --json preview.json --diff preview.patch src
```

## Changes

The step has one file of rules per family, in `scripts/families`. A family
that has no entry yet changes nothing.

### PolySeg

The step rewrites imports and re-exports of `@icr/polyseg-wasm`, including
the `/js` and `/wasm` entry points, to `@cornerstonejs/polyseg-wasm`.
Update direct dependencies in `package.json` and regenerate the lockfile.
An application that imports only `@cornerstonejs/polymorphic-segmentation`
already receives the converter package through that add-on.

### Generic names

- `GenericViewport` becomes `BaseViewport`; `GenericVolumeViewport3D`,
  `VideoGenericViewport`, `WSIGenericViewport` and `ECGGenericViewport`
  become `VolumeViewport3D`, `VideoViewport`, `WSIViewport` and
  `ECGViewport`, in the import and in every use. A re-export keeps its
  public name (`export { BaseViewport as GenericViewport }`).
- `Types.IGenericViewport` becomes `Types.IViewport`.
- `utilities.resolveGenericViewportVolumeId` becomes
  `utilities.resolveViewportVolumeId`.
- `ViewportType.PLANAR_NEXT`, `VOLUME_3D_NEXT`, `VIDEO_NEXT`,
  `WHOLE_SLIDE_NEXT` and `ECG_NEXT`, of `Enums.ViewportType` and of
  `Enums.ViewportTypes`, become `PLANAR`, `VOLUME_3D`, `VIDEO`,
  `WHOLE_SLIDE` and `ECG`. The `viewport-types` step handles 5.x strings
  such as `'planarNext'`.
- The modules of the entry points `@cornerstonejs/core/utilities/*`,
  `@cornerstonejs/tools/utilities/*` and `@cornerstonejs/tools/tools/*` that
  6.0 renamed: `resolveGenericViewportVolumeId` becomes
  `resolveViewportVolumeId`, `genericViewportToolHelpers` becomes
  `viewportToolHelpers`, and
  `displayTools/Labelmap/labelmapRenderPlan/planarGenericVolumeLabelmap`
  becomes `planarVolumeLabelmap`. A renamed name in such an import keeps its
  local name (`import { resolveViewportVolumeId as resolveGenericViewportVolumeId }`).
  `isPlanarNextVolumeViewport` and `PlanarNextVolumeViewport` of
  `planarGenericVolumeLabelmap` become `isPlanarVolumeViewport` and
  `PlanarVolumeViewport`.
- Reported, manual: `utilities.isGenericViewport(...)` (true for every
  viewport in 6.0: delete the test and the branch for the other case),
  `renderingEngineExportsV2` (import each class and function by its own
  name), and `IGenericViewport`, `isGenericViewport` and
  `resolveGenericViewportVolumeId` imported from the subpaths
  `@cornerstonejs/core/types` and `@cornerstonejs/core/utilities`, an import
  of the deleted module `@cornerstonejs/core/types/IGenericViewport`, an
  import of the deleted module
  `displayTools/Labelmap/labelmapRenderPlan/volume3DLabelmap` of the 6.0
  betas (`volume3DNextLabelmap` before beta 3), which mounted a labelmap in
  3D (a 3D viewport shows segmentations only as surfaces), and a namespace
  import of a renamed module whose names changed.

### Display sets

- `utilities.genericViewportDisplaySetMetadataProvider` becomes
  `displaySetRegistry`, a top-level export of the core: each access, also
  through an alias, a namespace or `const { genericViewportDisplaySetMetadataProvider } = utilities`,
  and its import, which the step drops from `utilities` when nothing else
  uses it.
- `get(type, displaySetId)` of the registry becomes `get(displaySetId)`
  where the type is `VIEWPORT_V2_DISPLAY_SET` or `'genericViewportDisplaySet'`.
- In a literal that reaches `add` (also through a `const` that holds it):
  `kind` is deleted and `sourceDataId` becomes `imageId`. A string or an
  array of image ids as the descriptor becomes `{ imageId }` or
  `{ imageIds }`.
- `viewport.removeData(displaySetId)` becomes `removeDisplaySet`, and
  `viewport.getSourceDataId()` becomes `getSourceDisplaySetId()`, on a
  viewport that the file shows.
- `dataId` becomes `displaySetId` where the file shows the object: the
  value of `viewport.getViewReference()`, a value typed `ViewReference`,
  `RenderPlanLayer`, `ActorEntry`, `IStackInput`,
  `RenderPlanChangedEventDetail`, `ProjectionRequest` or
  `ProjectionSnapshot`, an entry of `viewport.getRenderPlan()` (an index, a
  `find`, a `for...of`, the first parameter of a callback), the detail of a
  listener of `RENDER_PLAN_CHANGED` or `RENDER_PATH_ERROR` (and the
  `rendering` of `IMAGE_RENDERED`), the argument of `addImages`,
  `isReferenceViewable` and `setViewReference`, and the request and the
  result of `viewportProjection.get`. A shorthand keeps its value:
  `{ dataId }` becomes `{ displaySetId: dataId }`. Local names stay.
- `mode` is deleted from the options of a planar mount (an entry of
  `setDisplaySets`, also of an array that the call spreads, built of
  literals and `push`, or an `addDisplaySet`): a planar mount has no mode in
  6.0: the viewport decides by itself whether it draws the images or their
  volume, and the picture is the same. `mode: 'stack'`, `mode: 'auto'` and
  `mode: 'volume'` go alone, and nothing is written in their place. Options
  that say nothing but `mode` go with it. The mount is on a viewport that the file
  shows to be Cornerstone's and not of another family than planar: a
  `getViewport<PlanarViewport>` (also on an engine that the file does not
  show), a cast or an annotation, a `let` whose every value is one of these,
  a function of the file declared to give a planar viewport, or, with no
  type, a viewport of the core of any family, a name in a JavaScript file,
  or a parameter without a type. A mount with `renderMode` (a 3D viewport)
  and a viewport of another family (by its type, or by the input that
  creates it in the same function) are left.
- Reported, review: a `mode` on a viewport that the file does not show to be
  planar (nothing changes; the text of the guide row: `a planar mount has no
mode in 6.0: delete it; ...`).
  Reported, manual: a `mode` whose value is no string of the three, and a
  `mode` in options that a `const` holds.
- Register the `volumeId` and image IDs on the display set. The planar
  viewport chooses the rendering path when the display set is mounted.
- Each statement that only calls `ensureVolume()` of a Cornerstone viewport
  (`await viewport.ensureVolume()`, also with a display set id, with `void`
  or without `await`) is deleted, as an earlier run of the display-sets step
  or of this step wrote it after a mount. An `if` that holds nothing else
  and tests `viewport.type === Enums.ViewportType.PLANAR`, as the
  display-sets step wrote it, goes with it, and so does an empty line before
  it that only the end of its block follows. `ensureVolume()` is internal in
  6.0: the library moves a pane to the volume of its images by itself.
- Reported, manual: a call of `ensureVolume()` whose answer the code reads
  (`const moved = await viewport.ensureVolume()`, an `if`, a `then`), an
  optional call, a call with more arguments, and a call that is all that its
  block holds; each read of `viewport.getCurrentMode()`, of
  `utilities.getViewportContentMode`, `utilities.viewportIsInStackMode` and
  `utilities.viewportIsInVolumeMode`, and each use of
  `Types.ViewportContentMode`. They are internal in 6.0 (the text says to
  read `viewport.getRenderPlan()` where the application shows how a pane
  draws, `viewport.type` for the family and `viewport.getDisplaySets()` for
  what it shows).
- `initialImageIdIndex` of a registration moves to the options of every
  planar mount of the display set in the file, found as for `mode`: 6.0 reads
  it from the mount, and a
  planar viewport refuses a descriptor that has it. A shorthand stays a
  shorthand. It moves only when it can move to every planar mount, and when
  its value reads the same at each of them: literals, names, property reads,
  arithmetic and calls of `Math`, each name a global or a `const`, an import
  or an unwritten parameter whose scope holds the mount. A mount that names
  `initialImageIdIndex` keeps its own; the key still leaves the
  registration.
- Reported, manual: such a registration whose key cannot move: the file shows
  no planar mount of the display set, the descriptor is a `const` that the
  file reads elsewhere too, a mount cannot be written (its options are not a
  literal, its viewport is known by its name only, of a type of the
  application or of several families), or the value cannot be read at every
  mount. The text is that of the guide row: `initialImageIdIndex is a mount
option in 6.0, and a planar viewport refuses a descriptor that has it: ...`.
- Reported, manual: a descriptor of `add` that is not a literal (`kind`,
  `sourceDataId` and `initialImageIdIndex` may be in it), a registry in a name that the file writes,
  a `get` with other arguments or handed on as a metadata provider,
  `VIEWPORT_V2_DISPLAY_SET` and the string `'genericViewportDisplaySet'`
  (as in `metaData.get('genericViewportDisplaySet', id)`), an import of
  the registry from `@cornerstonejs/core/utilities` or of its deleted
  module, `getActiveDataId()` (never public), `removeData` and
  `getSourceDataId` on a receiver known by its name only, each other
  `dataId` of an object in a file that imports Cornerstone, and a member
  `getSourceDataId`, `removeData`, `getActiveDataId` or `dataId` that a type
  of the application declares on top of a Cornerstone type (an object type
  in an intersection with `Types.IViewport`, an interface that extends
  `Types.ViewReference`): the step renames the uses, the declaration is the
  application's.

### Appearance and framing

The look of one display set in one viewport is its appearance; the camera
part of a view that another viewport can take is its framing.

- `setDisplaySetPresentation`, `getDisplaySetPresentation` and
  `resetDisplaySetPresentation` become `setDisplaySetAppearance`,
  `getDisplaySetAppearance` and `resetDisplaySetAppearance` on a viewport
  that the file shows, also in brackets, in an `in` test, in a destructuring
  pattern (which keeps the local name) and as the key of an indexed type of
  a viewport type (`PlanarViewport['getDisplaySetPresentation']`). For these
  three methods the step also takes the types of the file as evidence: a
  name declared with a viewport type (also a `let` or a parameter that the
  file writes), `getViewport<PlanarViewport>(...)`, a `getViewport` of a name
  declared `RenderingEngine`, and a function of the file declared to give a
  viewport type.
- `utilities.viewportSupportsDisplaySetPresentation` becomes
  `utilities.viewportSupportsDisplaySetAppearance`.
- The types of the metrics of a projection snapshot
  `ProjectionPresentation`, `PlanarProjectionPresentation`,
  `VideoProjectionPresentation`, `ECGProjectionPresentation` and
  `WSIProjectionPresentation` become `ProjectionMetrics`,
  `PlanarProjectionMetrics`, `VideoProjectionMetrics`,
  `ECGProjectionMetrics` and `WSIProjectionMetrics`. The types of a framing
  `ProjectionPresentationForKind`, `ProjectionPresentationForViewport`,
  `ProjectionPresentationForViewportType`, `PlanarViewPresentation` and
  `PlanarViewPresentationSelector` become `ProjectionFramingForKind`,
  `ProjectionFramingForViewport`, `ProjectionFramingForViewportType`,
  `PlanarViewFraming` and `PlanarViewFramingSelector`;
  `Types.ViewPresentation` and `Types.ViewPresentationSelector` become
  `Types.ViewFraming` and `Types.ViewFramingSelector`.
  `Volume3DProjectionPresentation` becomes `Volume3DProjectionFraming`, in
  the review list: 5.x typed the metrics of a 3D snapshot with it too, and
  their type is `Volume3DProjectionMetrics`.
- `viewportProjection.getPresentation` and `withPresentation` become
  `getFraming` and `withFraming`, also on the `adapter` of `planarProjection`,
  `volume3DProjection`, `videoProjection`, `ecgProjection` and
  `wsiProjection`, and as keys of an adapter given to
  `viewportProjection.register` or typed `ViewportProjectionAdapter`;
  `planarProjection.derivePresentation` becomes `deriveFraming`.
- `presentation` of a projection snapshot becomes `framing`: on a value
  typed with a snapshot type, and on the result of `viewportProjection.get`
  or of the `getSnapshot` of a projection namespace (the call, or a name
  whose every value is one). `{ presentation }` becomes
  `{ framing: presentation }`. `presentationScale` of a value typed
  `PlanarResolvedICamera` becomes `framingScale`.
- The option `viewPresentation` of `utilities.loadImageToCanvas` becomes
  `viewFraming`.
- `synchronizers.createPresentationViewSynchronizer` of the tools becomes
  `createViewFramingSynchronizer`; the module
  `@cornerstonejs/tools/utilities/viewportPresentation` becomes
  `@cornerstonejs/tools/utilities/viewportFraming`, where
  `getViewportPresentation` and `applyViewportPresentation` become
  `getViewportFraming` and `applyViewportFraming` (an import keeps its local
  name through `as`).
- The `viewport-members` step rewrites the 5.x `getViewPresentation` and
  `setViewPresentation` to `getViewFraming` and `setViewFraming`, and
  `setProperties` to `setDisplaySetAppearance`.
- The display area lives only in the view state (lane VS1).
  `viewport.setDisplayArea(area)` becomes
  `viewport.setViewState({ displayArea: area })` (`{ displayArea }` when the
  argument is a name `displayArea`), and `viewport.getDisplayArea()` becomes
  `viewport.getViewState().displayArea`, on a viewport that the file shows,
  also by its type. A `setDisplayArea` whose area is not an object literal
  is listed for review: the setter did nothing with an undefined area, and
  `setViewState({ displayArea: undefined })` clears the area. The keys
  `slabThickness`, `windowLevel`, `paletteLut` and `aspectRatio`, which
  nothing read, are deleted from a selector given to
  `viewport.getViewFraming`, to `viewportProjection.getFraming` (its
  `selector`) or typed `ViewFramingSelector`, and `slabThickness` and
  `aspectRatio` from a framing given to `viewport.setViewFraming` or typed
  `ViewFraming`. The step also recognizes the corresponding presentation
  names. Review any removed `aspectRatio`
  because the 5.x `setViewPresentation` stretched the view by it (the
  stretch is `scale` of a planar framing). The 5.x steps leave
  `setDisplayArea` and `getDisplayArea` to this step, and since this step
  reports `options`, `setOptions` and `reset`, the `viewport-members` step
  no longer does.
- Reported, manual, with the text of the guide: `setDisplayArea` with a
  second argument (`suppressEvents`) or a spread, and on a receiver known by
  its name only; `getDisplayArea` with an argument or on such a receiver;
  either in brackets or in a destructuring pattern; `setOptions`, `reset`
  and `options` of a viewport; `Enums.Events.DISPLAY_AREA_MODIFIED` (also
  through `EVENTS` and as the string `'CORNERSTONE_DISPLAY_AREA_MODIFIED'`),
  `Types.EventTypes.DisplayAreaModifiedEvent` and
  `DisplayAreaModifiedEventDetail`. Review: each `setViewState` whose literal
  patch has `displayArea`, which shows the area at scale `[1, 1]` now when
  the patch has no `scale`, `scaleMode`, `anchorWorld` or `anchorCanvas`.
- The pan of a framing patch that spreads another framing: a framing that
  `getViewFraming` gives has `worldPan`, which a patch takes in place of
  `pan`, so `viewport.setViewFraming({ ...framing, pan })` and
  `viewportProjection.withFraming(viewport, { ...framing, pan })` get
  `worldPan: undefined` before the `pan` and keep the pan that they set. A
  patch with `worldPan`, or whose `pan` comes before its last spread, is
  left. Review: the same patch on a viewport known by its name only.
- One opacity: in an appearance literal that reaches
  `setDisplaySetAppearance` (or `setDisplaySetPresentation`), the
  `appearance` of a mount entry, or a value typed
  `PlanarDisplaySetAppearance` or `Volume3DDisplaySetAppearance`,
  `colormap: { opacity: <number> }` becomes `opacity: <number>` beside the
  colormap, and `colormap: { opacity: [...] }` becomes
  `colormap: { opacityMapping: [...] }` (also in a `const` that the
  appearance names, and in a value typed `Types.AppearanceColormap`).
  `Types.ColormapPublic` becomes `Types.AppearanceColormap`. Reported,
  manual: a number when the appearance has an `opacity` too, a value that is
  not a number or a list that the file shows, a number in a colormap that a
  `const` holds, a colormap with both `opacity` and `opacityMapping`, a
  receiver known by its name only, and, in a file that imports Cornerstone,
  a colormap with `opacity` that the file does not show to reach Cornerstone
  (a key `colormap`, a `const` whose name ends in `colormap`), a spread into a
  colormap whose type has `opacity`, each read of `colormap.opacity`, and
  `ColormapPublic` imported from `@cornerstonejs/core/types`.
- Reported, manual: a method of the look on a receiver known by its name
  only, on a receiver that the file gives a type of the application (a cast
  such as `viewport as unknown as { setDisplaySetPresentation(): void }`, or
  a name declared with such a type: that type declares the method), or on an
  object that the file does not show to be a viewport in a file that imports
  Cornerstone; another string that names one of the three
  methods (`jest.spyOn(viewport, 'setDisplaySetPresentation')`); a key of an
  object literal that names one of them, or
  `viewportSupportsDisplaySetPresentation`, in a file that imports
  Cornerstone (a mock of a viewport, or of `utilities` outside a module mock
  of the package, whose keys are renamed); a member `setDisplaySetPresentation`,
  `getDisplaySetPresentation` or `resetDisplaySetPresentation` that a type of
  the application declares on top of a viewport type; the key `presentation`
  in the options of a `setDisplaySets` entry or of `addDisplaySet`
  (Cornerstone never had such a mount option, so the key did nothing; the
  report names the mount option `appearance` and the step does not move the
  value there, which would draw a look the application never had); a
  projection adapter of the
  application (its snapshots carry `framing`); `ViewPresentation`,
  `ViewPresentationSelector` and `viewportSupportsDisplaySetPresentation`
  imported from `@cornerstonejs/core/types` or `@cornerstonejs/core/utilities`,
  and a namespace import of the renamed tools module.
- Left: names of the application, such as OHIF's `PositionPresentation`,
  `LutPresentation`, `SegmentationPresentation`, `presentationIds`,
  `usePositionPresentationStore`, `getPresentations` and `setPresentations`,
  a `getPresentation` of its own services, a type named `ViewPresentation`
  that it declares, and an object with a `presentation` key that is not a
  mount entry.

### Events

- `VIEWPORT_NEW_IMAGE_SET` and `VOLUME_VIEWPORT_NEW_VOLUME` of
  `Enums.Events` (also `EVENTS`, destructured, quoted or in brackets)
  become `DISPLAY_SETS_CHANGED`, and each site is reported for review: the
  new event also fires when an overlay such as a labelmap is added or
  removed, so a listener that cares only for the source adds
  `if (!evt.detail.sourceChanged) return`; its detail has no `imageIds`,
  `currentImageIdIndex` or `volumeActors`. A string
  `'CORNERSTONE_VIEWPORT_NEW_IMAGE_SET'` or
  `'CORNERSTONE_VOLUME_VIEWPORT_NEW_VOLUME'` is reported.
- `Types.EventTypes.StackViewportNewStackEvent` and its `Detail` become
  `DisplaySetsChangedEvent` and `DisplaySetsChangedEventDetail`, for review.
- `imageIdIndex` of the detail of `NEW_IMAGE` becomes `sliceIndex`: in
  `evt.detail.imageIdIndex`, `evt.detail?.imageIdIndex`,
  `evt.detail['imageIdIndex']`, `detail.imageIdIndex` of
  `const { detail } = evt` or of a `({ detail })` parameter, and in a
  pattern of the detail (`const { imageIdIndex } = evt.detail`,
  `{ imageIdIndex = 0 }`, `{ imageIdIndex: index }`, `{ 'imageIdIndex': i }`,
  `({ detail: { imageIdIndex } }) => ...`). A shorthand takes the new name
  with its uses when the name is free and each use is a plain name, and
  becomes `sliceIndex: imageIdIndex` otherwise. It does so where the file
  shows the event: the listener is given to `addEventListener` of
  `Enums.Events.NEW_IMAGE` or of `'CORNERSTONE_NEW_IMAGE'` (inline, by its
  name, or as `this.listener` of its class), or its event is typed
  `Types.EventTypes.NewImageEvent` (its detail `NewImageEventDetail`). A
  listener of another core event, such as `IMAGE_RENDERED`,
  stays. A `detail.imageIdIndex` whose event the file does not show, or of
  a listener given to `NEW_IMAGE` and to another event, is reported with
  the text that the key is `sliceIndex` if it is the detail of `NEW_IMAGE`.
  Every other `imageIdIndex` (`setImageIdIndex`,
  `initialImageIdIndex`, `getCurrentImageIdIndex`) stays.
- `STACK_SCROLL_OUT_OF_BOUNDS` and `VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS` of
  `Enums.Events` (also `EVENTS`, destructured, quoted or in brackets) become
  `SCROLL_OUT_OF_BOUNDS`; `Types.EventTypes.StackScrollOutOfBoundsEvent`,
  `VolumeScrollOutOfBoundsEvent` and their `Detail` types become
  `ScrollOutOfBoundsEvent` and `ScrollOutOfBoundsEventDetail`, for review.
  In a listener that the file shows (given to `addEventListener` of the
  event, inline, by its name, or as `this.listener`, or with its event or
  detail typed with one of these types), the keys of the old detail that
  have one key in the new one are rewritten, in the same forms as
  `imageIdIndex` above: `direction` of the stack event becomes `delta` and
  `currentImageId` of the volume event `imageId`. A read of `imageIdIndex`,
  `currentStepIndex` (both are `sliceIndex`, but where the scroll stopped,
  not where it started), `desiredStepIndex`, `numScrollSteps`
  (`numberOfSlices - 1`) or `viewport` (read
  `getEnabledElementByIds(viewportId, renderingEngineId).viewport`) is
  reported for review with what to read.
  An `addEventListener` of one of the two events is reported for review
  when the listener is not in the file, when the file does not show that it
  hears that event only, and when the file listened to both events, which
  are one event now. Two shorthands of one pattern of `Enums.Events` that
  become `SCROLL_OUT_OF_BOUNDS` keep one name: the second becomes
  `SCROLL_OUT_OF_BOUNDS: VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS`. A string of
  an old event is reported.
- `VOLUME_VIEWPORT_SCROLL` is reported at each site: no event fires for
  each scroll; listen to `NEW_IMAGE` for the slice that shows and to
  `CAMERA_MODIFIED` for the camera. A listener added on `eventTarget` and
  one added on an element both hear `SCROLL_OUT_OF_BOUNDS`, which fires on
  both.

### Render modes

The render plan of a planar viewport (`viewport.getRenderPlan()`) is the one
public description of how a display set is drawn; the render modes are
private.

- `entry.actorMapper.mapper` becomes `entry.actor.getMapper()`, and
  `entry.actorMapper.actor` becomes `entry.actor`, where the file shows that
  the entry is an actor entry: a value typed `ActorEntry`, the result of
  `getDefaultActor()` or `getActor()`, or an entry of `getActors()` (an
  index, a `find`, a `for...of`, the first parameter of a callback). An
  optional chain keeps its `?.` on the entry.
- The slots of a literal given to `registerRenderBackend` take the names of
  6.0: `image` becomes `frame`, `sampledVolume` becomes `cpu`, and `volume`
  becomes `cpu` on a backend with `surface: 'cpu'` and `gpuVolume` on any
  other.
- Use `getRenderPlan()` to check the active layers. The runner recognizes
  comparisons on typed render plan layers and on the previous and current
  layers of `RENDER_PLAN_CHANGED`. Check `draw` for `'webgl'` or `'canvas'`
  and `reslice` for `'texture3d'` when checking the GPU volume path.
- `renderMode` goes from a literal mount option of `addDisplaySet` and of
  the `options` of a `setDisplaySets` entry where its value is
  `'vtkVolume3d'` or `'vtkGeometry3d'` (these values name the 3D viewport, so
  this also runs in a file that imports no Cornerstone package, such as a
  fragment of a page), and where it is `'auto'` on a viewport that the file
  types as a 3D viewport. An option object that held nothing else goes with
  it.
- Reported, manual: each use of `ActorRenderMode` and
  `Types.ActorRenderMode`, a member with the test of the render plan that
  stands for it (`VTK_IMAGE` is `reslice 'none'` and `draw 'webgl'`,
  `VTK_SAMPLED_SLICE` `'gather'` or `'resample'` and `'webgl'`,
  `VTK_VOLUME_SLICE` `'texture3d'`, `CPU_IMAGE` `'none'` and `'canvas'`,
  `CPU_VOLUME` `'gather'` or `'resample'` and `'canvas'`; `VTK_VOLUME` was
  never drawn); every other read of `slice` of a render plan layer, a read of
  its `draw` that is not a comparison with a string (a `switch`, a value
  passed on), a destructured `slice` or `draw` of a layer, a comparison of
  its `reason` with `'frame'` or `'slice'`, and each use of the type
  `RenderPlanSlice`; `entry.actorMapper.renderMode` and
  `renderMode` of a render plan layer (an entry of `getRenderPlan()`, a value
  typed `RenderPlanLayer`, the `previous` and `current` of the detail of
  `RENDER_PLAN_CHANGED`), once at a comparison with a mode or an old mode
  string, with the test for that mode; `Types.ActorMapperProxy`; any other
  `actorMapper`, also of an object that the file does not show, in a file
  that imports Cornerstone; a `registerRenderBackend` whose definition or
  `renderModes` is not a literal, or whose slots would meet in one; and a
  `renderMode` mount option of a 3D viewport that is not a literal.
- Left: `renderMode` of an object that is not a render plan layer (such as
  the mount option of a custom viewport family on `BaseViewport`), the
  strings `'vtkVolume'` and the other mode values outside a comparison with
  a Cornerstone mode, and the slots that are final already. `slice`, `draw`
  and `reason` of an object that the file does not show to be a render plan
  layer, such as a value typed with a local alias of `RenderPlanLayer`, a
  call of `slice()` on the plan, and `draw` compared with `'webgl'` or
  `'canvas'`.

### Viewport members and queries

A planar and a 3D viewport answer `getVolumeIds()`, `getScalarRange()`,
`getDisplaySetIdForVolumeId()` and, on a planar viewport,
`isInAcquisitionPlane()`; a 3D viewport whose source is a surface has the
content mode `'geometry3d'`. Only the reverse lookup of a volume had a name
before.

- `findDataIdByVolumeId` becomes `getDisplaySetIdForVolumeId` on a viewport
  that the file proves (a cast or a type of a viewport class, the viewport of
  `getEnabledElement`, `getViewport` of a rendering engine): a call, an
  optional call, a string in brackets, an `in` test and a destructured key.
- Reported, manual: the same member on a receiver that only its name shows
  to be a viewport, and a member `findDataIdByVolumeId` that a type of the
  application declares on top of a Cornerstone viewport type (an
  intersection with it, an interface that extends it).
- Left: a member of that name on an object that is no viewport, such as a
  class or an object literal of the application. The other queries are new:
  nothing to rewrite.

### Synchronizer names

The tools package removed the 5.x alias `synchronizers.createStackImageSynchronizer`.

- `createStackImageSynchronizer` becomes `createImageSliceSynchronizer` on
  the `synchronizers` of `@cornerstonejs/tools`: a member, a member of a
  namespace import, a string in brackets and a destructured key, which keeps
  its local name (`{ createImageSliceSynchronizer: createSliceSync }`).
- Left: a member of that name on another object, such as a module of the
  application or an object literal, and a local function of that name.

### Viewport class names

Three functions and a key of the configuration named a viewport class of
5.x. 6.0 names them by what they do and keeps each 5.x name through 6.x as
a deprecated alias of the same function, and as a deprecated key, so a site
that the step leaves still works.

- `utilities.getCurrentVolumeViewportSlice` of the core becomes
  `utilities.getCurrentSliceData`,
  `utilities.getVolumeViewportsContainingSameVolumes` becomes
  `utilities.getViewportsWithSameVolumes`, and
  `utilities.getClosestImageIdForStackViewport` of the tools becomes
  `utilities.getClosestSourceImageId`: a member, a member of a namespace
  import, a string in brackets and a destructured key, which keeps its local
  name. In an import or a re-export of `@cornerstonejs/core/utilities`,
  `@cornerstonejs/tools/utilities` or
  `@cornerstonejs/tools/utilities/annotationHydration` the name keeps its
  local or public name (`import { getCurrentSliceData as getCurrentVolumeViewportSlice }`),
  and so does a member of a namespace import of such a module.
- The modules `@cornerstonejs/core/utilities/getCurrentVolumeViewportSlice`
  and `@cornerstonejs/core/utilities/getVolumeViewportsContainingSameVolumes`
  become `getCurrentSliceData` and `getViewportsWithSameVolumes`.
- The key `rendering.strictZSpacingForVolumeViewport` becomes
  `rendering.strictSliceSpacing` in an object literal that the file gives to
  `init` or `setConfiguration` of the core, directly or through a `const`,
  or types `Types.Cornerstone3DConfig`. After a spread of
  `getConfiguration().rendering` the renamed key still comes last, so its
  value wins.
- Reported, manual: an object that has both keys (the new key wins, also
  when it is false); the 5.x key in any other object of a file that imports
  Cornerstone, such as a `rendering` that reaches `init` through a shorthand
  or a `let`, and each read or write of it, such as
  `getConfiguration().rendering.strictZSpacingForVolumeViewport`
  (`getConfiguration()` holds only the new key); a member of the `utilities`
  of the core or of the tools read with a computed name (`utilities[name]`).
- Left: the same names on an object of the application, such as its own
  `utilities` or an `init` of its own, and a local name.

### Dimension group names

A 4D series can group images by time, b-value, echo or cardiac trigger.
A 5.x time point counted from 0. A dimension group number counts from 1.

- The key `timePoints` of the result of `utilities.getDynamicVolumeInfo`
  becomes `dimensionGroups` where the file calls the function of the core
  (through `utilities`, a name destructured from it, or a named import of
  `@cornerstonejs/core/utilities`): a member of the call or of a `const`
  that holds it, a string in brackets, and a key of a destructuring pattern,
  which keeps its local name (`{ dimensionGroups: timePoints }`).
- The option `timePoint` of
  `utilities.VoxelManager.createScalarDynamicVolumeVoxelManager` is deleted,
  in the review list: it did nothing, `dimensionGroupNumber` (1 by default)
  won.
- Reported, manual: a result of `getDynamicVolumeInfo` that leaves the
  function (an argument, a return, a property of an object) and a rest
  element that takes it apart; each member `setTimePoint`,
  `getAtIndexAndTimePoint`, `getTimePointScalarData`,
  `getCurrentTimePointScalarData`, `getCurrentTimePoint` and `numTimePoints`
  in a file that imports Cornerstone, with the call to use counted from 1:
  their receivers are a voxel manager or a volume of the cache, which a file
  does not show to be Cornerstone's.
- Left: a key `timePoints` or `timePoint` of anything else, and a local
  function named `getDynamicVolumeInfo`.

### Acquisition geometry and volume loaders

The review report flags direct calls to `utilities.isRegularVolumeGrid`,
`utilities.VoxelManager.worldToIndexContinuous` and
`volumeLoader.registerUnknownVolumeLoader`. Check each phase separately,
handle invalid geometry before editing and let TypeScript infer the
previous fallback. For a typed variable or property, use
`ReturnType<typeof volumeLoader.registerUnknownVolumeLoader>`. Pass
image IDs when delegating to a built-in loader. The built-in dynamic
loader works under a custom scheme on first mount.

For a typed or cached Cornerstone volume the report also flags
`volume.direction.slice(6, 9)` and the equivalent `subarray`. A tilted
acquisition can have a slice step different from its normal. Keep the
step for grid calculations. Use
`utilities.getAcquisitionPlaneOrientation(volume).viewPlaneNormal` for
the camera. Review individual reads such as `direction[6]` in your own
geometry helpers manually.

### Volumes and images that load

Nothing is rewritten here. The names stay and the answers differ, so each
entry is a decision about your data. A site is reported only when the file
shows that the call or the object is Cornerstone's.

| Report                                                                           | When                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Manual: `createNiftiImageIdsAndCacheMetadata`                                    | A 4D file gives the image ids of all its volumes. 5.x gave the first one, and a 3D volume refuses them all. No entry in a file that names `splitImageIdsBy4DTags`, `getDynamicVolumeInfo` or the scheme `cornerstoneStreamingDynamicImageVolume` |
| Manual: `numFrames` of a volume class                                            | A class that extends a volume of the core sets it. It is calculated now and has no setter                                                                                                                                                        |
| Review: `getDataInTime`, `generateImageFromTimeData`, `updateVolumeFromTimeData` | They throw for a dimension group that is missing or not loaded. No entry inside a `try` with a `catch`                                                                                                                                           |
| Review: `loadStatus.loaded` of a volume                                          | It is false after a load with a failed image. A `const` that holds the load status is followed. No entry where the code reads `loading` too                                                                                                      |
| Review: `getCurrentImageId` and view references after a request                  | A read after `setImageIdIndex`, `scroll`, `setFrameNumber` or `seek` in the same block, without an `await` between them. It names the image on display                                                                                           |
| Review: `preventCache: true`                                                     | The slices stay in the cache until `cache.releaseImages`. No entry in a file that lets images go                                                                                                                                                 |
| Review: `computeLabelmapData`                                                    | The file takes only `volumeId` from the result, which can be `{ imageIds, referencedImageIds }`                                                                                                                                                  |

A 3D volume refuses a DICOM series with several dimension groups too. The
step cannot see that, because it depends on the headers.

### Edits of segments and their undo steps

Every edit of a segment or of a segmentation contour is one undo step in
6.0. The step works on 5.x code and on code of the 6.0 betas.

```ts
// Before
segmentation.addSegment(id, { label }, { recordHistory: true });
segmentation.removeSegment(id, 1, { recordHistory: false });

// After
segmentation.addSegment(id, { label });
segmentation.removeSegment(id, 1, { recordHistory: false }); // manual
```

- **Rewritten:** a literal `recordHistory: true` in the options of
  `addSegment`, `updateSegment`, `removeSegment`, `copySegment`,
  `clearSegmentValue`, `moveSegmentToPrivateLabelmap`, the contour commands
  of `segmentation.utilities` and `utilities.contourSegmentation`,
  `acceptAutogeneratedInterpolations`, `growCut.run`,
  `thresholdVolumeByRange`, `rectangleROIThresholdVolumeByRange` and
  `interpolate`. The object can be a `const` that only such calls read. A
  move to a private labelmap is listed for review: it belongs to the latest
  undo step and has none of its own.
- **Manual:** any other value of the option. The application asked for no
  undo step, or decided it at run time, and neither is possible now.
- **Left alone:** `recordHistory` of the annotation calls (`addAnnotation`,
  `addAnnotations`, `updateAnnotationData`, `removeAnnotation`,
  `copyAnnotations`, `setSliceRange`, `setAnnotationLabel`). They still take
  it, because an application loads data with them too.
- **Review:** `addSegment` or `updateSegment` in a loop or in `forEach` or
  `map`, which is how an application loads rows. Use `addSegmentations` or
  `updateSegmentations` there. Other calls without the option have no entry,
  although they are undo steps now.
- **Review:** `segmentation.helpers.getLabelValueForSegment` in a `try`, if the
  code drops the answer or its `catch` names `RangeError`. The betas threw
  that error for a mask without a free label, for example at segment 256 of an
  8-bit mask. It gives the index now, and the library adds the layer. A call
  that uses the answer has no entry, and 5.x never threw here.
- **Review:** `DefaultHistoryMemo.push` in a function that also edits a
  segmentation. The edit is a step by itself, so Undo would need two presses.
- **Manual:** `segmentation.editSegmentMask` and `Types.SegmentMaskOptions`
  of the betas. The new call is
  `segmentation.modifySegment(segment, 'set', calculation, options)`. The
  step does not write it: a missing segment throws where the old call gave
  false, and the edit now follows `overwriteMode`.
- **Manual:** `utilities.segmentation.LabelmapMemo`, its deep import
  `createLabelmapMemo`, the files of the editor that beta code could import
  from `@cornerstonejs/tools/utilities/segmentation/`, and `createMemo`,
  `hasPreviewData` and `shouldResolvePreviewRequests` in a class that extends
  a labelmap tool.
- **Manual:** `segmentsLocked`, `overwriteSegmentIndices`, `createMemo` and
  `labelmapEditTransaction` in a callback of a brush strategy, found by its
  key (`[Enums.StrategyCallbacks.Fill]`).
- **Review:** `overwriteMode` in the configuration of `init`. It now holds
  for erasers and the masks of a model too, and `'visible'` needs a viewport.

### Measurements, segmentations and display

The step recognizes imported Cornerstone objects, including aliases. For
a viewport typed as `Types.IViewport` the following calls are illustrative.

```ts
import { annotation, segmentation } from '@cornerstonejs/tools';
annotation.visibility.setAnnotationVisibility(uid, false);
annotation.locking.setAnnotationLocked(uid, true);
segmentation.activeSegmentation.setActiveSegmentation(viewport.id, maskId);
```

The review report flags `reject()` on a handle from
`segmentation.getPreview(viewport)`, including a `let` handle initialized
or directly assigned in the same block. A published preview now returns on
Undo, including its corrections. Redo rejects it again. Reacquire the
handle after Undo. The step leaves other objects' `reject` methods alone.

The active segmentation moves to the viewport controls. Choose the meaning
of a lock and when the annotation first becomes visible. For an existing
record and an undoable user lock the result is

```ts
import { annotation, context } from '@cornerstonejs/tools';

const length = annotation.get(uid);
if (length) {
  length.display.setVisible(false);
  length.lock();
}
context.forViewport(viewport).configure({ activeSegmentationId: maskId });
```

For a choice made **before** import, pass `{ visible: false }` to
`annotation.state.addAnnotation(record, options)`. Do not skip that choice
when a live lookup returns `undefined`. Assignment to a stored eye or lock
throws in strict mode. The migration reports these assignments.

The step recognizes simple 5.x default styles, colors, active segmentation,
representation choices, frame queries and literal segmentation inputs.
Review element selectors, inherited visibility, replacement styles and data
protection choices. Use `annotation.state.getAnnotations(query).length` to
count stored records. For a viewport list use
`context.forViewport(viewport).list('annotation')` and check `wouldDraw`
for rendering.

Use `context.forViewport(viewport)` for viewport controls. Set local
visibility, style and representation through `item.display.forViewport(viewport)`.
If a service returns viewport controls, migrate it together with its
callers. A style patch merges fields. To replace an individual style,
call `resetStyle()` and `setStyle(patch)` in one `batch`, then check the
result. A collection that is absent from a pane has no mode.

`segmentation.getPreview(viewport)` locates the preview in the selected
segmentation and phase. Pass the live viewport. Preview actions return
false when there is no pending preview in that phase.

- Use `annotation.setDefaultStyle` and `segmentation.setDefaultStyle` for
  defaults. ToolGroup and collection style inheritance need a manual choice.
- A segment display color changes rendering. To change the color in SEG
  export, use `segmentation.updateSegment` with a stored color. Review
  legacy palette writes and keep shared palettes in the application.
  Replace `CONSTANTS.COLOR_LUT[index]` with
  `display.defaultSegmentColor(index)` for the default display color.
  Import `COLOR_LUT` from `@cornerstonejs/tools/constants` for the array.
- Close the eye to hide a mask and keep its row. To leave it out of one
  viewport, use `view.scope.exclude({ segmentationId })`.
  `view.scope.reset(target)` brings it back. 5.x could make another mask
  active, so choose the next target with
  `view.configure({ activeSegmentationId })`. A beta
  `view.configure({ scope: { exclude } })` replaced the whole list. The
  step reports it instead of rewriting it. Keep only the exceptions it meant.
- Literal `useSliceRendering` flags are removed in recognized mask options.
  Keep `smoothEdges`. A computed value, a spread or a side effect needs review.
- Keep custom keyboard shortcuts. If the application handles Escape, call
  `view.cancel()` there. Otherwise use one `hotkeys.bind` per viewer.

Migrate legacy contour children with `annotation.state.importLegacyAnnotations`.
Remove old `computeContourData` and `createAndAddContourSegmentationsFromClippedSurfaces`
calls. Decide whether to keep just the geometry or explicitly store copies.

For `generateContourSetsFromLabelmap` the step renames the literal
`segmentations` field to `segmentation`. Choose a `viewport` when
two panes show different phases. A single literal active segment moves to
`activeSegmentIndex`. For interpolation, `configuration.preview` can move
to the outer options when false or when a viewport is already present.

For RT structure sets, a call such as
`generateRTSSFromAnnotations(mask, rows, options)` becomes
`generateRTSSFromAnnotations(rows, { ...options, segmentation: mask })`.
Two variable arguments are ambiguous. Review whether they are a mask
and its contours, or an annotation array and options. For threshold ROIs
pass just the array or the array and its options. Replace any use of
`annotation.metadata.enabledElement` with the viewport for the current
operation.

- **Manual** lock sites. A user `.lock()` can be undone. Load signed
  data with `readOnly: true` or use the top-level `setReadOnly`. For a user
  delete, check the result. For teardown use `unload`. A shared eye describes
  the stored setting. Use `view.inspect(target)?.wouldDraw` for a render decision.
- **Review** calls that used to attach a representation. All compatible
  panes can show the same data. Set collections and scope to constrain it.
  The step removes a simple call and leaves a comment in its place, which
  names the type the call added and the `setRepresentation` call to use
  only if that pane needs another type. For a labelmap or contours on a 3D
  pane a third line says that a 3D viewport shows them only as a surface,
  with the `setRepresentation('Surface')` call. The pane's input of
  `enableElement` or `setViewports` in the file tells a 3D pane by its
  `ViewportType`, else the pane's type does. Where neither tells, the line
  begins "If this is a 3D viewport". A call it cannot rewrite stays and is
  reported: delete it if it restates the type given to `addSegmentations`.
- **Review** surface requests. For labelmap conversion, import
  `* as polySeg` from `@cornerstonejs/polymorphic-segmentation` and call
  `cornerstoneTools.init({ addons: { polySeg } })`. A stored surface can
  be displayed without conversion.
- **Manual** entries include unresolved viewport IDs, computed segment
  maps, ambiguous active rows, custom managers, mutable internal state,
  and previews without an origin. Use `segmentation.getPreview(viewport)`
  and call `preview.accept()` or `preview.reject()` on the returned preview.
  Create a draft with `segmentation.modifySegment` and `preview: true`.
  For a tool-level Escape handler, use
  `view.cancel()`. For `createAnnotationMemo` check the edit lifecycle.
  Use the viewport instance or
  `{ renderingEngineId, viewportId }`. Move stored measurements to
  `annotation.state.save(query)` and `annotation.state.restore(snapshot)`.
- Keep one default collection for a single reader. Decide how your
  application groups concurrent readings. Test both shared and phase-specific
  masks, preview accept and reject, and removal followed by reload.

The [display guide](https://www.cornerstonejs.org/docs/migration-guides/6x/for-agents/viewport-display)
gives complete examples. The [tools API map](https://www.cornerstonejs.org/docs/migration-guides/6x/for-agents/api-map#display-measurement-and-segmentation-apis)
lists removed names, including the old deep imports.

## Reported

- Manual: each site of a removed name, and each site of a renamed name
  that the step cannot rewrite, with the reason: a receiver that only its
  name shows to be a viewport, a name imported from a path under the
  package, a moved name in brackets or in a destructuring pattern, a key
  whose value runs code where the key goes, another rewrite that overlaps
  the site. A computed key and a rest element of a destructuring pattern of
  an object whose members a rule renames. A string that holds the value of
  a renamed enum member (a listener of it compiles and never runs).
- Review: each rewritten site of a rule that names a decision of the
  guide, and two operands that the renames make the same, such as two
  events of one `||` that are one event now.
- Manual, a key of a module mock of the package (see How the step decides)
  whose name moves (`utilities.genericViewportDisplaySetMetadataProvider: a key of the mock of @cornerstonejs/core, moves to displaySetRegistry: give the mock that path`),
  is reported, or would repeat a key that the object has
  (`Events.COLORMAP_MODIFIED: a key of the mock of @cornerstonejs/core, which has DISPLAY_SET_APPEARANCE_CHANGED already`).
- Manual, a renamed or removed name on a namespace that the file binds
  nowhere, as in a code block of a page that imports it in another block:
  `utilities.genericViewportDisplaySetMetadataProvider: the file does not bind utilities; if it is Cornerstone's, its name in 6.0 is displaySetRegistry, a top-level export`.
- Manual, on a receiver that the file gives a type of the application (a
  cast such as `target as NativeViewport` or `viewport as unknown as { ... }`,
  a `getViewport<NativeViewport>(...)`, a name declared with such a type),
  also when the type is an intersection with a Cornerstone type: that type
  declares the member, so the rule says
  `the object has a type of the application, which declares the member, so the codemod does not rename it: change it there and here`
  with the 6.0 name.
- Manual, `annotation.config.style.getDefaultToolStyles` and a
  `setDefaultToolStyles` whose argument holds a name or a call, when the file
  reads the old defaults for more than a copy of the shared style
  (`...defaults.global`). A read that only copies it becomes
  `annotation.getDefaultStyle()` together with the write. Otherwise both stay:
  a new setter that still calls the removed getter throws at start-up. The
  same holds for `setViewportToolStyles` beside `getViewportToolStyles`.
- Manual, at line 1: `the file was not analysed:` with the reason, for a
  file whose names cannot be looked up. See the README of
  `@cornerstonejs/cornerstone3d-6`.

## How the step decides

It follows the rules of the other 6.0 steps: it changes a site only where
the file shows that it is Cornerstone's. A name is Cornerstone's when it is
bound to an import of the package, to its namespace import, or to a `const`
that holds one of those (`const { Events } = Enums`); `EVENTS` of the core is
`Enums.Events`; so is a name destructured from the namespace import
(`const { Enums } = cornerstone3D`). A receiver is a viewport, an engine or
a typed value as `lib.ts` shows it (`viewportEvidence`, `isRenderingEngine`,
the annotation or cast of a binding that holds one value). The outermost
cast or annotation decides: a type of the application there makes the
receiver one known by its name only, whatever Cornerstone value is under
it (`hasApplicationType`). The family of a viewport is that of its type, of
the type argument of `getViewport<T>` (also after an `await`), or of an
input in the same function that creates it: an object with the same
`viewportId` and a `type` or `viewportType` that is a member of the core
`ViewportType` (`enableElement`, `setViewports`, a helper of the
application). An object literal reaches
Cornerstone when it is an argument of a proven call, an entry of an array
argument, or the value of a `const` passed there.

A module mock is Cornerstone's when it names the package: the keys of the
object that the factory of `jest.mock`, `jest.doMock`, `vi.mock` or
`vi.doMock` of `@cornerstonejs/core` or `@cornerstonejs/tools` gives (the
body of an arrow function or each `return` of the factory, with or without
`...jest.requireActual(...)` or `...(await importOriginal())` spread in, or
a `const` that holds the object), and the keys of the object literals under
a key that names an exported object of a rule (`utilities: { ... }`,
`viewportProjection: { ... }`, `Enums: { Events: { ... } }`, `EVENTS`), are
the exports themselves. Each takes what the step does with the name: a
renamed name is renamed (`getPresentation: jest.fn()` becomes
`getFraming: jest.fn()`, a shorthand `getPresentation` becomes
`getFraming: getPresentation`), and a moved or reported name is reported
with `a key of the mock of <package>`. A key whose new name the object has
already (two events that 6.0 merges into one) is reported. The tests that
read the mock then find the names that the step wrote in their reads. A
mock of a module of the application, an object outside a mock factory, and
a computed key stay as they are.

## Contributing

A lane that changes a public name adds its rule here, in the file of its
family, and its fixtures. Lanes that work in parallel edit different files:

| Family                       | File                                         | Lanes                                                              |
| ---------------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| Generic names                | `scripts/families/generic-names.ts`          | N1                                                                 |
| Display sets                 | `scripts/families/display-sets.ts`           | N2, DS1 to DS3                                                     |
| Appearance and framing       | `scripts/families/appearance-and-framing.ts` | N3; AP1, AP2 in the table `appearance`; VS1 in the table `framing` |
| Events                       | `scripts/families/events.ts`                 | EV1, EV2                                                           |
| Render modes                 | `scripts/families/render-modes.ts`           | RM1                                                                |
| Viewport members and queries | `scripts/families/viewport-members.ts`       | RM2                                                                |
| Synchronizer names           | `scripts/families/synchronizer-names.ts`     | FX20                                                               |
| Edits and undo steps         | `scripts/families/segment-edits.ts`          | called by `display.ts`, which finds the calls of the tools         |
| Volumes and images that load | `scripts/families/loading.ts`                |                                                                    |

Do not edit `scripts/lib.ts`: it is an equal copy in every 6.0 step, and
`yarn validate:registry` fails when the copies differ. Do not edit
`scripts/rules.ts` for one rule; a helper that one family needs goes in its
family file.

### 1. Add the rule

A family file exports `rules`, three tables, and `rewrite(run)`. Most rules
are one line of a table. `scripts/rules.ts` documents every field. The
entries below show the shape of each kind; they are not rules of the step,
and the new names in them are not decided by this README.

```ts
export const rules: Rules = {
  exports: [
    // a top-level export, its import, its uses and its re-exports
    { name: 'GenericViewport', to: 'BaseViewport' },
    // a member of an exported object, namespace or enum
    { namespace: 'Types', name: 'IGenericViewport', to: 'IViewport' },
    {
      namespace: 'Enums.Events',
      name: 'VOI_MODIFIED',
      to: 'DISPLAY_SET_APPEARANCE_CHANGED',
      review: 'the detail has a cause',
      value: 'CORNERSTONE_VOI_MODIFIED',
    },
    // a name that moves to another object, with the import it needs
    {
      namespace: 'utilities',
      name: 'genericViewportDisplaySetMetadataProvider',
      moveTo: 'displaySetRegistry',
    },
    // a removed name: each site is reported
    { name: 'oldHelper', manual: 'call newHelper(viewport)' },
  ],
  members: [
    // a member of a viewport, an engine, a typed value or a returned value
    { receiver: 'viewport', name: 'getViewPresentation', to: 'getViewFraming' },
    {
      receiver: { returnOf: 'getViewReference' },
      name: 'dataId',
      to: 'displaySetId',
    },
  ],
  keys: [
    // a key of an object literal that reaches a Cornerstone call
    {
      in: { receiver: 'viewport', method: 'setDisplaySets', argument: 0 },
      key: 'dataId',
      to: 'displaySetId',
    },
    {
      in: { call: 'displaySetRegistry.add', argument: 1 },
      key: 'kind',
      remove: true,
    },
    {
      in: { type: 'PublicViewportInput' },
      key: 'defaultOptions.orientation',
      manual: 'read the guide',
    },
  ],
};
```

What each entry does:

- `to` renames the site; `moveTo` (exports of the core only) replaces the
  whole access with a path from the top of the core and adds its import;
  `remove` (keys) deletes the key where its value runs no code.
- An entry without `to`, `moveTo` or `remove` reports each site:
  `manual: 'text'` in `cornerstone3d-6-manual`, or `review: 'text'` alone in
  `cornerstone3d-6-review` for a name that stays and does something else.
- On a rewriting entry, `review: 'text'` puts each rewrite in the review
  list, and `manual: 'text'` is the reason of each site that it cannot
  rewrite.
- `label` replaces the name of the site in a report. The report reads
  `label` or `label: text`; without `label` it is the path of the name
  (`Events.VOI_MODIFIED`, `Types.IGenericViewport`), the member name, or
  `setDisplaySets: the key dataId`.
- `package` names another package than `@cornerstonejs/core`, such as
  `@cornerstonejs/tools`.
- Two names that become one name (two events into one) need nothing more:
  the step reports two operands that the renames make the same.

What a table cannot say goes in `rewrite(run)` of the family. It runs before
the tables of every family. Use the helpers of `rules.ts` (`pathOf`,
`importOf`, `receiverEvidence`, `report`, `noteRewritten`) and of `lib.ts`;
add edits with `run.edits.add(...)` and core imports with
`run.imports.ensure(...)`, never by editing an import statement of the core
directly. Put the start of each node you rewrite or report in
`run.handled` (`report` and `noteRewritten` do it), so that the tables leave
it.

A rename must not lead to a name that another entry renames again: the step
runs once, and the idempotency check runs it on its own output.

### 2. Add four fixtures

Each fixture is a folder with `input.<ext>`, `expected.<ext>` and, when the
step reports a site, `metrics.json`. Name the folders after the family, so
that two lanes never add the same folder:

| Fixture                  | Folder                                       | What it shows                                                                                                                                                 |
| ------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One that rewrites        | `tests/typescript/<family>-<rule>`           | every shape the rule rewrites, with its report entries                                                                                                        |
| One that must not change | `tests/typescript/<family>-<rule>-negative`  | the same names on objects that are not Cornerstone's, such as OHIF's `DisplaySetService.EVENTS` or its own `LutPresentation`: `expected.ts` equals `input.ts` |
| An edge case             | `tests/typescript/<family>-<rule>-edge`      | a shape between the two: a name bound by a `let`, a shadowing name, a quoted or bracketed key, a re-export, a name taken already                              |
| A `.js` file with JSX    | `tests/tsx/<family>-<rule>-jsx-in-a-js-file` | `input.js` with JSX: the step looks its names up on the syntax tree there                                                                                     |

The fixtures of `.ts` files are parsed as TypeScript; put `.tsx`, `.js`,
`.jsx`, `.mjs` and `.cjs` fixtures in `tests/tsx`. Write `input` by hand,
then let the tool write `expected` and `metrics.json` from
`packages/codemods`, and read both:

```sh
node scripts/test-registry-packages.mjs --package 6/api-names --update --no-idempotency --filter <family>-<rule>
```

### 3. Run only your fixtures

From `packages/codemods`:

```sh
node scripts/test-registry-packages.mjs --package 6/api-names --filter <family>-<rule>
```

It runs the fixtures whose name holds the filter, then runs the step on
their `expected` files, which must not change. A fixture without
`metrics.json` reports nothing: the run fails when the step reports a site
in it. Without `--filter` it runs
every fixture of the package, with the self-test of the table engine
(`tests/self-test`, made-up names, run with `scripts/self-test.ts`).

### 4. Run the rule on real code

From `packages/codemods`, run the step on this repository's examples and
tests, and on the code blocks of the docs (`--markdown`), without writing
anything (`--dry-run`), and read what it rewrote and reported, per rule and
per file:

```sh
node scripts/run-registry.mjs --dry-run --steps api-names --diff /tmp/api-names.diff \
  ../*/examples ../*/test
node scripts/run-registry.mjs --dry-run --steps api-names --markdown \
  ../docs/docs/concepts ../docs/docs/how-to-guides ../docs/docs/tutorials \
  ../docs/docs/getting-started ../docs/docs/contribute ../docs/docs/examples.md
```

The runner leaves the pages of `docs/migration-guides` out by itself: their
code shows the old names on purpose. A site that the rule should rewrite or
report and does not is a new
fixture, not a hand edit. Without `--dry-run` the runner writes the changed
files back. The README of `packages/codemods` describes the runner and the
measure of the whole migration.

## Development

From `packages/codemods`:

```sh
node scripts/test-registry-packages.mjs --package 6/api-names
pnpm --filter @cornerstonejs/codemods exec codemod workflow validate -w registry/cornerstone3d/6/api-names
```
