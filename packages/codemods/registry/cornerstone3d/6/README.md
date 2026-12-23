# Cornerstone3D 6.0 Migration

The [5.x to 6.0 guide](https://www.cornerstonejs.org/docs/migration-guides/6x/)
explains the upgrade. The runner applies the steps in order and reports
calls that require a decision. It leaves comments out of the source.

They change code only where the file shows that it is Cornerstone's: a name
bound to an import of `@cornerstonejs/*`, a viewport got from a rendering
engine, an enabled element or a Cornerstone type, a viewport input or a
configuration that reaches a Cornerstone call. A variable named `viewport`
alone puts the site in the report. A CommonJS module gets no `import`.

They rewrite a site only when every input it depends on has a shape they
fully understand, and report it otherwise:

- A receiver or an engine is shown by a `const`, or by a parameter that the
  file never writes, whose value or top type is Cornerstone's. A `let`, a
  `var`, an assignment and a type argument (`History<Types.IViewport>`) show
  nothing. The outermost cast or annotation decides: a viewport cast to a
  type of the application (`viewport as LegacyViewport`, `target as
NativeViewport` where `NativeViewport = Types.IViewport & { ... }`) is
  known by its name only, because that type declares the members; such a
  site is reported with the rule
  `the object has a type of the application, which declares the member: change it there and here`.
- The family of a viewport comes from its type, from the type argument of
  `getViewport<T>`, or from the input that creates it in the same function
  (an object with the same `viewportId` and a `type` or `viewportType` of
  the core `ViewportType`, as `enableElement`, `setViewports` or a helper of
  the application takes it).
- A mount, a type or a family holds only for the same binding in the same
  function: a shadowing name, a closure, or a test of another value (a
  parameter `type`, a `cardType`) proves nothing.
- An argument that a rewrite reads twice is read once into a `const` when it
  is not a name, a literal or an array of those; a spread argument is
  reported.
- A quoted key, a key with a default, a string in brackets and an
  `export { ... } from` name the same member as the plain form: each is
  rewritten or reported.

## Usage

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

Reports should live outside the source directory. Each JSON `entries` row
contains a rule, step, metric, snippet and location. For `location: 'final'`,
look at `target` and `line` in the proposed output. For `'step-input'`, use
the snippet and `inputLine` in the input to that step. Earlier edits can shift
lines. Save `--work` in an empty directory when troubleshooting. If analysis
is missing or unreadable, the runner fails before writing sources.

## The report

The JSON entries distinguish the following metrics. A named rule cannot
guarantee that every call site or effect of a rewrite is covered.

- `cornerstone3d-6-manual`: a site that the codemod did not change. The rule
  says what it is, for example `setVolumes: the input has callback` or
  `ViewportType.PERSPECTIVE`. Look up the name in
  [Every legacy call and what replaces it](https://www.cornerstonejs.org/docs/migration-guides/6x/for-agents/api-map).
- `cornerstone3d-6-review`: a site that the codemod rewrote where the guide
  lists a decision, for example a `STACK_NEW_IMAGE` listener that now hears
  `NEW_IMAGE` for the slices of a volume too, or an `ORTHOGRAPHIC` viewport
  that got the 5.x default orientation `AXIAL` written out.

One review rule changes what a user sees. In 5.x `resetCamera()` moved a
volume viewport to its middle slice, and `resetViewState()` keeps the slice.
Read each entry that starts with `resetViewState:` at your Reset buttons. The
[viewport members](./viewport-members/README.md#review) have the two lines
that go to the middle slice as before.

A few review entries are at code that the codemod left as it is: the name
stays and does something else now, for example `loadStatus.loaded`.

Two review rules are about a rewrite that is right name by name and still
changes what the code says:

- A rule that starts with
  `ViewportType.PLANAR: one function returned STACK and ORTHOGRAPHIC`, at
  the line of the function. It returned `STACK` on one path and
  `ORTHOGRAPHIC` on another, and returns `PLANAR` on both now. Read its
  callers. Where a caller passes the answer to a viewport input, there is
  nothing to do. Where the application stores or compares it to tell a stack
  from a volume, the answer is lost: give the application its own values for
  the shape of its data. A 6.0 planar viewport decides by itself whether it
  draws the images or their volume, and has no public stack or volume mode.
- A rule such as
  `ViewportType.VOLUME_3D: two operands of one || are the same now`, at the
  line of the second operand; also for `&&`, for two `case` labels of one
  `switch`, for two entries of a list used with `includes`, and for a
  renamed class such as `VolumeViewport3D`.
  `type === VOLUME_3D || type === VOLUME_3D_NEXT` is one test after the
  rename. Where the code meant "any 3D viewport", delete one of the two.
  Where it told a legacy viewport from a next one, the test is true for
  every viewport of that type in 6.0: delete the branch for the legacy
  viewport, and read the other tests of that type near it. Of two equal
  `case` labels only the first runs.

## JavaScript files, and a file that is not analysed

To know what a name refers to, the codemods ask the semantic analysis of the
Codemod tool. It reads JSX only in `.jsx` and `.tsx` files. Where it cannot
read a `.js`, `.mjs` or `.cjs` file (JSX is the common reason), the codemods
look the names up themselves on the syntax tree: imports, variables,
parameters, functions, classes and `catch` clauses, each with its scope. Such
a file is rewritten and reported as the same code in a `.jsx` file is.

When the transform can report a file it cannot analyse, the file stays as it is
and has one entry in `cornerstone3d-6-manual`, at line 1. Its rule starts
with `the file was not analysed:` and gives the reason:

- a TypeScript file that the tool cannot read, for example
  ``the file was not analysed: Identifier `x` has already been declared``;
- a JavaScript file with JSX where a name that the codemod looks up is
  declared twice in one scope:
  `the file was not analysed: x is declared twice in one scope`.

The step reports nothing else in that file. Fix the file and run the codemod
again, or do the file by hand with the guide.

## Included Migrations

In the order in which they run:

1. `@cornerstonejs/cornerstone3d-6-settings`: the removed settings
   (`useGenericViewport`, `useCPURendering` and the CPU functions).
2. `@cornerstonejs/cornerstone3d-6-viewport-types`: `STACK`,
   `ORTHOGRAPHIC`, the `_NEXT` names and the `*Next` strings.
3. `@cornerstonejs/cornerstone3d-6-classes-and-types`: the legacy classes,
   `Types.IStackViewport` and its kin, the deprecated class aliases.
4. `@cornerstonejs/cornerstone3d-6-events`: `STACK_NEW_IMAGE`,
   `VOLUME_NEW_IMAGE` and `IMAGE_LOAD_ERROR` with their event types.
5. `@cornerstonejs/cornerstone3d-6-display-sets`: `setStack`, `setVolumes`,
   `setVolumesForViewports`, `setVideo` and `setEcg`.
6. `@cornerstonejs/cornerstone3d-6-viewport-members`: the legacy members with
   a fixed 6.0 call, such as `resetCamera` and `setProperties`. The step for
   the viewport types already renames the reset of a stack.
7. `@cornerstonejs/cornerstone3d-6-tools`: two moved modules of the tools,
   and the removed names of the tools.
8. `@cornerstonejs/cornerstone3d-6-api-names` updates the remaining API
   names, including [viewport display and editing](./api-names/README.md#measurements-segmentations-and-display)
   and [the undo steps of edits](./api-names/README.md#edits-of-segments-and-their-undo-steps).
   Use all eight steps for 5.x applications, including those that already
   use generic viewports, and for applications on a 6.0 beta.

Each package has a README with what it changes and what it reports.

## Publishing

Publish the eight child packages before this aggregate package. The workflow
resolves them from the Codemod registry at runtime.
