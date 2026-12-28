---
id: display-sets
title: Display Sets
summary: Framework-agnostic display-set splitting in @cornerstonejs/metadata — the split/create/consume pipeline, split rules, and the IDisplaySet data model
---

# Display Sets

A **display set** is the unit a viewport renders. It groups the instances of a
series that should be shown together, and names the handler of a non-image
object. This mirrors the OHIF "display set" concept, but lives in
`@cornerstonejs/metadata` as a framework-agnostic, **data-shaped** object
(`IDisplaySet`) so any application — not just OHIF — can reuse it.

A series does not always map to a single display set. The classic case is the
fix this module was extracted for: a **diffusion MR (DWI)** series that mixes
4D b-value frames with trailing frames that have no b-value. Those undefined
b-value frames are not part of the 4D data set, so rendering them as one volume
applies the wrong window/level. The `mixedDimensionalityBValue` split rule
separates them into their own display set (see [Split rules](#split-rules)).

## The split → create → consume pipeline

The end-to-end flow has three stages:

1. **Split** a series' image ids into instance groups with
   `splitImageIdsBySplitRules` using a set of split rules.
2. **Create** an `IDisplaySet` for each group with `createDisplaySetFromGroup`.
3. **Consume** each display set — render it on a viewport, and/or cache it in the
   metadata layer so downstream code can resolve it by image id.

The rules read the metadata of each instance, so load these first, for example with
the `createImageIds` function of [Load Images](../../tutorials/load-images.md):

```ts
import {
  splitImageIdsBySplitRules,
  createDisplaySetFromGroup,
  compiledDisplaySetRules,
  metaData,
  type IDisplaySet,
  type NaturalizedInstance,
} from '@cornerstonejs/metadata';

/** The metadata of one instance, by the image id of its first frame. */
function getNaturalizedInstance(
  imageId: string
): NaturalizedInstance | undefined {
  const instance = metaData.get('naturalized', imageId);

  return (
    instance && {
      ...instance,
      ...metaData.get('instance', imageId),
      imageId,
    }
  );
}

const sopInstanceUIDOf = (imageId: string) =>
  metaData.get('naturalized', imageId)?.SOPInstanceUID;

function createDisplaySets(imageIds: string[]): IDisplaySet[] {
  const groups = splitImageIdsBySplitRules(
    // The rules need each instance once, not each frame
    imageIds.filter((imageId) => !/\/frames\/(?!1$)/.test(imageId)),
    { getNaturalizedInstance, splitRules: compiledDisplaySetRules }
  );

  return groups.map((group, splitNumber) => {
    const uids = new Set(group.instances.map((i) => i.SOPInstanceUID));

    return createDisplaySetFromGroup(group, {
      // Keeps the ids of the groups of one series apart
      splitNumber,
      // Every frame of these instances
      imageIds: imageIds.filter((id) => uids.has(sopInstanceUIDOf(id))),
    });
  });
}
```

Two details matter in `getNaturalizedInstance`:

- **It returns the `imageId` too.** A display set takes its image ids from the
  instances, so without it `displaySet.imageIds` is empty.
- **It copies the attributes.** The rules read an object's own properties only. In
  the `instance` of a multi-frame file most attributes are inherited, and the rules
  would not see them.

## Driving a viewport from a display set

The default rules give no viewport type. The host chooses the viewport from
`displaySet.handler` (a non-image object) and `displaySet.isReconstructable` (an image;
see [Reconstructable display sets](#reconstructable-display-sets)). A custom rule's
`viewportTypes`, if any, is on `displaySet.viewportTypes`. A viewport's
`setDisplaySets({ displaySetId })` is the single entry point that loads a display
set: it resolves `displaySetId` to renderable data, mounts that data in the
viewport (a stack or a volume in a planar viewport, a video, a slide or a
waveform in the other families), and records the mounted entry so
`getDisplaySets()` reflects it.

The viewport/registry `displaySetId` is the same value as the display set's
`displaySetId` field — there is one identifier for a display set, used on both
the metadata object and the viewport API.

`setDisplaySets` finds the display set by its `displaySetId` in
`displaySetRegistry`, the one store of display sets. The registry is the
`DISPLAY_SET` module of the metadata cache, and `@cornerstonejs/metadata` and
`@cornerstonejs/core` export the same registry. Two calls register a display
set there:

1. `registerDisplaySetMetadata(imageIds, displaySet)` registers the
   `IDisplaySet` itself under its `displaySetId` (see
   [Caching display sets in the metadata layer](#caching-display-sets-in-the-metadata-layer)).
   A stack shows `imageIds`. A video or an ECG shows the image id of
   `instance`, else the first entry of `underlyingImageIds`. A WSI display
   set uses its own `webClient`, else the `WADO_WEB_CLIENT` metadata of its
   first image id.
2. `displaySetRegistry.add(displaySetId, descriptor)` registers a descriptor
   or an application's own display set object. An `add` under the id of a
   display set that `registerDisplaySetMetadata` stored takes its place.

The image ids under which `registerDisplaySetMetadata` also stores a display
set are not display set ids: `setDisplaySets` does not find a display set by
one of them. The fields that a descriptor needs depend on the viewport
family:

```ts
import { Enums } from '@cornerstonejs/core';
import { registerDisplaySetMetadata } from '@cornerstonejs/metadata';

const { ViewportType } = Enums;

const HANDLER_TO_VIEWPORT_TYPE: Record<string, Enums.ViewportType> = {
  video: ViewportType.VIDEO,
  wholeSlide: ViewportType.WHOLE_SLIDE,
  ecg: ViewportType.ECG,
};

const displaySetId = displaySet.displaySetId;

// 1. Register the display set under its displaySetId. Every viewport family
//    reads the IDisplaySet itself. A volume needs no volumeId: its id is made
//    from the image ids unless the descriptor or the mount names one.
registerDisplaySetMetadata([], displaySet);

// 2. Choose the viewport: from the handler, else a planar viewport. A planar
//    viewport decides by itself whether it draws the images or their volume.
const viewportType =
  HANDLER_TO_VIEWPORT_TYPE[displaySet.handler ?? ''] ?? ViewportType.PLANAR;
renderingEngine.enableElement({ viewportId, type: viewportType, element });

const viewport = renderingEngine.getViewport(viewportId);
await viewport.setDisplaySets({ displaySetId });

viewport.getDisplaySets(); // [{ displaySetId }] — reflects what was mounted
```

`getDisplaySets()` is available on every viewport family, so mounted display
sets can be read in one way for any viewport.

The runnable end-to-end version (all five viewport families, plus a dropdown to
switch a display set among the viewports that the example allows) is the **Display Sets**
example under `packages/core/examples/displaySets`.

### Reconstructable display sets

`createDisplaySetFromGroup` sets `isReconstructable` on each image display set
(no handler, or the handler `image`), and on no other display set. The attribute
has the name of the OHIF display set attribute `isReconstructable`. A host opens
the display set as a volume when it is true, else as a stack. A clip (`isClip`)
is never reconstructable, and an attribute that sets `isReconstructable` wins.

CS3D gives a reasonable first value from the instance attributes, and a host
may refine it for display (for example with a texture size limit).
`isReconstructableInstances(instances)` computes it from the naturalized
instances of the display set alone, so a server gets the same answer. It
follows OHIF `isDisplaySetReconstructable`, and reads the plane, the spacing
and the slice lattice with the `planeGeometry` series function:

- Single-frame instances: two or more, all with the same `Rows`, `Columns`,
  `SamplesPerPixel` and orientation, each with a `PixelSpacing`, at two or more
  locations, and every slice on one regular lattice with a 20% tolerance. A
  missing slice is allowed; two slices at one location are not.
- A multi-frame instance (the first instance has more than one frame): pixel
  spacing (`PixelMeasuresSequence`, or `PixelSpacing` with `SliceThickness` or
  `SpacingBetweenFrames`), an orientation and a position are known; an NM
  instance is a reconstructed tomo (`ImageType[2]` is `RECON TOMO` or
  `RECON GATED TOMO`); and the frames are not all at one location.
- There is no modality list: the geometry decides.

Known differences from OHIF `isDisplaySetReconstructable`:

- A clip is never reconstructable here; OHIF has no clip rule.
- A single-frame instance with no `PixelSpacing` makes the display set not
  reconstructable here; OHIF checks `PixelSpacing` only for a multi-frame
  instance. OHIF uses its own check for an image display set, so this value
  does not change the OHIF display.
- No texture size limit here; OHIF can apply `max3DTextureSize` from its
  configuration.
- The orientation is rounded to 1e-3 here; OHIF allows a difference of 0.01.
- The spacing is the most frequent gap here; OHIF averages first to last.
- Frames of a multi-frame instance that differ only in-plane are one location
  here (the distance is along the slice normal); OHIF measures 3D distance.

The `isValidVolume(imageIds)` utility of `@cornerstonejs/core` reads the
metadata providers by imageId; `@cornerstonejs/metadata` cannot import core, so
the display set test does not use it.

## Caching display sets in the metadata layer

Independently of rendering, a display set can be stored in the typed metadata
cache so any consumer (tools, measurements, custom UI) can resolve it from any
of its image ids:

```ts
import {
  registerDisplaySetProviders,
  registerDisplaySetMetadata,
  Enums,
  metaData,
} from '@cornerstonejs/metadata';

// Once at app init (after registerDefaultProviders):
registerDisplaySetProviders();

// After creating a display set, cache it keyed by its displaySetId and by its
// (underlying) image ids:
registerDisplaySetMetadata(seriesImageIds, displaySet);

// Anywhere downstream, resolve the display set from one of its image ids:
const ds = metaData.getTyped(Enums.MetadataModules.DISPLAY_SET, imageId);
ds?.instances; // the full IDisplaySet — including instances and split-rule
ds?.numImageFrames; // attributes such as isClip / numImageFrames / splitNumber
```

`getTyped(MetadataModules.DISPLAY_SET, …)` returns the object that was
registered, not a copy. Its type is `DisplaySetDescriptor`, because the module
holds descriptors and application display sets too; read it as `IDisplaySet`
where the application registered one.

`registerDisplaySetMetadata` registers the display set in `displaySetRegistry`
under its `displaySetId` (a viewport mounts it by that id) and stores it under
the image ids as well. Registering it again under the same `displaySetId`
replaces the earlier display set and the image ids that it stored.
`displaySetRegistry.remove(displaySetId)` and `displaySetRegistry.clear()`
remove these image id entries with the display set; an image id that is a
display set id keeps its own display set.

A registration outlives `cache.purgeCache()` of `@cornerstonejs/core`, which
removes images and volumes only. `utilities.clearCacheData()` of
`@cornerstonejs/metadata` clears the whole metadata cache, registrations
included. The `init` of the DICOM image loader keeps the registrations, but it
clears the metadata of the images. So load the images after that `init`.

## Split rules

Split rules decide how a series' instances are grouped into display sets, and
which handler builds each one. Rules are evaluated in the **order of a list
of rule ids, first match wins per instance**.

### The default rules

`compiledDisplaySetRules` is the rule set you get without writing any rules.
It is the compiled form of the registry `displaySetRules` (the same rules as
JSON data, keyed by rule id) in the order of the list `displaySetRuleOrder`
(see [Sharing rules between applications](#sharing-rules-between-applications-the-display-set-rules)).
It has seventeen rules, in this order. The catch-all `unsupported` is last:

| #   | Id                          | Handler                | Claims                                                                                                                                                                    |
| --- | --------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `video`                     | `video`                | `isVideo`: a video-only SOP class, a video transfer syntax, or (with no known transfer syntax) a long secondary capture. One display set per instance.                    |
| 2   | `ecg`                       | `ecg`                  | `isEcg`: ECG and waveform SOP classes. One display set per instance.                                                                                                      |
| 3   | `wholeslide`                | `wholeSlide`           | `isWsi`: VL Whole Slide Microscopy, or modality SM; all pyramid levels form one display set.                                                                              |
| 4   | `singleImageModality`       |                        | CR, DX and MG: one display set per instance.                                                                                                                              |
| 5   | `multiFrame`                |                        | Each multi-frame image instance: one display set per `SOPInstanceUID`, in `InstanceNumber` order. A cine clip gets `isClip: true`.                                        |
| 6   | `localizer`                 |                        | CT, MR and PT series that mix `LOCALIZER` images with other images: the localizer images become one display set, with `isLocalizer: true` and `isReconstructable: false`. |
| 7   | `mixedDimensionalityBValue` |                        | Diffusion MR that mixes b-value frames with frames that have none; the two parts split.                                                                                   |
| 8   | `volume3d`                  |                        | Multi-slice CT, MR, PT and NM that reconstruct into a volume.                                                                                                             |
| 9   | `defaultImageRule`          |                        | Any other image SOP class (`isImage`), also with no `Rows` in the metadata. One display set per series.                                                                   |
| 10  | `segmentation`              | `segmentation`         | `segmentationSopClassUids`. One display set per series.                                                                                                                   |
| 11  | `rtStructureSet`            | `rtStructureSet`       | `rtStructureSetSopClassUids`. One display set per series.                                                                                                                 |
| 12  | `parametricMap`             | `parametricMap`        | `parametricMapSopClassUids`. One display set per series.                                                                                                                  |
| 13  | `structuredReport`          | `structuredReport`     | `structuredReportSopClassUids`, also Comprehensive 3D SR. One display set per series, with the attributes `Manufacturer` and `ManufacturerModelName`.                     |
| 14  | `encapsulatedDocument`      | `encapsulatedDocument` | `encapsulatedDocumentSopClassUids`. One display set per revision chain; see [Revision chains](#revision-chains).                                                          |
| 15  | `bulkAnnotation`            | `bulkAnnotation`       | `bulkAnnotationSopClassUids`. One display set per series.                                                                                                                 |
| 16  | `chart`                     | `chart`                | `chartSopClassUids`, empty by default. One display set per revision chain; see [Revision chains](#revision-chains).                                                       |
| 17  | `unsupported`               | `unsupported`          | Everything else (presentation states, RT Plan, …); see [Objects nothing can render](#objects-nothing-can-render).                                                         |

No default rule gives viewport types. The host chooses the viewport from
`handler` and the instance data. A custom rule may set `viewportTypes` for its
own use: CS3D copies it to the display set unchanged, and does not read it.

Each rule in data form also has a `description` that a UI can show. The next sections
explain how your own rules combine with these.

#### Revision chains

An encapsulated document or a chart can replace an earlier instance, and name
it in `PredecessorDocumentsSequence` > `ReferencedSeriesSequence` >
`ReferencedSOPSequence` > `ReferencedSOPInstanceUID`. Only the
`encapsulatedDocument` and `chart` rules use the revision chains. The SR and SEG
rules do not.

- The series function `revisionChains` reads the references one time for each
  series. Only a reference to an instance of the same series counts.
- Each chain end (an instance that no other instance names as a predecessor)
  starts its own chain, and is the active instance of that chain. So two chain
  ends give two display sets.
- The split sorts the instances of the series one time, in the default order
  `sortByInstanceNumber` (`InstanceNumber`, then `SOPInstanceUID`), before the
  series functions run.
  The chain ends are visited in that order, so the input order never matters.
  Each end takes its predecessors, directly and through other instances, that
  no earlier chain took. In a branch, the first chain end in the default order
  takes the shared predecessors: when B (`InstanceNumber` 2) and C (3) both
  name A (1), the display sets are [A, B] and [C].
- An instance that no chain end reaches (only possible with a reference cycle)
  is its own chain.
- `revisionChainUid` (instance scope) is the `SOPInstanceUID` of the active
  instance of the chain. An instance with no chain gets its own
  `SOPInstanceUID`. `isActiveRevision` is `SOPInstanceUID == revisionChainUid`.
- The two rules group by `revisionChainUid`, so each document without a
  predecessor is its own display set, and each chain is one display set. They
  sort by `isActiveRevision` and `InstanceNumber`, so the active instance is
  last. The display set attribute `activeSopInstanceUid` is the
  `revisionChainUid`. Every instance of the chain stays in `instances`.

#### Handlers

A rule can name a `handler`: the generic name of the code that builds the
display sets of one kind of object. `createDisplaySetFromGroup` copies the name
to `displaySet.handler`. The handler decides the class and `isDisplayable`:
no handler or `image` gives an `ImageStackDisplaySet`; `unsupported` gives a
`BaseDisplaySet` that is not displayable; any other handler gives a
displayable `BaseDisplaySet`. The host maps the name to its own code; OHIF maps
it to a SOP class handler. The default names are in
`DISPLAY_SET_HANDLER_NAMES`:

`image`, `video`, `wholeSlide`, `ecg`, `segmentation`, `rtStructureSet`,
`parametricMap`, `structuredReport`, `encapsulatedDocument`, `bulkAnnotation`,
`chart`, `unsupported`.

- A rule without `handler` names no handler. The image rules have none.
- The compile accepts any string. The host decides what an unknown name does;
  OHIF gives the unsupported display set and one console warning for each name.
- A server that only splits does not run a handler. The handler name tells the
  reader of the index which kind of object each display set holds.

### Changes from the earlier default rules

The default rules of this release give different display sets for some
series. A short UID such as `6.1` is the suffix after `1.2.840.10008.5.1.4.1.1.`.

| Rule                                | Change                                                                                                                                                                                                                                                                                                                                                                           | Effect                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| all image rules (`isImage`)         | `isImage` reads the list `imageSopClassUids`. The list adds MG For Presentation and For Processing (`1.2`, `1.2.1`), Intra-Oral, US (`3.1`, `6.1`, `6.2`), NM (`20`), IVOCT, ophthalmic photography and tomography, Corneal Topography Map (`82.1`), Enhanced PET (`130`), RT Image and RT Dose (`481.2`). It removes MR Spectroscopy (`4.2`), `13.1.6`, and `128.2` to `128.5`. | US, NM and RT Dose series get an image display set. MR spectroscopy goes to `unsupported`.                                                                                                                                                                                                                                      |
| `singleImageModality`               | CR, DX and MG, one display set per instance. Before, the rule split by a coarse image-size bucket; that split is now an example, see [Example: single images by size](#example-single-images-by-size).                                                                                                                                                                           | Each view of a four-view MG series is its own display set.                                                                                                                                                                                                                                                                      |
| `multiFrame`                        | Each multi-frame image instance, grouped by `SOPInstanceUID`. Each instance is tested. A cine clip gets `isClip: true`.                                                                                                                                                                                                                                                          | An enhanced CT, MR, PT or NM, an Enhanced US Volume and a multi-frame secondary capture are one display set per instance. Before, they went to the volume rules.                                                                                                                                                                |
| `defaultImageRule`                  | A known image SOP class matches with no `Rows`.                                                                                                                                                                                                                                                                                                                                  | An image whose `Rows` has not loaded gets an image display set, and not `unsupported`.                                                                                                                                                                                                                                          |
| `mixedDimensionalityBValue`         | The MR test was on `instances[0]`; now each instance. `!== undefined` is now a test for no value.                                                                                                                                                                                                                                                                                | `null` and `''` b-values count as no value. A DWI series with `DiffusionBValue: ''` on the b0 frames splits into two. A b-value of `0` is a value.                                                                                                                                                                              |
| `volume3d`                          | The modality test was on `instances[0]`; now each instance.                                                                                                                                                                                                                                                                                                                      | A series with mixed modalities splits by modality.                                                                                                                                                                                                                                                                              |
| `video`                             | A video-only SOP class decides alone. Else any available transfer syntax (`AvailableTransferSyntaxUID`, `TransferSyntaxUID`) decides. The guess for a long secondary capture runs only when no transfer syntax is known.                                                                                                                                                         | A long secondary capture with an image transfer syntax is an image, and not a video.                                                                                                                                                                                                                                            |
| `segmentation` to `chart`           | New rules, each with a `handler`.                                                                                                                                                                                                                                                                                                                                                | SEG, RTSTRUCT, parametric map, SR and bulk annotations get one display set per series. Encapsulated documents and charts get one display set per revision chain. Each has the handler name.                                                                                                                                     |
| all default rules                   | The rules are a registry keyed by id (`displaySetRules`), and the list `displaySetRuleOrder` gives the order. The order of the default rules does not change. This is a breaking change; see [Migration from keyed rules with `priority`](#migration-from-keyed-rules-with-priority).                                                                                            | A rule set of the earlier form does not compile. The split functions take an ordered array of rules.                                                                                                                                                                                                                            |
| `localizer`                         | New rule, after `multiFrame`. It claims the `LOCALIZER` images (`ImageType`) of a CT, MR or PT series that also has other images. `isLocalizer` is in the default context, so a rule before `localizer` can leave out localizers with `"isLocalizer": false`.                                                                                                                    | The localizer images become one display set with `isLocalizer: true` and `isReconstructable: false`, and the other images can form a volume. In the split result, the localizer display set comes before the volume display set of the same series. A series of localizers only, and a series with no localizer, do not change. |
| `multiFrame`, `singleImageModality` | `groupBy` is `SeriesInstanceUID`, `InstanceNumber`, `SOPInstanceUID`, and not `SOPInstanceUID` only. The groups do not change.                                                                                                                                                                                                                                                   | The display sets come out in `InstanceNumber` order, and not in UID order. The text of the `splitKey` changes.                                                                                                                                                                                                                  |
| `video` (guess)                     | The guess for a long secondary capture with no known transfer syntax skips a grayscale image (`PhotometricInterpretation` `MONOCHROME1` or `MONOCHROME2`).                                                                                                                                                                                                                       | A grayscale multi-frame secondary capture is an image, and not a video.                                                                                                                                                                                                                                                         |
| `isReconstructable`                 | A single-frame display set with an instance that has no `PixelSpacing` is not reconstructable.                                                                                                                                                                                                                                                                                   | A host that uses this value does not offer MPR for such a display set. OHIF uses its own check for an image display set, so OHIF does not change.                                                                                                                                                                               |
| `unsupported`                       | New rule, last in the default order.                                                                                                                                                                                                                                                                                                                                             | Objects that no rule matched were dropped. Now each series of them gives one non-displayable display set, and `onUnmatchedInstance` does not fire with the defaults.                                                                                                                                                            |
| all rules                           | `viewportTypes` has no meaning in CS3D, and no default rule sets it. A rule may still have it: CS3D copies it to the display set unchanged, and reads it nowhere. The display set has no `preferredViewportType`.                                                                                                                                                                | A host chooses the viewport from `handler` and the instance data. The handler decides the class and `isDisplayable`. The helpers `getViewportTypesForRule`, `getViewportTypesForGroup`, `getPreferredViewportType`, the type `ViewportTypeHint` and `NO_VIEWPORT_TYPE` are removed.                                             |

#### Migration from keyed rules with `priority`

The 5.17.x releases took a rule set keyed by id, in which
each rule had a `priority`, and `createDisplaySetSplitRules` took that keyed
set. The rules now have no `priority`: a rule with a `priority` field is a
compile error (`unknown field 'priority'`). `DEFAULT_SPLIT_RULE_PRIORITY_LIMIT`,
`SplitRuleSetEntry` and `validateSplitRuleSetEntry` are removed. To migrate:

| Before                                                      | Now                                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| a keyed set passed to `createDisplaySetSplitRules`          | `createDisplaySetSplitRules(materializeSplitRules(registry, order))`                 |
| a keyed `SplitRuleSet` passed to the split functions        | the ordered array that `createDisplaySetSplitRules` returns                          |
| a priority below `0` (before every default)                 | put the id first in the order (`$unshift`)                                           |
| a priority between two defaults                             | insert the id before the later default (`$spliceById`)                               |
| a priority above `10000` (a fallback)                       | insert the id just before `unsupported`                                              |
| `priority: null` (exclude a rule)                           | remove the id from the order                                                         |
| a rule of the same key replaces a default                   | the same: replace the rule in the registry by key (`$set`), or patch one field       |
| an optional rule file merged with spread (`{ ...a, ...b }`) | apply the file as an immutability-helper spec; see [Optional rules](#optional-rules) |
| `byAcquisitionTime`                                         | `byAcquisition`; it changes `volume3d`, and does not sort by time                    |

Remove the `priority` field from each rule. The default order keeps the earlier
order of the default rules.

To run a newer rule on an older version that still takes a `priority`, map
back: give the rule a number between the priorities of the default rules
before and after its place in the newer order. Those versions number the
default rules from `1`, in their order, and `unsupported` has
`Number.MAX_SAFE_INTEGER`.

### The registry and the order

Every function that takes split rules (`groupInstancesBySplitRules`,
`splitImageIdsBySplitRules`) takes a `SplitRuleSet`: an array of rules in
evaluation order, each with a unique `id`. The split code does not sort the
rules. The first rule that matches an instance claims it.

A host keeps the rules as data in two parts, so that a customization can change
one rule by its id:

- **The registry**, `displaySetRules`: a map from rule id to rule. A rule in the
  registry does nothing until the order names it, so the order in which a host
  adds rules to the registry does not matter.
- **The order**, `displaySetRuleOrder`: an array of rule ids, in evaluation
  order.

`materializeSplitRules(registry, order)` returns the rules of the order, each
with its key as its `id`. `createDisplaySetSplitRules` compiles that array.
With no argument, `createDisplaySetSplitRules()` compiles the default registry
in the default order, which is `compiledDisplaySetRules`.

```ts
import {
  createDisplaySetSplitRules,
  displaySetRuleOrder,
  displaySetRules,
  materializeSplitRules,
} from '@cornerstonejs/metadata';

const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(displaySetRules, displaySetRuleOrder)
); // the same rules as compiledDisplaySetRules
```

`materializeSplitRules` throws for an id of the order that is not in the
registry, for an entry that states an `id` different from its key, and for an
unsafe key such as `__proto__`. An id that occurs again in the order is the same
rule, and its later copy can never claim an instance. So `materializeSplitRules`
keeps the first place, and writes one `console.warn` with the repeated ids. This
happens when a host loads two files that add the same rule.
`resolveSplitRuleSet` checks a compiled array: each rule must be an object with
a unique, safe `id`.

### Changing the registry and the order

A host changes the rules with immutability-helper commands over
`{ displaySetRules, displaySetRuleOrder }`. These are the same commands as the
OHIF customizations.

- **Change a rule**: patch the registry by id. The rule keeps its id and its
  place in the order.
- **Add a rule**: add it to the registry, and put its id in the order.
- **Remove a rule**: take its id out of the order.

```js
import update from 'immutability-helper';

let state = { displaySetRules, displaySetRuleOrder };
state = update(state, {
  displaySetRules: {
    volume3d: {
      sortBy: { $set: ['displaySet.sliceDistance', 'InstanceNumber'] },
    },
  },
});
const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(state.displaySetRules, state.displaySetRuleOrder)
);
```

A patch on a rule id that is not in the registry throws in immutability-helper.
So when a later release renames a default rule, an old patch fails with an
error, and does not silently do nothing.

To place a rule of your own (`order` is the current order list):

| You want the rule to run…                            | Put its id in the order                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| before every default rule                            | first: `{ $unshift: ['myRule'] }`                                            |
| between two default rules                            | before the later rule: `{ $spliceById: [['volume3d', 0, 'myRule']] }`        |
| as a fallback, on what the other default rules leave | just before `unsupported`: `{ $spliceById: [['unsupported', 0, 'myRule']] }` |

A fallback rule runs after every other default rule and before `unsupported`,
so it sees the instances that no other default claims.

`$spliceById` is `$splice` with a rule id as the position: each entry is
`[id, deleteCount, ...items]`, so `[['volume3d', 0, 'dwiByBValue']]` inserts
`dwiByBValue` before `volume3d`, and `[['ecg', 1]]` removes `ecg`. Each entry
finds its position after the earlier entries, and an unknown id throws.
immutability-helper does not have the command. Register it one time with
`extend('$spliceById', (spec, list) => spliceById(list, spec))`, where
`spliceById` comes from `@cornerstonejs/metadata`. OHIF (#6137) registers it.
The command has its own name because plain immutability-helper reads a string
position of `$splice` as `0` and gives no error. An unregistered `$spliceById`
throws, so a host without it fails and does not build a different order.

To replace the catch-all, take `unsupported` out of the order, and put your
own rule last. See [Objects nothing can render](#objects-nothing-can-render).

A `SplitRule` has up to six parts:

| Field              | Purpose                                                                                                                                                                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `matches`          | Returns true if an instance belongs to this rule. Omit to match everything.                                                                                                                                                                                                                                                           |
| `groupBy`          | Keys (tag names or functions) that partition matched instances into separate display sets.                                                                                                                                                                                                                                            |
| `series`           | Optional, code form only. Runs once per split and **returns** facts that extend the series context every code rule reads as `context.series`. The first rule that computes a name wins. A rule in data form does not use this hook: it reads the [display set context](#the-display-set-context), where each name has one definition. |
| `customAttributes` | Returns extra attributes spread flat onto the display set (e.g. `isClip`, `numImageFrames`).                                                                                                                                                                                                                                          |
| `handler`          | The generic handler name of a non-image object. It decides the display set class and `isDisplayable` (see [Handlers](#handlers)).                                                                                                                                                                                                     |
| `viewportTypes`    | Optional strings for the host's own use. CS3D copies them to the display set unchanged, and does not read them. No default rule sets them.                                                                                                                                                                                            |

A rule's `id` is its key in the registry, so an entry does not repeat it. Most
rules only need `matches` and `groupBy`:

```ts
{
  video: {
    matches: (instance) => isVideoInstance(instance),
    groupBy: ['SOPInstanceUID'],
  },
}
```

In code, use `series` only when a rule needs a value computed from the
**whole series** and reused by `matches`, `groupBy` or `compareInstances`. A
rule in data form reads such a value as a series entry of the
[display set context](#the-display-set-context). It is
optional, runs **once per split operation**, and returns facts — it should
**not** mutate `context.series`. A fact can be any value: a boolean, a number,
or a summary such as a map from `SOPInstanceUID` to a slice index.

The facts of all rules form one **series context**. The engine runs the hooks
in rule order; each hook gets the facts so far as `context.series`, and a
name that an earlier rule already computed keeps the earlier value. So two
rules that both need the slice geometry can each declare it, and it is computed
once. The DWI fix is the worked example: `series` decides
whether the series mixes b-value and non-b-value frames, and `groupBy` then
separates them into two display sets:

```ts
import type { SplitRule } from '@cornerstonejs/metadata';

const mixedDimensionalityBValue: SplitRule = {
  id: 'mixedDimensionalityBValue',
  // Computed once over the whole series; returned, not mutated onto shared state.
  series: ({ instances }) => ({
    mixedBValue:
      instances[0]?.Modality === 'MR' &&
      instances.some((i) => i.DiffusionBValue !== undefined) &&
      instances.some((i) => i.DiffusionBValue === undefined),
  }),
  // Reads the series context.
  matches: (_instance, { series }) => series.mixedBValue,
  // Two display sets: undefined-b-value frames split off from the rest.
  groupBy: [
    'SeriesInstanceUID',
    (instance) => instance.DiffusionBValue === undefined,
  ],
};
```

To customize splitting in code, build your own array from the compiled
defaults, and pass the result as `splitRules`:

```ts
const splitRules: SplitRuleSet = [
  // Runs before every default rule.
  {
    id: 'ctScout',
    matches: (i) => /localizer|scout/i.test(String(i.SeriesDescription ?? '')),
  },
  // Leaves a default rule out.
  ...compiledDisplaySetRules.filter(
    (rule) => rule.id !== 'singleImageModality'
  ),
];
```

Prefer authoring them as data — see
[Sharing rules between applications](#sharing-rules-between-applications-the-display-set-rules)
— so the same rules can also be used outside the viewer.
`customAttributes` may set any attribute, but
the resolved data fields a display set is built from — `imageIds`,
`underlyingImageIds`, `instances`, and `displaySetId` — are reserved and cannot
be overwritten, so the underlying-vs-frame image id invariant the viewports rely
on always holds. The split identity — `splitKey`, `splitRuleId` and
`splitGroupId` — is reserved too, so a rule cannot rename the display set.

The `handler` of the rule decides the display set class and `isDisplayable`
(see [Handlers](#handlers)). `handler` and `isDisplayable` are reserved too, so
custom attributes cannot make them disagree with the class.

A few engine guarantees worth knowing when writing rules:

- **Buckets are namespaced by rule.** Two different rules can never merge into
  one display set even if their `groupBy` values coincide.
- **Keys come from the rule id, not the rule's position.** Moving a rule, or
  adding one before it, leaves the other rules' `splitKey`s
  unchanged.
- **Keys do not depend on how a host naturalizes a value.** No value (absent,
  `null`, `''`, `[]`) gives one key part, `5`, `'5'` and `[5]` give one key
  part, and `'05'` stays text. So a server and a viewer get the same keys.
- **The split sorts its input first.** `groupInstancesBySplitRules` sorts a
  copy of the instances one time with `sortByInstanceNumber` (`InstanceNumber`,
  then `SOPInstanceUID`), before the `series` hooks and the series functions
  run. The caller's array does not change. The package exports the comparator
  chain (`compare`, `compareInstanceNumber`, `compareSOPInstanceUID`,
  `sortByInstanceNumber`, `instancesSortCriteria`) and `sortInstancesCopy`, so
  a host can sort in the same order. A host gives its own order of each display
  set with its own comparator chain (`GroupInstancesOptions.compareInstances`)
  or a whole-list sort (`GroupInstancesOptions.sortInstances`).
- **Group order is deterministic.** Groups come back sorted by rule order,
  then by a stable, rule-namespaced split key, so a series' display sets —
  and any id derived from their position — are stable
  regardless of the order the image ids were passed in.
- **A key follows the series values that the rule reads.** For one set of
  instances, the keys do not depend on the arrival order. When the series
  grows, the key of a display set stays the same, unless the rule reads a
  series value in `matches` or `groupBy`, and the new instances change that
  value. This is the intended behaviour: the display sets describe the series
  as it is now. Which values a rule reads depends on the rule:
  - A series value in `matches` decides which rule claims an instance. With one
    CT instance, `seriesInstanceCount > 1` is false, so `defaultImageRule`
    claims it; with two, `volume3d` claims both. `mixedDimensionalityBValue`
    starts to match when the first instance with no b-value arrives.
  - A series value in `groupBy` is part of the key. `sweepStart` is the start
    time of a time cluster, so an instance with an earlier time moves the
    start, and an instance in the gap between two clusters joins them.
  - A rule that reads only instance values (for example
    `groupBy: ['SeriesInstanceUID', 'SOPInstanceUID']`) keeps every key.

  A host that keeps the display sets of a growing series splits the series
  again, and matches the old and the new display sets by `splitKey`. A display
  set whose key is gone is now part of another display set.

- **Each group carries the series context.** `InstanceGroup.series` holds
  the facts the `series` hooks computed over _all_ the instances
  passed to the split, not only the group's. Those can differ: a "mixed b-value"
  fact is true for the series and false for each half. See
  [Who decides instance order](#who-decides-instance-order) for why that
  matters when a group is ordered again later.
- **The default rules test each instance.** `multiFrame` and `volume3d` read
  `NumberOfFrames` and `Modality` of each instance, and not of the first
  instance of the series. A series value, such as `seriesInstanceCount` or the
  b-value mix of `mixedDimensionalityBValue`, is computed over all the
  instances of the series.
- **`series` is shared, and the first name wins.** Every rule reads one series
  context. The compiled data-form rules keep the values of the display set context
  there, under the fact `displaySetContext`. A rule in code that adds its own
  fact must give a name that no other rule gives with a different meaning,
  because the later rule does not compute it.
- **Nothing is dropped by the defaults.** The `unsupported` rule, which is
  last in the default order, claims whatever the other rules did not — see
  [Objects nothing can render](#objects-nothing-can-render). An order
  without a catch-all does drop unmatched instances; pass `onUnmatchedInstance`
  to `splitImageIdsBySplitRules` (or `onUnmatched` to
  `groupInstancesBySplitRules`) to observe them. With no callback,
  `groupInstancesBySplitRules` writes one `console.warn` with the count.
- **`buildSeriesInfo` is safe on an empty instance list** — it returns zeroed
  counts. It aggregates series statistics only and is independent of split rules.

## Objects nothing can render

The image rules and the object rules (`segmentation` to `chart`) claim only
their SOP classes, so a series can contain objects no rule claims: an RT Plan,
a presentation state, raw data, MR spectroscopy.

Dropping those is the wrong answer. A dropped instance produces no display set,
which leaves **no trace that the object was in the study at all** — the
application cannot list it, cannot explain it, and cannot tell "we don't support
this" apart from "this isn't here".

So the `unsupported` rule of the default rules, which is last in the default
order, is a catch-all that claims everything left and marks
the result **not displayable**:

```ts
const displaySet = createDisplaySetFromGroup(group);

displaySet.isDisplayable; // false
displaySet.imageIds; // [] — there is nothing to render
displaySet.underlyingImageIds; // ['wadors:/…'] — still resolvable by imageId
displaySet.sopClassUids; // ['1.2.840.10008.5.1.4.1.1.11.1'] — *what* it is
displaySet.handler; // 'unsupported'
displaySet.instances; // the full instances, e.g. for Modality / description
```

Points worth knowing:

- **`isDisplayable` is required and derived**, not optional. It is false
  exactly for the handler `unsupported`, and stored as a plain field, so it
  spreads and serializes like every other attribute. Check it before mounting a
  display set:

  ```ts
  if (!displaySet.isDisplayable) {
    // list it in the study browser, don't hand it to a viewport
    return;
  }
  await viewport.setDisplaySets({ displaySetId: displaySet.displaySetId });
  ```

- **One display set per series**, not per object. A series of 300 presentation
  states is one entry, and `sopClassUids` lists the distinct SOP classes in it.
  An application that supports a format adds its own rule (see below), and can
  group by `SOPInstanceUID` there.
- **`imageIds` is empty** for these. Code that ignores `isDisplayable` renders
  nothing rather than treating a document as a one-frame image stack.

### Supporting one of these formats

Add your own rule, with its own `handler`, before the catch-all in the order.
This is the other half of the user's choice: either take the non-displayable
display set and present it, or teach the rules how to render the format.

```ts
const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(
    {
      ...displaySetRules,
      presentationState: {
        handler: 'presentationState',
        matches: { Modality: 'PR' },
        groupBy: ['SeriesInstanceUID', 'SOPInstanceUID'],
      },
    },
    // First: runs before every default rule.
    ['presentationState', ...displaySetRuleOrder]
  )
);
```

The order matters: the catch-all has no `matches`, so it claims everything that
reaches it. It is last in the default order, so every other rule runs before
it. A rule meant only for what the other default rules leave goes just before
`unsupported` in the order. To replace the catch-all instead, take
`unsupported` out of the order. Then an instance that no rule matches gets no
display set, and `groupInstancesBySplitRules` writes one `console.warn` with
the count when the caller gives no `onUnmatched` callback.

## Sharing rules between applications (the display set rules)

A display set is not only a client-side idea. A server that indexes a study —
static-dicomweb building its metadata tree, say — wants to know what display sets
that study contains, and it has to agree with the viewer that later loads it. If
each side implements the rules itself, they drift, and the display sets the server
advertises stop being the ones the client builds.

So the rules are data, and one shared compiler turns them into functions:

- `displaySetRules` — the default rules as pure JSON, keyed by rule id (see
  [The default rules](#the-default-rules)). No functions, no imports of
  application state.
- `displaySetRuleOrder` — the default order, a JSON array of rule ids.
- `createDisplaySetSplitRules(rules, options)` — turns an ordered array of
  rules in JSON form (from `materializeSplitRules`), and the context entries of
  `options.context`, into the `SplitRuleSet` the split engine executes, in the
  same order.

`compiledDisplaySetRules` is literally
`createDisplaySetSplitRules(materializeSplitRules(displaySetRules, displaySetRuleOrder))`,
so the data form is never a second-class path: if it could not express a default
rule, the package would not build.

```js
import {
  createDisplaySetSplitRules,
  displaySetRuleOrder,
  displaySetRules,
  materializeSplitRules,
  splitImageIdsBySplitRules,
} from '@cornerstonejs/metadata';

// A server can ship its rules to the client verbatim...
const rulesJson = JSON.stringify({ displaySetRules, displaySetRuleOrder });

// ...and the client compiles the identical rules from it.
const shared = JSON.parse(rulesJson);
const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(shared.displaySetRules, shared.displaySetRuleOrder)
);
const groups = splitImageIdsBySplitRules(imageIds, {
  getNaturalizedInstance,
  splitRules,
});
```

### What a rule is built from

Each name in a rule is one of two kinds:

- A **tag keyword** is a keyword of the DICOM dictionary of dcmjs, for example
  `Modality`. The value comes from the instance.
- A **context name** starts with a lowercase letter, and an entry of the
  [display set context](#the-display-set-context) defines it, for example
  `isImage` or `seriesInstanceCount`.

The compile checks each name: the keys of `matches`, the entries of `groupBy`
and `sortBy`, the strings of `attributes`, the placeholders of a template, and
each name in an expression. A name must match a keyword or a declared context
name with the same case. An unknown name is a compile error that gives the
rule, the place and the name. So `BodyPartExamind` and `sweepStrat` fail when
the rules load. When a known name differs only in case, the error names it:
`unknown name 'modality'; did you mean 'Modality'?`. Operators are also case
sensitive.

The tests and the values inside a rule are the general
[safe function](../safe-functions.md) vocabulary. **See
[Safe Functions](../safe-functions.md) for the full reference of the tests,
the operators and the expression language**, and for the DICOM meaning of an
absent value and an empty value.

| Rule field   | Holds                                                                                      | Compiled to                                        |
| ------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `context`    | context entries for this rule only (see [The `context` of a rule](#the-context-of-a-rule)) | (compile only)                                     |
| `matches`    | a map of name to test; every entry must hold                                               | `(instance, context) => boolean`                   |
| `groupBy`    | names; instances whose values are all equal form one group                                 | each entry: `(instance, context) => value`         |
| `sortBy`     | names (ascending), and `{ "sortFunction": "name" }`                                        | `compareInstances: (a, b, context) => number`      |
| `attributes` | the attributes of the display set, keyed by attribute name                                 | `customAttributes: (attributes, options) => {...}` |

The other fields are data: `id` (optional, must equal the key), `groupId`,
`description`, `handler` (see [Handlers](#handlers)) and
`viewportTypes` (copied to the display set, and not read by CS3D). The place of
a rule is in the order list, not in the rule.

```jsonc
"dwiByBValue": {
  "context": {
    "bValue": "Number(DiffusionBValue)",
    "isDiffusion": "series.instances.max(bValue) > 0"
  },
  "matches": {
    "Modality": "MR",
    "isDiffusion": true,
    "isImage": true,
    "DiffusionBValue": { "notNull": true }
  },
  "groupBy": ["SeriesInstanceUID", "bValue"],
  "sortBy": ["displaySet.sliceDistance", "InstanceNumber"],
  "attributes": {
    "SeriesDescription": { "template": "{SeriesDescription} b={DiffusionBValue}" }
  }
}
```

`isDiffusion` needs a b-value above 0 in the series. Some scanners write
`DiffusionBValue` = 0 into every MR series, also into T2 and STIR series. With
`series.instances.count(DiffusionBValue) > 0`, the rule would claim those
series too, because `count(x)` counts a value of `0`. `max` skips an instance
with no b-value, so a series with no b-value gives no value, and the test is
`false`.

#### `matches`

`matches` is one map. Every entry must hold. The map has no `all`, `any` or
`not`:

- `false` on a named boolean gives "not": `"isMultiFrame": false` holds when
  `NumberOfFrames` is absent, because `NumberOfFrames > 1` gives `false`.
- An "or" goes in a context entry, and the rule reads the name of the entry.
- A test without an operator is `includes`, in both forms:
  `"ImageType": "LOCALIZER"` and `"ImageType": ["LOCALIZER"]` both hold for
  `['ORIGINAL', 'LOCALIZER']`, and `"Modality": ["MR", "CT"]` holds for `'MR'`.
  For a whole-value test, use `{ "equals": ["ORIGINAL", "LOCALIZER"] }`.
- In an expression, `Modality == ['MR', 'CT']` is a compile error that names
  `in`; write `Modality in ['MR', 'CT']`.

```jsonc
"context": {
  "isBreastImage": "Modality == 'MG' || (Modality == 'CT' && lower(BodyPartExamined) == 'breast')",
  "pixelCount": "Rows * Columns"
},
"matches": {
  "isImage": true,
  "isBreastImage": true,
  "isMultiFrame": false,
  "pixelCount": { "greaterThan": 4000000 }
}
```

A site changes one entry of a shared rule by its name, and does not copy
expression text into a `$merge`: `"isBreastImage": { "$set": "..." }` replaces
the breast test, and `"pixelCount": { "greaterThan": { "$set": 2000000 } }`
changes the threshold.

#### `sortBy`

- A string is a tag keyword or a context name, which reads the series, or a
  `displaySet.<name>`, which reads the display set (see
  [The series and the display set](#the-series-and-the-display-set)). The order
  is ascending: numeric when both values are finite numbers, else by text. An
  instance with no value goes after the instances with a value.
- `{ "sortFunction": "name" }` is a named comparator of
  `options.sortFunctions`. An unknown name is a compile error.
- A function passes through as is.

#### `attributes`

| Value                             | Gives                                                                                              |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| a name                            | a tag keyword reads the first instance of the sorted display set; a context name reads the series  |
| `"displaySet.<name>"`             | the value of a context name over the instances of the display set                                  |
| `"splitNumber"`, `"sopClassUids"` | the values of the display set; only `attributes` can read them                                     |
| a number, a boolean, `null`       | the fixed value                                                                                    |
| `{ "template": "..." }`           | text; `{ "template": "SCOUT" }` is fixed text                                                      |
| `{ "expression": "..." }`         | `displaySet.instances.max(x)` runs over the display set; `series.instances.max(x)` over the series |
| a function `(instances, values)`  | in code only                                                                                       |

`"label": "SCOUT"` is a compile error, because `SCOUT` is not a name. The
message names the template form.

A name with no value gives no text, and each template (in `attributes` and in
`context`) trims its text. `{SeriesDescription} b={DiffusionBValue}` without a
description gives `b=0`, not `' b=0'`. The trimmed text of a `context`
template is also the value that `groupBy`, `matches` and `sortBy` see.

#### The series and the display set

A bare name always means the value of the series. A value of the display set
uses the `displaySet.` prefix, and only `sortBy` and `attributes` accept it:

- In `context`, `matches` and `groupBy`, every series function runs over all
  the instances of the series. The prefix is a compile error there.
- In `sortBy` and `attributes`, `sliceSpacing` is the lattice of the series,
  and `displaySet.sliceSpacing` is the lattice of the instances of the display
  set. The prefix reads a context name, or one field of a group:
  `displaySet.planeGeometry.spacing`. A template reads
  `{displaySet.sliceSpacing}`, and an expression reads
  `displaySet.instances.min(displaySet.sliceDistance)`.
- `series.instances.*(...)` runs over the series in every place, so
  `seriesInstanceCount` is the count of the series also in `attributes`.

```jsonc
"matches": { "sliceSpacing": 1 },                    // the series
"sortBy": ["displaySet.sliceDistance"],              // the display set
"attributes": {
  "spacing": "displaySet.sliceSpacing",              // the display set
  "seriesSpacing": "sliceSpacing"                    // the series
}
```

```jsonc
"attributes": {
  "isClip": true,
  "numImageFrames": { "expression": "Number(NumberOfFrames)" },
  "maxFrames": { "expression": "displaySet.instances.max(NumberOfFrames)" },
  "label": { "template": "{SeriesDescription} #{splitNumber}" }
}
```

`groupId` names a group of rules that describe one kind of display set, and it
defaults to the rule id. A study can hold breast tomosynthesis, legacy
mammography that mixes views in one series, and mammography that the modality
already split. Three rules split those three forms, and all three can use
`groupId: 'mammo'`. A reader such as a hanging protocol then finds every
mammography display set by the group id, whichever rule made it. The group id
does not change the split: groups and split keys stay per rule id.

### The display set context

`createDisplaySetSplitRules(rules, { context })` takes one map of named
entries, over the entries of `defaultMetadataContext`. OHIF reads the map from
the `metadataContext` customization. Each entry has one of five forms:

| Form                                                     | Meaning                                                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a number, a boolean, `null` or an array                  | a fixed value; a site changes it with `$set`                                                                                                                                    |
| a string                                                 | an expression; a name or a path (`"timeClusters.start"`) is the simplest expression                                                                                             |
| `{ "attribute": "00191010", "creator"?, "vr"?, "vm"? }`  | a declaration: reads one attribute of the instance that the dictionary does not hold; with `creator`, reads the private tag in the block of that creator (`getPrivateTagValue`) |
| `{ "template": "{SeriesDescription} +{sweepOffset} s" }` | text; each `{name}` gives the value of a name or a path                                                                                                                         |
| `{ "function": "timeClusters", "args": {...} }`          | a group: one call of a series function; each argument is a fixed value or an expression of the series                                                                           |

The rules:

- A context name starts with a lowercase letter. A context name cannot be a
  tag keyword, so a context never hides a value of the instance.
- An attribute that the dictionary does not hold is available only through a
  declaration: a private tag (8-digit hex, for now), a vendor attribute, or a
  synthetic attribute such as `imageId`. A rule cannot read a hex tag directly.
  `vr` and `vm` are recorded for a later JSON Schema.
- A rule reads a field of a group by path. Each series function declares its
  result fields, so `timeClusters.cluster` is a compile error. An alias makes a
  field into a top-level name: `"sweepStart": "timeClusters.start"`.
- Entries can read other entries in any order. A loop of entries is a compile
  error.
- The compile infers the scope of each entry. A declaration, a code entry, and
  an entry that reads an instance value outside of a `series.instances.*(...)`
  aggregate have the instance scope. Every other entry has the series scope.
- An aggregate names its receiver. `series.instances.max(NumberOfFrames)` is
  the maximum over the instances of the series, and `series.instances.count()`
  is the number of instances. `displaySet.instances.max(x)` runs over the
  instances of one display set, and only the `{ "expression" }` form of
  `attributes` can use it. A bare `max(x)` is a compile error. `displaySets`
  is reserved for a later change
  ([issue 3000](https://github.com/cornerstonejs/cornerstone3D/issues/3000)).
- The engine computes an entry at the first read, one time for each series, and
  keeps the value in a cache. When the series gets new instances, the next
  split computes the value again.

#### The default context

```jsonc
{
  "timeClustersMaxGap": 30,
  "timeClusters": {
    "function": "timeClusters",
    "args": { "maxGap": "timeClustersMaxGap" },
  },
  "longTimeClusters": { "function": "timeClusters", "args": { "maxGap": 60 } },
  "sweepCount": "timeClusters.clusters",
  "sweepStart": "timeClusters.start",
  "acquisitionSeconds": "timeClusters.time",
  "sweepOffset": "round(sweepStart - timeClusters.first)",

  "planeGeometryTolerance": 0.1,
  "planeGeometry": {
    "function": "planeGeometry",
    "args": { "tolerance": "planeGeometryTolerance" },
  },
  "sliceSpacing": "planeGeometry.spacing",
  "sliceIndex": "planeGeometry.index",
  "sliceDistance": "planeGeometry.distance",

  "revisionChains": { "function": "revisionChains" },
  "revisionChainUid": "revisionChains.active",
  "isActiveRevision": "SOPInstanceUID == revisionChainUid",

  "seriesInstanceCount": "series.instances.count()",
  "isMultiFrame": "NumberOfFrames > 1",
  "isLocalizer": "includes(ImageType, 'LOCALIZER')",

  "imageId": { "attribute": "imageId" },

  // The lists: see "The SOP class lists" below.
  "imageSopClassUids": ["1.2.840.10008.5.1.4.1.1.1", "..."],
  "videoSopClassUids": ["..."],
  "videoTransferSyntaxUids": ["..."],
  "longVideoSopClassUids": ["..."],
  "longVideoMinFrames": 90,
  "ecgSopClassUids": ["..."],
  "wholeSlideSopClassUids": ["..."],
  "segmentationSopClassUids": ["..."],
  "rtStructureSetSopClassUids": ["..."],
  "parametricMapSopClassUids": ["..."],
  "structuredReportSopClassUids": ["..."],
  "encapsulatedDocumentSopClassUids": ["..."],
  "bulkAnnotationSopClassUids": ["..."],
  "chartSopClassUids": [],

  "isImage": "SOPClassUID in imageSopClassUids",
  "transferSyntaxKnown": "AvailableTransferSyntaxUID != null || TransferSyntaxUID != null",
  "isVideo": "SOPClassUID in videoSopClassUids || AvailableTransferSyntaxUID in videoTransferSyntaxUids || TransferSyntaxUID in videoTransferSyntaxUids || (!transferSyntaxKnown && SOPClassUID in longVideoSopClassUids && NumberOfFrames >= longVideoMinFrames)",
  "isEcg": "SOPClassUID in ecgSopClassUids",
  "isWsi": "SOPClassUID in wholeSlideSopClassUids || Modality == 'SM'",
  "isSegmentation": "SOPClassUID in segmentationSopClassUids",
  "isRtStructureSet": "SOPClassUID in rtStructureSetSopClassUids",
  "isParametricMap": "SOPClassUID in parametricMapSopClassUids",
  "isStructuredReport": "SOPClassUID in structuredReportSopClassUids",
  "isEncapsulatedDocument": "SOPClassUID in encapsulatedDocumentSopClassUids",
  "isBulkAnnotation": "SOPClassUID in bulkAnnotationSopClassUids",
  "isChart": "SOPClassUID in chartSopClassUids",
}
```

Every entry is data, so the same JSON overlay works in a viewer and on a
server. See [Instance classifiers](#instance-classifiers) for the code tests
that give the same result.

#### The SOP class lists

Each list is a context entry and a named export of `@cornerstonejs/metadata`,
with the same name. The lists do not overlap, except that `videoSopClassUids`,
`longVideoSopClassUids` and `wholeSlideSopClassUids` are also in
`imageSopClassUids`; the `video` and `wholeslide` rules run first.

| List                               | Holds                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| `imageSopClassUids`                | the image storage SOP classes, also Corneal Topography Map and RT Dose                             |
| `videoSopClassUids`                | Video Endoscopic, Video Microscopic, Video Photographic: video with any transfer syntax            |
| `videoTransferSyntaxUids`          | the MPEG-2, MPEG-4 AVC/H.264 and HEVC/H.265 transfer syntaxes                                      |
| `longVideoSopClassUids`            | the secondary captures that are video at `longVideoMinFrames` (90) frames, when no syntax is known |
| `ecgSopClassUids`                  | the ECG and waveform SOP classes                                                                   |
| `wholeSlideSopClassUids`           | VL Whole Slide Microscopy                                                                          |
| `segmentationSopClassUids`         | Segmentation, Label Map Segmentation                                                               |
| `rtStructureSetSopClassUids`       | RT Structure Set                                                                                   |
| `parametricMapSopClassUids`        | Parametric Map                                                                                     |
| `structuredReportSopClassUids`     | Basic Text, Enhanced, Comprehensive, Comprehensive 3D and X-Ray Radiation Dose SR                  |
| `encapsulatedDocumentSopClassUids` | Encapsulated PDF                                                                                   |
| `bulkAnnotationSopClassUids`       | Microscopy Bulk Simple Annotations                                                                 |
| `chartSopClassUids`                | empty; a host adds its own chart SOP class                                                         |

A site changes a list with one overlay, with the standard `immutability-helper`
commands:

```jsonc
{ "imageSopClassUids": { "$push": ["1.2.3.4"] } }
```

The overlay changes the rules, and the code tests (`isImageInstance` and the
others) when the host also gives it to `setMetadataContext`. The exported
constants stay the read-only defaults.

The series functions:

- `planeGeometry` gives the dominant image plane, the slice spacing, and the
  instances on a regular slice lattice. Series fields: `normal`, `origin`,
  `spacing`, `regularCount`, `irregularCount`, `positions`, `complete`,
  `duplicates`. Instance fields: `distance` (in mm along the normal, from one
  origin for the full series) and `index` (the lattice index of a regular
  instance). `args.tolerance` (default `0.1`) is the fraction of the spacing
  that a slice can be off the lattice.
- `revisionChains` gives the revision chains of `PredecessorDocumentsSequence`.
  Instance field: `active`. See [Revision chains](#revision-chains).
- `timeClusters` gives clusters of contiguous acquisition time. Series fields:
  `first`, `clusters`, `untimedCount`. Instance fields: `time` and `start`. A
  gap of more than `args.maxGap` seconds (default `30`) starts a new cluster.

An instance field is a map keyed by the `SOPInstanceUID` (else the `imageId`),
and a read of the path gives the value of the instance at hand.
`options.seriesFunctions` adds or replaces a series function: a definition
`{ compute, fields }` declares the result fields, and a bare function has fields
that the compile does not check.

#### The `context` of a rule

- A rule `context` has the same forms as the global context (the `context`
  option).
- An entry in the rule `context` replaces the global entry with the same name,
  for this rule only. A rule `context` can also define a new name, and only
  that rule can read it.
- The replacement also applies inside the global entries that the rule reads.
  So the rule can change one argument, or select a different group, and every
  alias follows the change.
- An entry that reads its own name gets the global value:
  `"timeClustersMaxGap": "timeClustersMaxGap * 2"`.
- A group is a value. `"timeClusters": "longTimeClusters"` gives the result of
  `longTimeClusters` to every entry that reads `timeClusters`.
  `"timeClusters": 5` is a compile error, because the aliases read
  `timeClusters.start`.
- The cache key of an entry holds only the replaced names that the entry reads.
  Rules that replace nothing share one computation.
- The logger `cs3d.metadata.displayset.displaySetContext` records each
  replacement at the debug level.

```jsonc
"usTimeClusters": {
  "context": { "timeClustersMaxGap": 20 },
  "matches": {
    "isImage": true,
    "Modality": "US",
    "isMultiFrame": false,
    "sweepCount": { "greaterThan": 1 },
    "sweepStart": { "notNull": true }
  },
  "groupBy": ["SeriesInstanceUID", "sweepStart"],
  "sortBy": ["acquisitionSeconds"],
  "attributes": { "SeriesDescription": { "template": "{SeriesDescription} +{sweepOffset} s" } }
}
```

The gap of 20 seconds applies to this rule only. Other rules keep the default
gap of 30 seconds. `{ "greaterThan": 1 }` is a strict `>`, so a series with one
sweep does not match.

#### Code entries

A split that needs complex logic is best written as a new series function in
code. The context then gives a name to each field of its result, and the rules
stay data.

In code, an entry can be a function `(instance, values) => value`, with the
instance scope. `values` reads every name; each call gets a new `values`. A
series entry in code is a group `{ "function": fn }`: the runtime calls
`fn(instances, { args })` with the instances of the series and the evaluated
arguments, and nothing else. A series code entry reads another context value
only through an argument expression. The `function` of a group can also be a
definition `{ compute, fields }`.

The compile cannot see the names that a code entry reads. So a loop through a
code entry (`first` reads `second`, which reads `first`) gives a
`RuleCompileError` at the first read, and the error names each entry of the
loop. A rule entry in code that reads its own name gets the global entry, as a
data entry does.

`deniedNames` is the deny list of the host, for example
`['PatientName', 'PatientID', 'OtherPatientIDsSequence']`. A rule or a context
entry that names a denied name is a compile error, and the `values` of a code
entry give `undefined` for it. A rule can read a whole sequence as a value, so
deny each sequence that holds a denied attribute too: `OtherPatientIDsSequence`
holds `PatientID`. A code entry also gets the instance itself, so do not register a code
entry that reads a denied attribute from the instance. A split that needs complex logic is a new series
function in code, and the context then gives names to its result fields. A
rule set that reads a code entry is still JSON, but the host that compiles it
must register the same entry.

```js
const splitRules = createDisplaySetSplitRules(myRules, {
  context: {
    // Read from data as "isSiteProtocol": true
    isSiteProtocol: (instance) => instance.ProtocolName?.startsWith('SITE-'),
  },
  sortFunctions: {
    // Read from data as { "sortFunction": "byInstanceNumberDescending" }
    byInstanceNumberDescending: (a, b) => b.InstanceNumber - a.InstanceNumber,
  },
});
```

### The schema of a rule

Every place in a rule, and the forms each place accepts, are one internal
table. `createDisplaySetSplitRules` reads it to check the keys, to select the
form of each fragment, and to build its error messages. The table is not
exported; the field table above and the errors below describe it.

The compiler is **strict**. A wrong rule fails at compile time, and the
compiler never ignores it:

```text
Invalid display set rules: rule 'r': unknown field 'matchs'; allowed: id, groupId, description, viewportTypes, handler, context, matches, groupBy, sortBy, attributes
Invalid display set rules: rule 'r'.matches.BodyPartExamind: unknown name 'BodyPartExamind': it is not a keyword of the DICOM dictionary; a private, vendor or synthetic attribute needs a declaration, e.g. "myValue": { "attribute": "BodyPartExamind" }
Invalid display set rules: rule 'r'.attributes.label: unknown name 'SCOUT': ...; fixed text is { "template": "SCOUT" }
Invalid display set rules: context.first: the context entries form a loop: first -> second -> first
Invalid display set rules: rule 'r'.matches.displaySet.sliceSpacing: the 'displaySet.' prefix is valid only in sortBy and attributes
```

An actual function passes through as is at every function place: a whole
`matches`, the test of one entry of `matches`, a `groupBy` entry, a
`sortBy` entry, a whole `attributes` (the `customAttributes` hook), and one
attribute value. The strictness applies to data only. A rule set with a
function in it is no longer JSON, so it cannot be shared with a server.

### Who decides instance order

Instance order has layers, and each layer defers to the layer below:

1. **The default order**, `sortByInstanceNumber` (`InstanceNumber`, then
   `SOPInstanceUID`), always
   applies first. It is never the order in which the image ids arrived, so the
   result does not depend on that order.
2. **The base sort of the host**, `GroupInstancesOptions.sortInstances`, given
   to `groupInstancesBySplitRules` / `splitImageIdsBySplitRules`. It is a sort
   of the **whole list**, and not a comparator, because a real base order is
   not always pairwise: an order of slices along the scan axis selects a
   reference instance and projects the other instances onto its normal.
3. **Comparators**: the `sortBy` of the rule first, then the
   `GroupInstancesOptions.compareInstances` of the host.

A comparator that **gives 0 has no opinion**. It does not say that the two
instances are interchangeable: the next comparator decides, and if no
comparator has an opinion, the base order applies. A `NaN` is also "no
opinion".

The host gives the base sort, so that the _default_ order is the same for each
system that splits the series. `orderInstancesForRule` gives the whole
composition, so that a host that orders a display set again (after new
instances arrive) gets the same order. Give the series facts of the group when
you do this. A `sortBy` name such as `sliceDistance` reads a value of the whole
split, and a value computed from the group alone can be different
(`displaySet.sliceDistance` reads the group). When the
list holds new instances, `orderInstancesForRule` computes the context values
again over the instances of the split and the new instances, so the new
instances take their correct places:

```ts
const [group] = groupInstancesBySplitRules(instances, splitRules);

const reordered = orderInstancesForRule(
  [...group.instances, ...newInstances],
  group.matchedRule,
  { series: group.series, sortInstances }
);
```

A rule also has a `description`. The explanation is in the rule data, and not
in a code comment, so a UI that lets a user inspect or toggle rules reads it
from the rules. The **Display Set Rules** example
(`packages/core/examples/displaySetRules`) does this. It lists every standard
rule with a checkbox and its description, it accepts rules as JSON keyed by id
(a new id goes first in the order) and customization commands over the
registry and the order, and it splits the loaded series again at once.

Two rules from the defaults, in raw form:

```js
{
  // Each multi-frame image instance; a cine clip is flagged isClip.
  multiFrame: {
    context: { isCineClip: 'SliceLocation != null || ...' },
    matches: { isImage: true, isMultiFrame: true },
    // One display set for each instance, in InstanceNumber order.
    groupBy: ['SeriesInstanceUID', 'InstanceNumber', 'SOPInstanceUID'],
    attributes: {
      isClip: 'isCineClip',
      numImageFrames: { expression: 'Number(NumberOfFrames)' },
    },
  },

  // The DWI fix: split the undefined-b-value frames off the 4D set.
  mixedDimensionalityBValue: {
    context: {
      isMixedBValue:
        'series.instances.count(DiffusionBValue) > 0 && ' +
        'series.instances.count(DiffusionBValue) < series.instances.count()',
      hasNoBValue: 'DiffusionBValue == null',
    },
    matches: { Modality: 'MR', isMixedBValue: true, isImage: true, Rows: { notNull: true } },
    groupBy: ['SeriesInstanceUID', 'hasNoBValue'],
  },
}
```

### Optional rules

`@cornerstonejs/metadata` ships rules that are not defaults. Each file
`rules/optional/<id>.jsonc` of the npm package holds an immutability-helper
spec over `{ displaySetRules, displaySetRuleOrder }`. The comments of the file
give the explanation. A file has no global context: a rule keeps each name that
it reads in its own `context`. The package exports no code for these files. A
host reads a file (`@cornerstonejs/metadata/rules/optional/<id>.jsonc`), removes
the comments, and applies the spec to the registry and the order.

A file of new rules adds them with `"displaySetRules": { "$merge": { ... } }`,
and puts each id just before the default rule that it refines, with
`"displaySetRuleOrder": { "$spliceById": [["<default id>", 0, "<new id>"]] }`.
The file states the place of each rule that it adds, so a host applies one spec
and needs no other order data. A rule in the registry and not in the order does
nothing and gives no error, so a file must not add a rule without its place.
This placement reduces conflicts between files, but it does not remove them.
The rules depend on their order, so two rules that claim the same instances,
from any source, still give a result that depends on their order. A host must
register `$spliceById` (see above). A file
that changes a default rule patches that rule by id, and the rule keeps its id
and its place.

| Id                       | What it does                                                                                                                                                           | Change to the rules                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `dwiByBValue`            | One display set for each `DiffusionBValue` of a single-frame DWI series. Localizer images stay with the `localizer` rule, and multi-frame instances with `multiFrame`. | new rule, before `mixedDimensionalityBValue`                                                              |
| `dtiByDirection`         | One display set for each `DiffusionBValue` and `DiffusionGradientOrientation` of a single-frame DTI series, for tests.                                                 | new rule, before `multiFrame`                                                                             |
| `multiEchoByEchoTime`    | One display set for each `EchoTime` of a single-frame MR series. Localizer images stay with the `localizer` rule.                                                      | new rule, before `volume3d`                                                                               |
| `singleImageSeriesStack` | One stack for each CR, DX or MG series, sorted by `ImageLaterality`, `ViewPosition`, `InstanceNumber`. CR and DX only up to `singleImageSeriesMaxImages` (9) images.   | new rule, before `singleImageModality`                                                                    |
| `volumePositionOrder`    | The instances of `volume3d`, with the slices in position order (`sliceDistance`).                                                                                      | `$set` of `volume3d.sortBy`                                                                               |
| `byAcquisition`          | One display set for each `AcquisitionNumber` of a CT, MR, PT or NM series, in `AcquisitionNumber` order, with the attribute `acquisitionNumber`.                       | `$set` of `volume3d.groupBy` and `volume3d.attributes`                                                    |
| `usTimeClusters`         | One display set for each ultrasound sweep.                                                                                                                             | new rule, before `defaultImageRule`                                                                       |
| `regularVolume`          | The regular slices of a series with some irregular images become one volume.                                                                                           | new rule, before `localizer`                                                                              |
| `derivedObjectVersions`  | One display set for each SR or SEG instance, in content date order, with `isLatestVersion`.                                                                            | new rules `structuredReportVersions` and `segmentationVersions`, each before the default rule of its kind |

`volumePositionOrder` and `byAcquisition` together give one volume for each
acquisition, in position order, in either apply order. The display sets keep
the `splitRuleId` `volume3d`, so a hanging protocol that selects `volume3d`
still finds them.

A host with a build step or a server reads the file directly:

```ts
import { readFileSync } from 'fs';
import JSON5 from 'json5'; // or any parser that accepts comments
import update from 'immutability-helper';
import {
  createDisplaySetSplitRules,
  displaySetRuleOrder,
  displaySetRules,
  materializeSplitRules,
} from '@cornerstonejs/metadata';

const read = (id: string) =>
  JSON5.parse(
    readFileSync(
      require.resolve(`@cornerstonejs/metadata/rules/optional/${id}.jsonc`),
      'utf8'
    )
  );

let state = { displaySetRules, displaySetRuleOrder };
for (const id of ['dwiByBValue', 'byAcquisition', 'volumePositionOrder']) {
  state = update(state, read(id));
}
const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(state.displaySetRules, state.displaySetRuleOrder)
);
```

Check the rule ids before you apply a file of new rules: a `$merge` of a rule id
that is already in the registry replaces that rule. A patch of a rule id that is
not in the registry throws, so a file that patches a renamed rule fails with an
error.

**OHIF.** The OHIF build copies each file to
`customizations/split/optional/<id>.jsonc`, and wraps the spec in a
customization module that applies it to the registry and the order, and
requires `split/enableNewSplit`. The viewer loads the module only when the URL
asks for it, for example `?customization=split/optional/dwiByBValue`. To change
a value of an optional rule, for example `singleImageSeriesMaxImages` of
`singleImageSeriesStack`, a later customization `$merge`s into the `context` of
that rule.

The `displaySetRules` example lists every optional file, off at the start, and
the user turns each one on with its checkbox.

No optional rule reads a vendor private attribute.

### Changing a default rule by id

A host changes a default rule with a patch of the registry by id. The rule
keeps its id and its place in the order. A patch can change one field, or
replace the whole rule with `$set`. To turn a default rule off, take its id out
of the order.

```ts
import update from 'immutability-helper';
import {
  createDisplaySetSplitRules,
  displaySetRuleOrder,
  displaySetRules,
  materializeSplitRules,
} from '@cornerstonejs/metadata';

const state = update(
  { displaySetRules, displaySetRuleOrder },
  {
    displaySetRules: {
      // The default localizer rule: the same tests, for CT only.
      localizer: { matches: { Modality: { $set: 'CT' } } },
    },
    // Turns the default ecg rule off.
    displaySetRuleOrder: { $splice: [[displaySetRuleOrder.indexOf('ecg'), 1]] },
  }
);

const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(state.displaySetRules, state.displaySetRuleOrder)
);
```

A default context name is overridden the same way: an entry of
`options.context` with the same name replaces the default entry for every rule.
For example,
`createDisplaySetSplitRules(materializeSplitRules(displaySetRules, displaySetRuleOrder), { context: { isImage: 'false' } })`
sends a CT series to `unsupported`.

In OHIF, a site default does the same with a customization that patches the
registry or the order. List the customization in the
`customizationService.requires` of the app config, so that it loads on every
page.

#### Newer rules on an older version

A server component, for example a study indexer, often stays on an older
`@cornerstonejs/metadata` version. To use a newer default rule there, copy the
data of the newer rule into the override layer of the server component, with
the same id. Do not update the package only to get the rule.

This is the recommended approach when you need newer rules, because you test
and validate the newer rules on the older API before you use them:

1. Copy the rule from `displaySetRules` (or from `rules/optional/<id>.jsonc`)
   of the newer version.
2. Put the rule at the same place among the defaults as in the newer order.
   An older version with no order list needs the form of that version; see
   [Migration from keyed rules with `priority`](#migration-from-keyed-rules-with-priority).
3. Compile the override layer with the older `createDisplaySetSplitRules`. A
   compile error shows a construct that the older rule language does not have.
4. Run the rules on your test studies, and compare the display sets with the
   newer version. A context name or a function can exist in both versions and
   still give a different result.

The viewer and the server must use the same rules, so give the same override
layer to the viewer, or update both together.

### Extending the display set rules

Derive from the defaults and compile the result. Put the id of a rule first in
the order to claim instances before any default rule sees them:

#### Example: single images by size

The default `singleImageModality` rule gives each CR, DX and MG instance its
own display set. A site that wants one stack for each image size instead loads
this rule. It runs before the default rule, and groups the single images of a
series by a coarse size bucket (OHIF ships it as the module
`split/singleImagesBySize.jsonc`):

```js
const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(
    {
      ...displaySetRules,
      singleImagesBySize: {
        // The `/64` rounding is a fuzzy bucket, and can straddle a boundary
        // (480 -> 8, 544 -> 9).
        context: {
          rowsBucket: 'round(Rows / 64)',
          columnsBucket: 'round(Columns / 64)',
          imageSizeBucket: {
            template: 'rows={rowsBucket}&cols={columnsBucket}',
          },
        },
        matches: { Modality: ['CR', 'DX', 'MG'], isImage: true },
        groupBy: ['SeriesInstanceUID', 'imageSizeBucket'],
      },
    },
    ['singleImagesBySize', ...displaySetRuleOrder]
  )
);
```

A context value that a site can change goes in the global context:

```js
const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(
    {
      ...displaySetRules,
      dxCrSmallSeries: {
        matches: { Modality: ['DX', 'CR'], isImage: true, isSmallSeries: true },
        groupBy: ['SeriesInstanceUID', 'SOPInstanceUID'],
      },
    },
    ['dxCrSmallSeries', ...displaySetRuleOrder]
  ),
  {
    context: {
      dxCrMaxImages: 9,
      isSmallSeries: 'seriesInstanceCount <= dxCrMaxImages',
    },
  }
);
```

A site changes the limit for all rules with `"dxCrMaxImages": { "$set": 20 }`.
One rule changes the limit for itself with `"context": { "dxCrMaxImages": 20 }`.

The key in the registry is the id of the rule, and `materializeSplitRules`
keeps only the first place of an id, so ids are unique. An id
namespaces the bucket keys that its rule makes. Thus a site can edit the order
(move a rule, or insert a rule), and the display set identities of the other
rules do not change.

A rule set can only read the attributes that the host puts on the instance. A
rule that reads an attribute that the host does not supply compiles, and then
groups every instance together. See
[the subject is part of the contract](../safe-functions.md#names-belong-to-the-consumer).

### How an application's customization layer fits

Cornerstone knows nothing about OHIF `customizationService`, or about the
configuration of any other application, and must not. The dependency goes one
way: the application resolves its own overrides and gives
`createDisplaySetSplitRules` plain data. OHIF (#6137) keeps the registry and
the order as customizations, and reads the context from the standalone
`metadataContext` customization.

```js
// In the application, not in cornerstone. `registry` and `order` are the
// values of the application's own customizations.
const context = customizationService.getCustomization('metadataContext');

const splitRules = createDisplaySetSplitRules(
  materializeSplitRules(registry, order),
  { context }
);
```

The two sides apply a new instance in different ways. OHIF adds a new instance
to the display sets without a new split: a saved SEG or SR instance goes on the
end of its display set. A server splits the whole series again when an
instance arrives.

The customization value is JSON. So a back end with no customization service can
get the same value: it reads the rules and the context from its
configuration, and compiles them with the same call. Thus the display set rules
of one deployment are the same on both sides of the wire. The OHIF side is in
[Customization Service → Display Set Split Rules](https://docs.ohif.org/platform/services/customization-service/displaySetSplitRules).

### Instance classifiers

The default rules use small SOP-class and modality tests. The context has them
as the expressions `isImage`, `isVideo`, `isEcg` and `isWsi` over the
[SOP class lists](#the-sop-class-lists). The package also exports each test as
code that reads the same exported lists, so you can find the kind of a series
without a second copy of the UID lists:

- `isImageInstance(instance)`: the SOP class is in `imageSopClassUids`.
- `isVideoInstance(instance)`: the SOP class is in `videoSopClassUids`; else
  any available transfer syntax is in `videoTransferSyntaxUids`; else, with no
  known transfer syntax, a secondary capture of `longVideoSopClassUids` with at
  least `longVideoMinFrames` frames.
- `isEcgInstance(instance)`: the SOP class is in `ecgSopClassUids`.
- `isWsiInstance(instance)`: the SOP class is in `wholeSlideSopClassUids`, or
  the modality is `SM`.

Each function reads its context entry (`isImage`, `isVideo`, `isEcg`,
`isWsi`), so the functions and the rules give the same answer. Each takes an
optional second argument, the context; without it, the function reads the
**active metadata context**:

```js
import {
  setMetadataContext,
  getMetadataContext,
  getContextValue,
  isImageInstance,
} from '@cornerstonejs/metadata';

// The host gives the same context to the rules and to the code tests.
setMetadataContext(context); // undefined goes back to defaultMetadataContext
const splitRules = createDisplaySetSplitRules(rules, { context });

isImageInstance(instance); // reads the active context
isImageInstance(instance, otherContext); // reads otherContext
getContextValue('isMultiFrame', instance); // any instance-scope name
```

- `setMetadataContext(context)` sets the entries over `defaultMetadataContext`
  that the functions read. `getMetadataContext()` returns it. The default is
  `defaultMetadataContext`.
- Each context object compiles one time; the cache is keyed by the object. A
  new object gives a new compile.
- `getContextValue(name, instance, context?)` reads one context name for one
  instance, with no rules. A series-scope entry (for example
  `seriesInstanceCount`) is an error, because one instance is not a series.
- `createDisplaySetSplitRules` with no series functions and no deny list uses
  the same cache, so a split and the code tests share one compile of the same
  context object.

## Display set attributes (`IDisplaySet`)

A display set implements `IDisplaySet`, which declares the **common attributes**
read from a display set as plain data — not accessor methods — so it behaves
like the OHIF display set object:

```ts
const displaySet = createDisplaySetFromGroup(group);

displaySet.displaySetId; // positional within one split; not a stable identity
displaySet.splitKey; // the rule id and the groupBy values: the stable identity
displaySet.splitRuleId; // the rule that made the display set
displaySet.splitGroupId; // the rule's groupId, else the rule id
displaySet.handler; // the rule's handler name, e.g. 'segmentation'; absent for an image
displaySet.isDisplayable; // false for objects nothing can render — check before mounting
displaySet.instances; // readonly NaturalizedInstance[]
displaySet.imageIds; // frame-level, renderable image ids
displaySet.underlyingImageIds; // SOP-level image ids (one per instance)
```

### Adding new display set attributes

- **Shared / common attributes** belong on `IDisplaySet` directly. Declare them
  optional unless every display set populates them. Many are produced by a split
  rule's `customAttributes` callback and spread flat onto the display set in
  `createDisplaySetFromGroup` (for example `isMultiFrame`, `isClip`,
  `numImageFrames`, `splitNumber`). `createDisplaySetFromGroup` also sets
  `isReconstructable` on each image display set.
- **App- or extension-specific attributes** that are not part of the common model
  should be added through **TypeScript module augmentation**, so they stay
  type-checked without widening the shared surface:

  ```ts
  // my-extension.ts — in an extension or the consuming app
  import '@cornerstonejs/metadata';

  declare module '@cornerstonejs/metadata' {
    interface IDisplaySet {
      /** Whether this display set supports window/level. */
      supportsWindowLevel?: boolean;
    }
  }
  ```

Keep augmented attributes optional — not all display set types define them.

## Related docs

- [Cornerstone Metadata](./index.md)
- [Metadata Providers](../cornerstone-core/metadataProvider.md)
