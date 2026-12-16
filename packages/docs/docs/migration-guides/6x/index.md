---
id: index
title: 6.0 Migration Guides
---

import DocCardList from '@theme/DocCardList';
import {useCurrentSidebarCategory} from '@docusaurus/theme-common';

# 6.0 Migration Guides

Use `PlanarViewport` for both the images a scanner acquired and any
reconstructed plane. Register a display set once. Pan, zoom, change planes
and switch slices on the same viewport. The default `textureMode: 'auto'`
chooses how to render each image layer.

Add an annotation or segmentation once. Its scope determines which
viewports can show it. Use `item.display` for shared appearance and
`item.display.forViewport(viewport)` for one pane. The viewport's
`context.forViewport(viewport)` controls editing and selection. A new pane
selects its sole eligible segmentation. When several arrive together, choose
the edit target explicitly. Hiding a mask never changes that choice.

:::note

6.0 is in development. The legacy viewport classes and the
`rendering.useGenericViewport` switch have been removed.

:::

## Where to start

- **Upgrading from 5.x** — [Create a viewport](./1-next-viewports-only.md),
  [preview the codemod changes](./4-upgrade-step-by-step.md#the-codemod)
  and [check the behavior of your viewer](./7-display-migration.md).
- **Upgrading from a 6.0 beta** — Use the
  [shorter migration sequence](./5-from-a-6-beta.md).
- **Looking up a removed call** — Search the [API map](./3-api-map.md).
  The [migration checklist for coding agents](./4-upgrade-step-by-step.md#for-a-coding-agent)
  includes checks for changes that still compile.
- **Building a new viewer** — Start with
  [Basic Planar Viewport](pathname:///live-examples/basicPlanar.html) and
  [viewport display](./6-display-layer.md). The default collection is
  ready to use.

## Find a familiar example

The example catalog groups tasks by what you want to do. Published links
using the earlier names still open the corresponding page.

- `stackBasic`, `volumeBasic` and `stacktovolume` now share
  [Basic Planar Viewport](pathname:///live-examples/basicPlanar.html).
  Start with an image, load the series, scroll and change planes in place.
- `multiVolumeAPI` and `changeColormap` are now part of
  [PET/CT fusion](pathname:///live-examples/genericMultiVolumeAPI.html).
  Adjust the PET palette and opacity independently of the CT window.
- `dynamicVolume` is now part of
  [dynamic PET](pathname:///live-examples/genericDynamicVolume.html).
  For independent phases in two panes, try
  [viewport display](pathname:///live-examples/viewportDisplay.html).
- The dedicated slice-rendering pages now share
  [mask rendering](pathname:///live-examples/genericLabelmapRendering.html)
  and [brush tools](pathname:///live-examples/genericLabelmapSegmentationTools.html).
  Single planes and projections automatically choose their mask rendering path.
- Use [basic 3D rendering](pathname:///live-examples/volumeViewport3D.html)
  to choose a preset. Use [interactive quality and MPR](pathname:///live-examples/volumeViewport3DAdvanced.html)
  for four panes, adaptive sampling and a target frame rate.

## Reference guides

| Page                                                     | What it holds                                                                                             |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Next viewports only](./1-next-viewports-only.md)        | What is removed, how a next viewport is made and filled, what comes over and what does not                |
| [Rendering changes](./2-rendering-changes.md)            | What a 6.0 viewport draws and answers differently from 5.x                                                |
| [Every legacy call and what replaces it](./3-api-map.md) | One row for each legacy member, property key, option, event, setting, type and helper, with its 6.0 call  |
| [The upgrade, step by step](./4-upgrade-step-by-step.md) | The ordered steps with their checks, the changes that need a decision by a person, the rules for an agent |
| [From a 6.0 beta to 6.0](./5-from-a-6-beta.md)           | Every change since 6.0.0-beta.2, the codemod step for code on a beta, and what that step cannot do        |
| [Measurements, segmentations and viewport display](./6-display-layer.md) | Scope, collections, panel queries, editing, preview and undo |

## Breaking changes at a glance

- A [5.x measurement](./6-display-layer.md#choose-what-travels-between-panes)
  on a CT volume could also appear on PET in the same frame. Check the
  new display set and dimension group defaults before comparing studies.
- [Queries of stored records](./7-display-migration.md#count-and-export-the-stored-records)
  and [viewport lists](./6-display-layer.md#build-a-panel-from-the-same-decisions-as-the-renderer)
  answer different questions. An eye change must never affect export.
- [Locks](./6-display-layer.md#protect-an-import-or-close-it) can prevent
  programmatic deletion. Closing a study has a separate operation.
- [Previews](./6-display-layer.md#preview-without-changing-stored-pixels)
  belong to the segmentation. Undo after accepting a preview restores it.


| Change                                                                                                                                                                                                         | Page                                                                                                             | State       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------- |
| Legacy viewport classes, adapters and `rendering.useGenericViewport` are removed                                                                                                                               | [Next viewports only](./1-next-viewports-only.md)                                                                | In the code |
| The legacy viewport API is removed (`setStack`, `setVolumes`, `setProperties`, cameras)                                                                                                                        | [Next viewports only](./1-next-viewports-only.md)                                                                | In the code |
| The viewport types get plain names (`PLANAR`, `VOLUME_3D`, `VIDEO`, `WHOLE_SLIDE`, `ECG`)                                                                                                                      | [Next viewports only](./1-next-viewports-only.md)                                                                | In the code |
| Each legacy call has one 6.0 call, which answers for a stack and for a volume                                                                                                                                  | [The map](./3-api-map.md)                                                                                        | In the code |
| A question about the data is a function that takes the viewport: bounds, the slice on display, the planes of the slices, the acquisition plane                                                                 | [The map](./3-api-map.md#members-of-the-volume-viewport-only)                                                    | In the code |
| A stretch is the scale pair of the view state, and `isDestroyed` replaces `isDisabled`                                                                                                                         | [The map](./3-api-map.md#members-of-every-legacy-viewport)                                                       | In the code |
| `Types.IViewport` is the interface of a viewport of any family, `enabledElement.viewport` is typed with it, and `BaseViewport` is the base class of every family                                               | [The map](./3-api-map.md#classes-and-typescript-types)                                                           | In the code |
| Zoom and pan of a 3D viewport through `viewportProjection`, a surface as a display set, the frame range of a video as a view state key                                                                         | [Rendering changes](./2-rendering-changes.md#3d-viewports)                                                       | In the code |
| Scroll options (`loop` wraps a volume), the orientation input, and no `PRE_STACK_NEW_IMAGE`, `STACK_VIEWPORT_SCROLL` and `IMAGE_LOAD_ERROR` from a planar viewport                                             | [Rendering changes](./2-rendering-changes.md#slabs-and-scrolling)                                                | In the code |
| Members that left the 3D, the video, the whole slide and the ECG viewport: zoom and pan members, actor members, `setFrameRange`, `scroll` of a slide, `getNumberOfSlices` of an ECG                            | [The map](./3-api-map.md#the-3d-viewport)                                                                        | In the code |
| Planar viewports choose a texture mode automatically                                                                                                                                                              | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| A viewport that draws on the CPU shows the GPU picture                                                                                                                                                         | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| A labelmap fill is drawn with the configured alpha                                                                                                                                                             | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| A volume slice sits on a slice centre                                                                                                                                                                          | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| MONOCHROME1 images start inverted, images without a window start at their pixel range                                                                                                                          | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| Whole slide world coordinates follow the slide                                                                                                                                                                 | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| 3D reset and `setViewReference`, video view references and frame events                                                                                                                                        | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| An appearance replaces the properties. No default properties, no preset on a slice                                                                                                                             | [Rendering changes](./2-rendering-changes.md)                                                                    | In the code |
| `ViewportType.STACK`, `ORTHOGRAPHIC` and `PERSPECTIVE` throw at `enableElement`. `PERSPECTIVE` becomes a 3D viewport with `parallelProjection: false`                                                          | [Viewport types](./3-api-map.md#viewport-types)                                                                  | In the code |
| The classes have plain names (`VolumeViewport3D`, `VideoViewport`, `WSIViewport`, `ECGViewport`, the base class `BaseViewport`), and the 5.x next names are gone                                               | [Next viewports only](./1-next-viewports-only.md#the-viewport-types)                                             | In the code |
| `NEW_IMAGE` replaces `STACK_NEW_IMAGE` and `VOLUME_NEW_IMAGE`. The events that no viewport fires are gone from `Enums.Events`                                                                                  | [The map](./3-api-map.md#events)                                                                                 | In the code |
| The CPU switch is removed: `rendering.useCPURendering`, `setUseCPURendering`, `resetUseCPURendering` and `getShouldUseCPURendering`                                                                            | [Next viewports only](./1-next-viewports-only.md#what-is-removed)                                                | In the code |
| The helpers of the legacy API are removed: `setVolumesForViewports`, `addVolumesToViewports`, `convertStackToVolumeViewport` and others                                                                        | [Next viewports only](./1-next-viewports-only.md#what-is-removed)                                                | In the code |
| Changes where the code compiles and the picture or the result differs                                                                                                                                          | [Changes that need a decision by a person](./4-upgrade-step-by-step.md#changes-that-need-a-decision-by-a-person) | In the code |
| A display set is registered once in `displaySetRegistry`; what one viewport wants (`orientation`, `initialImageIdIndex`, `appearance`) is said on its mount, and a `volumeId` only names a volume              | [Next viewports only](./1-next-viewports-only.md#a-display-set-is-registered-once)                               | In the code |
| One appearance event, `DISPLAY_SET_APPEARANCE_CHANGED`, in place of `VOI_MODIFIED` and `COLORMAP_MODIFIED`; `getDisplaySetAppearance` gives the overrides and `getEffectiveDisplaySetAppearance` what is drawn | [Rendering changes](./2-rendering-changes.md#the-appearance-event-and-the-two-getters)                           | In the code |
| One opacity: `colormap.opacity` is gone, and every render path draws `opacity * ramp(value)`                                                                                                                   | [Rendering changes](./2-rendering-changes.md#one-opacity)                                                        | In the code |
| `DISPLAY_SETS_CHANGED` for every viewport family, `NEW_IMAGE` with `displaySetId` and `sliceIndex`, and one scroll event, `SCROLL_OUT_OF_BOUNDS`                                                               | [Rendering changes](./2-rendering-changes.md#events-and-image-loading-of-a-planar-viewport)                      | In the code |
| The display area lives only in the view state, and a framing comes back as it was read                                                                                                                         | [Rendering changes](./2-rendering-changes.md#display-area-and-stretch)                                           | In the code |
| The render modes are private; the render plan (`getRenderPlan()`, `RENDER_PLAN_CHANGED`) is stable                                                                                                             | [Rendering changes](./2-rendering-changes.md#the-render-plan)                                                    | In the code |
| Names that changed after 6.0.0-beta.2                                                                                                                                                                          | [From a 6.0 beta to 6.0](./5-from-a-6-beta.md)                                                                   | In the code |

<DocCardList items={useCurrentSidebarCategory().items.filter(item => item.docId !== 'migration-guides/6x/index')}/>
