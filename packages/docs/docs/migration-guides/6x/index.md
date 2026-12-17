---
id: index
title: Upgrade from 5.x to 6.0
summary: Choose the illustrated overview or the agent instructions. Preview and run the eight Cornerstone3D codemods in order.
---

# Upgrade from 5.x to 6.0

- **[For humans](./for-humans.md)** · See how one viewport handles acquired and
  reconstructed images, how PET/CT and 4D use less texture memory, and
  which findings appear together. Explore mask editing and mobile checks.
- **[For agents](./for-agents.md)** · Run the migration, resolve the report
  and verify a viewer. You can also give a coding agent the
  [plain Markdown guide](pathname:///docs/llm/migration-guides/6x/for-agents.md).

## Run the codemods

Run **one command for all eight steps**. Start at the root of your 5.x
application with a clean working tree. Replace `src` with the folder or
folders that contain your viewer code. The first command installs and pins
the newest available 6.0 migration tool. The second previews its edits and
leaves your source files untouched.

```sh
npm install --save-dev --save-exact '@cornerstonejs/codemods@~6.0.0-0'
./node_modules/.bin/cornerstone-migrate --dry-run --json preview.json --diff preview.patch src
```

Read `preview.patch` and the `review` and `manual` entries in
`preview.json`. Once you have checked those decisions, apply the same steps
with the same installed tool.

```sh
./node_modules/.bin/cornerstone-migrate --json applied.json --diff applied.patch src
```

**An applied patch is only part of the upgrade.** Finish the
[manual changes and viewer checks](./for-agents.md#verify-the-viewer)
before shipping. The codemods edit source code. You still need to upgrade
the Cornerstone packages your app uses.

## What runs, in order

1. `settings` removes obsolete rendering switches.
2. `viewport-types` maps stack and orthographic inputs to a planar viewport.
3. `classes-and-types` updates class checks and TypeScript types.
4. `events` migrates event names and payload types.
5. `display-sets` converts supported data loading calls to registered display sets.
6. `viewport-members` migrates calls that control the view and image appearance.
7. `tools` updates tool imports and reports removed tools.
8. `api-names` updates remaining names and flags display and editing decisions.

The [agent instructions](./for-agents.md) explain how to read the report.
Use the [5.x API map](./3-api-map.md) to look up a single call.
