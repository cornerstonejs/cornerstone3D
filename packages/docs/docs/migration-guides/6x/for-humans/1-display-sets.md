---
id: display-sets
title: Display sets
summary: Why 6.0 viewports mount display sets instead of image ids, and how split rules run before any viewport opens.
---

# Display sets

In 6.0 every viewport mounts **display sets**, not raw lists of image ids. You
register a display set once under an id, and any viewport mounts that id.

![A series of axial images and a scout is split into two display sets. The scout keeps the series id and the axial images get series:1. Two viewports mount series:1, one in the acquisition plane and one sagittal. A third mounts series.](./diagrams/display-sets.svg)

## One series can produce several display sets

A display set is a group of images meant to be viewed together. Often that is a
whole series, but not always. Cornerstone's built-in split rules run on the
study's metadata before any viewport opens and separate, for example:

- scout images from a CT, MR, or PT series so the remaining images form a clean
  volume;
- diffusion MR images that lack a b-value from the rest of the series;
- individual views of a mammography series into separate display sets.

## Why viewports mount display set ids

When a viewport only received an array of image ids or a volume id, it lost
track of which display set those images belonged to. Keeping the `displaySetId`
on the viewport solves four things with one identifier:

- **Measurement scope.** Every annotation records the display set it was drawn
  on and appears by default in viewports showing that display set.
- **Per-layer appearance.** `viewport.setDisplaySetAppearance(displaySetId, …)`
  replaces 5.x `setProperties` and adjusts one layer in one viewport (such as
  the PET window in a PET/CT fusion) without affecting other layers.
- **Viewport queries.** `getDisplaySets()`, `getSourceDisplaySetId()`, view
  references, and `getDisplaySetIdForVolumeId()` all speak in display set ids.
- **One id for images and reformats.** A planar viewport renders the acquired
  images or cuts any reformat plane under the same `displaySetId`.

```ts
// Register images once under an application-chosen id
displaySetRegistry.add('ct', { imageIds });

// Mount the display set in a viewport by its id
await viewport.setDisplaySets({ displaySetId: 'ct' });
```

## Split, register, and mount

`displaySetRegistry` in `@cornerstonejs/metadata` (also exported from
`@cornerstonejs/core`) is the single store every viewport reads.

[Display Sets](../../../concepts/cornerstone-metadata/display-sets.md#the-split--create--consume-pipeline)
has `getNaturalizedInstance` and the whole function.

```ts
// Group series instances using the default split rules
splitImageIdsBySplitRules(imageIds, {
  getNaturalizedInstance,
  splitRules: compiledDisplaySetRules,
});

// Build one display set per group with unique sibling ids
createDisplaySetFromGroup(group, { splitNumber });

// Register the display set under its displaySetId
registerDisplaySetMetadata([], displaySet);

// Mount the registered display set in a viewport
await viewport.setDisplaySets({
  displaySetId: displaySet.displaySetId,
});
```

The first group keeps the series UID as its id (for example, a CT scout whose
rule runs first); subsequent groups receive `:1`, `:2`, and so on via
`splitNumber`. Three habits keep ids predictable:

- **Register explicitly.** Splitting does not register anything; register every
  display set a viewport will mount.
- **Mount by `displaySetId`, not `imageId`.** `registerDisplaySetMetadata` also
  indexes metadata by image id for lookup, but viewports mount display set ids.
- **Persist `displaySet.splitKey` in saved layouts.** Group numbers can shift if
  new instances arrive; `splitKey` stays stable.

## What still takes an image

`setStack`, `setVolumes`, and `addVolumes` are removed along with the legacy
stack and volume viewports. Image ids live inside display sets, with three
narrow exceptions:

- `addImages` draws extra overlay images (such as a slice labelmap) over an
  already mounted display set;
- `renderImageObject(image)` displays a single image object directly;
- video and ECG viewports accept an image id directly when nothing is registered
  under that id.

Video, whole slide, ECG, and 3D viewports all mount display sets through the
same registry.
