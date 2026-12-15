# OHIF after the Cornerstone3D 6.0 display changes

**Implementation plan · 15 December 2026 · OHIF code unchanged**

Start by deleting the responsibilities of [`ViewportReadings`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts).
For an ordinary viewer, accepting a SEG should register one working
segmentation. Cornerstone will show it in the panes where it belongs,
including panes opened later. There is no page-wide “add to viewport”
step. A second reader, a linked layout and a private review are explicit
workflow choices.

**Recommendation** — Keep the existing OHIF services. Move the small
amount of reusable layout logic into a pure function beside the viewport
service. Keep accept, dismiss and layer commands at the application
boundary. Introducing an overlay service now would give extensions a
second way to control the same data. Reconsider a public service if two
rendering backends need to share an independent review workflow.

## What the audit found

The [OHIF branch](https://github.com/OHIF/Viewers/tree/93198eedff374cb37d266e21901ba070ecea145d)
still targets the [earlier display API](https://github.com/cornerstonejs/cornerstone3D/tree/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee).
I checked the same OHIF sources twice with TypeScript against built package
declarations, first with that version of Cornerstone, then with the revised
library in this checkout. There were 9,406 existing diagnostics and 9,483
with the revised declarations. Matching file, line, column and error code
gave **77 new diagnostics**. These are a migration inventory. Several
come from a single call. The check did not run OHIF or establish a clean
OHIF build.

**What ran in Chrome** — Two isolated checks used the TypeScript examples
below and real Cornerstone planar viewports with synthetic data. A late
pane saw accepted masks. A wildcard pane excluded the pending review.
Repeated removal, restore, re-addition, a missing filter key and access
for readers A and B behaved as intended. A hidden editable row accepted
a rename. Editing disabled during a dialog, a changed label, a replaced
pane lookup, cancellation and a lock each prevented the write. These
checks exercise the integration boundary. The OHIF UI, hanging protocols,
files and service lifecycle still need the downstream tests in section 6.

| Area in OHIF | New diagnostics | First change |
| --- | ---: | --- |
| `ViewportReadings.ts` | 19 | Retire the page map, peer scans, active list diff and protection tracking. |
| `SegmentationService.ts` | 12 | Keep loading and cache ownership. Use narrower style types, explicit setters, action checks and data handles. |
| Viewport service, presentation store and download form | 5 | Replace the saved object with a filtered `DisplaySnapshot`. Split navigation from visibility. |
| Cornerstone commands and measurement initialization | 4 | Use the selected segmentation's preview, point removal and lock handles. |
| Measurement tracking, SR tools and TMTV | 6 | Replace viewport updates and element queries. Use `annotation` for drawing rows. |
| Ten test files | 31 | Replace page-policy fixtures with behavior tests. Retain the regression assertions below. |

The first two files account for **31 of 46 application diagnostics**.
The other 31 diagnostics are in tests. Source inspection also found
behavior that still type-checks, including ignoring a refused removal,
saving a dialog after its original pane was replaced, and restoring an
old scope over a stricter stage. The [review record](review-decisions.md#ohif-03)
distinguishes observed behavior from the intended migration.

## What the reader should see

| Action | Result |
| --- | --- |
| Draw a local mask, contour or Length | It goes to `default` automatically. No collection picker. |
| Accept a SEG in the ordinary viewer | Register it once in `default`. Other compatible panes see the same data. Scrolling, orientation, scope and local removals still matter. |
| Show a signed report beside editable work | Protect the imported records at registration. Use `editing: false` when the whole comparison pane is for review. |
| Open a PET/CT comparison | The protocol shares annotations between compatible CT, PT and fusion panes. Group 10 stays separate from group 20. |
| Work as reader A and compare against B | Only A receives new work. B's findings can be inspected. No reader prompt in the standard viewer. |
| Accept a brush preview | One edit. Undo reopens the preview for that segmentation and phase. Rejecting it again leaves Redo available. |

These snippets use the public package exports. The first function is all
the ordinary accept path needs **after** OHIF has decoded the SEG, checked
the pending request and ensured the revision has not already been loaded.

```ts
import type { Types as Core } from '@cornerstonejs/core';
import {
  batch, display, segmentation, utilities, type Types,
} from '@cornerstonejs/tools';

type Input = Parameters<typeof segmentation.addSegmentations>[0][number];

function registerWorkingMask(input: Input, destination = 'default') {
  return segmentation.addSegmentations([
    { ...input, collectionId: destination },
  ]);
}

function compareReaders(left: Core.IViewport, right: Core.IViewport) {
  const a = display.forViewport(left);
  const b = display.forViewport(right);
  return batch(() => {
    a.configure({ collections: { alice: 'edit', bob: 'view' } });
    b.configure({ collections: { bob: 'view' }, editing: false });
  });
}

function sharePetCtAnnotations(viewport: Core.IViewport) {
  display.forViewport(viewport).configure({
    scope: { annotation: { dimensionGroup: 'same' } },
  });
}
```

The example starts with fresh panes. An editable `default` is preferred.
Otherwise a single concrete editable destination is automatic. Supply
`drawTo` explicitly when several destinations are possible. An explicit
destination that loses access cannot redirect a drawing to another
reader. Check the intended pane's `drawTo` and `check('create')` before
starting a working import. If either is unavailable, explain why the
reader cannot accept into that layout.

## Recommended change sequence

### Align the renderer before comparing images

OHIF still pins `@kitware/vtk.js` 36.4.1 in `cornerstone`,
`cornerstone-dicom-seg` and `cornerstone-dicom-pmap`. Its
[shared resolver](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/.rspack/resolveConfig.js#L45-L75)
also controls linked packages. I checked the 75 distinct vtk.js paths
in the built Core, Tools and polymorphic segmentation modules. All 75
resolved to 36.4.1 with the viewer configuration. Changing only that alias
in memory resolved all 75 to 38.2.20. Both versions have the files, so
checking that imports succeed cannot catch this version mismatch. This
was a resolution check. The viewer still needs a build and rendering tests.

Before running the candidate viewer, update the three pins and lockfile.
Follow the [rendering dependency migration](../../packages/docs/docs/migration-guides/6x/4-upgrade-step-by-step.md#direct-rendering-and-adapter-dependencies).
Extend the
[shared library test](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/app/src/__tests__/linkedCornerstoneSharedLibraries.test.js)
to assert the vtk.js version as well as module identity for both linked
and installed packages. Check window presets, MPR window levels, label
outlines, contours and 3D surfaces before reviewing screenshots.

Also check the worker bundle for the in-repo `@cornerstonejs/polyseg-wasm`
module. Remove the old `@icr/polyseg-wasm` dependency after checking extension
consumers. OHIF's `dcmjs` 0.52.0 and the adapters' scoped `@dcmjs-org/*` 1.1.0
imports currently resolve separately. Review those imports and extension
peers together. Verify SEG import, export and private-tag removal, plus
SR and RTSTRUCT hydration. Keep the baseline viewer on its original versions.

### 1. Move pane policy to the layout boundary

Today [`changePage`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L227-L233)
rewrites a global map and loops over mounted panes. A second path scans
peers. Another diffs segmentation lists after display events. Remove all
three and `protectedReads`. A newly decoded dataset should not trigger a
rewrite of every pane's options.

- In [`CornerstoneViewportService`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L507-L591),
  attach to the actual viewport after enable, before showing the new
  source. Reapply the layout on a stage change even if the instance
  survives. Leave ordinary scrolling and metadata refresh alone.
- In [`ViewportGridProvider`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/ui-next/src/contextProviders/ViewportGridProvider.tsx#L184-L198),
  replace a collection map as a unit. Recursively merging A with B
  leaves A visible. Replacing the entire display object can drop the
  stage's dimension rule. Pass stage and pane choices separately to a
  private `resolvePaneDisplay` function. Compute final access from the
  current layout and authorization, including the drawing destination.
- Restore only compatible choices from
  [`useSegmentationPresentationStore`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/stores/useSegmentationPresentationStore.ts#L13-L73).
  Keep the existing duplicate-pane keys. Drop stale target IDs, expired
  review conditions, old stage constraints, `editing`, `collections` and
  `drawTo`. Save explicit selections only. Persisting the computed fallback
  would pin a mask the user never picked. Preserve eyes and styles.
- Apply the resolved rules last. A `scope.default` supplies both families.
  An explicit family replaces its source rules. Combine required phase
  constraints when resolving a pane override. A saved scope cannot remove
  a required condition. Reconstruct local layer exclusions before restore.
  Use `snapshot('effective')` for download rendering on a separate viewport.
  Never restore editing rights from a download snapshot.

```ts
function mountPane(
  viewport: Core.IViewport,
  compatibleChoices: Types.DisplaySnapshot,
  resolvedLayout: Types.DisplaySettings
) {
  const view = display.forViewport(viewport);
  return batch(() => {
    view.restore(compatibleChoices);
    view.configure(resolvedLayout);
  });
}
```

An empty compatible snapshot resets the pane. In the absence of custom
layout options the library supplies defaults. Use `configure` alone for
local patches. This avoids inheriting a previous stage's `drawTo` or
reader list. Measure full loads before changing viewport recreation.

Add the annotation exception to the PET/CT panes in
[the TMTV hanging protocol](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/tmtv/src/getHangingProtocolModule.ts)
and any equivalent PET/CT protocol. Preserve the library defaults for
general series comparison. In both cases, mismatched frames, phases and
geometry still matter.

### 2. Give each imported revision one owner

Keep the revision and in-flight loading logic in
[`SegmentationService.loadRead`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L466-L520).
Pass the destination into SEG and RTSTRUCT registration. Remove the
hardcoded display-set collection in
[`assembleSegmentationDataForSEG`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/assembleSegmentationDataForSEG.ts#L55).
Keep the source ID as provenance. A different SOP revision is different
data, even when the display-set ID is reused.

1. **Open** — A [thumbnail double-click](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/default/src/customizations/studyBrowserCustomization.ts#L63-L92)
   captures the original viewport, intended working destination and
   immutable source revision. Resolve the referenced image assignment
   through the active protocol. In [linked four-up](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/hps/fourUp.ts#L42-L118),
   update all four panes sharing `activeDisplaySet`, including 3D. In a
   manual grid update only the selected pane. Neither a shared frame nor
   an overlay synchronization group defines a source assignment. If
   loading replaces the original instance, bind the prompt to the
   replacement created by this request, before offering Yes.
2. **Review** — Keep the [prompt](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/promptHydrationDialog.ts#L90-L195)
   and pending data in the initiating pane. Use a private, protected
   source with a distinct identity and exclude it from wildcards in
   other panes. A user lock or `readOnly` by itself cannot hide a
   source. A pending import is independent of a brush preview.
3. **Yes** — Recheck the bound pane, request, source revision and
   **working** access immediately before registration, including after
   any asynchronous decode. If review temporarily disabled editing,
   restore the current working layout before checking the destination.
   Do not authorize from the private review pane or the newly focused
   pane. Reject a changed destination and report it. Register once or
   reuse the existing working data. Keep source permissions. Never
   move an existing record between readers by patching its collection.
   Preserve image sources, camera, window and 3D preset.
4. **No, stale response or Escape** — Release this request's pending
   source and restore the working presentation. Leave accepted data and
   peer previews intact. Release only resources owned by this request.
   Use independent cache references if the working copy shares images.
5. **Reopen** — Return the same working segmentation with its edits.
   Repeated acceptance and concurrent requests for the same revision
   must converge. A request for a different destination must never
   silently reuse another reader's edit buffer. Independent editable
   copies are an explicit custom application workflow.

For SR, keep protected original graphics and the accepted working
annotations separate. Set `readOnly: true` on protected data at
registration, including [`addSRAnnotation`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-sr/src/utils/addSRAnnotation.ts#L67)
and [`hydrateStructuredReport`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-sr/src/utils/hydrateStructuredReport.ts#L212)
where required. Collection `lineDash` can still style the originals.
Only the owner of the restriction may later change it. User locks use
the live annotation, segmentation or segment handle. Remove comparisons
against `inspect().target` object identity.

### 3. Make the menu verbs literal

Use the same commands for local masks, SEG and RTSTRUCT in the panel and
overlay menu. Remove the branch in
[`removeLayer`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L317-L330)
that dismisses a reading for one origin and closes an eye for another.

| Command | Implementation | What remains |
| --- | --- | --- |
| Eye | `view.setVisible(target, false)` | The row and stored data. |
| Remove from this viewport | Exclude this segmentation in the pane's record rule. | Its siblings, all peer panes, data, history and pending previews. |
| Add as Layer | Remove the local exclusion and open the eye. Recheck compatibility. | Other filters and all peer choices. |
| Dismiss reading | Close the relevant review through OHIF. | Working data, independent reviews and previews. |
| Delete | Check the pane and data. Call the removal API and check its return. | Protected or refused data. |
| End the dataset's lifetime | Call top-level `unload` for the actual owned target after releasing consumers. | Unrelated data and history. |

A collection map cannot remove one of two masks in `default`. Register
one OHIF rule at extension startup. Keep an immutable set of excluded
IDs in the existing presentation store. The scalar key identifies a
specific version of those choices and their image context. The rule
can also enforce a private review and the existing
[display-set compatibility check](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/isDisplaySetOverlayable.ts).
An RTSTRUCT can overlay its referenced stack. Sharing a frame alone
does not qualify an unrelated scout for automatic overlays.

```ts
declare module '@cornerstonejs/tools' {
  interface RecordScopeKeys {
    ohifLayerSet: string;
  }
}

type LayerChoices = {
  excluded: ReadonlySet<string>;
  allowsCollection(id: string): boolean;
  compatible(segmentationId: string): boolean;
};

function installLayerRule(resolve: (key: string) => LayerChoices | undefined) {
  return display.addScopeKey('ohifLayerSet', {
    annotation(item, key) {
      return resolve(key)?.allowsCollection(item.collectionId ?? 'default') === true;
    },
    segmentation(item, key) {
      const choices = resolve(key);
      return !!choices &&
        choices.allowsCollection(item.collectionId ?? 'default') &&
        !choices.excluded.has(item.segmentationId) &&
        choices.compatible(item.segmentationId);
    },
  });
}

function applyLayers(
  view: Types.ViewportDisplay,
  nextKey: string,
  reopen?: Types.SegmentationTarget
) {
  return batch(() => {
    view.configure({ scope: { where: { ohifLayerSet: nextKey } } });
    if (reopen) view.setVisible(reopen, true);
  });
}
```

`resolve` must be synchronous. Save the actual choices with the
presentation, rebuild them before using a key and release obsolete
versions when no longer referenced. Issue a fresh key on change.
Unknown keys fail closed. Install the privacy rule on wildcard panes
**before** registering a private review. For a local mask, allow normal
Cornerstone matching unless the user excluded it. For an import,
`compatible` also checks site policy, explicit additions and the pane's
underlying sources. Owned contours and segments inherit their
segmentation's result. No second graph of annotations or segments is
needed. Retain the rule disposer for extension teardown.

### 4. Reduce panel work and fix navigation

- Keep [`subscribeToViewport`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L199-L216)
  for remounts. In [`useViewportSegmentations`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/hooks/useViewportSegmentations.ts#L141-L199)
  ignore unrelated standalone annotation moves. Keep events for owned
  contours, membership, selection, color, locks, data availability and
  changed representations. Coalesce refreshes. Read `view.list('segmentation')`
  once for the panel. Use `wouldDraw` for the overlay menu. Resolve
  segment detail only for expanded or changed rows.
- Read `view.activeSegmentationId` directly. An explicit choice survives
  an eye change. Without a choice, the library selects an eligible
  open mask in the appropriate mode. Set `activeSegmentationId` only on a
  real selection. Keep the active segment index on its segmentation.
  Inspecting a segment in a comparison pane must leave the next editable
  brush stroke alone.
- Use typed style targets and named setters. Narrow by target before
  choosing the overload. Read `view.getSegmentColor(target)` for the
  current representation. Use `setRepresentation` to switch that pane's
  layer. Keep the fusion background and the active segmentation separate.
- Change [`measurementViewports`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L711-L725).
  A hidden, eligible Length can navigate. See [the in-place check](../../packages/docs/docs/migration-guides/6x/6-display-layer.md#build-a-panel-from-the-same-decisions-as-the-renderer).
  Leave its eye closed. When considering replacement, require access
  to the collection in the intended layout and respect private reviews.
  Recheck eligibility once the new source is bound. A missing `mode`
  means the collection is absent.
- Update `DICOMSRDisplayTool` and `SRPointTool` to read eligible drawing
  rows with `view.list('annotation')`, use the display facts and the
  tool's geometry test, and resolve UIDs with `annotation.state.getAnnotation`.
  Use `annotation.state.getAnnotations({ toolName, FrameOfReferenceUID })`
  for a stored query, including hidden records. Keep OHIF's measurement
  terminology in its own service and UI.

### 5. Put one guard around the five panel dialogs

The ten revision captures have different purposes. In [`commandsModule`](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L1914-L1972)
consolidate the label and color paths at lines 749, 873, 1918, 1934
and 1949. Keep geometry calculation, the two statistics jobs and the
two TMTV export paths separate. Exporting protected data is a read.
Cornerstone's internal `runEdit` also checks drawing conditions that do
not apply to a rename.

```ts
async function editPanelValue<T>(
  original: Core.IViewport,
  currentAtOriginalId: () => Core.IViewport | undefined,
  target: Types.FindingTarget,
  ask: () => Promise<T | null>,
  save: (value: T) => boolean
) {
  function allowed() {
    if (original.isDestroyed || currentAtOriginalId() !== original) return false;
    const view = display.forViewport(original);
    const row = view.inspect(target);
    return view.editing && row?.eligible === true && row.mode === 'edit' &&
      display.check('edit', target).allowed;
  }

  if (!allowed()) return 'refused';
  const unchanged = utilities.captureRevision(target);
  const value = await ask();
  if (value === null) return 'cancelled';
  if (!unchanged() || !allowed()) return 'stale';
  return save(value) ? 'saved' : 'refused';
}
```

Capture the original ID in the lookup closure. A focus change cannot
redirect it. Normalize Escape and dialog dismissal to `null`. Call the
synchronous data setter only when changed, for example
`segmentation.updateSegment(target, { label }, { recordHistory: true })`.
Show a reason on refusal or a stale result. A hidden row can be renamed.
A view-only pane cannot authorize a save. Use action-specific
`view.check` calls for drawing, deletion and lock buttons.

Let OHIF own keyboard routing. Ignore text inputs and repeats. Send
Backspace to `annotation.removeLastPoint(viewport)` before considering
a selection delete. Bind accept and reject to
`segmentation.getPreview(viewport)`. Check the returned boolean. Escape
first belongs to an open dialog, then to the current interaction.
See the [hotkey audit](hotkey-audit.md) for the remaining bindings.

### 6. Move callers and prove the behavior

Keep familiar extension commands and panel hooks as the entry points.
Route them through the single owner above. Where an old command's meaning
has split, give the actions distinct titles and document the replacement.
Do not silently reinterpret “remove” as “delete” or “dismiss”. Migrate
the built-in modes, SR, measurement tracking, downloads and TMTV in the
same change. Remove the old class, obsolete mocks and peer subscriptions
once callers have moved. Publish a short migration table for extensions
using service methods directly. Recheck the 77 diagnostic locations
and compare the entire diagnostic set for moved failures.

| Regression gate | Required observation |
| --- | --- |
| Default, reader A/B, late pane, duplicate pane, wildcard | One registration. No private review leaks. A rejected or superseded request cannot mutate working data. Duplicate acceptance preserves edits. |
| Layout restore and PET/CT | Same presentation key across stage changes. Access cannot widen. A Length on CT reaches PT and fusion in the comparison protocol. Group 10 cannot leak to 20. |
| `SEGHydrationFrom3DFourUp`, linked | Log source IDs, focal point, orientation, window and preset before open, before Yes and after Yes. All four switch from series 2 (20 images, 10 mm, 100/40) to 5 (79 images, 2.5 mm, 400/40) **before** Yes. Yes leaves those settings intact. |
| Same fixture, manual 3×2 | Only the selected background changes. After Yes, assert the exact compatible set with the overlay visible. Confirm the incompatible panes are unchanged before replacing a screenshot. |
| Issue 6090 and eye-off navigation | Remove and re-add one import and two local masks, down to an empty selector. A peer preview survives. Click a hidden Length from another slice and verify movement with its eye closed. |
| Dialogs and MPR editing | Focus moves are safe. Replacement, lock, access loss, layer removal and target changes block save. A scroll or eye change alone allows it. Toggle editing mid-stroke. Select segment 3 in axial and paint 3 in sagittal. |
| `Scoord3dProbe`, SEG overlay, study panel | Check point location and acquired versus interpolated slice first. Isolate top-right overlay brightness from bottom-left image noise. Check study ordering and Undo buttons independently. |
| `RTHydrationThenMPR` and panel refresh | Measure **click to complete cuts** for 31 segments and 2,265 contours. Record conversion counts and stale jobs. Count rebuilds on 40 unrelated Length moves, 20 wheel steps, a contour change and a real segmentation edit. |

Run the same cases on pinned base and candidate builds with one browser,
backend and fixture set. Retain per-case outcomes including the two
volume-cropping cases that varied between runs and the separate
intermittent `ManuallyDrawnSegmentation:432`. Keep the six repeatable
[review differences](review-decisions.md#ohif-01) open until compared.
The [Cornerstone worker measurements](measurements.md) exclude OHIF
layout and hydration. They cannot establish an end-to-end OHIF time.

