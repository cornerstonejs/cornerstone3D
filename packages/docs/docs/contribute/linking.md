---
id: linking
title: Linking Cornerstone Libraries
summary: Step-by-step guide for linking local Cornerstone libraries with OHIF for development, including troubleshooting tips and workflows for multiple libraries
---

# Linking Cornerstone Libraries with OHIF for Development

Often time you will want to link to a package to Cornerstone3D, this might be
to develop a feature, to debug a bug or for other reasons.

Also, sometimes you may want to link the external packages to include libraries into
your build that are not direct dependencies but are dynamically loaded. See the externals/README.md
file for details.

## pnpm Link

There are various ways to link to a package. The most common way is to use
[`pnpm link`](https://pnpm.io/cli/link).

This guide explains how to link local Cornerstone libraries for development with OHIF.

## Prerequisites

- Local clone of OHIF Viewer
- Local clone of desired Cornerstone libraries (@cornerstonejs/core, @cornerstonejs/tools, etc.)
- pnpm package manager (the version is pinned via `packageManager` in `package.json`, so Corepack picks it up)

## Steps to Link Libraries

1. **Build the Cornerstone Library**

   Navigate to the Cornerstone library directory you want to link (e.g., @cornerstonejs/core)
   and build it in watch mode to ensure the latest changes are available:

   ```bash
   cd packages/core
   pnpm run build:esm:watch
   ```

   This keeps watching for changes, so leave it running.

2. **Link in OHIF**

   In your OHIF project directory, link the library by its path:

   ```bash
   pnpm link <path-to-cornerstone3D>/packages/core
   ```

   Start OHIF:

   ```bash
   pnpm run dev
   ```

## Linking All Packages at Once

To link all of the Cornerstone packages into an OHIF checkout in one go, run the following
from the root of the Cornerstone3D repository:

```bash
node scripts/link-ohif-cornerstone-node-modules.mjs <ohif-dir>
```

This replaces the packages in `<ohif-dir>/node_modules/@cornerstonejs/` with symlinks to
the packages in this repository (this is what the OHIF downstream CI uses). The linked
packages must be built: run `pnpm run build:esm:watch` at the root of this repository, which
builds all of them once and then keeps rebuilding the ones you change (leave it running).
A later `pnpm install` in OHIF can restore the installed packages; run the script again
afterwards. When you are done, run `node scripts/unlink-ohif-cornerstone-node-modules.mjs <ohif-dir>`
to remove the symlinks; it restores the installed packages with `pnpm install --frozen-lockfile`
in OHIF. If that install fails, the script tries again without `--frozen-lockfile`, which can change the
lockfile of OHIF, so check it afterwards.

## Working with Multiple Libraries

You can link multiple Cornerstone libraries simultaneously. For example, to link both core and tools:

```bash
# In cornerstone/packages/core
pnpm run build:esm:watch

# In cornerstone/packages/tools
pnpm run build:esm:watch

# In OHIF
pnpm link <path-to-cornerstone3D>/packages/core
pnpm link <path-to-cornerstone3D>/packages/tools
```

## Verifying the Link

1. Make a visible change in the linked library (e.g., modify a line width in tools)
2. Wait for `pnpm run build:esm:watch` in the library to rebuild it
3. The changes should reflect in OHIF automatically

## Important Notes

- Keep `pnpm run build:esm:watch` running in the Cornerstone library while you make changes
- Due to ESM migration in Cornerstone 3D 2.0, linking process is simpler than before
- Remove links made with `pnpm link` when finished using `pnpm unlink @cornerstonejs/core` (and the other linked packages) in OHIF, which also reinstalls the packages. For the all-packages script, use its unlink script instead (see above)
- `pnpm link` adds a `link:` dependency to OHIF's `package.json`, an `overrides` entry in OHIF's `pnpm-workspace.yaml`, and updates its lockfile. Do not commit these changes in OHIF: run `pnpm unlink @cornerstonejs/core` (and the other linked packages) before committing

## Troubleshooting

If changes aren't reflecting:

1. Ensure the library is rebuilt (`pnpm run build:esm:watch`)
2. Check the console for any linking errors
3. Verify the correct library version is linked using the browser console

## Video Tutorials

<iframe width="560" height="315" src="https://www.youtube.com/embed/IOXQ1od6DZA?si=3QP4rppQgedJn7y8" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>

## Tips

1. `pnpm link` is actually a symlink between packages. If your linking is not working,
   check out the `node_modules` in the OHIF directory to see if the symlink
   has been created (the updated source code - not the dist - is available in the `node_modules`).

2. If your `debugger` is not hitting, you might want to change the `mode` setting
   in the webpack to be `development` instead of `production`. This ensures, minification
   is not applied to the source code.

3. Use a more verbose source map for debugging. You can read more [here](https://webpack.js.org/configuration/devtool/)
