# Cornerstone3D Codemods

## Upgrade from 5.x to 6.0

Install `@cornerstonejs/codemods` in the 5.x application. The package pins
all eight steps and the runner together. Start with a clean working tree,
use the package manager of the application and keep its lockfile.
For an app targeting an exact 6.0 build, use that same version here.

```sh
npm install --save-dev --save-exact '@cornerstonejs/codemods@~6.0.0-0'
./node_modules/.bin/cornerstone-migrate --dry-run --json preview.json --diff preview.patch src
```

Read the proposed patch and the manual and review entries. To apply the
same steps, run the installed executable again without `--dry-run`.

```sh
./node_modules/.bin/cornerstone-migrate --json applied.json --diff applied.patch src
```

The runner reads `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.jsx`, `.mjs` and `.cjs`
files. In Vue components it migrates inline `<script>` and `<script setup>`
blocks independently and keeps templates and styles intact. Include external
scripts in the targets too. See [Vue and Svelte files](https://www.cornerstonejs.org/docs/migration-guides/6x/for-agents#vue-and-svelte-files).

Reports should live outside the source directory. Each JSON `entries` row
contains a rule, step, metric, snippet and location. For `location: 'final'`,
look at `target` and `line` in the proposed output. For `'step-input'`, use
the snippet and `inputLine` in the input to that step. Earlier edits can shift
lines. Save `--work` in an empty directory when troubleshooting. If analysis
is missing or unreadable, the runner fails before writing sources.

See [the rules](registry/cornerstone3d/6/README.md) and two small
applications: [a viewer](test/viewer), and
[an editor](test/editor) with calls of 5.x and of the 6.0 betas. In each,
compare `before.ts`, `automatic.ts` and `after.ts`. Applications make the
choices in the final file. Run your type checker and verify Reset,
visibility, editing, Undo and export in a real viewer.

From a 6.0 beta, run the same command. In code that is up to date, two
rewrites can still show, and neither needs an edit. `viewport.isInAcquisitionPlane()`
becomes `utilities.isInAcquisitionPlane(viewport)`, which calls it. A listener
for `IMAGE_LOAD_ERROR` becomes one for `IMAGE_LOAD_FAILED`, which fires for the
images of a volume too. If the file had both, delete one line: the second
registration of a function has no effect. A second run changes nothing in the
output of the first.

For earlier 5.x upgrades, the separate registry packages below remain
available. Run those with an installed Codemod CLI.

```sh
codemod @cornerstonejs/cornerstone3d-5
codemod @cornerstonejs/cornerstone3d-5-generic-viewport
```

### React and Next.js example projects

The [Vite React example](https://github.com/cornerstonejs/vite-react-cornerstone3d)
and [Next.js example](https://github.com/cornerstonejs/nextjs-cornerstone3d)
use older 2.x viewers. For those projects, use `--example-project` with one
project root and the full workflow. This option requires `"private": true` in
`package.json` and updates the dependency versions there. Run the CLI
through npm exec so an old dependency conflict
in the example cannot prevent the migration from starting.

```sh
npm exec --yes --package='@cornerstonejs/codemods@~6.0.0-0' -- cornerstone-migrate --example-project --dry-run --diff ../preview.patch --json ../preview.json .
```

Review the patch, including the dependency and public data URL changes.
Use the same codemods version to apply it. The CLI leaves installation
and lockfile updates to the project's package manager.

```sh
npm exec --yes --package='@cornerstonejs/codemods@~6.0.0-0' -- cornerstone-migrate --example-project --diff ../applied.patch --json ../applied.json .
npm install
npm run lint
npm run build
npm run dev
```

- **React** — Open `/` for DICOM and `/?nifti` for the previously commented
  NIfTI viewer. The migration updates the two retired public sample URLs,
  keeps the first NIfTI time point and removes an unused Rollup 2 plugin
  from the Rollup 4 example.
- **Next.js** — Open `/` before `/polyseg` and also try loading `/polyseg`
  directly. Both entry points initialize PolySeg. Paint on each plane,
  convert to a surface, switch routes and reopen the viewer. The migration
  shares identical public series requests across the two pages and releases
  the viewer and mask on unmount.

The option scans `src` for Vite and the existing `app`, `lib` and `src`
directories for Next.js. It aligns the example's Cornerstone runtime packages
with the installed codemods version. It leaves React, Next.js, Vite and their
bundler settings in place. Existing effects with cleanup, partial labelmap
maps, custom tool initialization and visible 3D anatomy need separate review.
The regular source migration leaves manifests and sample URLs unchanged.

## Registry Packages

This workspace currently includes:

- `@cornerstonejs/cornerstone3d-5`: runs all available Cornerstone3D v5
  migration packages in the recommended order.
- `@cornerstonejs/cornerstone3d-5-generic-viewport`: migrates removed
  RenderingEngine viewport accessor APIs.

The Generic Viewport migration changes:

- `getStackViewports()` -> `getViewports().filter(utilities.viewportSupportsStackCompatibility)`
- `getVolumeViewports()` -> `getViewports().filter(utilities.viewportSupportsVolumeCompatibility)`
- `getStackViewport(id)` -> `getViewport(id)`

For simple variable declarations, `getStackViewport(id)` also adds a runtime
capability guard.

- `@cornerstonejs/cornerstone3d-6`: runs the eight Cornerstone3D 6.0
  migration packages in the recommended order: `-settings`,
  `-viewport-types`, `-classes-and-types`, `-events`, `-display-sets`,
  `-viewport-members`, `-tools` and `-api-names` (each under
  `@cornerstonejs/cornerstone3d-6-`). The last step covers
  [measurements, segmentations and display](./registry/cornerstone3d/6/api-names/README.md#measurements-segmentations-and-display).
  Each published step keeps its own `scripts/lib.ts`.
  Run `pnpm run validate:registry` to check those copies.

Check helpers that wrap a viewport and the code that calls them.
Use `context.forViewport(viewport)` for pane controls. Set visibility
and style for one item through `item.display.forViewport(viewport)`.
When a pane has several eligible segmentations, select the brush target
with `context.forViewport(viewport).configure({ activeSegmentationId })`.
A pane initially selects its sole eligible segmentation.

See [Measure](#measure) to check the remaining migration work on a copy
of an OHIF checkout.

## Development

Validate all registry packages and run fixture tests:

```sh
cd packages/codemods
pnpm run validate
```

Validate only registry workflow metadata:

```sh
cd packages/codemods
pnpm run validate:registry
```

Check the API map against the steps (`validate` runs it too):

```sh
cd packages/codemods
pnpm run validate:api-map
```

`scripts/check-api-map.mjs` reads the code of the Legacy cell of each
`Replaced` or `Removed` row of
`packages/docs/docs/migration-guides/6x/for-agents/3-api-map.md` that is not Private,
and checks that a step names it as a rule does (in quotes, as the key of a
table, in a regular expression of names or at the end of a module path). A
name that no step can reach, such as a member that 6.0 keeps as a deprecated
one or a key that is reported with its call, is listed in `UNREACHABLE` of
the script with the reason. A name in neither place fails the check, with
its line in the map.

Run only the JSSG fixture tests:

```sh
cd packages/codemods
pnpm run test
```

`pnpm run test` runs the fixtures of every registry package. A 6.0 package keeps
the fixtures of `.ts` files in `tests/typescript`, parsed as TypeScript, and
the others in `tests/tsx`; each `metrics.json` holds the sites that a fixture
reports. A package with `scripts/self-test.ts` also runs the fixtures of
`tests/self-test` with it (`-api-names` tests its table engine there on
made-up names).

After the fixtures of a folder, the test runs the package on the `expected`
files of that folder, as inputs: a package changes nothing in its own
output. A fixture that a package does not pass this way would be named in
`idempotencySkips` of `scripts/test-registry-packages.mjs`, with the reason.
None is.

A fixture without a `metrics.json` reports nothing, and the test fails when a
package reports a site in it. After a change that you want, `--update` writes
the `expected` files and the `metrics.json`. Read the difference before you
commit it.

Run the fixtures of one package, or only those whose name holds a filter:

```sh
cd packages/codemods
node scripts/test-registry-packages.mjs --package 6/api-names --filter display-sets
```

`--no-idempotency` leaves out the runs on the `expected` files, and
`--only-idempotency` runs only those.

## Running the local packages on code

`scripts/run-registry.mjs` is the source of `cornerstone-migrate`. It
reads the local steps from `registry/cornerstone3d/6/workflow.yaml` and
runs each on a disposable copy with the installed CLI. Packaged rules can
therefore be tested before registry publication.

```sh
cd packages/codemods
# every step on this repository's examples, without writing anything
node scripts/run-registry.mjs --dry-run ../*/examples
# one step, also on the code blocks of the docs, with the diff
node scripts/run-registry.mjs --dry-run --steps api-names --markdown \
  --diff /tmp/run.diff ../docs/docs/concepts ../docs/docs/tutorials
# every step on an application, written back in place
node scripts/run-registry.mjs /path/to/application/src
```

The steps run on a copy of the targets in a work folder; without
`--dry-run` the changed files are written back at the end. It prints, per
step, the files and lines it changed and the sites it reported; per rule,
the rewritten, manual and review sites; per file, the same. The rewritten
sites of a rule come from the metric `cornerstone3d-6-rewritten`, which the
runner turns on (`--param cornerstone3d-6-rewritten=true`) and which only
`-api-names` fills; for the other steps the changed lines stand for it.
With `--markdown` the `ts`, `tsx`, `js` and `jsx` code blocks of the `.md`
and `.mdx` files are files of their own (`page.md.snippet-3.ts`), and a
changed block goes back into its page. The pages of a `migration-guides`
folder are always left out, also when one is named as a target: their code
shows the old names on purpose (the runner prints how many it left out). `--json` writes every entry, `--steps` takes names separated by
commas, `--registry` another registry folder, `--help` the rest.

## Measure

`scripts/measure-registry.mjs` measures every 6.0 step, in the order of the
workflow, on real code that it copies with `git archive` into a folder
outside the repository (by default in the temporary folder of the system):

```sh
cd packages/codemods
# the example files of a commit of this repository, released 5.29.5 by default
node scripts/measure-registry.mjs --ref 7a6af7983
# all steps on OHIF using 5.x
node scripts/measure-registry.mjs --ohif /path/to/Viewers --ohif-ref 18b95bc298
```

The numbers, as they are counted:

- Sites: on the examples, the matches of the 5.x names that 6.0 removes or
  renames, in six families (viewport types, types and classes, events,
  settings, data calls, members), in every `.ts`, `.tsx` and `.js` file of
  `packages/*/examples`, outside comment lines. Rewritten: the sites of the
  input minus those in the output.
- Rewritten on OHIF: by kind, the matches of each legacy name (such as
  `IStackViewport` or `.setStack(`) on the removed lines of the diff less
  those on its added lines.
- Manual and review: the sites of the metrics, and the files that have one.
- Type errors: the input and the output are type checked against the
  sources of this checkout: the examples in the layout of the repository
  with `utils` linked, OHIF with the `node_modules` folders of the checkout
  linked into the copy. An error of the output is new when the input had no
  error with the same code and message at the same place: the line that
  the output line stood on before the run (lines move by what the hunks of
  the diff above them added or removed), or, for a line that the run
  changed, one of the old lines of its hunk. The path of the checked tree
  in a message counts as the same in both. The new errors of the changed
  files are printed with file and line:
  - on a changed line, an error at a site that a step left and reported (a
    name that the error quotes stood there before the run and a manual or
    review entry of the file names it, as
    `(<PlanarViewport>viewport).setStack(ids)`: the cast was rewritten and
    the `setStack` left with its report), or else a wrong rewrite;
  - off the changed lines (`new errors off changed lines`), for a reader to
    judge, with whether a manual or review entry of a step is on that line
    of the output (the line of an entry is carried from the input of its
    step to the output). A rewrite can give an error on another line, as a
    renamed event gives its untyped listener the type of its detail, and
    a rewritten cast gives the members of the 6.0 class to the lines that
    use the viewport.
    New errors in the files that the run did not change are printed too.
- Wrong: a syntax error that the run made (the TypeScript parser on each
  file), or a new type error on a changed line that is not at a site a step
  left and reported.

It prints the numbers and writes `measure.json` (the numbers, every new
type error and every report entry), `diff.patch` and the logs of the type
checks (`before.tsc.log`, `after.tsc.log`) into the measure folder
(`--work`). `--skip-typecheck` leaves the type checks out.

See [the 5.29.5 and OHIF checks](../docs/docs/migration-guides/6x/for-agents/4-upgrade-step-by-step.md#what-to-expect-from-an-automated-run)
for the exact inputs, commands and downstream diagnostics. An error count
cannot detect a change in runtime behavior.

## Registry Publishing

The npm package `@cornerstonejs/codemods` holds the runner and the eight 6.0
steps, and is released with the other packages. The packages of the Codemod
registry under `packages/codemods/registry` are published on their own:

Publish migration packages before aggregate packages that reference them.

To publish `cornerstone3d/5/generic-viewport`:

```sh
git tag cornerstone3d/5/generic-viewport@v0.1.0
git push origin cornerstone3d/5/generic-viewport@v0.1.0
```

To publish `cornerstone3d/5`:

```sh
git tag cornerstone3d/5@v0.1.0
git push origin cornerstone3d/5@v0.1.0
```

`Publish Codemod Registry Entry` resolves those tags to directories under
`packages/codemods/registry/` and publishes them with
`codemod/publish-action@v1`. `Validate Codemod Registry Entries` checks pull
requests and pushes to `main`.
