---
id: upgrade-step-by-step
title: Step-by-step checklist
summary: Work through each 5.x viewer feature after the automated migration and check behavior against the original application.
---

# Step-by-step checklist

Start with the [agent guide](./index.md) to run the eight codemods.
The twelve checks below group the remaining work by feature. Repeat the
relevant checks for each screen. Use the [5.x API map](./3-api-map.md)
for exact replacements and [rendering changes](./2-rendering-changes.md)
for visual differences.

## Before you start

### Versions

- Go to the latest 5.x first, and finish the
  [5.x migration guides](../../5x/index.md). This page starts from there.
- All `@cornerstonejs` packages carry one version number. Upgrade them
  together.

### Direct rendering and adapter dependencies

Core uses `@kitware/vtk.js` 38.2.20. Align any direct imports, plugins and
bundler aliases with the version installed by core. Verify a single copy
in the viewer bundle. If you implement a mapper or access vtk objects,
check the [vtk.js changes from 36 to 38](https://github.com/Kitware/vtk-js/blob/master/BREAKING_CHANGES.md#from-37x-to-38).

- A camera model transform uses the column-major convention of gl-matrix.
  Remove earlier transposes that compensated for row-major input. Test a
  rotation combined with a translation.
- Replace `Point` from vtk types with `Vector3`. Include `ES2020.BigInt`
  in older TypeScript library lists. Check setter results and nullable
  getters against the new declarations.
- Use `getColorBuffers()[0]` on an OpenGL framebuffer, `setIpScalarRange`
  for intensity projections and `vtk.js` for a UMD script. A custom vertex
  buffer that needs one attribute per vertex must preserve flattened
  geometry. Check labelmap outlines, oblique reslices and 3D ray casts.

The adapters use the scoped `@dcmjs-org/core`, `@dcmjs-org/dcmjs` and
`@dcmjs-org/legacy` packages at 1.1.1. Follow their declared peer ranges.
Per-frame metadata can inherit shared values. Read the properties you
need directly. Spreading a frame copies only its own properties. Test a
multi-frame image and round-trip a SEG with a source frame number.
During SEG export the adapter removes private elements from copied shared
functional groups. This is only one part of handling private data.

`d3-array` and `d3-interpolate` are ordinary dependencies of
`@cornerstonejs/tools` now. Remove them from the application if it lists them
only for tools. `@cornerstonejs/metadata` stays a peer dependency. Yarn does
not install peers: see [Installation](../../../getting-started/installation.md#yarn).

### What to read

1. [Migrating viewports](./1-next-viewports-only.md) explains registration,
   orientation and per-viewport settings.
2. [Changes that need a decision by a person](#changes-that-need-a-decision-by-a-person)
   on this page.
3. Keep [the map](./3-api-map.md) open while you work. Search it for the name
   that your code uses.

### What works on 5.x and what needs 6.0

Most of the work can be done on 5.x, before the version changes. 5.x has both
families of viewports, and one rendering engine can hold legacy viewports and
next viewports side by side.

| What                                                                                                                                               | On 5.x                 | On 6.0  |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------- |
| The legacy viewport types and the legacy API                                                                                                       | Work                   | Removed |
| `rendering.useGenericViewport: true`: the legacy API on next viewports, through adapters                                                           | Works                  | Removed |
| The next viewport types with `setDisplaySets`, `setDisplaySetAppearance`, `setViewState`, `viewportProjection` and view references                 | Work                   | Work    |
| `viewport.getRenderPlan()`, `viewport.isDestroyed`, `viewport.getDisplaySetIdForVolumeId()` and `calibrateSpacing()` of every next planar viewport | Not there              | Work    |
| `utilities.getSlicesClippingPlanes()`, `utilities.isInAcquisitionPlane()`, `utilities.navigatePlanarViewportToPoint()` of the tools                | Not there              | Work    |
| `utilities.getCurrentSliceData()`, the 6.0 name of `getCurrentVolumeViewportSlice()`, also for a stack on a next viewport                          | Not there              | Works   |
| The appearance keys `sharpening` and `smoothing`                                                                                                   | Not on a next viewport | Work    |
| Texture mode, `setTextureMode()`, `retryGpu()`, `RENDER_PLAN_CHANGED`                                                                              | Not there              | Work    |
| Zoom and pan of a 3D viewport through `viewportProjection`, and a zoom of a planar viewport about a canvas point with `anchorCanvas`               | Not there              | Work    |
| The view state key `frameRange` of a video viewport, and `loop` of `utilities.scroll` on a next planar viewport                                    | Not there              | Work    |
| The event `DISPLAY_SETS_CHANGED` (`VIEWPORT_NEW_IMAGE_SET` and `VOLUME_VIEWPORT_NEW_VOLUME` of 5.x)                                                | Do not fire            | Fire    |

So the upgrade has three stages.

1. **A first look, on 5.x.** Set `rendering.useGenericViewport: true` in
   `init`. The application keeps its legacy code and runs on next viewports
   through adapters. Look at every screen. This stage is optional. It is a
   first look and not the final picture: a next viewport of 5.x differs from
   one of 6.0 in each place where
   [Rendering changes](./2-rendering-changes.md) says "In 5.x".
2. **Screen by screen, on 5.x.** Do steps 1 to 11 for one screen, or for one
   viewport, at a time. A screen that is not moved yet keeps running on its
   legacy viewports. A screen that needs a call of the lower rows of the table
   waits for stage 3.
3. **The version.** When no legacy name is left, step 12 changes the version
   to 6.0 and removes the settings.

Do not mix the two APIs on one viewport. A viewport is made with a next type
and uses the next API only, or it is a legacy viewport and uses the legacy API
only.

An application that cannot ship in between does all steps on a branch on 6.0.
There the type checker lists every legacy name as an error.

### List what the application uses

The commands of this page are for `rg` (ripgrep). `src` stands for the folders
of your code. This one counts the main legacy calls in each file:

```sh
rg -c "ViewportType\.(STACK|ORTHOGRAPHIC|PERSPECTIVE)|\.(setStack|setVolumes|addVolumes|setProperties|getProperties|getCamera|setCamera|resetCamera)\(|setVolumesForViewports|instanceof (Stack|Volume)Viewport" src
```

Keep the list. It tells which screens there are, and which one is the
smallest to start with.

### The codemod

The [agent guide](./index.md#preview-all-eight-codemods) lists the full sequence.
Install `@cornerstonejs/codemods` in the application, then use the same
`cornerstone-migrate` executable for the dry run and the actual edits.
Keep the package lock and both reports. Follow the
[agent guide](./index.md#preview-all-eight-codemods) for the commands
and [migrate a viewer](./7-display-migration.md) for a worked example.
The [React and Next.js examples](./index.md#react-and-nextjs-example-projects)
have an opt-in project migration that also updates dependencies.

It reads the files with the endings `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.jsx`,
`.mjs`, `.cjs` and the inline scripts of `.vue` components. See
[Vue and Svelte](./index.md#vue-and-svelte-files) for the limits. It changes code only where the
file shows that it is Cornerstone's: a name bound to an import of
`@cornerstonejs/*`, a viewport got from a rendering engine, an enabled
element or a Cornerstone type, a viewport input or a configuration that
reaches a Cornerstone call. A variable named `viewport` alone puts the site
in the list of what it left. It rewrites a site only when every input has a
shape it fully understands: a viewport or an engine in a `let` or a `var`, a
test of the viewport in another function or of another value, and a member
named in brackets are left to you, in the list. It changes:

- the viewport types (step 1): `STACK` and `ORTHOGRAPHIC` in a viewport input
  become `PLANAR`, with the 5.x default orientation `AXIAL` written out where
  an `ORTHOGRAPHIC` viewport had none, and the `_NEXT` names and `*Next`
  strings get their plain names;
- the types and the class checks (step 2): `Types.IStackViewport` and its kin
  become the class of their family, a cast of `getViewport` becomes its type
  argument, and `instanceof StackViewport` becomes a test of the mode where
  the viewport was mounted before it (an empty viewport has no mode);
- `setStack`, `setVolumes` and `setVolumesForViewports` in their common shape,
  `setVideo` and `setEcg` (step 3): a registered display set and
  `setDisplaySets`, awaited. An async setup can end in a single-volume
  `viewport.setVolumes([{ volumeId }])` or a `viewport.setStack(imageIds)`
  followed by `viewport.render()`. The codemod can add the wait. For stacks
  it also recognizes a final render by the owning engine. Check the review entry
  for the change to setup timing and error handling. Other unawaited mounts
  stay manual because a 6.0 viewport has no view until the mount finishes.
- `setProperties` of appearance keys after a mount of the same viewport in
  the same function, `resetCamera` and the other members with one fixed call
  (steps 4 to 8 and 10);
- the events that have one event in their place (step 9), the settings
  (step 12) and two moved modules of the tools (step 11).

### Read the report

The command prints totals. Keep the JSON for the individual sites.
Each `entries` row names a `step`, `metric`, `rule`, source `file` and
`snippet`. Check `location` before using `line`. `final` means the
resulting source. `step-input` means the line could not be mapped
unambiguously. Locate it in that step's input using `inputLine` and
the snippet. An earlier rewrite may have shifted the original line.

- `cornerstone3d-6-manual` covers a decision or call the step left for you,
  such as a `setVolumes` callback, a user lock versus a read-only import,
  or a `getAnnotations` call with an element.
- `cornerstone3d-6-review` asks you to check a change, such as an
  [orientation decision](#changes-that-need-a-decision-by-a-person) or
  a listener that now runs for a volume as well as a stack.
- A rule starting with `the file was not analysed:` means the step left
  that file alone. Resolve the cause and rerun. A missing or malformed
  analysis report stops the run before source files are written.

Check both manual and review items even when TypeScript passes. The
runner cannot infer behavior from computed property names or follow all
values through an application's wrappers.

Two kinds of entries are about the old types and need a decision:

- A manual rule that starts with
  `ViewportType.STACK: not in a viewport input here, so it stays`, also for
  `ORTHOGRAPHIC`. The application returns or stores the type. Where the value
  only becomes the `type` of a viewport input, write `PLANAR`. Where the
  application reads it to tell a stack from a volume, give the application its
  own values for the shape of its data: both members are `undefined` in 6.0,
  so a comparison of the two is always true. A 6.0 planar viewport decides by
  itself whether it draws the images or their volume, and has no public mode
  ([step 1](#step-1-the-viewport-types)).
- A review rule such as
  `ViewportType.VOLUME_3D: two operands of one || are the same now`, also
  for `&&`, for two `case` labels of one `switch`, for two entries of a list
  used with `includes`, and for a renamed class such as `VolumeViewport3D`.
  Two tests that named a legacy and a next name in 5.x, such as
  `type === VOLUME_3D || type === VOLUME_3D_NEXT`, are one test now. The
  entry names the line of the second one. Where the code meant "any 3D
  viewport", delete one of the two. Where it told a legacy viewport from a
  next one, the test is true for every viewport of that type in 6.0: delete
  the branch for the legacy viewport, and read the other tests of that type
  near it ([Viewport types](./3-api-map.md#viewport-types)). Of two equal
  `case` labels only the first runs.

Then run your formatter and your type checker, and do the steps of this page:
their searches find what is left. A viewport that your code casts to a type
of its own (`viewport as MyViewport`, `MyViewport = Types.IViewport & { ... }`)
is left with a report, because that type declares the members: rename them
there and at each use.

### What to expect from an automated run

The following checks used `codemod@1.18.7` and the eight steps bundled
with this guide. The runner checked archived inputs and outputs against
the same 6.0 sources. The diagnostics include unresolved dependencies
and pre-existing issues, so the OHIF totals depend on the packages that its
checkout has installed. They measure migration work, not the build
status of either application.

| Input                                                     | Files changed | Manual / review sites | Syntax errors introduced | Type errors before → after | New diagnostics in changed files | New diagnostics with no report on that line |
| --------------------------------------------------------- | ------------- | --------------------- | ------------------------ | -------------------------- | -------------------------------- | ------------------------------------------- |
| 252 example files from Cornerstone3D 5.29.5 (`7a6af7983`) | 217           | 742 / 218             | 0                        | 1,381 → 692                | 219                              | 0                                           |
| OHIF on 5.x (`18b95bc298`)                                | 35            | 576 / 66              | 0                        | 9,704 → 9,558              | 29                               | 0                                           |

The steps that ran for this table still rewrote a `STACK` or an
`ORTHOGRAPHIC` that an application returns or stores. They report it now,
which gives 745 manual sites for the examples and more for OHIF.

In the examples, 897 of 1,363 matches for six families of removed
names disappeared (65.8%). This count tracks source patterns. Test migrated
features separately. All new type diagnostics in these two inputs had
a migration report on the affected line. Five example diagnostics and
eight OHIF diagnostics were on lines the runner changed. The rest
appeared on other lines, including two calls to OHIF helpers that now
need a narrower viewport type and a DOM listener that needs a typed
event. Check for `instanceof PlanarViewport` before calling a planar
helper. Read the detail of a display-set change from
`Types.EventTypes.DisplaySetsChangedEvent`. Run the type checker in
your application too. Imported helpers can have different requirements.

To reproduce the checks, install this repository's dependencies and
the OHIF checkout's dependencies, then run from `packages/codemods`.

```sh
node scripts/measure-registry.mjs --ref 7a6af7983
node scripts/measure-registry.mjs --ohif /path/to/Viewers --ohif-ref 18b95bc298
```

Use the output diff and type logs to trace each remaining diagnostic.
Then run your application's tests and [compare viewer behavior](./7-display-migration.md).
A codemod cannot decide whether a disappearing measurement is expected
in a PET/CT layout.

## Step 1. The viewport types

**Search**

```sh
rg -n "ViewportType\.(STACK|ORTHOGRAPHIC|PERSPECTIVE|VOLUME_3D|VIDEO|WHOLE_SLIDE|ECG)\b" src
rg -n "type: *['\"](stack|orthographic|perspective|volume3d|video|wholeSlide|ecg)['\"]" src
```

**Change.** Each legacy type has one next type.
[Viewport types](./3-api-map.md#viewport-types) has the table.

Before:

```ts
renderingEngine.enableElement({
  viewportId,
  element,
  type: Enums.ViewportType.ORTHOGRAPHIC,
});
```

After:

```ts
renderingEngine.enableElement({
  viewportId,
  element,
  type: Enums.ViewportType.PLANAR,
  defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
});
```

On 5.x the planar type had a next name. On 6.0 it is `ViewportType.PLANAR`,
and the 5.x name is gone: the codemod renames it, see
[Viewport types](./3-api-map.md#viewport-types).

**Check.** `viewport.type` is `'planar'` on 6.0 (`'planarNext'` on 5.x), and
`viewport.getDisplaySets()` is empty until step 3 shows data.

**What can go wrong**

- A legacy `ORTHOGRAPHIC` viewport without options opened in `AXIAL`. A planar
  viewport without an orientation opens a volume in its acquisition plane. So
  pass the orientation, as above.
- A viewport for a stack gets no orientation.
- `PERSPECTIVE` becomes `VOLUME_3D` with
  `defaultOptions: { parallelProjection: false }`. The legacy type drew a
  slice, and the new one draws the volume in 3D. This needs
  [a decision](#changes-that-need-a-decision-by-a-person).
- A viewport of a next type has no legacy members. Its screen runs again when
  steps 2 to 8 are done for it.
- An application can use `ViewportType.STACK` and `ORTHOGRAPHIC` as its own
  marker of the data: it stores the value in its state and compares it later
  to tell a stack from a volume. Both are `undefined` in 6.0, so a comparison
  of the two is always true. The codemod leaves a type that the application
  returns or stores and reports it: `PLANAR` in both places would lose the
  answer. Give the application its own values for the shape of its data; a
  6.0 viewport has no public stack or volume mode.
- The codemod reports a comparison of `viewport.type` with `STACK` or
  `ORTHOGRAPHIC`, and does not change it: a planar viewport draws the images
  or their volume as it decides, and the picture is the same. Delete the test
  where both branches work on a planar viewport, or test
  `viewport.type === Enums.ViewportType.PLANAR` for the family.

## Step 2. Class checks and TypeScript types

**Search**

```sh
rg -n "instanceof (StackViewport|VolumeViewport|BaseVolumeViewport|VolumeViewport3D|VideoViewport|WSIViewport|ECGViewport)\b" src
rg -n "\b(IStackViewport|IVolumeViewport|IBaseVolumeViewport|IVideoViewport|IWSIViewport|IECGViewport|IGenericViewport|isGenericViewport)\b" src
rg -n "\b(ViewportProperties|StackViewportProperties|VolumeViewportProperties|VideoViewportProperties|WSIViewportProperties|ECGViewportProperties|IVolumeInput|VolumeInputCallback|SetAspectRatioOptions|ImageSetOptions)\b" src
rg -n "enabledElement\.viewport|\.getViewport\(|\.getViewports\(" src
rg -n "\.type *[!=]==? *(Enums\.)?ViewportType\." src
rg -n "viewportSupports(Stack|Volume)Compatibility|requestedType" src
rg -n "'(setStack|setVolumes|setVideo|setWSI|setEcg)' in |\.type *[!=]==? *['\"](stack|orthographic|perspective)['\"]" src
```

**Change.** Ask which family the viewport is, not whether it draws a stack
or a volume: a planar viewport does both, decides by itself which, and draws
the same picture either way.

Before:

```ts
if (viewport instanceof StackViewport) {
  showImageControls();
}
```

After:

```ts
if (viewport.type === Enums.ViewportType.PLANAR) {
  showImageControls();
}
```

Where the controls depend on what a pane can do, ask that:
`viewport.canRenderOrientation(orientation)` for a turn, and
`viewport.getRenderPlan()` for how each layer is drawn now. The codemod
reports `instanceof StackViewport`, `VolumeViewport` and
`BaseVolumeViewport` and does not change them.

**The types.** `Types.IViewport` is the interface of a viewport of any
family: the members that every family has. `getEnabledElement(element).viewport`,
`renderingEngine.getViewport(viewportId)` and each viewport of
`renderingEngine.getViewports()` are typed with it. The members of a family
are on its class: type a planar viewport as `PlanarViewport`, a 3D viewport
as `VolumeViewport3D`, and so on (on 5.x the next 3D class had a next
export name, which 6.0 does not have; the codemod renames it).
`Types.IStackViewport`, `Types.IVolumeViewport`, `Types.IBaseVolumeViewport`,
`Types.IVideoViewport`, `Types.IWSIViewport` and `Types.IECGViewport` are
gone, and so are the `*ViewportProperties` types. The 5.x name of
`Types.IViewport` is gone too, and so is the 5.x guard that was true for every
next viewport: delete its test and the branch for the other case.
[Classes and TypeScript types](./3-api-map.md#classes-and-typescript-types)
has every type.

Before:

```ts
const { viewport } = getEnabledElement(element) as {
  viewport: Types.IStackViewport;
};
const imageId = viewport.getCurrentImageId();
```

After:

```ts
const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
const imageId = viewport.getCurrentImageId();
```

Or, where the code gets the viewport from the element:

```ts
const { viewport } = getEnabledElement(element);

if (utilities.viewportSupportsImageSlices(viewport)) {
  const imageId = viewport.getCurrentImageId();
}
```

**Check.** Run the type checker. With the viewport typed as `PlanarViewport`,
each legacy member that the code still calls on it is an error. These errors
are the work list of steps 3 to 8.

**What can go wrong**

- A planar viewport changes how it draws by itself. `setDisplaySets` with
  another display set can turn a stack into a volume, and a viewport that
  draws images moves to their volume in place when it is asked for another
  plane or for a slab. Do not store how it draws;
  `Events.RENDERING_PIPELINE_CHANGED` fires when a pass mounts the display
  sets of a viewport again in place (a move to the volume, a slab, a switch
  of the render backend). `Events.RENDER_PLAN_CHANGED` fires only when the
  render plan of a layer changes, and a move in the plane of the images
  leaves it as it was.
- A check for a member, such as `'setStack' in viewport` or
  `'setVolumes' in viewport`, is false for every 6.0 viewport, and a check
  `viewport.type === 'stack'` with a string is false too. Neither fails: the
  code takes its other branch for every viewport. The last search of the
  step finds both kinds. Test `viewport.type` in their place.
- An optional call of a removed member, such as
  `viewport.getAllVolumeIds?.()`, `viewport?.getBlendMode?.() === 1` or a
  guard `if (!viewport?.getCamera) return`, does not fail either. It gives
  `undefined` for every viewport, in JavaScript and in TypeScript on a
  viewport without a type, so the code behind it never runs. The codemod
  reports each removed name: read every reported optional call, and do not
  take a screen that still opens as proof that it still does its work.
- A viewport type of the application that copies a member as optional hides a
  renamed member from the type checker too:
  `viewport.setDisplaySetPresentation?.(id, props)` does nothing in 6.0. See
  [Optional calls on renamed members](./3-api-map.md#optional-calls-on-renamed-members)
  for the list of names and a search.
- A guard that ran before `setStack` and asked whether the viewport can take
  a stack has no twin: drop it. A planar viewport takes both.
- The guards `utilities.viewportSupportsImageSlices`,
  `utilities.viewportSupportsVolumeId` and the like test which members a
  viewport has. A planar viewport has all these members, so they do not
  tell a stack from a volume.
- A function of the library that works on any viewport, such as
  `utilities.scroll`, takes a `Types.IViewport`, so a variable typed as
  `PlanarViewport` or as the class of another family goes in with no cast.
  A function that reads planar members takes `PlanarViewport`:
  [The type of a viewport in 6.0](./3-api-map.md#the-type-of-a-viewport-in-60)
  lists them and says what to write.
- A tool of the application that reads a member of a family from
  `enabledElement.viewport` gets a compile error now. Narrow it or ask for
  the class, as above. In JavaScript nothing changes: a call of a planar
  member on a 3D viewport fails at run time, as in 5.x.

## Step 3. The data

**Search**

```sh
rg -n "\.(setStack|setVolumes|addVolumes|removeVolumeActors|addImages|setVideo|setWSI|setEcg|setDataIds|setDataList)\(" src
rg -n "setVolumesForViewports|addVolumesToViewports|convertStackToVolumeViewport|convertVolumeToStackViewport" src
rg -n "numFrames|loadStatus\.loaded|getImageLoadRequests|createNiftiImageIdsAndCacheMetadata|createAndCacheVolume" src
```

**Change.** Register each series once as a display set, under an id that the
application chooses. Then show it by its id.

Choose a stable ID per logical display set. A single series may yield
multiple sets. Two sets can start with the same frame. The first image,
viewport and engine IDs cannot uniquely identify a series or its phases.

For a simple awaited `setStack` call the codemod generates a fresh
`utilities.uuidv4()` and cleans up its registration if mounting fails.
Before shipping, move successful registrations into the application's
loading lifecycle. Share each ID across consumers and call
`displaySetRegistry.remove(displaySetId)` after the last one closes.
Registering a fresh ID on every scroll or layout change would retain
old descriptors and break presentation identity.

[A display set is registered once](./1-next-viewports-only.md#a-display-set-is-registered-once)
says what each family registers, and how a fusion is shown.

For a stack.

Before:

```ts
await viewport.setStack(imageIds, 0);
```

After:

```ts
displaySetRegistry.add(displaySetId, {
  imageIds,
});

await viewport.setDisplaySets({
  displaySetId,
  options: { initialImageIdIndex: 0 },
});
```

The registration says what is true of the images; the mount says what this
viewport wants of them: the first image (`initialImageIdIndex`), the mode, the
orientation and the appearance from the first draw (`appearance`). A
descriptor that still has `initialImageIdIndex` fails the mount.

For a volume.

Before:

```ts
await viewport.setVolumes([{ volumeId }]);
```

After:

```ts
displaySetRegistry.add(displaySetId, {
  imageIds,
  volumeId,
});

await viewport.setDisplaySets({
  displaySetId,
  options: { orientation: Enums.OrientationAxis.AXIAL },
});
```

The orientation asks for the volume: a mount with no orientation, or
`ACQUISITION`, draws the images in their own plane, also with a `volumeId`,
and the picture is that of the volume in that plane: there is nothing to call
for a volume there. When the viewport draws the volume, it takes it from the
cache. When the volume is not there, the
viewport makes it from the image ids and starts its load. Without a
`volumeId` the viewport names the volume `utilities.getDefaultVolumeId(imageIds)`.

`setVolumesForViewports` becomes a loop over the viewports. Find and check
every viewport first, as the 5.x helper did, so that a missing one, or one
that cannot show a volume (5.x took only viewports with `setVolumes`),
changes none:

```ts
const viewports = viewportIds.map((viewportId) => {
  const viewport = renderingEngine.getViewport(viewportId);

  if (!viewport) {
    throw new Error(`No viewport ${viewportId}`);
  }

  if (
    viewport.type !== Enums.ViewportType.PLANAR &&
    viewport.type !== Enums.ViewportType.VOLUME_3D
  ) {
    throw new Error(`Viewport ${viewportId} cannot show a volume`);
  }

  return viewport;
});

await Promise.all(
  viewports.map((viewport) => viewport.setDisplaySets({ displaySetId }))
);
```

**Check.** `viewport.getDisplaySets()` lists the ids, the source first, and
`viewport.getRenderPlan()` has one entry for each of them. The picture
shows. On 6.0 `DISPLAY_SETS_CHANGED` fires once for each `setDisplaySets`,
for a stack and for a volume, when the getters of the viewport answer for the
new display sets.

**What can go wrong**

- A planar viewport shows a volume when the mount, or the options of the
  viewport, name an orientation other than `ACQUISITION`, also when that
  orientation is the plane of the images. With no orientation the same
  images show as a stack in their own plane, whatever the registration
  gives: a `volumeId` names the volume and never chooses. The picture is
  the same as that of the volume in that plane. A planar mount has no
  `mode`: a mount that still passes it warns once on the console.
- A stack viewport of 5.x did not read an `orientation` in its options. A
  planar mount with no orientation of its own takes it, so a pane whose
  options name a plane and whose mount gives none shows a volume. Take the
  orientation out of the options of a pane that shows a stack (the
  `viewport-types` step does it for a `STACK` viewport input that it can
  read), or pass `orientation: Enums.OrientationAxis.ACQUISITION` on the
  mount.
- A stack that is asked for an orientation other than its acquisition plane
  shows as a volume when its images form one. The mount throws when they do
  not. Ask `viewport.canRenderOrientation(orientation)` first.
- `setDisplaySets` replaces everything that the viewport shows, also a
  surface that a segmentation mounted before it.
  `viewport.addDisplaySet(displaySetId, { role: 'overlay' })` adds one display
  set, and `viewport.removeDisplaySet(displaySetId)` removes one.
- Wait for `setDisplaySets` before code that reads the view, that sets a tool
  active which reads it, that adds a Surface representation, or that should
  not see the first `NEW_IMAGE`. Legacy code often did not wait for
  `setVolumes` or `setVolumesForViewports`: a legacy volume viewport had a
  camera before its data, and a next viewport has no view before its mount.
- Two viewports that show one stack at two first images, as
  `setStack(imageIds)` and `setStack(imageIds, 50)` did, share one
  registration: each mount gives its own image,
  `options: { initialImageIdIndex: 50 }` on the second viewport. A
  descriptor that has `initialImageIdIndex` fails a planar mount.
- `addVolumes` of a volume that the viewport showed already made a new actor
  with the look of its callback. `addDisplaySet` of a display set that is
  mounted keeps its appearance. For the look of the callback again call
  `resetDisplaySetAppearance(displaySetId)`, then
  `setDisplaySetAppearance`.
- `convertStackToVolumeViewport` kept the view (the framing and
  the view reference), and `convertVolumeToStackViewport` kept the view
  reference. Read them before `setDisplaySets` and set them after it. Both
  took a `background`, which a next viewport takes only at `enableElement`:
  a new background needs the element enabled again, which takes the
  viewport out of its tool group. Code that asked `viewport.type` after them
  to tell a stack from a volume has no twin: a planar viewport does both.
- An input of the legacy calls could carry a `callback`, an `actorUID`, a
  `blendMode`, a `slabThickness` and a `visibility`. A display set has none of
  them. They are keys of the appearance, which is step 4.
- `addVolumes` hid the added volume unless its `visibility` was true. An added
  display set is visible.
- `setVolumes` threw when the volumes did not share a frame of reference.
  `setDisplaySets` does not check it.
- A 3D volume takes the images of one dimension group. A 4D DICOM series or
  a 4D NIfTI file needs the scheme
  `cornerstoneStreamingDynamicImageVolume:`, or the images of one group.
  Anything else fails now, where 5.x made a wrong grid. See [images decide
  whether a volume is 3D or
  4D](./2-rendering-changes.md#images-decide-whether-a-volume-is-3d-or-4d).
- A volume class of the application that sets `this.numFrames` throws at the
  load. [Remove that line](./2-rendering-changes.md#volume-classes-of-your-own).
- `volume.loadStatus.loaded` stays false after a load with failed images. Code
  that waits for the end of a load adds a listener for
  `IMAGE_VOLUME_LOADING_COMPLETED` before the mount. `!loadStatus.loading` is
  also true before the first load. See [a load can end without all
  images](./2-rendering-changes.md#a-load-can-end-without-all-images).
- Closing a study while it opens can reject `setDisplaySets` with an
  `AbortError`. Catch it.
- A limit that the application sets on `imageRetrievalPoolManager` had no effect
  in 5.x. It holds now. See [the limit of
  `imageRetrievalPoolManager`](./2-rendering-changes.md#the-limit-of-imageretrievalpoolmanager-holds).

## Step 4. The look of the data

**Search**

```sh
rg -n "\.(setProperties|getProperties|resetProperties|setDefaultProperties|getDefaultProperties|clearDefaultProperties|resetToDefaultProperties)\(" src
rg -n "\.(setBlendMode|getBlendMode|setSlabThickness|getSlabThickness|resetSlabThickness|setSampleDistanceMultiplier|setVOI|setWindowLevel|setAverageWhite|unsetColormap)\(" src
rg -n "\bVOILUTFunction\b|isComputedVOI|callback:|actorUID" src
rg -n "colormap[^}]*\bopacity\b|colormap\??\.opacity\b" src
```

**Change.** The look of one display set is its appearance.
[The keys of setProperties](./3-api-map.md#the-keys-of-setproperties) has the
key for each legacy key.

Before:

```ts
viewport.setProperties({
  voiRange: { lower: -160, upper: 240 },
  invert: true,
});

const { voiRange } = viewport.getProperties();

viewport.setSlabThickness(10);
```

After:

```ts
viewport.setDisplaySetAppearance(displaySetId, {
  voiRange: { lower: -160, upper: 240 },
  invert: true,
});

const voiRange =
  viewport.getEffectiveDisplaySetAppearance(displaySetId)?.voiRange;

viewport.setDisplaySetAppearance(displaySetId, { slabThickness: 10 });
```

**Check.** `DISPLAY_SET_APPEARANCE_CHANGED` fires on the element when the
window or the invert changes. `viewport.getDisplaySetAppearance(displaySetId)`
returns the keys that were set, and
`viewport.getEffectiveDisplaySetAppearance(displaySetId)` what is drawn.

**What can go wrong**

- `getDisplaySetAppearance(displaySetId)` is what was set. A key that was
  never set is undefined, where `getProperties()` read the value back from
  the actor. Read `getEffectiveDisplaySetAppearance(displaySetId)` to show a
  value or to compare it; copy or store `getDisplaySetAppearance`, so that a
  default does not become a setting.
- The key is `voiLUTFunction`, with a lower case `voi`. The legacy key and the
  detail of the legacy `VOI_MODIFIED` spell it `VOILUTFunction`.
- There are no default properties. The application keeps its own default and
  sets it.
- `resetDisplaySetAppearance(displaySetId)` does not move the camera, and it
  also clears the slab, the blend mode, the opacity and the visibility.
- A slab is set for each display set. The legacy `setSlabThickness` set all
  actors, so a fusion needs one call for each display set.
- A preset is a look of a 3D viewport. On a slice use
  `colormap: { name, opacityMapping }`.
- `colormap.opacity` is gone. A number in it is the `opacity` of the
  appearance, a list of points is `colormap.opacityMapping`, and the opacity
  scales the points. An opacity slider that kept the points to scale them
  sets `opacity` alone. See [One opacity](./2-rendering-changes.md#one-opacity).
- Do not edit an actor to set a look. The next appearance update writes the
  look of the actor again.

## Step 5. The view

**Search**

```sh
rg -n "\.(getCamera|setCamera|resetCamera|getViewPresentation|setViewPresentation|flip)\(" src
rg -n "\.(getZoom|setZoom|getPan|setPan|setDisplayArea|getDisplayArea|setAspectRatio|getAspectRatio|setOptions)\(" src
rg -n "storeAsInitialCamera|resetToCenter|resetAspectRatio|parallelScale" src
```

**Change.** A change of the look of the view is a view state change. Zoom and
pan are read and written as the framing of the view: `viewport.getViewFraming()`
and `viewport.setViewFraming()`, which call `viewportProjection`. The codemod
rewrites `getViewPresentation` and `setViewPresentation` to them.

Before:

```ts
viewport.setZoom(viewport.getZoom() * 1.2);
viewport.setCamera({ flipHorizontal: true });
viewport.resetCamera();
```

After:

```ts
const framing = viewport.getViewFraming({ zoom: true, pan: true });

viewport.setViewFraming({ zoom: (framing?.zoom ?? 1) * 1.2 });
viewport.setViewState({ flipHorizontal: true });
viewport.resetViewState();
```

To zoom about a canvas point, give it in the options:
`viewport.setViewFraming({ zoom }, { anchorCanvas: canvasPoint })`, which is
`viewportProjection.withFraming(viewport, { zoom }, undefined, { anchorCanvas: canvasPoint })`.
Without it the zoom is about the centre of the canvas, also after a pan, as
the legacy `setZoom(zoom)` was. `setZoom(zoom)` of a planar viewport without
a canvas point is too.

To read a camera in the legacy shape, use
`viewport.getResolvedView()?.toICamera()`. It is for reading only.

**Check.** `CAMERA_MODIFIED` fires on each change. After `resetViewState()`
the framing gives zoom 1 and pan `[0, 0]`.

**What can go wrong**

- `getViewFraming` and `withFraming` give undefined while the viewport has no
  data, and `setViewFraming` does nothing then. Check the result of
  `withFraming` before `setViewState`.
- Zoom 1 and pan `[0, 0]` are always the fit. There is no stored initial
  camera, so `storeAsInitialCamera` and `resetToCenter` have no twin.
- Every viewport type has `getZoom`, `setZoom`, `getPan`, `setPan` and
  `getRotation`. The second argument of `setZoom` is a canvas point, not
  `storeAsInitialCamera`. On a legacy video viewport `setZoom` did not zoom
  and `getZoom` always gave 1; a video viewport now zooms. `getRotation` of a
  video, a 3D and a whole slide viewport always gave 0; it now gives the
  rotation of the view. To carry a view to another viewport, or to set the zoom
  and the pan as one change, use the framing.
- The four members of a 3D viewport call `viewportProjection`, so
  `viewport.setZoom(zoom)` writes the camera that `withFraming` with
  `{ zoom }` gives in the sample above. `getZoom()` of a 3D viewport that
  shows nothing gives 1 and `getPan()` gives `[0, 0]`, where its
  framing has no zoom and no pan.
- The pan of a whole slide viewport is measured from the centre of the slide,
  where 5.x measured it from the view at mount. A pan that the application
  stored in 5.x means another place.
- The `pan` of a framing is in canvas pixels at zoom 1. The legacy
  `getPan()` gave canvas pixels on the screen, which is `pan * zoom`. So a
  value that went to `setPan` is divided by the zoom.
- The zoom of a 3D viewport is measured against the fit for the direction of
  the camera now, in `viewportProjection` and in `getZoom()` and `setZoom()`
  alike, and its pan is measured from that fit. The zoom of a whole slide
  viewport in `viewportProjection` is a factor against the fit too; its
  `getZoom()` and `setZoom()` keep the zoom level of the map.
- `resetViewState()` keeps the slice, where the 5.x `resetCamera()` of a
  volume viewport went back to the middle slice. If the Reset button should
  do that, add
  `viewport.setImageIdIndex(Math.floor(viewport.getNumberOfSlices() / 2))`.
  The call takes `{ resetPan, resetZoom, resetOrientation, resetFlip }` and
  `resetRotation`, and each defaults to true. With `resetRotation: false` the
  view keeps its rotation and the image fits as it is turned.
- A camera that was set to move through slices is step 6.
- The display area is a key of the view state:
  `viewport.setViewState({ displayArea })` in place of `setDisplayArea`, and
  `viewport.getViewState().displayArea` in place of `getDisplayArea()` (the
  codemod rewrites both). A display area in the options of a viewport is the
  first one of its view state, and with `storeAsInitialCamera: true` it is
  the one that `resetViewState()` shows. Listen to `CAMERA_MODIFIED` in place
  of `DISPLAY_AREA_MODIFIED`. To store a view and show it again, also on a
  viewport of another size, keep `viewport.getViewFraming()` and give it to
  `setViewFraming`.
- A stretch is `viewport.setViewState({ scale: [x, y] })`. `getAspectRatio()`
  of a planar viewport reads it back as the pair divided by its smaller
  number, as in 5.x. The legacy `setAspectRatio([w, h], { fit: true })` is
  `viewport.setViewState({ scale: [w / h, 1], scaleMode: 'fitAspect' })`.
- `setCamera({ viewPlaneNormal, viewUp })` becomes
  `viewport.setViewState({ orientation: { viewPlaneNormal, viewUp } })`, and
  `setCamera({ focalPoint, viewPlaneNormal, viewUp })` in one call becomes
  that, then `viewport.setViewReference({ cameraFocalPoint: focalPoint })`,
  then `viewport.scroll(0)`. A copy of the camera of another viewport is in
  [A copy of the view between viewports](./2-rendering-changes.md#a-copy-of-the-view-between-viewports).

## Step 6. Slices, orientation and references

**Search**

```sh
rg -n "\.(jumpToWorld|setOrientation|setBestOrentation|setViewPlane|setImageIdIndex|scroll|getTargetImageIdIndex|getSliceIndexForImage)\(" src
rg -n "utilities\.(scroll|jumpToSlice)|debounceLoading|debounceIfNotLoaded|scrollSlabs|focalPoint" src
```

**Change.** A move to a place in space is a view reference. A move by index
is `setImageIdIndex` or `scroll`.

Before:

```ts
volumeViewport.setCamera({ focalPoint, position });
volumeViewport.jumpToWorld(point);
```

After:

```ts
viewport.setViewReference({ cameraFocalPoint: point });
```

That call is for a volume. For code that can meet a stack and a volume, the
tools provide one call for all planar viewports.

```ts
import { utilities as csToolsUtilities } from '@cornerstonejs/tools';

csToolsUtilities.navigatePlanarViewportToPoint(viewport, point);
```

Without the tools, a stack goes to the image closest to the point. The index
is `null` for a stack without images:

```ts
const sliceIndex = utilities.getClosestStackImageIndexForPoint(point, viewport);

if (sliceIndex !== null) {
  viewport.setViewReference({ sliceIndex });
}
```

These calls work on any planar viewport and keep their names.
`viewport.setImageIdIndex(index)`, `viewport.scroll(delta)`,
`viewport.getCurrentImageIdIndex()`, `viewport.getNumberOfSlices()`,
`utilities.scroll(viewport, { delta })` and
`utilities.jumpToSlice(element, { imageIndex })`.

**Check.** `viewport.getCurrentImageIdIndex()` gives the new index at once.
`NEW_IMAGE` fires after another image or slice shows, with its index in
`detail.sliceIndex` and the source display set in `detail.displaySetId`.

**What can go wrong**

- A volume shows whole slices. After a jump to a world point the focal point
  can differ from the point by up to half a slice spacing. See
  [A volume slice sits on a slice centre](./2-rendering-changes.md#a-volume-slice-sits-on-a-slice-centre).
- `setOrientation` keeps the point in view, the pan and the zoom. The legacy
  volume viewport reset its camera. Give both vectors when you pass vectors:
  without a `viewUp` the view takes the view up of the acquisition, and a
  `viewUp` that is not orthogonal to the normal throws.
- A stack has one orientation. `setOrientation` changes nothing on a stack
  and does not throw. Ask `viewport.canRenderOrientation(orientation)` before
  the call.
- `viewport.scroll(1)` steps by one slice, also with a slab. Pass
  `scrollSlabs: true` to `viewport.scroll(delta, options)` or to
  `utilities.scroll` to step by the slab, and `loop: true` to wrap at the
  ends.
- Remove `debounceLoading` from the options of `utilities.scroll` and
  `utilities.jumpToSlice`, and `debounceIfNotLoaded` from the configuration of
  `StackScrollTool`. A fast scroll over images that are not loaded loads the
  image where the user stops first, without a setting. The promise of an image
  that passed by resolves although that image did not load. See
  [Scroll and its event](./2-rendering-changes.md#scroll-and-its-event).
- `setImageIdIndex` clamps an index that is out of range. It does not throw.
- `getCurrentImageId()` takes no index: use `viewport.getImageIds()[index]`.
  For a volume it is undefined on a plane that is not the acquisition plane.
- `getTargetImageIdIndex()` is gone. `getCurrentImageIdIndex()` gives the
  requested index at once.
- While an image loads, `getCurrentImageId()` names the picture on screen
  and `getCurrentImageIdIndex()` the image that was asked for. Search for
  code that uses the two together, such as an overlay or a stored
  measurement, and read both from [one
  side](./2-rendering-changes.md#the-image-on-display-and-the-image-that-was-asked-for).

## Step 7. Questions about the data

**Search**

```sh
rg -n "\.(getBounds|getIntensityFromWorld|getSliceViewInfo|getSliceInfo|getCurrentSlicePixelData|getSlicesClippingPlanes|getSlicePlaneCoordinates|isInAcquisitionPlane|getCornerstoneImage|getAllVolumeIds|getImageDataMetadata|getImagePlaneReferenceData|isOrientationChangeable)\(" src
rg -n "\.(modality|scaling|isDisabled|stackActorReInitialized|useCPURendering|suppressEvents)\b" src
rg -n "getImageLegacy" src
```

**Change.** A question that the state and the data can answer is a member
of the planar viewport, a function that takes the viewport, or a read of
`viewport.getImageData()`. Each one answers for a stack and for a volume. The rows are in
[Members of the stack and the volume viewport](./3-api-map.md#members-of-the-stack-and-the-volume-viewport),
[Members of the stack viewport only](./3-api-map.md#members-of-the-stack-viewport-only)
and
[Members of the volume viewport only](./3-api-map.md#members-of-the-volume-viewport-only).

Before:

```ts
const bounds = viewport.getBounds();
const value = viewport.getIntensityFromWorld(point);
const image = viewport.getCornerstoneImage();
const volumeIds = viewport.getAllVolumeIds();
```

After:

```ts
const data = viewport.getImageData();

if (!data) {
  return;
}

const { imageData, voxelManager } = data;
const bounds = imageData.getBounds?.();
const value = voxelManager?.getAtIJKPoint(
  utilities.transformWorldToIndex(imageData, point)
);
const imageId = viewport.getCurrentImageId();
const image = imageId ? cache.getImage(imageId) : undefined;
const volumeIds = viewport.getVolumeIds({ includeSegmentations: true });
```

`viewport.isInAcquisitionPlane()` works on any planar viewport.
`utilities.isInAcquisitionPlane(viewport)` works on
a viewport of any family. `viewport.getScalarRange(displaySetId)` gives the
range of the values of a display set, and
`viewport.getDisplaySetIdForVolumeId(volumeId)` the display set of a volume,
see [Viewport queries](./2-rendering-changes.md#viewport-queries).

**Check.** Show the same series once as a stack and once as a volume in its
acquisition orientation, on the same slice. Both give the same value at a
point of that slice.

**What can go wrong**

- `getImageData()` returns undefined while nothing is shown. Guard it before
  you read `imageData`.
- `getImageData().imageData` of a stack is a plain object, not a vtk.js image
  data. It has `getBounds`, `getDimensions`, `getSpacing`, `getDirection`,
  `worldToIndex` and `indexToWorld`. Its type declares `getBounds` optional,
  so with `strictNullChecks` the sample calls it with `?.`.
- `utilities.getCurrentSliceData(viewport)` throws for an oblique view and for
  a turn by another angle than 90 degrees. Its rows run from the top of the
  screen down. 5.x gave a sagittal and a coronal slice from the bottom up, so
  remove code that turns the rows around.
- `cache.getImage(viewport.getCurrentImageId())` gives an image for a volume
  only in its acquisition orientation. On another plane the id is undefined
  and `cache.getImage(undefined)` throws, so check the id, as above.
- `viewport.getVolumeId()` is undefined when the cache holds no volume of the
  source, as for images that no viewport made a volume of, and
  `cache.getVolume(undefined)` throws, so check the id. The next viewport of
  5.x gave the id that the images would get as a volume there.
- The search for `.modality` and `.scaling` also finds display sets and
  images of the application. Change only the reads on a viewport.

## Step 8. Actors, the renderer and widgets

**Search**

```sh
rg -n "\.(getActor|getActorByIndex|getActorUIDs|getActorUIDByIndex|getImageActor|getDefaultActor|getActors|addActor|addActors|setActors|removeActors|removeAllActors|getRenderer|addWidget|getWidget|getWidgets|removeWidgets)\(" src
rg -n "_actors" src
```

**Change.** Most code that reads an actor wants to set a look. Set the look
through the appearance.

Before:

```ts
const { actor } = viewport.getDefaultActor();

actor.getProperty().setInterpolationTypeToNearest();
```

After:

```ts
viewport.setDisplaySetAppearance(displaySetId, {
  interpolationType: Enums.InterpolationType.NEAREST,
});
```

`viewport.getActors()` still lists the actor entries of a planar and a 3D
viewport, and each entry names its data in `referencedId`.

A surface in a 3D viewport is a display set. Its id is the id of a geometry
of the cache, and its look is its appearance.

Before:

```ts
viewport.addActor({ uid: geometryId, actor });
```

After:

```ts
await viewport.addDisplaySet(geometryId);

viewport.setDisplaySetAppearance(geometryId, {
  color: [255, 0, 0],
  opacity: 0.5,
});
```

**Check.** The look stays after a change of the window. A surface shows in
the 3D viewport, and `viewport.getActors()` has an entry whose `referencedId`
is its geometry id.

**What can go wrong**

- On a slice the actors are image slice actors, not vtk.js volumes. Code that
  calls methods of a volume mapper on them fails.
- A planar viewport and a 3D viewport have `getRenderer()`. A vtk.js prop of a
  tool or of the application goes into the scene with
  `viewport.getRenderer().addActor(actor)` and out with
  `viewport.getRenderer().removeActor(actor)`, each followed by
  `viewport.render()`. Its owner keeps it: `viewport.getActors()` does not
  list it. This replaces `addActor`, `addActors`, `setActors` and
  `removeActors` of a legacy stack or volume viewport for a prop that is not
  data.
- On any planar viewport, the prop is drawn with the slice on the
  GPU and follows a zoom, a pan and a scroll. A prop behind the slice is
  hidden by it. The viewport does not clip a prop to its slab. The CPU path
  draws a prop made of lines, such as the cut of a surface, on its canvas;
  any other prop does not show, and the viewport warns once.
- A view that shows only props, as the stack viewport of the CPR example did,
  is a `VOLUME_3D` viewport: a planar viewport draws nothing without a
  display set.
- A 3D viewport has no `addActor`, `addActors`, `setActors`, `removeActors`
  and `getActor`. [The 3D viewport](./3-api-map.md#the-3d-viewport) has the
  call for each one.
- A reset fits a visible surface that reaches outside the volume. The legacy
  viewport fitted the volume only.
- Widgets are on a planar and on a 3D viewport:
  `viewport.addWidget(widgetId, widget)`, `viewport.getWidgets()`. No next
  viewport has `getWidget`: keep your own reference to a widget that you add.

## Step 9. Events

**Search**

```sh
rg -n "STACK_NEW_IMAGE|VOLUME_NEW_IMAGE|PRE_STACK_NEW_IMAGE|STACK_VIEWPORT_SCROLL|VOLUME_VIEWPORT_SCROLL|STACK_SCROLL_OUT_OF_BOUNDS|VIEWPORT_NEW_IMAGE_SET|VOLUME_VIEWPORT_NEW_VOLUME|VOI_MODIFIED|COLORMAP_MODIFIED|DISPLAY_AREA_MODIFIED|IMAGE_LOAD_ERROR|PRESET_MODIFIED|ACTORS_CHANGED|CLIPPING_PLANES_UPDATED|DYNAMIC_VOLUME_TIME_POINT" src
rg -n "CAMERA_MODIFIED|CAMERA_RESET|NEW_IMAGE|IMAGE_SPACING_CALIBRATED" src
rg -n "invertStateChanged|previousCamera" src
```

**Change.** The first command finds events that a next viewport does not
fire. [Events](./3-api-map.md#events) names the event to listen to in place
of each. The second command finds events that stay and fire at other times.
Read each listener.

The samples type the event in the listener so that the detail reads
clearly. On a DOM element in a TypeScript project with `strict`, pass such a
listener as `((evt: Types.EventTypes.NewImageEvent) => { ... }) as EventListener`,
as the examples of this repository do: the DOM types the parameter of a
listener as `Event`.

`STACK_NEW_IMAGE` and `VOLUME_NEW_IMAGE` are one event now, `NEW_IMAGE`,
with one detail for a stack, a volume and a video. A listener for stacks and
a listener for volumes become one listener. Its event type is
`Types.EventTypes.NewImageEvent`, and the type of the detail is
`Types.EventTypes.NewImageEventDetail`. The detail also has `displaySetId`,
the source display set; `NEW_IMAGE` does not fire for an overlay:

| Old detail                           | Detail of `NEW_IMAGE`   | What it is                                                                                   |
| ------------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------- |
| `imageIdIndex` of the stack event    | `detail.sliceIndex`     | The index of the image in a stack, the slice of the view of a volume                         |
| `imageIndex` of the volume event     | `detail.sliceIndex`     | The same key for all planar views. `viewport.getSliceIndex()` gives the value                |
| `numberOfSlices` of the volume event | `detail.numberOfSlices` | Also present for acquired images. `viewport.getNumberOfSlices()` gives the value             |
| `imageId` of the stack event         | `detail.imageId`        | `viewport.getCurrentImageId()`. Undefined for a cut that shows no single image               |
| `image` of the stack event           | `detail.image`          | The current image object when reading acquired images. Undefined for volume slices and video |

Before:

```ts
element.addEventListener(Enums.Events.STACK_NEW_IMAGE, onNewImage);
element.addEventListener(Enums.Events.VOLUME_NEW_IMAGE, onNewImage);
element.addEventListener(Enums.Events.VIEWPORT_NEW_IMAGE_SET, onNewDisplaySet);
element.addEventListener(
  Enums.Events.VOLUME_VIEWPORT_NEW_VOLUME,
  onNewDisplaySet
);
eventTarget.addEventListener(Enums.Events.IMAGE_LOAD_ERROR, onLoadError);
eventTarget.addEventListener(
  Enums.Events.STACK_SCROLL_OUT_OF_BOUNDS,
  (evt: Types.EventTypes.StackScrollOutOfBoundsEvent) =>
    onScrollEnd(evt.detail.direction)
);
```

After:

```ts
element.addEventListener(Enums.Events.NEW_IMAGE, onNewImage);
element.addEventListener(
  Enums.Events.DISPLAY_SETS_CHANGED,
  (evt: Types.EventTypes.DisplaySetsChangedEvent) => {
    if (!evt.detail.sourceChanged) {
      return;
    }

    onNewDisplaySet();
  }
);

eventTarget.addEventListener(
  Enums.Events.IMAGE_LOAD_FAILED,
  (evt: Types.EventTypes.ImageLoadedFailedEvent) => {
    const { imageId, error } = evt.detail;

    onLoadError(imageId, error);
  }
);

eventTarget.addEventListener(
  Enums.Events.SCROLL_OUT_OF_BOUNDS,
  (evt: Types.EventTypes.ScrollOutOfBoundsEvent) =>
    onScrollEnd(evt.detail.delta)
);
```

**Check.** Log each event that the application listens to, on a stack and on
a volume: scroll, change the window, reset. Compare with the table.

**What can go wrong**

- `STACK_NEW_IMAGE` and `VOLUME_NEW_IMAGE` are gone from `Enums.Events`, so
  a listener of them is a compile error. Listen to `NEW_IMAGE`. A listener
  that names the event by its string compiles and never runs.
- `NEW_IMAGE` fires on every planar viewport. A listener that came from
  `STACK_NEW_IMAGE` now also runs for each slice of a volume, where
  `detail.image` is undefined.
- `VIEWPORT_NEW_IMAGE_SET` and `VOLUME_VIEWPORT_NEW_VOLUME` are gone from
  `Enums.Events`. `DISPLAY_SETS_CHANGED` fires in their place for every
  viewport family, and also when an overlay such as a labelmap
  is added or removed. A listener that restarts a cine, a prefetch or a
  synchroniser for a new series checks `detail.sourceChanged` first, or it
  runs again each time a segmentation is shown. The detail has no `imageIds`,
  `currentImageIdIndex` or `volumeActors`: ask the viewport in the listener.
- `CAMERA_MODIFIED` fires when a stack is asked for another image and once
  after the source mounts. `detail.cause` tells these apart: `'mount'`,
  `'resize'`, `'imageRequest'` or `'view'`. `detail.previousCamera` can be
  undefined.
- `NEW_IMAGE` fires again for a sharper stage of the same image, with
  `detail.cause` `'betterStage'`. A listener that moves another pane returns
  for that cause.
- `CAMERA_RESET` fires for acquired images too, and only from `resetViewState()`.
- `VOI_MODIFIED` and `COLORMAP_MODIFIED` are one event,
  `DISPLAY_SET_APPEARANCE_CHANGED`. It fires also at the mount and when a
  scroll shows an image with another default window: test `detail.cause`
  and `detail.changedKeys`. The window is `detail.effective.voiRange`, the
  colormap `detail.effective.colormap`, what a caller set
  `detail.overrides`; there is no `invertStateChanged`. See
  [The appearance event and the two getters](./2-rendering-changes.md#the-appearance-event-and-the-two-getters).
- A change of `slabThickness` in the appearance fires
  `DISPLAY_SET_APPEARANCE_CHANGED` with `slabThickness` in `changedKeys`,
  and no `CAMERA_MODIFIED`.
- `IMAGE_LOAD_FAILED` fires on the `eventTarget`, as `IMAGE_LOAD_ERROR` did.
  Its detail has no image index and no viewport id, and it also fires for a
  prefetch that fails.
- `PRE_STACK_NEW_IMAGE`, `STACK_VIEWPORT_SCROLL`, `PRESET_MODIFIED`,
  `ACTORS_CHANGED`, `CLIPPING_PLANES_UPDATED`,
  `DYNAMIC_VOLUME_TIME_POINT_INDEX_CHANGED` and
  `DYNAMIC_VOLUME_TIME_POINT_LOADED` are gone from `Enums.Events` too, with
  their detail types (`Types.EventTypes.ActorsChangedEvent` and
  `ActorsChangedEventDetail`), so a listener of one no longer compiles.
- `STACK_SCROLL_OUT_OF_BOUNDS`, `VOLUME_VIEWPORT_SCROLL_OUT_OF_BOUNDS` and
  `VOLUME_VIEWPORT_SCROLL` are gone from `Enums.Events`, with their detail
  types. `SCROLL_OUT_OF_BOUNDS` fires in place of the two out of bounds
  events, for a stack, a volume in any orientation and a video, only when a
  scroll without `loop` stops at the first or the last position, from
  `utilities.scroll` and from `viewport.scroll`. It fires on the element and
  on `eventTarget`, so a listener on either keeps working. In its detail
  `delta` is the old `direction` of the stack event and `imageId` the old
  `currentImageId`; `sliceIndex` is where the scroll stopped, not where it
  started, and `numberOfSlices` is `numScrollSteps + 1`. The detail has no
  `viewport`: `getEnabledElementByIds(viewportId, renderingEngineId)` gives
  it. A listener of `VOLUME_VIEWPORT_SCROLL` listens to `NEW_IMAGE` for the
  slice that shows and to `CAMERA_MODIFIED` for the camera. See
  [Scroll and its event](./2-rendering-changes.md#scroll-and-its-event).
- When sampling a volume, `detail.sliceIndex` of `NEW_IMAGE` is the slice index of
  the view. It can run against the order of the image ids, so it is not the
  place of `detail.imageId` in `viewport.getImageIds()`.
- On a video the detail of `NEW_IMAGE` has no `time` and no `duration`. Read
  `viewport.getCurrentTime()`.
- `IMAGE_SPACING_CALIBRATED` fires from `viewport.calibrateSpacing(imageId)`
  only, not when a calibrated image shows.

## Step 10. Video, whole slide and ECG viewports

**Search**

```sh
rg -n "\.(setVideo|setWSI|setEcg|togglePlayPause|setScrollSpeed|setTime|setFrameRange|getFrameRange|setPlaybackRate|setChannelVisibility|getMiddleSliceData)\(" src
```

**Change.** The rows are in [The video viewport](./3-api-map.md#the-video-viewport),
[The whole slide viewport](./3-api-map.md#the-whole-slide-viewport) and
[The ECG viewport](./3-api-map.md#the-ecg-viewport).

Before:

```ts
await viewport.setVideo(imageId, 1);
viewport.togglePlayPause();
viewport.setFrameRange([5, 10]);
```

After:

```ts
await viewport.setDisplaySets({
  displaySetId: imageId,
  options: { frameNumber: 1 },
});

if (viewport.isPlaying()) {
  viewport.pause();
} else {
  viewport.play();
}

viewport.setViewState({ frameRange: [5, 10] });
```

A whole slide is registered with its web client:

```ts
displaySetRegistry.add(displaySetId, {
  imageIds,
  options: { webClient },
});

await viewport.setDisplaySets({ displaySetId });
```

**Check.** The video opens on its first frame and does not play by itself.
The slide opens at the view that fits the canvas. The ECG shows its trace.

**What can go wrong**

- `voiRange` on a slide or a video works the usual way: `lower` is black and
  `upper` is white. 5.x had it the wrong way round. Drop stored windows that
  were tuned to the old look.
- `setFrameNumber()` and `seek()` return a promise. Await it before you read
  the image ID, a reference or a statistic of the new frame.
- `setPlaybackRate()` sets the rate only. It does not start playback.
- `viewport.getViewState().frameRange` is undefined for the whole video,
  where `getFrameRange()` gave `[1, numberOfFrames]`. A change of the range
  fires `CAMERA_MODIFIED`.
- The rotation of a whole slide viewport is in degrees.
- A whole slide viewport has no `scroll()` and no `getCanvas()`. The legacy
  `scroll()` zoomed: use `viewport.setZoom(zoom)`, and put the zoom tool on
  the wheel where the stack scroll tool was. For what its pan is measured
  from see step 5.
- An ECG viewport has no `getNumberOfSlices()`. An ECG is one record.
- The default trace layout of an ECG differs from the legacy viewport. Set
  `traceLayout` for the layout that you want.
- See [Whole slide viewports](./2-rendering-changes.md#whole-slide-viewports),
  [ECG viewports](./2-rendering-changes.md#ecg-viewports) and
  [Video viewports](./2-rendering-changes.md#video-viewports) for what
  answers differently.

## Step 11. Tools and synchronizers

**Search**

```sh
rg -n "CrosshairsTool|StackScrollTool|createSlabThicknessSynchronizer|fillAlpha" src
rg -n "annotation\\.(state|locking|visibility|config)|segmentation\\.|previewSegmentIndex|AnnotationManager" src
rg -n "recordHistory|LabelmapMemo|createLabelmapMemo|setAtIndex|SEGMENTATION_DATA_MODIFIED|getStatistics|computeMetabolicStats" src
```

**Change.** First migrate the controls for measurements and segmentations.
See [Measurements, segmentations and viewport display](./6-display-layer.md)
and the [tools API map](./3-api-map.md#display-measurement-and-segmentation-apis).

- Use `context.forViewport(viewport)` for scope, access, panel lists and
  selection. A new pane selects a single eligible segmentation. Choose the
  target when several arrive together. Obtain a new binding after replacing a viewport.
- Register each segmentation once. Set a shared style or eye on
  `item.display` and a local override on `item.display.forViewport(viewport)`.
  An eligible mask can display without being selected. When several
  qualify, select the target explicitly with
  `view.configure({ activeSegmentationId })`.
- Replace annotation manager queries with `annotation.state` queries.
  Decide whether each 5.x lock was a user action or a read-only restriction.
- Resolve `segmentation.getPreview(viewport)`. On a pending preview call
  `preview.accept()` or `preview.reject()`. Remove reserved preview labels.
  [Undo after either decision](./6-display-layer.md#preview-without-changing-stored-pixels)
  restores the corrected preview. Undo Accept also restores the prior
  committed pixels. Get a fresh preview handle after Undo.
- Send the result of an algorithm or a server through
  [`segmentation.modifySegment`](./6-display-layer.md#edit-a-segment-from-the-application),
  so that Undo, locks and overlap work. Remove `recordHistory` from segment
  and contour commands. It stays on the annotation calls.
- Load segments, labels and colors with `addSegmentations` or
  `updateSegmentations`. `addSegment` and `updateSegment` are
  [undo steps of the user](./6-display-layer.md#undo-and-redo).

Most tool group setup can stay as it is. Review
[the remaining tool changes](./3-api-map.md#what-changes-in-the-tools-package).

- **Crosshairs.** `WorldCrosshairTool` with `SliceIntersectionTool` is the
  crosshair for planar viewports. `CrosshairsTool` still works on a planar
  view of a volume. It moves through slices. Its rotation handles
  turn the planes, its slab handles set the slab thickness, and `autoPan`
  pans. A slab is a maximum intensity projection. For another one set
  `slabThicknessBlendMode` in the configuration of the tool, or `blendMode`
  in the appearance of a display set, which the tool keeps. See
  [the crosshair](./2-rendering-changes.md#a-volume-slice-sits-on-a-slice-centre).
- **The slab thickness synchronizer** copies `slabThickness` from the
  appearance of the source display set of the source viewport to every
  display set of each target.
- **The fill of a labelmap** is drawn with the configured alpha, so it looks
  stronger than on a legacy volume viewport.
- **The ETDRS grid** draws rings of 1, 3 and 6 mm by default. In 5.x they
  were 10, 30 and 60 mm. A saved grid stores no size, so it changes too. For
  other rings pass `diameters` in mm:
  `toolGroup.addTool(ETDRSGridTool.toolName, { diameters: [10, 30, 60] })`.
- **An array in a tool configuration** replaces the default array. In 5.x the
  two were merged by position, so a shorter list kept the end of the default
  list, `[]` changed nothing, and a value that the default already had was
  dropped. Pass the whole list, for example
  `{ magnifyingGlass: { zoomFactorList: [2, 4] } }`. The same rule holds for
  your own calls of `utilities.deepMerge`.
- **The stack scroll tool** does nothing on a whole slide viewport, where
  the legacy `scroll()` zoomed. Put the zoom tool on the wheel there. With
  `loop: true` in its configuration the tool wraps a volume too.

**Check.** Draw each annotation tool that the application offers on a stack
and on a volume, scroll away and back, and compare the measurement with 5.x.
Paint a labelmap and look at the fill. Verify that a rejected preview
leaves exported pixels unchanged. In a dynamic study, set the left view to
group 10 and the right to group 20. Scroll the right view to group 10 and
verify that it now shows the left measurement. Use each tool of each tool group once:
a tool that is only added to a tool group proves nothing.

**What can go wrong**

- A tool that the application wrote itself and that calls legacy members of
  a viewport is application code. Take it through steps 2 to 9.
- `CrosshairsTool` can be set active before the data shows: it starts when a
  viewport of its group shows a volume. `ScaleOverlayTool` can be enabled
  early too.
- A listener of `SEGMENTATION_DATA_MODIFIED` runs once for a stroke, on
  release. In 5.x it ran while the user painted.
- A segment can move to a layer of its own during an edit. Do not keep its
  mask image IDs, and [look the layer up
  again](./6-display-layer.md#editing-overlapping-masks).
- The units of a measurement can change: `px` without a pixel spacing in the
  file, and `voxels` for a segment without a known depth. See [units and
  segment
  statistics](./7-display-migration.md#check-units-and-segment-statistics).
- `utilities.getImageLegacy(element)` of the core is gone. Read
  `cache.getImage(viewport.getCurrentImageId())`.

## Step 12. The version and the settings

**Search**

```sh
rg -n "useGenericViewport|useCPURendering|setUseCPURendering|resetUseCPURendering|getShouldUseCPURendering|useViewportSamplingForLinear" src
rg -n "ViewportType\.(STACK|ORTHOGRAPHIC|PERSPECTIVE)\b|\.(setStack|setVolumes|addVolumes|setProperties|getProperties|resetProperties|getCamera|setCamera|resetCamera|getViewPresentation|setViewPresentation)\(|setVolumesForViewports|addVolumesToViewports" src
```

**Change.** The second command must print nothing before the version
changes. Then set every `@cornerstonejs` package to 6.0, and remove the
settings that the first command finds. [Settings](./3-api-map.md#settings) has
the row for each.

Before:

```ts
init({ rendering: { useGenericViewport: true, useCPURendering: true } });
```

After:

```ts
init();
setRenderBackend('cpu');
```

`setRenderBackend('cpu')` pins the planar viewports to the CPU. The key
`rendering.planar.renderBackend` of the configuration of `init` does the
same. Leave both out unless the application has to pin the viewports.
Without them a router picks the path for each layer, and a device without
WebGL draws on the CPU by itself.

The rename of the viewport types is in the code. Replace `PLANAR_NEXT`,
`VOLUME_3D_NEXT`, `VIDEO_NEXT`, `WHOLE_SLIDE_NEXT` and `ECG_NEXT` with
`PLANAR`, `VOLUME_3D`, `VIDEO`, `WHOLE_SLIDE` and `ECG`, and a stored or
compared `'planarNext'` with `'planar'`: 6.0 has none of the 5.x names.

**Check.** The type checker passes. `viewport.getRenderPlan()` of a planar
viewport says for each layer what draws it and why. Go through every screen
once more, with the list of
[changes that need a decision](#changes-that-need-a-decision-by-a-person).

**What can go wrong**

- Leave [texture selection](./2-rendering-changes.md#automatic-texture-selection)
  at `'auto'` unless you need to request a specific texture. Verify the
  resulting path with `viewport.getRenderPlan()`.
- A next viewport of 5.x and one of 6.0 differ. A screen that was checked on
  5.x is checked again.
- `setUseCPURendering()` marked the library as initialized, and
  `setRenderBackend()` does not. Code that ran without `init()` because of
  the old call throws at `new RenderingEngine()`:
  `@cornerstonejs/core is not initialized, run init() first`. Call
  `init()` first, as the sample does.
- Call `setRenderBackend('cpu')` after `init()`, or pass
  `rendering.planar.renderBackend` to `init`. `init(configuration)` starts
  from the default configuration and its argument, so a backend that was set
  before it is lost.
- `rendering.strictZSpacingForVolumeViewport` is
  `rendering.strictSliceSpacing`. `init` and `setConfiguration` still read
  the 5.x key and log a warning that names the new key, once per
  initialization, but when both keys are given the new one wins, also when it
  is `false`. `getConfiguration()` holds the new key, so a 5.x key next to a
  spread of it changes nothing:
  `setConfiguration({ ...config, rendering: { ...config.rendering, strictZSpacingForVolumeViewport: false } })`
  keeps the slice spacing strict. Rename the key; the codemod does it in a
  configuration that it sees reach `init` or `setConfiguration`.

## Changes that need a decision by a person

At these the code compiles and runs, and the picture or the result differs
from 5.x. Each one has more than one right answer, and the application
decides. A coding agent stops here and asks.

| Change                                              | What differs                                                                                                                                                                                                                              | The choice                                                                                                                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The orientation of a volume without an option       | A legacy `ORTHOGRAPHIC` viewport without options opened in `AXIAL`. A planar viewport opens a volume in its acquisition plane                                                                                                             | Which orientation each viewport opens in. See [Orientation of a volume](./2-rendering-changes.md#orientation-of-a-volume)                                                       |
| A tilted series                                     | `AXIAL`, `SAGITTAL` and `CORONAL` show the true axis. `ACQUISITION` shows the plane of the acquisition                                                                                                                                    | Whether a viewport shows the true axis or the acquired plane                                                                                                                    |
| `setOrientation` keeps the view                     | The legacy volume viewport reset its camera and showed the middle of the volume. A next viewport keeps the point in view, the pan and the zoom                                                                                            | Keep the view, or call `resetViewState()` after the change                                                                                                                      |
| A jump lands on a slice centre                      | The focal point after a jump can differ from the requested point by up to half a slice spacing                                                                                                                                            | What code that stores or compares focal points does. See [the section](./2-rendering-changes.md#a-volume-slice-sits-on-a-slice-centre)                                          |
| The fill of a labelmap                              | A `fillAlpha` of 0.5 looked like 0.26 on a legacy volume viewport. Now it is drawn as 0.5                                                                                                                                                 | Keep the stronger fill, or lower `fillAlpha` and `fillAlphaInactive`                                                                                                            |
| The opacity of a fusion layer                       | A numeric opacity of a colour layer is applied as given. The legacy viewport drew it weaker                                                                                                                                               | Keep the value, or lower it                                                                                                                                                     |
| A colormap threshold with an opacity mapping        | Below the threshold the alpha is 0, and from the threshold on it is `opacity * ramp(value)`. The legacy volume viewport rose from 0 at the threshold to the next point of the mapping, so the values just above the threshold drew weaker | Keep the mapping as it is, or add a point at the threshold for the old ramp. See [One opacity](./2-rendering-changes.md#one-opacity)                                            |
| A slab with the composite blend mode                | It draws as an average. The legacy viewport cast rays, so voxels in front hid what lies behind                                                                                                                                            | Which blend mode the slab gets                                                                                                                                                  |
| A scroll with a slab                                | `viewport.scroll(1)` steps by one slice. The legacy volume viewport stepped by the slab thickness                                                                                                                                         | Step by slices, or pass `scrollSlabs: true` to `viewport.scroll` or `utilities.scroll`                                                                                          |
| A scroll with `loop`                                | `utilities.scroll` and `StackScrollTool` with `loop: true` wrap a volume at both ends. The legacy volume viewport ignored `loop`                                                                                                          | Keep the wrap on volumes, or set `loop` only where the application wants it                                                                                                     |
| `setOrientation` with a normal and no view up       | The view takes the view up of the acquisition. The legacy viewport kept the current view up when it was orthogonal to the normal, and otherwise took `[0, 0, 1]` or `[0, -1, 0]`                                                          | Which `viewUp` the application passes                                                                                                                                           |
| Default properties                                  | `setDefaultProperties` and its family have no twin                                                                                                                                                                                        | Where the application keeps its default, and when it sets it: for each display set, or for each image in a listener of `NEW_IMAGE`                                              |
| Image defaults                                      | A MONOCHROME1 image starts inverted. An image without a window starts at its pixel range, not at 0 to 255                                                                                                                                 | Whether the application sets its own window or invert on top. See [Image defaults](./2-rendering-changes.md#image-defaults)                                                     |
| A display area of `type: 'SCALE'`                   | A scale of 1 is the fit of the picture. On a legacy viewport 1 meant one image pixel on one screen pixel                                                                                                                                  | The scale that gives the size the application wants                                                                                                                             |
| Listeners of a new image and of `CAMERA_MODIFIED`   | `NEW_IMAGE` replaces `STACK_NEW_IMAGE` and `VOLUME_NEW_IMAGE` and has no `image` for a volume. `CAMERA_MODIFIED` fires on each new image of a stack                                                                                       | Whether one listener serves stacks and volumes, and what each listener does in each mode                                                                                        |
| A viewport on the CPU                               | CPU and GPU support VOI LUT Sequences. The area around the image has the viewport background colour.                                                                                                                                      | Check `getVOILUTState()` and the [rendering changes](./2-rendering-changes.md#a-viewport-on-the-cpu-shows-the-gpu-picture).                                                     |
| The crosshair                                       | `CrosshairsTool` keeps the `blendMode` that the appearance of a display set names. The legacy tool replaced it with `slabThicknessBlendMode`                                                                                              | The blend mode of a slab. Or use `WorldCrosshairTool` with `SliceIntersectionTool`                                                                                              |
| `ViewportType.PERSPECTIVE`                          | The legacy type drew a thin slab of the volume. A 3D viewport with `parallelProjection: false` draws the volume in 3D                                                                                                                     | What the screen shows                                                                                                                                                           |
| The zoom and the pan of a video and an ECG viewport | `getPan()` gives canvas pixels from the fit. The legacy viewport gave world units, and the legacy video viewport did not zoom                                                                                                             | What code that stores a pan does with stored values                                                                                                                             |
| The pan of a whole slide viewport                   | It is measured from the centre of the slide. The legacy `getPan()` measured from the view at mount, and `setPan(pan, true)` stored a new origin                                                                                           | What code that stores a pan does with stored values                                                                                                                             |
| The zoom of a 3D viewport                           | `getZoom()` and `viewportProjection` measure it against the fit for the view plane normal of the camera now at rotation 0; a rotation keeps it. The legacy `getZoom()` measured against the camera of the last reset                      | What code that stores or compares a zoom does                                                                                                                                   |
| Playback of a video                                 | `setPlaybackRate()` does not start or pause playback                                                                                                                                                                                      | Where the application calls `play()` and `pause()`                                                                                                                              |
| World points of a whole slide viewport              | World points follow the coordinate system of the slide, and the rotation is in degrees. Points saved from a next whole slide viewport of 5.x show shifted                                                                                 | What happens to saved points and rotations                                                                                                                                      |
| The trace layout of an ECG                          | The legacy viewport drew twelve rows of one lead. The next viewport picks a layout by the record                                                                                                                                          | Which `traceLayout` the application sets                                                                                                                                        |
| Which segments an edit may overwrite                | Brushes, predictions and your own edits share one rule. With the default `'all'` a new prediction also takes voxels from other segments, which AI masks of 5.x left alone                                                                 | `segmentation.overwriteMode`: `'all'`, `'visible'` or `'none'`. Or `overwriteMode` for one call. See [edit a segment](./6-display-layer.md#edit-a-segment-from-the-application) |
| The Reset button of a volume pane                   | `resetViewState()` keeps the slice. The 5.x `resetCamera()` also went to the middle slice                                                                                                                                                 | Stay on the slice, or go to the middle too                                                                                                                                      |
| A 4D series or a 4D NIfTI file                      | The 3D scheme refuses the images of several phases. NIfTI gave only the first volume before                                                                                                                                               | Show all phases with the 4D scheme, or only one                                                                                                                                 |
| Saved segment volumes, SUV peaks and lengths        | Volumes follow the real slice positions, and lengths without a pixel spacing are in px                                                                                                                                                    | Measure saved findings again, or keep the stored numbers and say so                                                                                                             |
| Outlines exported from a mask                       | They go around the voxels, half a voxel larger on each side than in 5.x                                                                                                                                                                   | Tell the receivers of RTSTRUCT files                                                                                                                                            |
| Stored windows of slides and videos                 | `lower` is black and `upper` is white. 5.x had it the wrong way round                                                                                                                                                                     | Drop the stored windows, or convert them                                                                                                                                        |

Rows that say "Differs" in [the map](./3-api-map.md) and are not in this table
change an answer in a way that has one right fix. The row gives it.

## Report the result

Follow the [agent instructions](./index.md#verify-the-viewer) to
verify each screen. Check the [API map](./3-api-map.md) for changed
defaults and distinguish deprecated names from removed calls. Do not use
private imports, casts or tests for removed members to keep a legacy path
alive. After each step, run the relevant checks and explain any remaining
matches, including unchanged APIs, comments and project-specific names.

Report the files changed, test results, unresolved calls and any product
decisions still needed. Ask before changing a workflow or tuning appearance
to hide a visual difference.
