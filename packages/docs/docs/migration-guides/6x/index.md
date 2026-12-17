---
id: index
title: Upgrade from 5.x to 6.0
summary: Compare the 5.x and 6.0 APIs or migrate an application with the eight codemods.
---

# Upgrade from 5.x to 6.0

## Choose a guide

- **[For humans](./for-humans/index.md)** — Follow a CT study from its first
  image to a PET/CT comparison. See the **5.x and 6.0 code** for changing
  planes, comparing phases, sharing measurements and editing a mask.
- **[For agents](./for-agents/index.md)** — Preview and apply the codemods,
  resolve the report, then check the viewer against 5.x. Give a coding agent
  the [plain Markdown instructions](pathname:///docs/llm/migration-guides/6x/for-agents/index.md).

## Run the codemods

Run the workflow once for all eight steps. Start in the 5.x application
root with a clean working tree. Replace `src` with the directories that
contain the viewer code. The first command installs the tool. The second
writes a proposed patch and a report, leaving your sources untouched.

```sh
npm install --save-dev --save-exact '@cornerstonejs/codemods@~6.0.0-0'
./node_modules/.bin/cornerstone-migrate --dry-run --json preview.json --diff preview.patch src
```

Keep the lockfile to reuse the resolved version. If your app targets a
specific 6.0 release, replace `~6.0.0-0` with that exact version.

Read `preview.patch` and the `review` and `manual` entries in `preview.json`.
For example, the tool can change a viewport type to `PLANAR`. Your app
still decides whether a saved layout opens on the acquired plane or an
axial reconstruction. Apply the same workflow after checking the proposal.

```sh
./node_modules/.bin/cornerstone-migrate --json applied.json --diff applied.patch src
```

Upgrade your Cornerstone runtime packages together, finish the manual
changes and [verify the viewer](./for-agents/index.md#verify-the-viewer).

## What runs, in order

1. `settings` removes obsolete switches and translates CPU settings.
2. `viewport-types` maps stack and orthographic inputs to `PLANAR`.
3. `classes-and-types` updates class names and TypeScript types.
4. `events` updates event names and types and flags listeners to review.
5. `display-sets` converts supported data loading calls to registrations and mounts.
6. `viewport-members` updates calls for navigation, framing and image appearance.
7. `tools` moves supported imports and reports removed helpers.
8. `api-names` handles remaining names and flags display and editing decisions.

The [codemod coverage guide](./for-agents/3-api-map.md#what-the-codemods-handle)
shows which forms the tool can change. The API map below it is a reference
for individual calls. Start with the report and look up the calls you need.
