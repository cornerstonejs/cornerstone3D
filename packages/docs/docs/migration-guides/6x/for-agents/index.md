---
id: index
title: For agents
summary: Run all eight codemods on a 5.x application, resolve review and manual entries, and check the result against the original viewer.
---

# For agents

Upgrade one Cornerstone3D 5.x application to 6.0. Preserve its workflows,
including stored measurements, segmentation edits and exports. Use the
[guide for humans](../for-humans/index.md) to discuss any changes to those workflows.
A coding agent can read this guide as [plain Markdown](pathname:///docs/llm/migration-guides/6x/for-agents/index.md).

## Record a 5.x baseline

1. Identify the application's package manager, workspaces, source roots and
   installed `@cornerstonejs` packages. Save a clean starting point. Preserve
   unrelated changes.
2. Run the existing type check, build and viewer tests. Record any existing
   failures. Capture a representative study at a known slice, zoom, window
   and phase. Save the expected measurement count, the values with their
   units, segment volumes and an exported mask.
3. Identify how the app selects an edit target, which series share measurements
   and what its hide, remove and close commands do. Follow existing product
   decisions. Ask the owner if the answer would change a workflow.

## Preview all eight codemods

Run these commands in the application root. They use npm. Keep the existing
package manager if the project uses another one. The range selects an
available 6.0 build. Keep the lockfile to repeat that exact run. npm can
keep the range in `package.json` even with `--save-exact`. If the project
has chosen an exact 6.0 version, substitute it for `~6.0.0-0`.

```sh
npm install --save-dev --save-exact '@cornerstonejs/codemods@~6.0.0-0'
./node_modules/.bin/cornerstone-migrate --dry-run --json preview.json --diff preview.patch src
```

Substitute your actual source roots for `src`, such as `apps/viewer/src packages/ui/src`.
Keep reports outside those roots. Omit `--steps` so the installed runner runs
the complete workflow in this order.

1. `settings` removes obsolete switches and translates CPU settings.
2. `viewport-types` maps stack and orthographic inputs to `PLANAR`.
3. `classes-and-types` updates class names and TypeScript types.
4. `events` updates event names and types and flags listeners to review.
5. `display-sets` converts supported data loading calls to registrations and mounts.
6. `viewport-members` updates calls for navigation, framing and image appearance.
7. `tools` moves supported imports and reports removed helpers.
8. `api-names` handles remaining names and flags display and editing decisions.

These are step names inside **one package**. The [coverage table](./3-api-map.md#what-the-codemods-handle)
shows what each step can change and what to verify. Use the API map to
answer questions from the report. Do not apply each row as another edit.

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

### Vue and Svelte files

Pass a `.vue` component or the directory containing it to `cornerstone-migrate`.
It migrates each inline `<script>` and `<script setup>` block as a separate file
in its declared language (JavaScript by default). The patch and final line numbers
refer to the component. Check references across blocks and in templates by hand.
Templates, styles and custom blocks stay unchanged. For `<script src="…">`,
include the external file in the migration targets.

The runner skips `.svelte` files. Find them with
`rg -l "@cornerstonejs" -g "*.svelte" src` and migrate them with the [API map](./3-api-map.md).

## Choose the reference for the task

- [Upgrade checklist](./4-upgrade-step-by-step.md) — Work through the
  features the application uses, including its direct dependencies.
- [Viewport migration](./1-next-viewports-only.md) — Check ownership of
  display sets, mount options, saved layouts and event listeners.
- [Rendering changes](./2-rendering-changes.md) — Compare the same plane,
  window, projection and phase before accepting a visual difference.
- [Display and editing](./6-display-layer.md) — Choose scope, eye, style,
  selection, locks, segment edits, preview and undo.
- [Two-viewport example](./5-two-viewport-example.md) — Check local
  visibility and edit targets independently in two panes.
- [Viewer integration](./7-display-migration.md) — Trace panels, imports,
  exports, conversions, units and cleanup through the new API.

## Read the report

Read `preview.patch`. In `preview.json` check `steps`, `summary.totals`
and every entry in `entries`. This command prints the decisions with their
locations.

```sh
node - <<'JS'
const { steps, summary, entries } = require('./preview.json');
console.log(steps, summary.totals);
for (const e of entries) {
  if (e.metric === 'cornerstone3d-6-rewritten') continue;
  const line = e.location === 'final' ? e.line : e.inputLine;
  console.log(e.file, line, e.location, e.step, e.metric, e.rule, e.snippet);
}
JS
```

- `cornerstone3d-6-rewritten` records an automatic edit. Inspect its diff.
  Some steps only report changed lines, so the total can say `rewritten 0` after an edit.
- `cornerstone3d-6-review` marks an edit that needs a behavior check.
  For example, registering a segmentation can replace a call that used to
  attach it to a specific viewport. Verify which panes should show it.
- `cornerstone3d-6-manual` marks code the tool left for you. Look up the
  call in the [5.x API map](./3-api-map.md). If a file could not be
  analyzed, fix the parse problem and rerun the preview or migrate it by hand.

`final` points to the proposed output. `step-input` points to the input
of that particular step. Use its snippet to locate the call after other
steps have moved it. If analysis fails or you change the inputs, repeat
the preview before applying.

## Apply the changes

Use the same executable, flags and source roots as the preview, omitting
`--dry-run`. Keep separate copies of the applied report and patch.

```sh
./node_modules/.bin/cornerstone-migrate --json applied.json --diff applied.patch src
```

1. Compare the applied patch with the preview. Keep the working tree under
   review. Upgrade the app's Cornerstone runtime packages together to the
   selected 6.0 version and update the existing lockfile. Check any
   [direct rendering and adapter dependencies](./4-upgrade-step-by-step.md#direct-rendering-and-adapter-dependencies).
2. Resolve every manual item and check every review item. Use public types.
   Avoid private imports, compatibility casts and switching on an internal
   renderer. Register each [display set](./1-next-viewports-only.md#a-display-set-is-registered-once)
   once and await its mount.
3. Migrate [panel, import and export actions](./7-display-migration.md).
   A study export queries stored records. A viewport panel lists eligible
   records. Replacing both with a visibility check can drop hidden measurements.
4. Check the [two-viewport example](./5-two-viewport-example.md) and
   [display reference](./6-display-layer.md) if the app shares findings
   across panes. Keep user deletion separate from study teardown.
5. Repeat the dry run with new report filenames. Investigate unexpected edits
   and account for remaining entries, including valid 6.0 calls. Never apply
   the same patch twice.

## Verify the viewer

Run the project's type checks, build and tests. Replay the baseline cases
with the same studies and compare the results. Check the workflows the
application supports.

- **Images** — Open the acquired plane, scroll, reconstruct another plane,
  then pan, zoom and reset. Check orientation, the visible slice, window and
  opacity. Review [rendering changes](./2-rendering-changes.md) for differences.
- **PET/CT and 4D** — Draw a CT Length. Check CT, PET and fusion against the
  intended [scope](./6-display-layer.md#choose-what-travels-between-panes).
  Show two different phases, scroll one and verify the other stays put. Open
  a 4D series and a 4D NIfTI file if the application supports them. A [3D
  volume refuses several
  phases](./2-rendering-changes.md#images-decide-whether-a-volume-is-3d-or-4d).
- **Slow images** — Hold back an image and scroll. The overlay, the findings
  and the linked panes should belong to the [picture on
  screen](./2-rendering-changes.md#the-image-on-display-and-the-image-that-was-asked-for).
  Close a study while it opens.
- **Masks** — Choose the edit target, hide another mask and brush from the
  orthogonal view. Verify position, protected edits, preview, accept,
  reject, undo and redo. Paint, add a prediction, correct it and accept it,
  then [undo to the start and redo to the
  end](./6-display-layer.md#undo-and-redo). Put a segment inside another one
  with each `overwriteMode` that the application uses. Close and reopen the
  study.
- **Records** — Export a hidden measurement and a contour with a hole.
  Reimport both. Verify the record count, the hole and its area.
- **Numbers** — Compare lengths, SUV values and segment volumes with the
  baseline. Some [differ on
  purpose](./7-display-migration.md#check-units-and-segment-statistics).
- **Devices** — Check mouse and keyboard on desktop. On supported phones,
  check pinch, scroll, brush and redraw after a background and resume.
  Distinguish physical devices from emulators in the report. Open `/debug`
  of the docs site on each device and attach its Markdown report: WebGL
  limits, texture formats, decoding, draws against a CPU reference, speed.

Report the package versions, commands, source roots, edits, unresolved
decisions, tests and any differences from the 5.x baseline. Say what you
could not exercise.
