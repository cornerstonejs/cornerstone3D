---
id: generic-viewport-code-design
title: Viewport code design
summary: Which part of a viewport family owns which responsibility - the base class, the family viewport class, the resolved view, the render path, the data provider, and the projection adapter
---

# Viewport code design

## Scope

This specification describes the code design of the viewport
architecture. It says where each part of a viewport family must live. It covers
the base class `BaseViewport`, the family viewport class, the resolved view,
the render path, the render path resolver, the data provider, and the
projection adapter.

In 6.0 this architecture is the only viewport architecture.
5.x had it behind a flag, beside the old viewport classes, and remapped the
legacy viewport types to it through legacy adapters. 6.0 removed the flag, the
legacy viewport types, the old viewport classes and the legacy adapters. Every
viewport is of a family of `BaseViewport`, and the types have plain names:
`ViewportType.PLANAR`, `VOLUME_3D`, `VIDEO`, `WHOLE_SLIDE` and `ECG`. The
[6.0 migration guide](../../migration-guides/6x/index.md) says what replaces
each legacy name.

This specification does not describe what a clinician sees. The user requirements
do, for the [planar](./planar/requirements.md), the
[3D](./volume3d/requirements.md), the [video](./video/requirements.md), the
[whole slide](./wsi/requirements.md) and the [ECG](./ecg/requirements.md)
viewport. It does not replace the concept pages in
[`concepts/cornerstone-core/generic-viewport`](../../concepts/cornerstone-core/generic-viewport/index.md),
which explain why the architecture exists. This page states the rules that a
contributor must follow, and a reviewer must check.

The "user" of this specification is a developer or a coding agent. That user
writes application code against the viewport API, or adds a new
viewport family. The
§ User requirements section states what that developer can rely on. The
§ Implementation requirements section states how the code delivers it.

Change rule:

- A user requirement changes in two cases only: the requirement describes the
  behaviour wrongly, or the intended developer-facing behaviour itself changes.
  An implementation that is inconvenient is never a reason to change a user
  requirement.
- An implementation requirement changes freely when a better approach appears.

Source: pull request
[2666 "cornerstone3d redo viewports"](https://github.com/cornerstonejs/cornerstone3D/pull/2666),
which introduced the architecture, and the code in
`packages/core/src/RenderingEngine/Viewports/`.

## How to use this specification in a review

Read this page before you review a change that touches
`packages/core/src/RenderingEngine/Viewports/`, or a tool that reads the
geometry of a viewport, or a module under `packages/core/src/utilities/` that
names one viewport family.

A review follows four steps:

1. **Name the part that each hunk belongs to.** Use the table in
   § GENVIEW-PLACE. The first question that answers yes names the owner.
2. **Check the hunk against the group of that part.** Each group holds the rules
   for one part, and each rule has an identifier.
3. **Report a deviation with the identifier.** Write "breaks GENVIEW-STATE-1",
   and not "this looks wrong". The identifier tells the author which rule
   applies, and it tells a later reader whether the rule changed.
4. **Check the § Known deviations list first.** A deviation that the list already
   holds is not a new finding. A change that makes an existing deviation worse
   is a finding, and the report says which one.

The three questions that find the most defects, in order:

- Does a new option change the world geometry, and does it sit in the appearance? See GENVIEW-STATE-1 and GENVIEW-STATE-3.
- Does a second module compute geometry that the resolved view already owns? See
  GENVIEW-VIEW-6 and GENVIEW-PATH-2.
- Does the code answer "what is this viewport" with `instanceof`, or with a list
  of viewport types? See GENVIEW-API-6 and GENVIEW-FAMILY-5.

## Description

A viewport family is a set of files in one directory under
`packages/core/src/RenderingEngine/Viewports/`. Today the repository holds
five families: `Planar`, `Video`, `ECG`, `WSI` and `Volume3D`.

The `Planar` family draws the 2D slices of CT, MR and other cross-sectional
images, as a stack or as a volume. Most applications use the `Planar` family,
so the examples on this page use it.

Each family divides one viewport into seven parts. The parts form a chain from a
logical identifier to a drawn frame:

```text
display set id
  -> DataProvider          loads the logical data
  -> RenderPathResolver    picks the runtime implementation
  -> RenderPath            mounts the data and returns a binding
  -> ViewportDataBinding   one mounted data set
  -> ResolvedView          derives the world geometry and the transforms
  -> renderer command      the drawn frame
```

Five records describe the view, and each record has one owner and one purpose.
`ResolvedView` holds no state of its own. The family viewport class derives
`ResolvedView` from the other records for one frame, and no code persists it.
The contract in
[ViewportArchitectureTypes.ts:21-33](https://github.com/cornerstonejs/cornerstone3D/blob/main/packages/core/src/RenderingEngine/Viewports/ViewportArchitectureTypes.ts#L21-L33)
states the contract, and this specification repeats it:

| Record                 | Owner                                    | Holds                                                                     | Persisted                         |
| ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------- | --------------------------------- |
| `ViewState`            | The family viewport class                | The navigation and the layout                                             | No, but a framing derives from it |
| `ViewFraming`          | The projection adapter                   | The pan, the zoom or the scale, the rotation, the flips, the display area | Yes                               |
| `ViewReference`        | The family viewport class                | The frame of reference, the data identity, the slice locator              | Yes                               |
| `DisplaySetAppearance` | One binding                              | The VOI, the opacity, the colormap, the interpolation, the visibility     | Yes                               |
| `ResolvedView`         | The family viewport class, for one frame | The world geometry and the world/canvas transforms                        | Never                             |

## User requirements

### The public API of a viewport (GENVIEW-API)

- **GENVIEW-API-1** The developer mounts data with `setDisplaySets()` and
  `addDisplaySet()`, and the developer names a display set identifier only. The
  developer does not name a render path, and the developer does not name CPU or
  GPU.
- **GENVIEW-API-2** The developer reads and writes the navigation through
  `getViewState()`, `setViewState()` and `updateViewState()`. The developer
  reads and writes the persistable look state through `viewportProjection`.
- **GENVIEW-API-3** The developer reads and writes the appearance of one mounted
  data set through `getDisplaySetAppearance()` and
  `setDisplaySetAppearance()`. A change of the appearance of an overlay does
  not change the source, and does not move the view.
- **GENVIEW-API-4** The developer converts between canvas space and world space
  with `canvasToWorld()` and `worldToCanvas()`. The two methods answer with the
  geometry of the current state, and not with the geometry of the previous
  frame. The two methods answer correctly after `setDisplaySets()` resolves, and
  before the first render.
- **GENVIEW-API-5** A change of the layout, of the scale, of the pan or of the
  rotation fires `CAMERA_MODIFIED`. A tool that listens to that event sees every
  change that moves a world point on the canvas.
- **GENVIEW-API-6** The developer asks a viewport what it shows with
  `getDisplaySets()`, and which family it is with `viewport.type`. How a planar
  viewport draws is hidden; `getRenderPlan()` reports it for diagnostics. The
  developer does not need an `instanceof` test.
- **GENVIEW-API-7** Removed in 6.0: it said that a legacy viewport type
  resolved to a legacy adapter, and 6.0 has neither.
- **GENVIEW-API-8** A viewport type, for example `ViewportType.ECG`, carries the
  clean API only. The developer reads the list of clean methods.

### The extension points of the architecture (GENVIEW-EXT)

- **GENVIEW-EXT-1** The developer adds a render path to an existing family, and
  the developer changes no viewport class. The new path declares which data it
  draws, and the resolver selects it.
- **GENVIEW-EXT-2** The developer supplies a different data provider or a
  different render path resolver through the viewport constructor arguments. The
  default of each one stays available.
- **GENVIEW-EXT-3** The developer adds a new viewport family, and the developer
  changes no code of another family.
- **GENVIEW-EXT-4** The developer registers a new viewport type with
  `registerViewportType()`, and the developer does not edit
  `viewportTypeToViewportClass.ts`.

### The trace layout of the ECG family (GENVIEW-ECG)

- **GENVIEW-ECG-1** A hanging protocol and an application set the ECG layout
  with one attribute, `traceLayout`. The value is a registered layout name, for
  example `'3x4+1'`, or a full layout definition with its trace regions. The
  same attribute accepts both forms.
- **GENVIEW-ECG-2** The developer adds a named layout with
  `registerECGTraceLayout()`, and declares the name in the interface
  `ECGTraceLayoutRegistry`. A registration can give `supports(context)`.
  `getECGTraceLayoutNames(context)` lists the names whose `supports` accepts
  the waveform, and every name with no `supports`. The registry is the only
  source of layout names.
- **GENVIEW-ECG-3** The view state keeps `traceLayout` as the caller gave it,
  so a saved view keeps a name as a name.
- **GENVIEW-ECG-4** A trace region names its lead by a channel index, or by the
  lead code value from `ChannelSourceSequence`. The code meaning depends on the
  language of the device, so a lead matches by its code meaning only when the
  channel has no code value.
- **GENVIEW-ECG-5** A hidden lead does not move another lead in time or in
  column. A band of regions in which every lead is hidden gets zero height,
  and the other bands share its height. This satisfies ECG-U-6 of the
  [ECG display requirements](./ecg/requirements.md).
- **GENVIEW-ECG-6** `ECGResolvedView` resolves an undefined `traceLayout` with
  `resolveDefaultECGTraceLayout`: `'3x4+1'` for 8 or more leads and 5 s or
  more, else `'12x1'`. The view state keeps `traceLayout` undefined
  (GENVIEW-ECG-3), and `ECGResolvedView.traceLayoutName` gives the name that
  shows. This satisfies ECG-U-4 of the
  [ECG display requirements](./ecg/requirements.md).
- **GENVIEW-ECG-7** World Z is `getECGLeadZ(channel, copy, group)`:
  `channel + 1000 * k`, with `k = copy * groupCount + groupIndex`. The k index
  counts across all the multiplex groups of the instance, so two groups never
  share a Z. With one group, the first copy of a lead is its channel index,
  whether or not every channel shows. `findECGLayoutForZ` maps a copy that the
  layout does not show to the first region of its lead in the same group. This
  satisfies ECG-U-8.
- **GENVIEW-ECG-8** `setDisplaySets({ displaySetId, options:
{ multiplexGroupIndex } })` names the multiplex group. The data provider
  passes the option to the ECG and the CALIBRATION requests
  (`getEcgMultiplexGroupIndex`), so the trace and the calibration describe one
  group. The frame of the image id does not name a group. With no option, the
  providers use `findPrimaryWaveformGroup`. This satisfies ECG-U-14.

## Implementation requirements

### The base class (GENVIEW-BASE)

`packages/core/src/RenderingEngine/Viewports/BaseViewport.ts`

- **GENVIEW-BASE-1** The base class owns the bindings, the appearance
  map, the view state field, the destroy lifecycle and the events. The base
  class holds no knowledge of CPU, of VTK, of DOM, of an image, of a volume or
  of a medium.
- **GENVIEW-BASE-2** The base class holds no code that names one family. A
  `switch` on the render context type, or a test of `type === 'ecg'`, belongs to
  the family.
- **GENVIEW-BASE-3** The base class declares `getResolvedView()` abstract, and
  it implements `canvasToWorld()`, `worldToCanvas()`, `getFrameOfReferenceUID()`
  and `getCameraForEvent()` on top of that one method. A family does not
  override the four methods.
- **GENVIEW-BASE-4** A new method goes on the base class when two or more
  families need the same behaviour. One family that needs a method puts the
  method on the family class.
- **GENVIEW-BASE-5** A method that the base class provides for a family to
  override is `protected`, for example `normalizeViewState()`,
  `getReferenceViewContexts()` and `onDestroy()`.

### The family viewport class (GENVIEW-FAMILY)

For example `Planar/PlanarViewport.ts`.

- **GENVIEW-FAMILY-1** The family class stays thin. It supplies the render
  context, the data provider, the render path resolver, the default view state,
  and the public API of that family.
- **GENVIEW-FAMILY-2** The family class owns the view state. It is the one
  source of truth for the navigation and for the layout. No render path and no
  binding keeps a second copy.
- **GENVIEW-FAMILY-3** The family class builds the resolved view in
  `getResolvedView()`, from the data, the canvas geometry, the view state and
  the appearance. The method builds a new instance for each call, or it
  caches one instance for each state. The method never reads a value that a
  render path wrote during a draw.
- **GENVIEW-FAMILY-4** The family class holds no drawing code. A call to
  `CanvasRenderingContext2D`, to a VTK mapper or to a DOM media element belongs
  to a render path.
- **GENVIEW-FAMILY-5** The family class overrides the private content mode
  member (`getCurrentMode` at run time, named through `CONTENT_MODE_MEMBER` of
  `internal/viewportContentMode`, in no declaration) and returns the content
  mode of that family. The base answer `'unknown'` is a defect of the family,
  and not a valid answer.
- **GENVIEW-FAMILY-6** The family class exposes the semantic API of the family:
  `getZoom()`, `setZoom()`, `getPan()`, `setPan()`, `getRotation()`,
  `getViewState()` and `resetViewState()`. The family class does not expose
  `getCamera()` or `setCamera()`. See GENVIEW-LEGACY.
- **GENVIEW-FAMILY-7** The family class creates the canvas or the DOM element of
  the family in the constructor, itself or with a part such as
  `Planar/PlanarCanvasLayers.ts`, and it puts the element on the render context.
  A render path receives the element, and it does not create one.

### The view state, and the appearance (GENVIEW-STATE)

For example `Planar/PlanarViewportTypes.ts`.

- **GENVIEW-STATE-1** An option that changes the world geometry, or that changes
  the world/canvas transform of any point, belongs to the view state. A slice
  position, a reformat orientation, a cell layout, a time window and an
  amplitude scale each change the geometry, so each one is view state.
- **GENVIEW-STATE-2** An option that changes the appearance only belongs to the
  appearance: the VOI, the opacity, the colormap, the blend mode, the
  interpolation, the visibility, the line width.
- **GENVIEW-STATE-3** The test for GENVIEW-STATE-1 is one question. Does a
  change of the option move a world point on the canvas? An answer of yes puts
  the option in the view state, because the view state path fires
  `CAMERA_MODIFIED`, and the appearance path does not.
- **GENVIEW-STATE-4** The view state extends `ViewportCameraBase`. The family
  adds only the fields that the family needs.
- **GENVIEW-STATE-5** The family declares four types in one file,
  `<Family>ViewportTypes.ts`: the view state, the appearance, the render
  context and the mounted rendering. A second declaration of the same shape in
  another file is a defect. A shared shape becomes a type alias, and not a copy.

### The resolved view (GENVIEW-VIEW)

For example `Planar/PlanarResolvedView.ts`. Each one extends `ResolvedViewportView`.

- **GENVIEW-VIEW-1** The resolved view owns the world geometry of one frame and
  the transforms between world space and canvas space.
- **GENVIEW-VIEW-2** The resolved view derives every value from three inputs:
  the loaded data, the canvas geometry, and the view state with the appearance. It reads no value that a render path produced.
- **GENVIEW-VIEW-3** The resolved view is immutable. The constructor freezes the
  state. A derived value is cached inside the instance, because one instance
  describes one frame.
- **GENVIEW-VIEW-4** The resolved view is never persisted, and it never appears
  in a framing or in a reference.
- **GENVIEW-VIEW-5** The resolved view implements `buildICamera()`, which gives
  the legacy `ICamera` shape for the tools that still need it. The `ICamera`
  shape is an output of the resolved view, and it is not an input.
- **GENVIEW-VIEW-6** A render path that needs the geometry reads it from the
  resolved view, through the render context. A render path does not compute the
  geometry a second time.

### The render path (GENVIEW-PATH)

For example `Planar/VtkFrameRenderPath.ts`,
`Planar/CanvasFrameRenderPath.ts`.

- **GENVIEW-PATH-1** A render path owns the drawing and the runtime resources of
  one data shape in one render mode. It owns the mount, the draw, the resize and
  the cleanup.
- **GENVIEW-PATH-2** A render path owns no navigation truth. `applyViewState()`
  is a projection from the semantic state to a runtime command, and it stores
  nothing that the viewport already holds.
- **GENVIEW-PATH-3** A render path returns the cleanup of every resource that it
  created, through `removeData()` on the attachment.
- **GENVIEW-PATH-4** `matches()` tests the data type and the render mode only.
  It does not test the binding role. A source and an overlay of the same shape
  use the same render path.
- **GENVIEW-PATH-5** A render path reaches the viewport through the render
  context only. It holds no reference to the viewport class.
- **GENVIEW-PATH-6** The source binding writes the active resolved view of the
  viewport. An overlay binding reads that view to align itself, and it does not
  replace it.

### The render path resolver (GENVIEW-RESOLVER)

For example `Planar/PlanarRenderPathResolver.ts`.

- **GENVIEW-RESOLVER-1** Each family exports two functions:
  `createDefault<Family>RenderPaths()`, which returns the catalogue, and
  `create<Family>RenderPathResolver()`, which returns a resolver over that
  catalogue.
- **GENVIEW-RESOLVER-2** A family uses `DefaultRenderPathResolver` unless the
  family needs a different selection rule. A family that needs a decision before
  the catalogue search puts that decision in a separate decision service, as
  `Planar/PlanarRenderPathDecisionService.ts` does.
- **GENVIEW-RESOLVER-3** The catalogue is explicit. A render path that is absent
  from the catalogue never runs in production.

### The data provider (GENVIEW-DATA)

For example `Planar/DefaultPlanarDataProvider.ts`.

- **GENVIEW-DATA-1** The data provider turns a display set identifier into a
  `LoadedData` payload. It performs the input and the output, and the decode.
- **GENVIEW-DATA-2** The data provider holds no render decision, no geometry and
  no view state.
- **GENVIEW-DATA-3** The payload carries the logical data only. It carries no
  canvas, no actor and no mapper.
- **GENVIEW-DATA-4** Every data source has a display set, also a source that
  is not a DICOM instance. The data provider finds the display set by its
  display set id through `displaySetAccess.ts`, and not by an
  image id. The one store is `displaySetRegistry` of `@cornerstonejs/metadata`,
  the `DISPLAY_SET` metadata module; only the ids that were added to it are
  display set ids, not the image ids under which `registerDisplaySetMetadata`
  stores a display set.

### The projection adapter (GENVIEW-PROJ)

Each family holds four files:
`<family>ProjectionAdapter.ts`, `<Family>ProjectionTypes.ts`,
`<family>ProjectionSnapshot.ts` and `<family>ProjectionFraming.ts`.

- **GENVIEW-PROJ-1** The snapshot file reads the viewport and returns a
  `ProjectionSnapshot`. The snapshot declares the spaces that the family
  supports, and it omits a space that the family does not support. A no-op
  transform in place of an omitted space is a defect.
- **GENVIEW-PROJ-2** The framing file converts between the snapshot and the
  public framing shape of the family. `withFraming()` returns the next
  view state, and it does not mutate the viewport.
- **GENVIEW-PROJ-3** The adapter file joins the two, declares the identifier and
  the viewport types, and exports one constant.
- **GENVIEW-PROJ-4** The adapter declares the scale and the position with a
  tagged shape from `ProjectionScale` and `ProjectionPosition`. A family that
  has no single zoom value does not invent one.
- **GENVIEW-PROJ-5** `viewportProjection.ts` registers every built-in adapter at
  the end of the file. A family adds one line there, and the family adds nothing
  else to that file.

### The legacy adapter (GENVIEW-LEGACY)

The legacy adapters are removed in 6.0, and with them this group of
requirements (GENVIEW-LEGACY-1 to GENVIEW-LEGACY-5). In 5.x a legacy adapter
extended the family viewport class and carried `getCamera()`, `setCamera()`,
`resetCamera()`, `getViewPresentation()`, `setViewPresentation()`,
`setProperties()`, `getProperties()` and `resetProperties()` as translations to
the clean API. In 6.0 no class carries them: the family class does not take a
legacy method back, and `viewportTypeToViewportClass.ts` maps each type to its
family class.

### The fidelity of the view (GENVIEW-FIDELITY)

The user requirements are in [Viewport fidelity](./viewport-fidelity.md). This
group says which part of a viewport owns each piece of the fidelity.

- **GENVIEW-FIDELITY-1** The render path composes the fidelity of each frame,
  because only the render path knows which texture it bound and at which
  sample distance it drew. The fidelity stays on the mounted rendering:
  - `VtkVolumeSliceRenderPath` and `VtkVolume3DRenderPath` set `voxelQuality`
    from the grid that they bound, on each render request. A volume data event
    only marks the record stale. The render path recomputes the record once,
    in `refreshFidelity()`, when the viewport next reads the fidelity. Thus
    the record stays current while the volume streams, also with no camera
    change.
  - `CanvasCpuSliceRenderPath` and `VtkCpuSliceRenderPath` read
    `voxelQuality` from the full volume. Both use `qualityPending` while
    the CPU sampler refines a slab. They set `standingReduction` if the
    final projection exceeds the sampling limit.
  - `VtkImageMapperRenderPath` and `CpuImageSliceRenderPath` set
    `imageQualityStatus` from the image that they draw.
  - Each volume path sets `fullGrid` and `sampleDistanceLod` (1 for a slice).
- **GENVIEW-FIDELITY-2** The binding exposes the fidelity of its rendering
  through the typed fields of `RenderingFidelity` on `MountedRendering`. The
  viewport and a consumer do not reach into an actor, a mapper, a volume or an
  image to read it. A render path sets `excludeFromFidelity` on an overlay that
  the fidelity ignores, for example a segmentation labelmap. The rendering
  also carries a `refreshFidelity()` callback, which the base class calls
  before it reads the fields. A binding that keeps two render paths mounted
  gives each rendering through `getRenderings()`, and the base class reads
  each of them. The volume slice path of a source that draws the acquired
  frames is such a binding. At each change of the visible actor, the binding
  sets `excludeFromFidelity` on the hidden rendering and clears it on the
  visible rendering. Thus the fidelity follows the path that the user sees.
  While the frame shows, `PlanarViewport` adds a line for each labelmap
  rendering whose record grid is coarser than its `fullGrid`
  (FIDELITY-STATE-9).
- **GENVIEW-FIDELITY-3** The resolved view supplies the display spacing of the
  verdict, because the display spacing is a world size of one device pixel. The
  base class reads it with `canvasToWorld()` of the resolved view. A render path
  does not compute the display spacing. The family decides whether the view is
  3D with `isFidelityView3D()`. See GENVIEW-VIEW-6 and FIDELITY-RECORD-2.
- **GENVIEW-FIDELITY-4** The base class derives the verdict from the record of
  each binding and the display spacing, with `compareVoxelQuality()`. The base
  class fires the fidelity event and answers the fidelity query, because every
  family needs both. The event goes through the shared helper of
  FIDELITY-EVENT-7. See GENVIEW-BASE-1 and
  GENVIEW-BASE-4.
- **GENVIEW-FIDELITY-5** A binding that cannot show degraded data supplies no
  record, and the viewport then reports no degradation. A video, an ECG and a
  stack of images at full quality are examples.
- **GENVIEW-FIDELITY-6** The fidelity configuration is global configuration.
  It is not view state and not appearance. See GENVIEW-STATE-1 and
  GENVIEW-STATE-2.
- **GENVIEW-FIDELITY-7** A user interface that shows the fidelity is a consumer
  of the event. It is not part of the family class, the render path or the
  base class. It does not fire the event (FIDELITY-UI-8).
- **GENVIEW-FIDELITY-8** The family class decides that a viewport can report
  fidelity, with `canReportFidelity()`. The base answer is `false`. The Planar
  family and the Volume3D family return `true`, also before they mount data.
  The ECG, Video and WSI families keep `false`, so they get no indicator. The
  code does not use a list of viewport types. See GENVIEW-API-6.

### The file layout of a family (GENVIEW-FILE)

- **GENVIEW-FILE-1** Every file of one family lives in one directory,
  `Viewports/<Family>/`. The directory holds the drawing code of the
  family.
- **GENVIEW-FILE-2** The directory exports one `index.ts`. That file exports the
  viewport class as the default, the render path factories, the data provider,
  the projection namespace and the public types. `Viewports/index.ts`
  re-exports those names, and nothing else reaches outside.
- **GENVIEW-FILE-3** The file names follow the pattern of the family:
  `<Family>Viewport.ts`, `<Family>ViewportTypes.ts`, `<Family>ResolvedView.ts`,
  `<Family>RenderPathResolver.ts`, `Default<Family>DataProvider.ts`, and one
  file for each render path. The `Volume3D` family names the first two after
  its class: `VolumeViewport3D.ts` and `VolumeViewport3DTypes.ts`.
  A family has one more file for each job that its class hands over, named by
  the job. In the `Volume3D` family these are `volume3DDisplaySet.ts` (what a
  registered display set is, and how it loads), `volume3DBindings.ts` (what the
  mounted display sets are), `volume3DFitCamera.ts` (the fit of the camera),
  `applyVolume3DCamera.ts` (the camera of vtk.js), `volume3DViewReference.ts`
  (the view references) and `applyVolume3DAppearance.ts` (the look of a
  volume). Each takes what it needs as arguments, and not the viewport.
  In the `Planar` family a job that keeps state, or that asks the viewport while
  it works, is a class. It owns its state, nothing else writes it, and it gets
  what it asks for as a small typed host, and not the viewport. What several
  parts ask alike, as the mounted bindings or the current one, stands in
  `planarScene.ts`. The viewport answers each of these questions with its
  published member, so what a class of an application overrides reaches every
  part. No part asks before the constructor of the viewport has ended.
  `PlanarViewport.ts` makes these parts and connects them:

  | Part                               | Job                                                            |
  | ---------------------------------- | -------------------------------------------------------------- |
  | `PlanarMountedData.ts`             | Which display set is the source, and what the bindings answer  |
  | `PlanarMountRecords.ts`            | What each mount read and chose                                 |
  | `PlanarDataLoader.ts`              | The inputs of the render path decision, and the load           |
  | `PlanarSceneMounts.ts`             | What `setDisplaySets` does in order                            |
  | `PlanarToolImages.ts`              | The images that tools lay over the picture                     |
  | `PlanarLayerRouting.ts`            | Which layers a change moves to another render mode             |
  | `PlanarRemounts.ts`                | The mounts in place that such a move makes                     |
  | `PlanarVolumeMoves.ts`             | The requests to move from the images to their volume           |
  | `PlanarGpuSlabHolds.ts`            | The 3D textures that stay while a slab changes                 |
  | `PlanarWithheldSlabs.ts`           | The slab that a binding keeps until its remount                |
  | `PlanarRenderPlanTracker.ts`       | How each layer is drawn and why, and the event of a change     |
  | `PlanarViewResolver.ts`            | The resolved view and the size of the canvas, and their caches |
  | `PlanarViewReferenceController.ts` | The view references, given and taken                           |
  | `PlanarOrientations.ts`            | The orientation of the view, asked for, reset or possible      |
  | `PlanarDimensionGroup.ts`          | The time point of a dynamic volume, and its event              |
  | `PlanarRequestedImage.ts`          | Whether the image that was asked for last shows                |
  | `PlanarCanvasLayers.ts`            | The two canvases, and the finished picture on them             |
  | `PlanarRendererContent.ts`         | What an application put into the vtk.js renderer               |
  | `PlanarDrawHolds.ts`               | The draws that wait for the end of a change                    |
  | `PlanarRenderPathErrors.ts`        | The render paths that threw                                    |

  Any other job is a file of functions, as `planarSliceState.ts` (the
  slice that a view opens on, and after a turn), `planarSliceBand.ts`,
  `planarReferenceViewableCheck.ts` and `planarMountOptions.ts`. The class keeps
  the public API, the view state, and the order in which the parts and the
  events follow each other.

  An application can extend the class of a family. What a public or a protected
  member of the class answers, a part therefore gets from that member, through an
  argument or its host, and does not work it out again.
  `planarViewportOverrides.jest.js`, `volumeViewport3DOverrides.jest.js` and
  `videoViewportOverrides.jest.js` override these members.

- **GENVIEW-FILE-4** Code that two or more families share lives in
  `Viewports/`, and not in `packages/core/src/utilities/`. Today
  `viewportProjection.ts`, `viewReferenceCompatibility.ts` and
  `displaySetAccess.ts` are examples.
- **GENVIEW-FILE-5** A module in `packages/core/src/utilities/` must not serve
  one family alone. A family-specific module there is a defect, because a
  reader of the family directory does not see it, and because a second consumer
  of that module can force a compromise on the shape of the API.

### Where a new piece of code goes (GENVIEW-PLACE)

- **GENVIEW-PLACE-1** A reviewer answers the questions below in order, and the
  first answer of yes gives the owner.

| Question                                                                             | Owner                                              |
| ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Does the code load the data?                                                         | The data provider                                  |
| Does the code choose which implementation draws the data?                            | The render path resolver, or a decision service    |
| Does the code call a drawing API?                                                    | The render path                                    |
| Does the code convert between world space and canvas space, or compute a world size? | The resolved view                                  |
| Does the code change what the user navigates to?                                     | The view state, on the family class                |
| Does the code change how a mounted data set looks?                                   | The appearance, on the binding                     |
| Does the code persist or restore the look of the view?                               | The projection adapter                             |
| Does the code record or report the fidelity of the frame?                            | See GENVIEW-FIDELITY                               |
| Do two or more families need the same code?                                          | The base class, or a shared module in `Viewports/` |

## Goal for 6.x

This section states a direction. It is not a requirement: the code of 6.0 does
not meet it, no release is named for it, and a review does not report a
deviation from it.

**A new kind of data is a new metadata mapping or view, and a new renderer is a
render backend. Neither needs a new viewport type or a change of the public
`PlanarViewport` API.**

What 6.0 has towards it:

- An application registers a render backend with `registerRenderBackend()`, and
  the planar viewport draws with it. The backend draws to one of the two
  existing canvases, and it cannot register a surface of its own.
- The render plan gives the id of the backend that draws a layer. The names and
  the meaning of its values are stable, and a 6.x release can add values, so the
  plan can report a new way to draw without a change of the API.

What stays: the video, whole slide, ECG and 3D families keep their viewport
types. An application can still add a family of its own (GENVIEW-EXT-3 and
GENVIEW-EXT-4).

## Known deviations

The rules above describe the intended design. The code on `main` deviates in the
places below. Each item names the requirement that the deviation breaks. An
item that breaks no requirement yet says so, and names the requirement that a
future change must obey.

The rules apply in the same way to every family. A deviation goes into this
list when a review finds it.

A review uses this section in two ways. A deviation that this section already
holds is not a new finding. A change that makes one of these deviations worse is
a finding, and the report names the deviation.

### The fidelity display spacing reads `devicePixelRatio`

The resolved view gives `canvasToWorld()` in CSS pixels, and it holds no device
pixel size. The helper `pixelSpacingOfCanvasToWorld()` therefore divides by
`window.devicePixelRatio`. The base class calls that helper, so a DOM value
reaches the base class.

Breaks GENVIEW-BASE-1 and GENVIEW-FIDELITY-3. The fix gives the resolved view
the size of one device pixel.

## Past defects

This section records the defects that the requirements above prevent. A new
defect of the same kind gets a new line here, with the pull request that fixed
it and the requirement that covers it.

The § Known deviations section holds what is open.

| Defect                                                                                                                                                                                                                                                                     | Fixed in                                                          | Requirement                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| The ECG resolved view read the render metrics that the last draw left on the mounted rendering, and the render path computed its own time window. A transform was one frame old, and a click in a `12x1` row mapped to the wrong sample after a change of the time window. | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-VIEW-2, GENVIEW-VIEW-6, GENVIEW-PATH-2, GENVIEW-API-4 |
| `amplitudeScale` was in the ECG appearance. It scaled the drawn trace and not the transform, and a change fired no `CAMERA_MODIFIED`.                                                                                                                                      | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-STATE-1, GENVIEW-API-5                                |
| `sweepSpeed` was declared on the ECG appearance and never read. It is now in `ECGViewState`, with `sensitivityMmMv`, `visibleChannels` and `traceLayout`.                                                                                                                  | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-STATE-1, GENVIEW-STATE-3                              |
| `RenderWindowMetrics` and `ECGRenderMetrics` were two declarations of one shape, joined by a cast, and the deprecated class declared its own `ChannelLayout`. `ECGRenderMetrics` and `ECGChannelLayout` are now the only declarations.                                     | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-STATE-5                                               |
| The ECG family answered `getCurrentMode()` with `'unknown'`.                                                                                                                                                                                                               | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-FAMILY-5, GENVIEW-API-6                               |
| The video and whole slide families answered `getCurrentMode()` with `'unknown'`, and `UltrasoundDirectionalTool` told the families apart with `instanceof` tests. Every family answers the mode now, and the tool tests no class.                                          | the 6.0 branch                                                    | GENVIEW-FAMILY-5, GENVIEW-API-6                               |
| The 3D family answered `getCurrentMode()` with `'unknown'` when its source was a surface. It answers `'geometry3d'` now.                                                                                                                                                   | the 6.0 branch                                                    | GENVIEW-FAMILY-5                                              |
| `utilities/ECGUtilities.ts` held the ECG layout, metric and drawing code, outside the family directory, and served the ECG family and the deprecated class. The code is now in `Viewports/ECG/`, and 6.0 removed `utilities.ECGUtilities`.                                 | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-FILE-1, GENVIEW-FILE-5                                |
| The ECG layout had two attributes: `layoutType`, a closed list of names, and `traceRegions`, which no code read. `traceLayout` now takes a registered name or a full definition.                                                                                           | [#2899](https://github.com/cornerstonejs/cornerstone3D/pull/2899) | GENVIEW-ECG-1, GENVIEW-ECG-2                                  |
| The video viewport class made the canvas of the masks over a video, drew on it, read the pixels of a frame through a canvas and listened to the video element. `VideoOverlayLayer`, `VideoPicture` and `VideoFrameTracker` do it now.                                      | the 6.0 branch                                                    | GENVIEW-FAMILY-1, GENVIEW-FAMILY-4                            |
| The planar viewport class cleared, filtered and copied the pictures of its two canvases, and drew the lines of an application on one of them. `PlanarCanvasLayers` and `PlanarRendererContent` do it now.                                                                  | the 6.0 branch                                                    | GENVIEW-FAMILY-1, GENVIEW-FAMILY-4                            |
