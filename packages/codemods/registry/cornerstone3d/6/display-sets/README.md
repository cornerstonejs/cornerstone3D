# Cornerstone3D 6.0 Display Sets Migration

Rewrites the data calls of the legacy viewports to display sets. Step 3 of
the
[upgrade](https://www.cornerstonejs.org/docs/migration-guides/6x/for-agents/upgrade-step-by-step#step-3-the-data).

## Usage

[Install the versioned runner](../README.md#usage). Review the report, then
repeat without `--dry-run` to write the changes.

```sh
./node_modules/.bin/cornerstone-migrate --steps display-sets --dry-run --json preview.json src
```

## Changes

Only on a viewport that the file shows to come from Cornerstone: a call of
`getViewport` on a rendering engine made with `new RenderingEngine` or got
with `getRenderingEngine`, the `viewport` of `getEnabledElement`, a cast or
annotation whose top type is a Cornerstone viewport type, or a `const` (or a
parameter that the file never writes) that holds one of these. A name such
as `viewport` alone, a `let`, a `var` and a container type such as
`History<Types.IViewport>` are reported.

- An awaited `viewport.setStack(imageIds, index)` statement on a
  recognized viewport becomes a registration and a mount.

  ```ts
  const displaySetId = utilities.uuidv4();
  const descriptor = { imageIds };
  displaySetRegistry.add(displaySetId, descriptor);
  try {
    await viewport.setDisplaySets({
      displaySetId,
      options: { initialImageIdIndex: index },
    });
  } catch (error) {
    if (displaySetRegistry.get(displaySetId) === descriptor) {
      displaySetRegistry.remove(displaySetId);
    }
    throw error;
  }
  ```

  **Choose an owner before shipping.** The generated ID keeps two image
  lists distinct even if they start with the same image. The generated
  handler cleans up a failed mount if it still owns the registration.
  For successful mounts, use one stable ID per logical display set. Register
  once, share that ID across viewports, and call
  `displaySetRegistry.remove(displaySetId)` when the last consumer releases
  it. If a newer registration can reuse the ID, check descriptor identity
  as in the handler. The manual report calls out this step. A new ID on
  every refresh with no cleanup would retain descriptors.

  A call without an index mounts without options and shows the first
  image. A
  viewport that is a member chain (`holder.viewport`, `this.viewport`, the
  `viewport` of an enabled element), which can be a getter, is read once
  into a fresh `const` first, and so is a name that a write can change (a
  `let`, a `var`, a written parameter) when an argument is not a name, a
  literal or an array of those: a getter or a call in it can assign the
  name, and the old call had read the viewport before its arguments. An
  image list that is not a name, a literal or an array of those (a property
  read, an index, a call) is read once into a fresh `const` after it, as
  the old call read each once and in that order.

- `viewport.setVolumes([{ volumeId }])` and
  `setVolumesForViewports(renderingEngine, [{ volumeId }], viewportIds)` as
  statements become a registration under the volume id and
  `setDisplaySets({ displaySetId: volumeId })` on each viewport. Nothing
  more is written: a planar viewport decides by itself whether it draws the
  images or their volume, and the picture is the same either way. A
  `setVolumes` on a viewport that is not a name and whose family the file
  does not show is reported. The rewrite is made when the
  function of the call creates that volume with
  `volumeLoader.createAndCacheVolume(volumeId, { imageIds })` in a statement
  that runs before the call on every path: an expression statement or a
  declaration, not a part of a loop or of an `if` (the increment of a `for`
  that its body leaves with `break` never runs). The volume id is a string
  or a `const` (or an unwritten parameter), the same binding at the creation
  and at the call, and `imageIds` is such a name in scope at the call. The
  options of the creation have no computed key (`['imageIds']`, `[key]`)
  and one `imageIds` only: the loader takes the last entry.
- `setVolumesForViewports` looks up and checks every viewport first and
  throws, as 5.x did, before the registration and before any mount when one
  is missing or is not planar or 3D (5.x took only viewports with
  `setVolumes`):

  ```ts
  const viewports = viewportIds.map((viewportId) => {
    const viewport = renderingEngine.getViewport(viewportId);

    if (!viewport) {
      throw new Error(`Viewport with Id ${viewportId} does not exist`);
    }

    if (
      viewport.type !== Enums.ViewportType.PLANAR &&
      viewport.type !== Enums.ViewportType.VOLUME_3D
    ) {
      throw new Error(
        'setVolumesForViewports only supports viewports that implement setVolumes'
      );
    }

    return viewport;
  });

  displaySetRegistry.add(volumeId, {
    imageIds,
    volumeId,
  });

  await Promise.all(
    viewports.map((viewport) =>
      viewport.setDisplaySets({ displaySetId: volumeId })
    )
  );
  ```

  An engine that is not a name is read once into a fresh local, a list of
  viewport ids that is not a name goes in parentheses, and the callback
  names are names that the call does not use.

- `setVideo(imageId, frameNumber)` becomes
  `setDisplaySets({ displaySetId: imageId, options: { frameNumber } })`, and
  `setEcg(imageId)` `setDisplaySets({ displaySetId: imageId })`.
- The step preserves existing waits. It rewrites awaited `setStack`,
  `setVolumes` and `setVolumesForViewports` statements. For `setVideo` and
  `setEcg` it also accepts a returned promise or an arrow expression body.
- The step also recognizes a final render in a single-volume setup. This
  example shows the last two statements of an async function, arrow or method.

  ```ts
  viewport.setVolumes([{ volumeId }]);
  viewport.render();
  ```

  When the volume and image IDs meet the requirements above, the step
  registers the display set and waits for the mount before rendering.
  Both statements must be directly in the function body and use the same
  stable viewport binding. The final render must take no arguments.
  **Review the new wait.** Setup now finishes after the mount and rejects
  if the mount fails. Check how callers handle a view closing during setup.

- The same final-render rule applies to `viewport.setStack(imageIds)`.
  After `const viewport = engine.getViewport(id)` a final `engine.render()`
  also qualifies when the engine binding is stable. The regular workflow
  still reports who owns the stack registration and when to release it.
- Statements that replace the single-statement body of an `if`, an `else`, a
  loop or a `case` go in a block.
- `displaySetRegistry` and `Enums` come from the existing core import, or
  under a fresh alias such as `coreDisplaySetRegistry` when a local name
  hides them at the call. An import with comments is edited in place.

## Reported

- Except for the final render above, the step reports `not awaited` for a
  `setStack`, `setVolumes`, `setVideo` or `setEcg` that the code does not
  wait for. For `setVideo` and `setEcg` this also covers calls under `void`, with
  `.then(...)`, held in a variable or passed as an argument (also to
  `Promise.all`). The 5.x call set part of the view before its
  promise (the image ids and the index of a stack, the image id, frame count
  and source of a video, the image id of an ECG; a volume viewport had a
  camera before its data), so the code after it saw that part. A 6.0
  viewport shows nothing before its mount ends: `await` would change when
  the code after runs, and a mount without `await` would leave that code an
  empty viewport (`stackPrefetch.enable` right after `setStack` finds no
  images). Which one the code needs is for the reader.
- Manual, with the reason: a `setStack` that is not a statement, is an
  optional call (`viewport?.setStack`), has a spread argument, or whose
  viewport is a call; a `setVolumes` input with `callback`, `blendMode`,
  `slabThickness`, `visibility` or `actorUID`, with more volumes, a volume
  id that is not a string or a `const`, or whose image ids are not known (no
  creation of the same volume id on every path before it in its function,
  or options with a computed key or two `imageIds`); a
  `setVolumesForViewports` that is not awaited (5.x gave a promise that the
  code did not wait for, so the code after it ran before the mounts, and
  the new statements would wait for every mount or throw); a data member in
  brackets (`viewport['setStack']`); an `export { ... } from` of a removed
  data function; `addVolumes`, `addVolumesToViewports`,
  `convertStackToVolumeViewport`, `convertVolumeToStackViewport`,
  `removeVolumeActors`, `setWSI`, `setDataIds`, `setDataList`; a data call
  on something that the file does not show to be a Cornerstone viewport
  (by the name of the method); a reference to `setVolumesForViewports` that
  is not a call, such as a shorthand property (its import stays);
  `'setStack' in viewport`, a read such as
  `typeof viewport.setStack === 'function'`, and their kin (false for every
  6.0 viewport).
- A CommonJS module (`require('@cornerstonejs/core')`) gets no `import`: its
  calls are reported.
- Manual, at line 1: `the file was not analysed:` with the reason, for a
  file whose names cannot be looked up (the tool cannot read it, or a name
  is declared twice in one scope). The file stays as it is. See the README
  of `@cornerstonejs/cornerstone3d-6`.

## Development

From `packages/codemods`:

```sh
yarn test
pnpm --filter @cornerstonejs/codemods exec codemod workflow validate -w registry/cornerstone3d/6/display-sets
```

The fixtures of `.ts` files are in `tests/typescript` (parsed as TypeScript),
the others, a JavaScript file too, in `tests/tsx`. Each `metrics.json` holds
the sites that a fixture reports.
