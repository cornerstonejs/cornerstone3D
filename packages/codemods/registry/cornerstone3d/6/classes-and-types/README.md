# Cornerstone3D 6.0 Classes and Types Migration

Rewrites the viewport classes and TypeScript types that Cornerstone3D 6.0
removes or renames. Step 2 of the
[upgrade](https://www.cornerstonejs.org/docs/migration-guides/6x/for-agents/upgrade-step-by-step#step-2-class-checks-and-typescript-types).

## Usage

[Install the versioned runner](../README.md#usage). Review the report, then
repeat without `--dry-run` to write the changes.

```sh
./node_modules/.bin/cornerstone-migrate --steps classes-and-types --dry-run --json preview.json src
```

## Changes

- `Types.IStackViewport`, `Types.IVolumeViewport` and
  `Types.IBaseVolumeViewport` become `PlanarViewport`;
  `Types.IVideoViewport`, `Types.IWSIViewport` and `Types.IECGViewport`
  become `VideoViewport`, `WSIViewport` and `ECGViewport`. The class comes in
  as a type import of `@cornerstonejs/core`. The step drops a named
  `Types` import, including an alias, when it replaces every use of that
  binding. Other uses such as `Types.Point2` and re-exports keep the import.
- `Types.IVolumeViewport`, `Types.IBaseVolumeViewport` and
  `BaseVolumeViewport` become `VolumeViewport3D` where the file shows a 3D
  viewport: every viewport input with the id of the `getViewport` call (the
  same string, or the same `const`) has the type `VOLUME_3D`, as a member
  of the core `Enums.ViewportType` or the string `'volume3d'`, and one of
  them is given to the engine of the call (`enableElement(input)`, or
  `setViewports` of an array literal that holds it, also through a `const`;
  the same engine is the same binding, or `new RenderingEngine(id)` and
  `getRenderingEngine(id)` with the same id, also through a `let` whose
  every value is that engine), or the node runs only when the type of that
  viewport equals `VOLUME_3D` (an enclosing `if`, `else` or `case` of the
  same function that compares
  `<viewport>.type`, or a `const` that holds it such as
  `const { type } = viewport`, where `<viewport>` is the binding that the
  cast casts; without a negation or `||`, and a `case` that no case falls
  into), or the type types a parameter of a function that each call of the
  file passes a viewport that the file types as 3D (a cast or a
  `getViewport<T>` of a 3D class, `LegacyVolumeViewport3D`, or an
  `IVolumeViewport` that these rules make 3D, also through a `const`).
  Applications cast 3D viewports to `IVolumeViewport` in 5.x. Where a
  test of `VOLUME_3D` encloses the node and decides nothing (a test of
  another value such as a parameter `type` or a `cardType`, of a shadowing
  name, or outside the function of the node), the type stays and is
  reported. An input counts with its last `viewportId` and `type` entries
  (`['type']` too). An input given to an engine of another string id
  (`new RenderingEngine('a')` against `getRenderingEngine('b')`) does not
  count: viewport ids belong to one engine. A cast of an object literal
  takes the family of the last `type` entry of the object, when no spread
  or computed key after it can replace it:
  `{ ...base, type: Enums.ViewportType.VOLUME_3D } as Types.IVolumeViewport`
  becomes `VolumeViewport3D`.
- A cast of `getViewport` on a typed rendering engine becomes its type
  argument: `renderingEngine.getViewport(id) as Types.IStackViewport` becomes
  `renderingEngine.getViewport<PlanarViewport>(id)`. On an untyped engine the
  cast stays, with the class.
- `Types.IGenericViewport` becomes `Types.IViewport`.
- The legacy classes `StackViewport`, `VolumeViewport` and
  `BaseVolumeViewport` become `PlanarViewport` in a type, and `Viewport`
  becomes `BaseViewport`.
- `GenericVolumeViewport3D`, `VideoGenericViewport`, `WSIGenericViewport`,
  `ECGGenericViewport` and the legacy `LegacyVolumeViewport3D` become
  `VolumeViewport3D`, `VideoViewport`, `WSIViewport` and `ECGViewport`, in
  the import and in every use. A shorthand property and an export keep their
  public name (`{ GenericVolumeViewport3D: VolumeViewport3D }`,
  `export { VolumeViewport3D as GenericVolumeViewport3D }`), and so does a
  re-export of the core.

## Reported

- Manual: `x instanceof StackViewport`, `VolumeViewport` and
  `BaseVolumeViewport`. In 5.x the test told a stack from a volume; a 6.0
  planar viewport decides by itself whether it draws the images or their
  volume, the picture is the same, and it has no public mode to test in
  its place
  (`instanceof StackViewport: a 6.0 planar viewport draws the images or their volume as it decides, ...`).
  Delete the test where both branches work on a planar viewport, test
  `viewport.type === Enums.ViewportType.PLANAR` for the family, or read
  `viewport.getRenderPlan()` where the application shows how the viewport
  draws. The test and the import of the class stay.
- Review: two operands that a class rename makes the same expression
  (`VolumeViewport3D: two operands of one || are the same now, read what each tested in 5.x`,
  at the line of the second one): in a chain of `||` or of `&&`, as `case`
  labels of one `switch`, or as entries of an array literal used with
  `includes`, directly or through a `const`.
  `viewport instanceof VolumeViewport3D || viewport instanceof GenericVolumeViewport3D`
  told a legacy viewport from a next one in 5.x and is one test after the
  rename: delete one operand, or the branch for the legacy viewport. Of two
  equal `case` labels only the first runs. Operands are compared without
  comments, casts and white space, so two casts of one value
  (`(viewport as Types.IStackViewport).id || (viewport as Types.IVolumeViewport).id`)
  have no entry.
- Manual: a legacy class used as a value
  (`new StackViewport(...)`, a shorthand property, an export or a re-export
  of the core; its import stays), a class in brackets on the core namespace
  (`cs['StackViewport']`), an `IVolumeViewport` under a test of
  `VOLUME_3D` that does not show the family, the type of a type predicate
  (`viewport is Types.IVolumeViewport`) whose function names `VOLUME_3D` in
  its body (the body decides when it holds, and a 3D viewport is a
  `VolumeViewport3D`), a cast of an object that names `VOLUME_3D` in
  another place than a last `type` entry, an `IVolumeViewport` whose
  viewport inputs give `VOLUME_3D` and another type, or a type that only
  the running code resolves (`type: flag ? VOLUME_3D : PLANAR`, a name, a
  call, or a `viewportId` or `type` that a spread, a computed key such as
  `[key]: value` or a getter after it can replace, or a type that a spread
  can give: `{ ...base, viewportId }`), a parameter that the file passes a
  3D viewport and another value
  (`the file passes a 3D viewport to this parameter and another value too: type it PlanarViewport | VolumeViewport3D, or split the function`),
  an `IVolumeViewport` whose
  `VOLUME_3D` input is not shown on the engine of the call (another engine
  binding, an input from a helper or `push`, `this.renderingEngine`), the
  removed `Types.*ViewportProperties`, `Types.IVolumeInput`,
  `Types.VolumeInputCallback`, `Types.SetAspectRatioOptions` and
  `Types.ImageSetOptions`, and a removed `Types` name (`IStackViewport`
  and its kin, and the removed names above) that a file imports or
  re-exports from the subpath `@cornerstonejs/core/types`, such as
  `import { IStackViewport } from '@cornerstonejs/core/types'` (reported by
  its `Types` name: the rewrites read `Types.X` only). The last step,
  `api-names`, reports `utilities.isGenericViewport(...)` and
  `IGenericViewport` from the subpath.
- Manual, at line 1: `the file was not analysed:` with the reason, for a
  file whose names cannot be looked up (the tool cannot read it, or a name
  is declared twice in one scope). The file stays as it is. See the README
  of `@cornerstonejs/cornerstone3d-6`.

## Development

From `packages/codemods`:

```sh
yarn test
pnpm --filter @cornerstonejs/codemods exec codemod workflow validate -w registry/cornerstone3d/6/classes-and-types
```

The fixtures of `.ts` files are in `tests/typescript` (parsed as TypeScript,
so `<Type>value` casts parse), the others in `tests/tsx`. Each
`metrics.json` holds the sites that a fixture reports.
