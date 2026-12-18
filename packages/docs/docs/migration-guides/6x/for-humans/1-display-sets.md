---
id: display-sets
title: Display sets
summary: Why a viewport in 6.0 mounts a display set instead of a list of image ids, and why the split rules that make display sets run in Cornerstone before any viewport.
---

# Display sets

In 6.0 a viewport shows **display sets**. The application registers the
images of a display set once, under an id, and a viewport mounts that id.
A viewport no longer mounts a list of image ids.

![A series of axial images and a scout is split into two display sets. The scout keeps the series id and the axial images get series:1. Two viewports mount series:1, one in the acquisition plane and one sagittal. A third mounts series.](./diagrams/display-sets.svg)

## A series can hold several display sets

A display set is a group of images that a viewer shows together. Often it
is a whole series, but not always. The default split rules of Cornerstone
make, for example:

- one display set of the scout images of a CT, MR or PT series, so that
  the other images can form a volume;
- two display sets of a diffusion MR series whose last images have no
  b-value;
- one display set per image of a mammography series, one for each view.

[See the default rules split real series](pathname:///live-examples/displaySets.html).

## Why the viewport needs the display set

In 5.x a stack viewport took image ids (`setStack`) and a volume viewport
took volumes (`setVolumes`). The application had already grouped the
images, and the viewport received only the result. At the viewport that
is too late: a list of image ids no longer says which display set it was.

6.0 needs that answer in several places, so a viewport keeps the id of
what it mounts:

- **Where a measurement appears.** A measurement records the display set
  of the viewport it was drawn on. By default it appears in the viewports
  that show the same display set, see [Viewport scope](./5-scope.md). For a
  finding that names only an image or a volume, `displaySetRegistry.findIds`
  gives its display sets.
- **The look of one layer.** `viewport.setDisplaySetAppearance(displaySetId, …)`
  sets the window of the PET in a fusion and leaves the CT alone.
- **What a viewport shows.** `getDisplaySets()`, `getSourceDisplaySetId()`,
  the `displaySetId` of a view reference and `getDisplaySetIdForVolumeId()`
  answer with display set ids.
- **One id for the images and their volume.** A planar viewport draws a
  display set from its images, or cuts a reformat from their volume, under
  the same id. See [Planar viewport](./2-planar-viewport.md).

```ts
// Register the images once, under an id the application chooses
displaySetRegistry.add('ct', { imageIds });

// Mount the display set by its id
await viewport.setDisplaySets({ displaySetId: 'ct' });
```

## Split rules run before any viewport

The rules that split a series read the metadata of all its instances, so
they run when the study loads, long before a viewport opens. They moved
from the application into `@cornerstonejs/metadata` during 5.x. 6.0 adds
the store that every viewport reads.

| Release | What Cornerstone gained                                                                                                                                                                                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.0     | The opt-in generic viewports mount display sets with `setDisplaySets`.                                                                                                                                                                  |
| 5.1     | The split rules: `splitImageIdsBySplitRules`, `groupInstancesBySplitRules`, `createDisplaySetFromGroup` and `registerDisplaySetMetadata`. The stack and volume viewports get `setDisplaySets` too, next to `setStack` and `setVolumes`. |
| 5.14    | Split rules as JSON that an application can share and load.                                                                                                                                                                             |
| 5.18    | The rules as a registry and an order (`displaySetRules`, `displaySetRuleOrder`, `createDisplaySetSplitRules`), optional rules and the `localizer` rule for scout images.                                                                |
| 6.0     | One store, `displaySetRegistry`, in `@cornerstonejs/metadata`. The stack and volume viewports are gone, and with them every call that mounts image ids.                                                                                 |

In 5.x a viewport looked in a second store of the core first
(`utilities.genericViewportDisplaySetMetadataProvider`). In 6.0
`displaySetRegistry` is the only store. It is the one that
`registerDisplaySetMetadata` writes to, and `@cornerstonejs/core` exports
the same object.

## One id from the split to the viewport

```ts
// Group the instances of a series with the default rules
splitImageIdsBySplitRules(imageIds, {
  getNaturalizedInstance,
  splitRules: compiledDisplaySetRules,
});

// One display set per group; splitNumber keeps the ids of a series apart
createDisplaySetFromGroup(group, { splitNumber });

// Register the display set under its own displaySetId
registerDisplaySetMetadata([], displaySet);

// Mount it by that id
await viewport.setDisplaySets({ displaySetId: displaySet.displaySetId });
```

A display set made this way has the series instance UID as its id. From
the second group on, the id ends in `:1`, `:2` and so on, when you pass the
`splitNumber` of the group. The groups come in the order of the rules, so
the scout of a CT series, whose rule comes first, keeps the bare series
UID. The viewport, the measurements and the appearance all use that id.
The application still does three things:

- **Register.** The split registers nothing. Register each display set
  that a viewport will show.
- **Mount by the display set id.** `registerDisplaySetMetadata` also files
  the display set under its image ids, so that a metadata lookup by image
  finds it. Those image ids are not display set ids: a viewport does not
  mount one.
- **Save the split key.** The id holds the position of the group, so it
  can change when a series gets another group. A saved layout keeps
  `displaySet.splitKey`, which holds no position.

## Image ids stay inside the display set

A planar viewport has no call that mounts image ids: `setStack`,
`setVolumes` and `addVolumes` are gone with the stack and volume
viewports. Image ids are the content of a display set, and three calls
still take an image:

- `addImages` draws extra images, such as the labelmap image of a slice,
  over a display set that the viewport already shows;
- `renderImageObject(image)` shows one image object;
- a video or an ECG viewport takes an image id as its display set id when
  nothing is registered under it.

Video, whole slide, ECG and 3D viewports mount display sets too. The
[agent guide](../for-agents/1-next-viewports-only.md#a-display-set-is-registered-once)
lists what each viewport family reads from a registration and who owns
it.
