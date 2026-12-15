# Cornerstone3D 6.0 and OHIF viewport display review

This log records the 6.0 review and the decisions behind the migration.
Review observations refer to the [pinned revisions](#reviewed-revisions).
See [verification](verification.md) for the local implementation,
[integrated measurements](performance-integration.md) for the final build and
[the OHIF plan](ohif-plan.md) for the downstream work.

**Agreed · [Viewport display API](./display-api.md) · [Lock API](./lock-api.md) · [Batch API](./batch-api.md) · [Segmentation-owned previews](#preview-ownership) · [Undo after Accept](#undo-after-accept) · [Contours with holes](./contour-holes.md)**

## Implementation order

**Approved 14 December 2026.** This pass covers Cornerstone3D and the
OHIF audit. OHIF implementation is separate.

1. **Cornerstone first.** Implement the agreed library changes, including
   [5.x compatibility](#reg-01-decision) and the [vtk.js upgrade](#rendering-dependency-upgrade).
   Keep the public API, examples, migration guides and codemods in sync.
   Run focused tests as each change lands.
2. **PolySeg last within Cornerstone.** Track the separate `polyseg-wasm`
   memory and speed work while working on the rest of the library. Let
   that work finish before integrating it or editing the overlapping paths.
   Review the finished changes alongside the [contour API](#mig-05) and
   [hole geometry](./contour-holes.md). Verify output, peak memory and
   runtime on matching inputs so the integration preserves the improvements.
3. **Verify the integrated library.** Run the full applicable Cornerstone
   suites, including rendering and migration checks. Investigate failures
   and fix regressions. Update affected baselines for verified intentional
   changes, document why each changed and rerun the tests. Keep the
   [verification record](#test-04) tied to the tested revision.
4. **OHIF follows separately.** Review overlay handling against the finished
   Cornerstone API. Simplify the integration, then decide whether any
   remaining OHIF responsibilities warrant a dedicated service and a
   migration path. No new OHIF service has been approved.

### Mobile viewport checks

**Agreed 15 December 2026.** Use [one or two visible panes](mobile.md#one-or-two-panes-on-a-phone)
on Android phones and iPhones. A single fusion viewport may contain
both CT and PET. Compare that presentation with fusion beside a separate
CT viewport. Use four panes for desktop, iPad and tablet comparisons.
This defines our test layouts. Applications can still choose their
viewport count. Keep the [CI smoke check](mobile.md#proposed-mobile-ci-smoke-test)
as a proposal until the team selects the runners.

## Approved viewport display model

**Approved 14 December 2026.** The [API guide](./display-api.md)
shows the ordinary viewer, PET/CT comparison and independent readings.

| Owner | Responsibility |
| --- | --- |
| Application startup | Optionally supply [scope defaults](#scope-at-initialization) through `cornerstoneTools.init({ display: { scope } })`. Ordinary apps need no display configuration. |
| Cornerstone defaults | [Annotations match their source display set. Segmentations can cross compatible series.](#cross-series-defaults) Both respect dimension groups. OHIF PET/CT comparison panes also share annotations. |
| Viewport | Own its scope, [editing switch and active segmentation](#active-segment-and-editing), [collection map and drawing destination](#disp-05-decision). Use `display.forViewport(viewport).configure(…)` for changes. |
| Segmentation | Own the active segment index across MPR panes and the [preview for each dimension group](#preview-ownership). |
| Closed contour | Own its outer boundary and [all holes](./contour-holes.md) in one annotation. Store a filled island as a separate contour. |
| Stored item | Own [user locks and application protection](./lock-api.md) across panes. |
| Display | Share style defaults and [registered rule definitions](#custom-source-rules). Each viewport can customize styles and choose its own rule values. |
| OHIF | Resolve [hanging protocols and overlays](#ohif-viewport-settings), manage imported readings and [restore compatible presentation](#ohif-07). Handle [layer removal](#ohif-04), [measurement navigation](#ohif-05) and [panel edits](#ohif-06). |

This supersedes live global scope inheritance, global collection maps,
shared collection lists and collection resets through `null`. The built-in
`default` collection remains automatic. Disabling editing preserves the
display, selection and pending preview.

### Decision audit

**14 December 2026 · 58 review entries checked.** Decisions describe the
revised design. Branch examples and test observations describe the
[reviewed revisions](#reviewed-revisions), including behavior we intend
to change. Use the decisions here when the original proposal differs.

| Boundary | Rule for implementation |
| --- | --- |
| [5.x compatibility](#reg-01-decision) | Preserve every applicable capability and fix. Keep public calls that still fit. A replacement needs a migration guide, codemod coverage and a verified equivalent. Account for all 36 changes before release. |
| Stored data and display | [Storage queries](#disp-02-decision) select records. [Eligibility](#api-02-options) controls pane membership. Closing an eye preserves the row and location navigation. [Removing a layer](#ohif-04) drops the row in one pane. |
| [Display actions](#api-03-walkthrough) | Use `configure()` for viewport options, typed setters for visibility, style and representation, `batch()` for coordinated changes and `snapshot()` with `restore()` for saved presentation. Retire display `set()` and `update()`. |
| Editing and protection | A pane's [editing switch](#active-segment-and-editing) and collection mode govern actions from that pane, including [panel saves](#ohif-06). [Locks and application restrictions](#lock-api) protect stored items across panes. Losing edit access [cancels only the unfinished stroke](#interrupted-brush-strokes). |
| Selection and previews | A pane selects a segmentation. That segmentation owns its active segment and a [preview per phase](#preview-ownership). Use `segmentation.getPreview(viewport)`. [Undo after Accept](#undo-after-accept) reopens the preview. A view-only pane cannot [reject it](#rejecting-a-shared-preview). Rejecting a restored preview [preserves Redo](#redo-after-reject). |
| Calculated values and tool state | [Keep existing statistics](#calculated-values). [Temporary guides](#temporary-tool-state) are tool state. The raw-query discrepancy is a follow-up to that distinction. |
| History and cleanup | [Undo and Redo](#arch-02-decision) use one timeline. A live read-only restriction holds an affected step. [Unload](#lock-04-decision) retires dependent steps. Changing the layout does neither. |
| [Contour editing and import](#imported-annotation-links-and-undo) | A hole is part of the contour geometry. One gesture creates one Undo step. Validate and convert legacy hole links once during import. |
| [Batch operations](./batch-api.md) | Use a separate `batch()` for data edits and presentation changes. A changed lock batch creates one Undo step. A display batch preserves history and refreshes each changed display once. A mixed call applies nothing. |
| Layout and scope | A saved scope can survive different [startup defaults](#scope-at-initialization). The current [OHIF layout](#ohif-07) still enforces its explicit constraints and permissions. |
| [Opening and accepting a SEG](#ohif-02) | On open, OHIF switches the referenced image series for the linked source group or just the selected manual pane. The pending SEG stays in that pane. Accept shares one working SEG with eligible panes while keeping their image sources. |

### Implementation follow-up

- **14 · Migration and codemods.** The implementation follows option A for
  [MIG-07](#mig-07) through [MIG-10](#mig-10). Use the pinned CLI for
  equivalent rewrites and review ambiguous sites by file and line.
  See the [sample viewer](../../packages/codemods/test/viewer) and
  [measured migrations](../../v6-ohif-codemod-dry-run.md).
- [Temporary tool state](#temporary-tool-state) and stored records have
  separate lifetimes. [Scope and eligibility](#disp-05-decision) stay
  separate from a closed eye.
- The [performance measurements](measurements.md) include smoothing,
  the cost of large masks, preview replay, MPR cuts and the PolySeg
  handoff. [OHIF workflow checks](ohif-plan.md) remain downstream.

## Review findings

The last column links to local results or identifies work that still
belongs to OHIF. Severity and release priority are the reviewer's
original ratings.

The [original editing proposal](./editing-proposal.md) and [walkthrough](./editing-walkthrough.html)
show the earlier viewport-owned design and its superseded Undo and lock examples.
[Evidence and release checks](./editing-evidence.md) cover all seven lock
findings, all six preview findings and the shared history.

**API-03 · Option D agreed** · The [walkthrough](#api-03-walkthrough) and
[interactive examples](./display-api-walkthrough.html) illustrate the
[display actions](./display-api.md#display-actions), [batch API](./batch-api.md)
and [save and restore](./display-api.md#save-and-restore). The [source rules](#flat-scope-keys),
[custom comparisons](#custom-source-rules) and [record filters](#disp-03)
are agreed.

| Finding | Priority | Rank | Decision | Implementation |
| --- | --- | --- | --- | --- |
| [REG-01](#reg-01) · Changes after 5.19.4 through 5.29.5 | P0 · Blocks release | 1 of 10 | [Agreed · Option B, preserve capabilities and fixes](#reg-01-decision) | [36 changes accounted for](#post-fork-inventory) |
| [DISP-01](#disp-01) · Measurements across series in PET/CT | P1 · Resolve before release | 3 of 10 | [Option B and OHIF PET/CT override agreed](#cross-series-defaults) · [Initialization and local scope agreed](#scope-at-initialization) | [Cornerstone](verification.md) · [OHIF pending](ohif-plan.md) |
| [DISP-02](#disp-02) · Stored annotations and viewport filtering | P1 · Resolve before release | 3 of 10 | Agreed · Option B, remove count API | [Library checks](verification.md) |
| [DISP-03](#disp-03) · Filtering findings by reviewer, lesion or status | P2 · Before API freeze | — | Agreed · Option D, app-defined rules in `scope.where` | [Library checks](verification.md) |
| [DISP-05](#disp-05) · Collection membership and visibility | P3 · Minor | — | Agreed · `edit` and `view` only, omit other collections | [Library checks](verification.md) |
| [DISP-06](#disp-06) · One representation per segmentation per viewport | P2 · Before API freeze | — | Agreed · Keep behavior | [Display guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md) |
| [DISP-07](#disp-07) · 3D surfaces in another frame of reference | P2 · Before API freeze | — | Agreed · Keep behavior | [Display guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md) |
| [PREV-01](./editing-evidence.md#preview-findings) · Scroll reverses Undo | P1 · Resolve before release | 2 of 10 | [Undo restores the editable preview. Navigation never commits it.](#undo-after-accept) [Reject preserves Redo.](#redo-after-reject) | [Library checks](verification.md) |
| [PREV-02](./editing-evidence.md#preview-findings) · Closing a pane accepts work | P1 · Resolve before release | 2 of 10 | Agreed · Closing a pane preserves the segmentation's preview | [Library checks](verification.md) |
| [PREV-03](./editing-evidence.md#preview-findings) · Implicit Enter and Escape | P2 · Before API freeze | — | App bindings agreed in MIG-04 · Resolve the selected segmentation and phase | [Cornerstone](verification.md) · [OHIF pending](ohif-plan.md) |
| [PREV-04](./editing-evidence.md#preview-findings) · Pending, acceptance and pane ownership disagree | P2 · Before API freeze | — | [Agreed · The segmentation owns the preview](#preview-ownership) | [Library checks](verification.md) |
| [PREV-05](#prev-05) · Large previews block the main thread | P2 · Before API freeze | 7 of 10 | Agreed · Option A, optimize sparse maps | [Measured](measurements.md) |
| [PREV-06](./editing-evidence.md#preview-findings) · A blocked draft disappears | P3 · Minor | — | [A read-only segmentation keeps its preview](#prev-06) · [Reject requires pane edit access](#rejecting-a-shared-preview) | [Library checks](verification.md) |
| [Combined checks](./editing-evidence.md#additional-findings-from-the-combined-checks) · Navigation writes from a view-only pane and Cancel reaches peer jobs | P1 proposed · Resolve before release | — | Explicit writes only · Scope preview actions to the selected segmentation and phase | [Library checks](verification.md) |
| [ARCH-01](#arch-01) · Duplicate ownership and undo identity | P2 · Before API freeze | — | Agreed · Option B, state owns identity and relationships | [Library checks](verification.md) |
| [ARCH-01 follow-up](#imported-annotation-links-and-undo) · Inconsistent family deletion | P1 proposed · Resolve before release | — | Agreed · Option C, [one contour with holes](./contour-holes.md) · Option B for legacy hole imports only | [Library checks](verification.md) |
| [ARCH-02](#arch-02) · Ownership of editing history | P2 · Before API freeze | 6 of 10 | Agreed · Option A, keep shared history in core | [Library checks](verification.md) |
| [ARCH-03](#arch-03) · Repeated contour map construction | P3 · Minor | — | Agreed · Option A, one snapshot per operation | [Measured](measurements.md) |
| [ARCH-04](#arch-04) · Background labelmap checks scan every layer | P3 · Minor | — | Agreed · Option A, keep fingerprinting | [Measured](measurements.md) |
| [PERF-04](#perf-04) · RTSTRUCT contours delayed on MPR | P1 · Resolve before release | 4 of 10 | [Agreed · Investigate separately](#performance-review) | [Measured](measurements.md) · [OHIF pending](ohif-plan.md) |
| [PERF-01](#perf-01) · Annotation scans during rendering and hit testing | P2 · Before API freeze | 7 of 10 | [Agreed · Investigate together](#performance-review) | [Measured](measurements.md) |
| [PERF-02](#perf-02) · Panel subscriptions trigger full list rebuilds | P2 · Before API freeze | 7 of 10 | [Agreed · Investigate together](#performance-review) | [Measured](measurements.md) |
| [PERF-03](#perf-03) · Cost of individual visibility, lock and style changes | P2 · Before API freeze | 7 of 10 | [Agreed · Investigate together](#performance-review) | [Measured](measurements.md) |
| [PERF-05](#perf-05) · OHIF rebuilds the segmentation panel during a Length drag | P2 · Before API freeze | 8 of 10 | [Agreed · Investigate together](#performance-review) | [Measured](measurements.md) · [OHIF pending](ohif-plan.md) |
| [OHIF-01](#ohif-01) · Three OHIF screenshot differences on both builds | P1 · Review finding | — | Agreed · Investigate SCOORD3D first, then the SEG overlay. Study panel is lower priority. | [OHIF work pending](ohif-plan.md) |
| [OHIF-02](#ohif-02) · Opening and accepting a SEG in four-up and manual 3×2 layouts | P2 · Before API freeze | — | Agreed · Option B, follow the hanging protocol on open and preserve sources on acceptance | [OHIF work pending](ohif-plan.md) |
| [OHIF-03](#ohif-03) · Collection policy, active segmentation and read-only reports | P2 · Before API freeze | 8 of 10 | Agreed · [Per-viewport settings](#ohif-viewport-settings), [selection](#active-segment-and-editing) and [one working SEG](#ohif-seg-import) | [OHIF work pending](ohif-plan.md) |
| [OHIF-04](#ohif-04) · Panel removal, dismissal and pending work | P2 · Before API freeze | 8 of 10 | Agreed · Remove only from this viewport and preserve previews | [OHIF work pending](ohif-plan.md) |
| [OHIF-05](#ohif-05) · Jump to a measurement with its eye closed | P2 · Before API freeze | 8 of 10 | Agreed · [Navigate without revealing](#api-02-options) | [OHIF work pending](ohif-plan.md) |
| [OHIF-06](#ohif-06) · Dialog saves and revision checks | P2 · Before API freeze | 8 of 10 | Agreed · One OHIF helper checks the original pane at open and save | [OHIF work pending](ohif-plan.md) |
| [OHIF-07](#ohif-07) · Viewport lifetime and saved scope | P3 · Minor | 8 of 10 | Agreed · Current layout constraints take precedence over saved settings | [OHIF work pending](ohif-plan.md) |
| [TEST-01](#test-01) · Active outline screenshot | P2 · Before API freeze | 10 of 10 | Agreed · Cover both selections | [Library checks](verification.md) |
| [TEST-02](#test-02) · Preview rejection and lifecycle | P2 · Before API freeze | 10 of 10 | Agreed · Test real drafts and prevent unintended commits | [Library checks](verification.md) |
| [TEST-03](#test-03) · Undo model and shipped history | P2 · Before API freeze | 10 of 10 | Agreed · Separate the evidence | [Library checks](verification.md) |
| [TEST-04](#test-04) · Reproducibility of verification results | P2 · Before API freeze | 10 of 10 | Agreed · Record settings and reconcile OHIF runs | [Cornerstone](verification.md) · [OHIF pending](ohif-plan.md) |
| [TEST-05](#test-05) · Test inventory and changed expectations | P3 · Minor | 10 of 10 | Agreed · Track behavior separately | [Case inventory](../../v6-test-parity.tsv) |
| [MIG-01](#mig-01) · Existing names with changed behavior | P2 · Before API freeze | — | Agreed · Audit and document retained calls | [Migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md) |
| [MIG-02](#mig-02) · Incorrect migration examples | P2 · Before API freeze | — | Agreed · Correct and test guide examples | [Migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md) |
| [MIG-03](#mig-03) · Removed wildcard imports | P2 · Before API freeze | — | Agreed · Keep explicit exports and document migration | [Migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md) |
| [MIG-06](#mig-06) · Five 5.x workflows | P2 · Before API freeze | — | Agreed · Option A, document alternatives without a new query | [Migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md) |
| [MIG-07](#mig-07) · Running the codemod and keeping its report | P1 · Resolve before release | 3 of 10 | Agreed · Pin 1.18.7 and verify the report | [Measured runs](../../v6-ohif-codemod-dry-run.md) |
| [MIG-08](#mig-08) · Rewrites that change behavior | P1 · Resolve before release | 3 of 10 | Agreed · Automate equivalent changes only | [Measured runs](../../v6-ohif-codemod-dry-run.md) |
| [MIG-09](#mig-09) · Legacy calls missed by the codemod | P2 · Before API freeze | — | Agreed · Exercise legacy calls with fixtures | [Measured runs](../../v6-ohif-codemod-dry-run.md) |
| [MIG-10](#mig-10) · Migrating a working viewer | P2 · Before API freeze | — | Agreed · Migrate a sample viewer | [Measured runs](../../v6-ohif-codemod-dry-run.md) |
| [MIG-05](#mig-05) · polySeg contour computation and storage | P2 · Before API freeze | — | Agreed · Option B, explicit computation and storage | [Migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md) |
| [LOCK-01](./editing-evidence.md#lock-and-history-findings) · A protected edit holds older history | P2 · Before API freeze | 6 of 10 | Agreed · Explain temporary holds and load protected references outside history | [Library checks](verification.md) |
| [LOCK-02](./editing-evidence.md#lock-and-history-findings) · Closing one reading clears unrelated history | P2 · Before API freeze | 6 of 10 | Agreed · Preserve independent Undo and Redo on unload and bulk release | [Library checks](verification.md) |
| [LOCK-03](./editing-evidence.md#lock-and-history-findings) · Lock and eye copies disagree | P2 · Before API freeze | 9 of 10 | Agreed · Store direct choices once and disable inherited lock toggles | [Library checks](verification.md) |
| [LOCK-04](#lock-04) · Protected deletion and application cleanup | P1 · Resolve before release | 3 of 10 | Agreed · Top-level `unload`, preserve unrelated history | [Library checks](verification.md) |
| [LOCK-05](./editing-evidence.md#lock-and-history-findings) · Unknown protection targets create collections | P3 · Minor | — | Agreed · Reject missing targets without creating data or history | [Library checks](verification.md) |
| [LOCK-06](./editing-evidence.md#lock-and-history-findings) · Legacy import flags | P3 · Minor | — | Agreed · Import flags once, serialize direct choices and document the 5.x change | [Library checks](verification.md) |
| [LOCK-07](./editing-evidence.md#lock-and-history-findings) · User lock, protected data and view mode | P2 · Before API freeze | — | [Agreed · Object lock methods, application read-only policy and pane access](./lock-api.md) | [Library checks](verification.md) |
| [MIG-04](#mig-04) · Keyboard shortcuts | P3 · Minor | — | Agreed · Option B, OHIF owns bindings and standalone viewers opt in | [Cornerstone](verification.md) · [OHIF pending](ohif-plan.md) |
| [API-02](#api-02) · Display rows and action checks | P2 · Before API freeze | — | Agreed · Option A, use existing checks | [Library checks](verification.md) |
| [API-03](#api-03) · Display setters, batch changes and style types | P2 · Before API freeze | — | [Agreed · Option D, typed actions, batching and explicit restore](#api-03-walkthrough) | [Library checks](verification.md) |
| [API naming](#annotation-and-measurement) · Annotation and measurement | API design | — | Agreed · Use `annotation` for drawings | [Display guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md) |
| [Labelmap edges](#smooth-labelmap-edges) · Smooth fill and outline | Display option | — | Agreed · Opt-in smoothing | [Measured](measurements.md) |
| [vtk.js upgrade](#rendering-dependency-upgrade) · Cornerstone3D and OHIF | Rendering dependency | — | Agreed · Latest stable vtk.js | [Cornerstone](verification.md) · [OHIF pending](ohif-plan.md) |

## Reviewed revisions

Both repositories used the `viewport-display` branch. References below describe
these snapshots, so later changes can be checked against the same evidence.

| Repository | Reviewed head | Development base | Released 5.x reference |
| --- | --- | --- | --- |
| Cornerstone3D | [`2e0c94376`](https://github.com/cornerstonejs/cornerstone3D/commit/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee) | [`90fb19572`](https://github.com/cornerstonejs/cornerstone3D/commit/90fb19572d2f0afa0093fbe7cb3e5d6dded2c7ce) | [`7a6af7983` · 5.29.5](https://github.com/cornerstonejs/cornerstone3D/commit/7a6af79837f5eb727e8326e4f4199b2d121bae14) |
| OHIF Viewers | [`93198eedf`](https://github.com/OHIF/Viewers/commit/93198eedff374cb37d266e21901ba070ecea145d) | [`db5a0c3e5`](https://github.com/OHIF/Viewers/commit/db5a0c3e5395e5869d564e7a6b2f89256d70f238) | [`18b95bc29` · using released Cornerstone 5.x](https://github.com/OHIF/Viewers/commit/18b95bc298df30c0e421ecd2f0b3bd37e1120b15) |

## REG-01

### 6.0 is missing work released after the 5.19.4 fork

**Recorded 2026-12-14 · P0 · Regression from 5.x · Source review only**

The reviewer found two missing public APIs and reported at least twelve gaps in
the 6.0 branch. An application using either call below cannot upgrade unchanged.
The reviewer found no recorded decision to drop these capabilities.

```ts
const voi = viewport.getVOILUTState()
const result = utilities.renderToImageDataCPU(image, options)
```

In 5.29.5, stack and volume viewports expose the first method. Core utilities
export the second function, which returns RGBA image data without a canvas.
Neither name occurs in `packages/core/src` at the reviewed 6.0 head.

**Potential impact.** Fractional rescaling could lose pixel precision even when
the scaled minimum and maximum look like integers. SEG exports could retain
private elements in shared functional groups. The reviewer did not render an
affected image or inspect an exported SEG. The later
[consumer checks](#consumer-results) cover decoding and the exported bytes.

### Post-fork inventory

The common ancestor is [`eee712024` · 5.19.4](https://github.com/cornerstonejs/cornerstone3D/commit/eee712024c5c8089f3a7bbbb654cadedd4baab6d).
The reviewer compared **36** subsequent changes by content and classified **16**
as present, **12** as missing and **8** as unresolved. The last group includes
legacy-class fixes, tests and dependency updates. The 6.0 implementation commit
does not enumerate the ports, so its message alone cannot establish coverage.

The first-parent history accounts for 36 changes, excluding release commits.
The final column records the implementation or replacement in this checkout
and names the evidence. The [verification record](verification.md) separates
the tested suites from source checks. The 16/12/8 split describes the review
at `2e0c94376`. It was never a classification of the updated code.

| First release | 5.x change | Behavior or dependency to check in 6.0 | 6.0 implementation and check |
| --- | --- | --- | --- |
| 5.19.5 | [#3023](https://github.com/cornerstonejs/cornerstone3D/pull/3023) | Check the utilities Jest project and coverage for `toFiniteNumber`. | Utilities has its own Jest project. See [`toFiniteNumberDefault.jest.js`](../../packages/utils/test/toFiniteNumberDefault.jest.js). |
| 5.19.6 | [#3110](https://github.com/cornerstonejs/cornerstone3D/pull/3110) | Pin the SAM weight URLs to a specific revision. The reviewed URLs used `resolve/main`. | The encoder and decoder in [`MarkerLabelmapTool.ts`](../../packages/ai/src/MarkerLabelmapTool.ts) both pin b64d0347. Source check only. No model download. |
| 5.19.7 | [#3008](https://github.com/cornerstonejs/cornerstone3D/pull/3008) | Read a `voiLUTFunction` string as one value. | The loader preserves a single string and selects the first window. See [`createImageVOI.spec.ts`](../../packages/dicomImageLoader/src/__tests__/createImageVOI.spec.ts) and [`defaultVolumeVOI.jest.js`](../../packages/core/test/defaultVolumeVOI.jest.js). |
| 5.19.8 | [#3032](https://github.com/cornerstonejs/cornerstone3D/pull/3032) | Emit `VOI_MODIFIED` when the planar compatibility API changes VOI. | The compatibility controller retired. A planar appearance edit emits DISPLAY_SET_APPEARANCE_CHANGED. See [`planarPresentation_test.js`](../../packages/core/test/planarPresentation_test.js) and [`planarStackScrollVOIEvent_test.js`](../../packages/core/test/planarStackScrollVOIEvent_test.js). |
| 5.19.9 | [#3164](https://github.com/cornerstonejs/cornerstone3D/pull/3164) | Render a zero-width VOI window as a threshold. | The half-step at the center is preserved on the CPU. See [`voiRangeGuards.jest.js`](../../packages/core/test/utilities/voiRangeGuards.jest.js) and [`renderToImageDataCPU.jest.js`](../../packages/core/test/utilities/renderToImageDataCPU.jest.js). |
| 5.19.10 | [#3029](https://github.com/cornerstonejs/cornerstone3D/pull/3029) | Keep brush size correct when stretching the viewport. | Stretch-aware canvas radii remain in the brush strategy. See [`circularCursor.spec.ts`](../../packages/tools/src/tools/segmentation/strategies/compositions/__tests__/circularCursor.spec.ts). |
| 5.19.11 | [#2945](https://github.com/cornerstonejs/cornerstone3D/pull/2945) | Restore ROI measurement units from SR. | Adapters restore UCUM units for imported ROIs. See [`restoreUnits.jest.js`](../../packages/adapters/test/restoreUnits.jest.js). |
| 5.20.0 | [#2856](https://github.com/cornerstonejs/cornerstone3D/pull/2856) | Support VOI LUT Function and VOI LUT Sequence. | The generic frame, slice and 3D paths retain curves, per-layer defaults and resets. See [`planarVOILUTFunction.jest.js`](../../packages/core/test/planarVOILUTFunction.jest.js), [`volumeViewportVOILUTState.jest.js`](../../packages/core/test/volumeViewportVOILUTState.jest.js) and [`volumeVoiSigmoid.spec.ts`](../../tests/volumeVoiSigmoid.spec.ts). |
| 5.20.1 | [#3168](https://github.com/cornerstonejs/cornerstone3D/pull/3168) | Wait for the stack image before an end-to-end test interacts with it. | The wait now checks the mounted image in planar stack mode and the loaded volumes. See [`renderReadiness.spec.ts`](../../tests/renderReadiness.spec.ts) and [`genericViewportScale.spec.ts`](../../tests/genericViewport/genericViewportScale.spec.ts). |
| 5.20.2 | [#2707](https://github.com/cornerstonejs/cornerstone3D/pull/2707) | Preserve fractional pixel values with Float32 storage for non-integer rescale slopes. | The worker rejects a lossy integer target and allocates floats. See [`fractionalRescale.spec.ts`](../../packages/dicomImageLoader/src/__tests__/fractionalRescale.spec.ts) and [`volumeDataType.jest.js`](../../packages/core/test/volumeDataType.jest.js). |
| 5.20.3 | [#3058](https://github.com/cornerstonejs/cornerstone3D/pull/3058) | Restore volume ROI statistics and units from SR. | Imported statistics use the referenced image or volume target. See [`getCachedStats.jest.js`](../../packages/adapters/test/getCachedStats.jest.js) and [`metricHandler.jest.js`](../../packages/adapters/test/metricHandler.jest.js). |
| 5.21.0 | [#3037](https://github.com/cornerstonejs/cornerstone3D/pull/3037) | Support `blendMode` in generic 3D volume presentation. | The 3D appearance applies blendMode independently of a window. See the PET MIP case in [`volumeViewport3DNextView_test.js`](../../packages/core/test/volumeViewport3DNextView_test.js). |
| 5.21.1 | [#3139](https://github.com/cornerstonejs/cornerstone3D/pull/3139) | Restore point and series-level Key Image annotations from SR. | The adapter preserves point and series references. See [`KeyImage.jest.js`](../../packages/adapters/test/KeyImage.jest.js). |
| 5.21.2 | [#2936](https://github.com/cornerstonejs/cornerstone3D/pull/2936) | Preserve Length units in SR. | The adapter preserves a measurement unit in both directions. See [`Length.jest.js`](../../packages/adapters/test/Length.jest.js) and [`restoreUnits.jest.js`](../../packages/adapters/test/restoreUnits.jest.js). |
| 5.22.0 | [#3163](https://github.com/cornerstonejs/cornerstone3D/pull/3163) | Set an automatic GPU memory limit. | The shared GPU ledger and renderer profiles cover automatic and explicit budgets. See [`gpuMemoryLedger.jest.js`](../../packages/core/test/gpuMemoryLedger.jest.js) and [`gpuMemory.spec.ts`](../../tests/gpuMemory.spec.ts). |
| 5.22.1 | [#2847](https://github.com/cornerstonejs/cornerstone3D/pull/2847) | Keep all slices when merging sparse segmentation data. | Sparse frames survive the adapter merge. See [`compactMergeSegData.jest.js`](../../packages/adapters/test/compactMergeSegData.jest.js). |
| 5.23.0 | [#3181](https://github.com/cornerstonejs/cornerstone3D/pull/3181) | Allow a configurable margin for OrientationControllerTool. | The tool measures margins in the viewport. See [`OrientationControllerMargin.jest.js`](../../packages/tools/test/OrientationControllerMargin.jest.js). |
| 5.24.0 | [#3112](https://github.com/cornerstonejs/cornerstone3D/pull/3112) | Support disjoint segmentation mode in the volume cropping tool. | The cropping tools apply separate clipping sets to segmentation actors. See [`setCropClippingPlanes.spec.ts`](../../packages/tools/src/utilities/volumeCropping/setCropClippingPlanes.spec.ts). |
| 5.25.0 | [#3167](https://github.com/cornerstonejs/cornerstone3D/pull/3167) | Handle GPU allocation failures and wait for WebGL availability. | Waits for WebGL and recovers allocation accounting on failure. See [`gpuMemoryFailures.jest.js`](../../packages/core/test/gpuMemoryFailures.jest.js), [`gpuMemoryCalibration.jest.js`](../../packages/core/test/gpuMemoryCalibration.jest.js) and [`renderingCapabilities.jest.js`](../../packages/core/test/renderingCapabilities.jest.js). |
| 5.26.0 | [#2922](https://github.com/cornerstonejs/cornerstone3D/pull/2922) | Check adaptive interactive level of detail and the target frame rate for 3D volumes. | Legacy 3D retired. Generic 3D interaction adjusts quality with a target frame rate and restores it on release. See [`volume3DTargetFps.jest.js`](../../packages/core/test/volume3DTargetFps.jest.js). |
| 5.27.0 | [#3019](https://github.com/cornerstonejs/cornerstone3D/pull/3019) | Migrate from dcmjs 0.52 to the 1.x packages and remove private tags from shared functional groups during SEG export. | Scoped dcmjs packages resolve at 1.1.0. See the serialized private/group tag check in [`segPrivateSharedGroup.jest.js`](../../packages/adapters/test/segPrivateSharedGroup.jest.js). |
| 5.27.1 | [#3166](https://github.com/cornerstonejs/cornerstone3D/pull/3166) | Pack 1-bit SEG frames continuously and read padded and legacy layouts. | The adapters pack continuously and accept the earlier layouts. See [`encodePixelData.jest.js`](../../packages/adapters/test/encodePixelData.jest.js). |
| 5.27.2 | [#3165](https://github.com/cornerstonejs/cornerstone3D/pull/3165) | Save and restore each SEG frame’s source frame. | The adapters preserve each source frame through export and import. See [`segSourceFrameRoundTrip.jest.js`](../../packages/adapters/test/segSourceFrameRoundTrip.jest.js). |
| 5.27.3 | [#3194](https://github.com/cornerstonejs/cornerstone3D/pull/3194) | Check the dependency security updates against the 6.0 dependency tree. | The 5.29.5 workspace overrides carry forward. Checked the resolved lock entries for ws, tar, websocket-driver, engine.io, cross-spawn and http-proxy-middleware. This is a version comparison. |
| 5.27.4 | [#3076](https://github.com/cornerstonejs/cornerstone3D/pull/3076) | Correct metadata split rules and support the optional `dtiByDirection` rule. | Metadata handles trimming and optional diffusion direction. See [`optionalRules.test.ts`](../../packages/metadata/src/displayset/optionalRules.test.ts), [`seriesContext.test.ts`](../../packages/metadata/src/displayset/seriesContext.test.ts) and [`compile.test.ts`](../../packages/metadata/src/safeFunctions/compile.test.ts). |
| 5.28.0 | [#3195](https://github.com/cornerstonejs/cornerstone3D/pull/3195) | Export `utilities.renderToImageDataCPU` for rendering without a canvas. | The core utility preserves the public name and RGBA output. See [`renderToImageDataCPU.jest.js`](../../packages/core/test/utilities/renderToImageDataCPU.jest.js) and the consumer checks below. |
| 5.28.1 | [#3218](https://github.com/cornerstonejs/cornerstone3D/pull/3218) | Use index coordinates and the correct scale for calibration. | Index-space handles and the scale apply to calibrated tools. See [`getCalibratedUnits.jest.js`](../../packages/tools/test/utilities/getCalibratedUnits.jest.js). |
| 5.29.0 | [#3190](https://github.com/cornerstonejs/cornerstone3D/pull/3190) | Expose `getVOILUTState` on stack and volume viewports. | Planar and 3D viewports accept the call. See [`stackViewport_gpu_render_test.js`](../../packages/core/test/stackViewport_gpu_render_test.js), [`volumeViewportVOILUTState.jest.js`](../../packages/core/test/volumeViewportVOILUTState.jest.js) and the consumer checks below. |
| 5.29.1 | [#3242](https://github.com/cornerstonejs/cornerstone3D/pull/3242) | Handle all contours being locked in SculptorTool. | An empty set of editable contours returns safely. See [`SculptorTool_test.js`](../../packages/tools/test/SculptorTool_test.js). |
| 5.29.2 | [#2981](https://github.com/cornerstonejs/cornerstone3D/pull/2981) | Ignore a zero source-to-patient distance when computing ERMF. | A zero distance does not enter the magnification factor. See [`getPixelSpacingInformation.jest.js`](../../packages/core/test/utilities/getPixelSpacingInformation.jest.js). |
| 5.29.2 | [#2968](https://github.com/cornerstonejs/cornerstone3D/pull/2968) | Read probe values beyond the first image in a stack. | A probe reads the selected stack frame. See [`ProbeTool_test.js`](../../packages/tools/test/ProbeTool_test.js). |
| 5.29.3 | [#3002](https://github.com/cornerstonejs/cornerstone3D/pull/3002) | Release the HTJ2K decoder after each decode. | Release on successful and failed decodes. See [`decodeHTJ2K.spec.ts`](../../packages/dicomImageLoader/src/__tests__/decodeHTJ2K.spec.ts). |
| 5.29.4 | [#3206](https://github.com/cornerstonejs/cornerstone3D/pull/3206) | Recompute SR ROI statistics only when incomplete. | Complete cached ROI values survive. See [`measurementTargets.jest.js`](../../packages/tools/test/measurementTargets.jest.js). |
| 5.29.4 | [#2935](https://github.com/cornerstonejs/cornerstone3D/pull/2935) | Keep MONOCHROME1 images inverted after reset. | A reset restores the default inversion. See the MONOCHROME1 cases in [`stackViewport_cpu_render_test.js`](../../packages/core/test/stackViewport_cpu_render_test.js) and [`stackViewport_gpu_render_test.js`](../../packages/core/test/stackViewport_gpu_render_test.js). |
| 5.29.5 | [#3084](https://github.com/cornerstonejs/cornerstone3D/pull/3084) | Include the end slice in threshold ROI projection points. | Circle and rectangle projections share the inclusive range. See [`RectangleROIStartEndProjection.jest.js`](../../packages/tools/test/RectangleROIStartEndProjection.jest.js) and [`rectangleROIThresholdStatisticsMIM.spec.ts`](../../tests/rectangleROIThresholdStatisticsMIM.spec.ts). |
| 5.29.5 | [#3249](https://github.com/cornerstonejs/cornerstone3D/pull/3249) | Update the libjxl and libjpeg-turbo 8-bit codecs. | The loader pins libjxl 1.2.0 and libjpeg-turbo-8bit 1.2.8. See [`decoders_test.ts`](../../packages/dicomImageLoader/test/decoders_test.ts) and [`dicomImageLoaderWADOURI.spec.ts`](../../tests/dicomImageLoaderWADOURI.spec.ts). |

### Consumer results

The same two calls compiled in strict TypeScript against published core
5.29.5 and the built 6.0 package. In Chromium the first viewport read
reported `LINEAR`. Changing the function produced `SIGMOID` in both
packages. Both reported `voiLUTSequenceApplied: false` for that image.
Layer-specific state, reset and LUT sequence selection have separate tests.

For the worker comparison, both revisions decoded the same uncompressed
16-bit input `[0,1,2,3,5,6,9,10]` with slope 0.5 and intercept −2. Both
returned `Float32Array([-2,-1.5,-1,-0.5,0.5,1,2.5,3])`, including when
given an incompatible integer target. Disabling float rendering preserved
the unscaled values. The CPU display comparison used those stored inputs
without rescaling, center 5 and width 6. Both builds produced the same
RGBA bytes for the linear, inverted, sigmoid, sequence and zero-width
cases. The worker and CPU tests above now assert the 5.29.5 values.

The adapter test writes a SEG, reopens the bytes and checks the shared
functional groups. The injected private value is absent and the expected
standard geometry remains. This checks export of this group only.

### Source evidence

The reviewer counted non-test source files containing each name. A name search
can identify an API gap. A behavioral fix may exist under a different name.

| Search term | 5.29.5 files | 6.0 files |
| --- | ---: | ---: |
| `getVOILUTState` | 5 | 0 |
| `renderToImageDataCPU` | 2 | 0 |
| `stripPrivateTags` | 3 | 0 |
| `ensureNonZeroVOIRange` | 3 | 0 |
| `getScalingMode` | 6 | 0 |
| `gpuMemory` and related names | 20 | 0 |
| `voiLUTSequence` | 14 | 2 |

**Independent source check, 2026-12-14.** The first-parent history contains 36
changes after excluding version commits. Both public API names are absent in
6.0. The file counts above matched a search of non-test files under
`packages/*/src` except for the GPU row. A literal, case-sensitive search for
`gpuMemory` found 14 files in 5.29.5 and zero in 6.0. The reviewer's broader
pattern was unspecified. The table above supersedes the initial count.

- **Rescaling.** Compare the [6.0 integer check](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/dicomImageLoader/src/decodeImageFrameWorker.js#L84-L90)
  with [5.29.5 target validation](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/dicomImageLoader/src/decodeImageFrameWorker.js#L108-L111)
  and [Float32 allocation](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/dicomImageLoader/src/decodeImageFrameWorker.js#L256-L260).
- **SEG export.** [6.0 adapters](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/adapters/package.json#L97)
  declare `dcmjs 0.52.0`. [5.29.5 adapters](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/adapters/package.json#L104-L114)
  use `@dcmjs-org/* 1.1.0` and [remove private tags on export](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/adapters/src/adapters/Cornerstone/Segmentation_4X.js#L500).
- **SAM.** See the [6.0 encoder and decoder URLs](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/ai/src/MarkerLabelmapTool.ts#L36-L42).

### REG-01 decision

**Decision 8 · Option B agreed 14 December 2026 · P0 until verified.**
Preserve every applicable 5.x capability and bug fix in 6.0. Keep the
existing public name and signature wherever they still fit. When the
generic viewport design warrants a cleaner API, document why it changed,
show the equivalent 6.0 call and verify the same use case. Update the
[migration guide](#mig-01) and codemods together. This policy leaves
the [agreed API changes](#decision-audit) in place. The general rules
for [automatic rewrites](#mig-08) remain a separate decision.

**Release check.** Account for [all 36 changes](#post-fork-inventory) after 5.19.4 through
5.29.5, including seven in the 5.19 patch line. Check the 16 reported
present, the 12 reported missing and the eight still unclassified.
For each change, record the 6.0 implementation or port and the test or
other evidence that verifies it. For a change specific to retired code,
explain why it no longer applies and check whether the replacement still
needs the behavior. A missing capability keeps this finding open.

**Consumer checks.** Compile and run the workflows for
`viewport.getVOILUTState()` and `utilities.renderToImageDataCPU(image, options)`
using the public package. No replacement for either call has been chosen.
Compare decoded fractional values and VOI output against 5.29.5. Export
a SEG with known private elements and inspect the result. Link the
evidence to the [verification report](#test-04).

## DISP-01

### A measurement no longer appears on another series in the same frame of reference

**Recorded 2026-12-14 · P1 · Changed behavior and missed OHIF integration · Reproduced**

In 5.29.5, a [volume slice viewport](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/utilities/planar/filterAnnotationsForDisplay.ts#L24-L61)
could show a CT Length on a matching PET slice in the same frame of reference.
Stacks already checked the source image. On the reviewed branch, a viewport can switch
rendering modes. The [default measurement scope](../../packages/tools/src/display/settings.ts)
keeps the display rule stable across that switch.

| Matching axial pane | CT Length under the reviewed branch's default |
| --- | --- |
| CT | Visible |
| PET | Hidden with `reason: 'scope'` |
| CT + PET fusion | Visible because CT is one of the sources |

The measurement remains stored. A reader looking only at PET could miss it.
Multi-sequence MR comparison has the same issue. A finding with only a frame
of reference has no source restriction. Segment contours and labelmaps can
cross series by default. See [source and phase matching](../../packages/tools/src/display/scope.ts).

**Intent and oversight.** The [original plan](implementation-plan.md) intentionally
limited ordinary measurements to their source display set and dimension group.
It also [specified CT and PET sharing for TMTV](https://github.com/cornerstonejs/cornerstone3D/blob/90fb19572d2f0afa0093fbe7cb3e5d6dded2c7ce/proposals/viewport-display/implementation-plan.md#L126-L129).
The [OHIF TMTV panes](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/tmtv/src/utils/hpViewports.ts)
omit that override. The [migration guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md)
lists the defaults but misses the change from 5.x volume behavior.

**Evidence.** The reviewer reproduced this in Jest (`scope.jest.js`, S1) and
in an OHIF TMTV session (`zzreviewCross.spec.ts`). Three separate Chrome
tests with synthetic volumes and OHIF's viewport code checked rendered lines,
scope decisions, group changes and a return to ordinary settings. Those tests
also covered static CT with dynamic PET. A static CT measurement can span PET
phases. In the reverse direction, the CT pane follows its selected group or
the PET volume's group when no local group is selected.

### DISP-01 decision

#### Scope at initialization

**Agreed 14 December 2026 · Cornerstone3D 6.0.** Supply optional
application scope defaults once through [tools initialization](../../packages/tools/src/init.ts).
The [reviewed configuration type](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/config.ts#L125-L129)
still needs the new field. Existing callers can omit it.

```ts
import * as cornerstoneTools from '@cornerstonejs/tools'

const standard = { displaySet: 'same', dimensionGroup: 'same' } as const
const compare = { dimensionGroup: 'same' } as const

// Equivalent to the library defaults. Ordinary apps can omit display.
cornerstoneTools.init({
  display: { scope: { default: standard, segmentation: compare } },
})

const pet = cornerstoneTools.display.forViewport(petViewport)
pet.configure({ scope: { annotation: compare } })
// Later, restore the app's ordinary rule for this pane.
pet.configure({ scope: { annotation: standard } })
```

1. Resolve the library defaults and any supplied application rules once.
   Register custom rule definitions before first use. Validate and copy
   configuration values, including nested rule parameters.
2. Give each new viewport an independent starting scope, including panes
   created later. Reacquiring the display for a live viewport, changing
   its rendering mode or navigating it preserves its choices.
3. Apply runtime changes to the named viewport only. To change a layout,
   configure the participating panes. Omitted settings keep their values.
   A new pane still starts with the original defaults. Shared style defaults
   and shared rule definitions remain available.
4. Save the pane's resolved scope as JSON. An explicit restore reproduces
   those rules even if startup defaults have changed. When OHIF applies
   a new layout, [its explicit constraints take precedence](#ohif-07)
   over saved scope. Keep access and image navigation separate from
   presentation.

This replaces live shared scope updates and inheritance resets. There is
no runtime `display.configure({ scope })`. Reapply the desired rule
explicitly. The app decides whether to reapply a protocol when it changes
layouts. See [OHIF viewport settings](#ohif-viewport-settings).

**Checks after GO.** Verify zero configuration, partial initialization,
late and recreated panes, independent copies, a saved scope under new
startup defaults, and two simultaneous layouts. Keep group 10 separate
from group 20 for phase-specific findings. Cover the new initialization
type in developer examples, migration docs and codemods. Flag dynamic
global writes for review because only the app knows the intended panes.

#### Flat scope keys

**Agreed 2026-12-14 · Named rules and matching behavior · Cornerstone3D 6.0**

Each of the three flat source fields takes an object. Each property names a
rule and its value states the requirement. This replaces the reviewed
branch's arrays of strings. A finding keeps its scope when the viewport
switches its representation.

| Field | Applies to |
| --- | --- |
| `scope.default` | Both categories unless the same call supplies a specific rule for one of them |
| `scope.annotation` | Standalone drawings, including Length, labels and freehand ROIs |
| `scope.segmentation` | Segmentations, including their labelmaps, segment contours and surfaces |

**Example application policy.** An app can keep annotations on their source
display set and share segmentations within one study. On a scout, it allows
only masks made on that scout. The app registers `study` and `localizer`
as shown below. These two rules are optional app policy.

```ts
const scope = {
  default: { displaySet: 'same', dimensionGroup: 'same' },
  segmentation: {
    study: 'same',
    dimensionGroup: 'same',
    localizer: 'sourceOnly',
  },
}
```

Use the same rule for initialization and each viewport configuration.
For each category, apply the specific object if supplied, otherwise the
call's `default` if supplied. If neither is present, keep the current rule
for that category. **Each supplied source rule replaces the whole category
object.** In the example, `segmentation` omits `displaySet` so a CT mask
can qualify on PET. A later `scope: { default: { dimensionGroup: 'same' } }`
changes both categories on just that viewport. Frame and spatial checks
still apply. See the [library defaults and OHIF PET/CT override](#cross-series-defaults).

**Scope checks, 14 December 2026.** Three isolated Jest cases used the
reviewed branch's scope API and OHIF protocol validation. With synthetic
CT and PET display sets, changing [shared settings](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L206-L214)
changed the eligibility of a CT Length on an open PET pane. A pane with
an explicit local choice kept it. Applying a reusable scope directly to
selected panes instead left the ordinary pane unchanged and kept group 10
separate from group 20. These checks measured eligibility only.

OHIF's [protocol validation](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/core/src/services/HangingProtocolService/HangingProtocolService.ts#L601-L615)
copies `viewportOptions` one level deep. A pane supplying only
`display.collections` dropped `defaultViewport.viewportOptions.display.scope`
in the test. Check both fields together when applying and restoring a
layout. Preserve the intended scope and replace the whole collection map.

Use the full name `segmentation`. Omit dotted paths, per-tool keys and
per-representation overrides. [Custom conditions](#disp-03) in `scope.where`
remain additive. They can narrow either category without changing its source
rules. Keep the [native surface frame check](#disp-07).

#### Custom source rules

Ship two built-in source keys initially, `displaySet` and `dimensionGroup`.
Apps register other keys once through `display.addScopeKey` before applying
or restoring settings. Only rule names and JSON values go in a viewport
snapshot or OHIF hanging protocol.

**Equality.** The app supplies one value per source. Cornerstone resolves
and caches values during evaluation and compares them when the setting
says `'same'`. For example, OHIF can register the study UID lookup.

```ts
display.addScopeKey('study', ({ displaySetId }) =>
  displaySetId
    ? displaySetService.getDisplaySetByUID(displaySetId)?.StudyInstanceUID
    : undefined
)
```

An explicit custom equality rule requires known values on both sides.
If the study UID is missing on either side, that pair fails `study: 'same'`.
This tightens the [reviewed matcher](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/scope.ts#L197-L211),
which can skip a restriction when metadata is missing. A shared static
mask remains independent of phase. For two cines with different numbering,
an app can register `cardiacPhase` and use `{ cardiacPhase: 'same' }` so
groups 10 and 12 can match at end-systole.

**Custom comparison.** The app registers `matches(context, setting)` and
returns a boolean. Cornerstone supplies the finding's `reference`, one
candidate viewport source as `target`, and `sameSource` for that pair.
Use a confirmed source match for `sourceOnly`. The following examples use
app helpers for identifying scouts and computing coverage.

```ts
display.addScopeKey('localizer', {
  matches({ target, sameSource }, policy) {
    if (!isLocalizer(target)) return true
    return policy === 'sourceOnly' && sameSource === true
  },
})

display.addScopeKey('minCoverage', {
  matches({ reference, target }, minimum) {
    return calculateCoverage(reference, target) >= minimum
  },
})
```

On a scout, `localizer: 'hide'` excludes all masks and `'sourceOnly'`
allows its own masks. Omitting the rule removes the extra restriction.
Check both mixed series and standalone scouts. The [CT fixture](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/metadata/src/displayset/__fixtures__/scenarioInstances.ts#L115-L166)
has the same pixel dimensions for axial and scout images. A size threshold
alone cannot distinguish them.

Type the parameter for each registered rule. Examples include
`minCoverage: 0.8` and `orientation: { maxAngleDegrees: 15 }`.
The rule name gives the parameter meaning. No generic `id`, `match` or
`value` wrapper is needed.

**Evaluation and diagnostics.** In fusion, one candidate must satisfy
every rule. The CT source cannot supply the study match while the PET
source supplies the coverage match. Check the phase of the finding's own
series so a static CT partner cannot admit a PET group 10 mask on group 20.
Reject unknown rules and invalid parameters before changing settings,
including on restore. Removing a registration must never broaden an active
scope. Report the failing rule in `view.inspect`, for example
`{ eligible: false, reason: 'scope', scopeKey: 'localizer' }`.

**Evidence and follow-up.** An isolated simulation checked 24 combinations
of study, display set, phase and scout controls, including settings round
trips. A TypeScript sketch caught misspelled names and invalid parameters.
The [contract tests](../../packages/tools/test/displayContract.jest.js)
now exercise startup, missing metadata, fusion, representation selection
and restore. See also the [phase checks](../../tests/vitest-browser/dimensionGroupDisplay.browser.test.ts)
and [guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md).
OHIF layout restoration still needs viewer verification.

#### Cross-series defaults

**Decision 5 · Option B agreed 14 December 2026 · Cornerstone3D 6.0.**
Use the following defaults for a new viewport when the application
supplies no scope. Keep the same rules across rendering modes.

```ts
const scope = {
  annotation: { displaySet: 'same', dimensionGroup: 'same' },
  segmentation: { dimensionGroup: 'same' },
} as const
```

Standalone annotations with a known source require that display set in
the pane. A CT source in fusion qualifies. Segmentations can cross series
with the same rules for labelmaps, segment contours and surfaces. Frame
of reference, geometry, collection membership and visibility still apply.
Phase-specific work stays in its dimension group. Static work has no
phase restriction. The [custom study and scout rules](#custom-source-rules)
remain optional.

**OHIF PET/CT.** Apply the following setting to `viewportOptions.display`
on participating CT, PET and fusion panes in PET/CT comparison layouts,
including TMTV. Preserve the pane's other settings. This replaces only
the annotation source rule, so it retains phase matching and leaves
segmentation scope, reader filters and editing access intact.

```ts
const petCtDisplay = {
  scope: { annotation: { dimensionGroup: 'same' } },
} as const
```

| CT finding on a matching slice | Ordinary CT | Ordinary PET | CT + PET fusion | PET in OHIF PET/CT |
| --- | --- | --- | --- | --- |
| Length with a CT reference | Eligible | Excluded | Eligible | Eligible |
| CT segmentation | Eligible | Eligible | Eligible | Eligible |

The table assumes matching frames, compatible geometry, matching phases
where applicable and an included reading. Keep the override local to the
protocol. When leaving PET/CT, reapply the destination layout's resolved
rules, including on reused panes and [presentation restore](#ohif-07).

On the reviewed branch, the `measurement: []` workaround restored cross-series visibility
but also showed a group 10 measurement on group 20. With `['dimensionGroup']`
the group 20 pane correctly hid that measurement. Frame and spatial checks
still apply in both cases.

**Migration and checks after GO.** Explain that 5.x volume views could
show matching annotations from another series by default. Show the
phase-preserving opt-in above for applications that need it. Test CT to
PET and PET to CT, fusion, groups 10 and 20, static CT with dynamic PET,
a different frame or slice, two simultaneous layouts, and leaving TMTV.
Verify an unrelated MR layout retains its own scope. Check the panel and
rendered output. Consider a codemod warning for reliance on 5.x sharing.

## DISP-02

### An element changes which stored annotations are counted and removed

**Recorded 2026-12-14 · P1 · Reviewer rank 3 of 10 · Reproduced**

**Agreed 2026-12-14.** [Option B](#disp-02-decision) separates storage,
presentation and editing. The [DISP-01 defaults](#cross-series-defaults)
affect viewport eligibility. Stored queries still return matching records.

The [5.29.5 lookup](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/annotation/annotationState.ts#L42-L49)
used the element to identify a stored group. Closing an eye did not change that
group. The reviewer reported that, in a three-Length example, the 6.0 element
form returned one record and left two behind after removal. An export or count
using the same call can silently omit findings.

**Intent and oversight.** The [original proposal](https://github.com/cornerstonejs/cornerstone3D/blob/90fb19572d2f0afa0093fbe7cb3e5d6dded2c7ce/proposals/viewport-display/viewport-display-proposal.md#L2702-L2709)
explicitly preserved the 5.x read and left display filtering to drawing and
hit testing. The [implementation](../../packages/tools/src/stateManagement/annotation/annotationState.ts)
deliberately filtered the element form for drawing tools. Reusing that selector
for public reads, counts and bulk removal violated the promised behavior.
The [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md) says
the element form remains valid. The [codemod fixture](../../packages/codemods/registry/cornerstone3d/6/api-names/tests/typescript/display-queries/expected.ts)
leaves it unchanged.

### What the element form actually selects

[Element lookup](../../packages/tools/src/stateManagement/annotation/annotationIndex.ts)
and [presentation filtering](../../packages/tools/src/display/evaluation.ts)
exclude hidden records. The [slice check](../../packages/tools/src/utilities/planar/filterAnnotationsForDisplay.ts)
happens later. A record on another slice can therefore be selected and deleted
while a hidden record on the current slice survives.

Four temporary Chrome tests ran against the reviewed 6.0 source with synthetic
Length measurements in a single series and collection. All four reproduced the
following behavior.

| Setup | Observed result |
| --- | --- |
| Three Lengths on one slice, two hidden | The object query counted three. The element form counted one. Bulk removal returned `true` and left the two hidden records. |
| One Length here, one hidden here, one on another slice | Three stored, two returned by the element form, one with `wouldDraw`. Bulk removal deleted the two open-eye records, including the one on the other slice. |
| One ordinary Length in a pane with `collections: { default: 'view' }` | `view.check('delete', target)` refused with `view`. Single removal with `{ viewport }` returned `false`. Bulk removal with the element returned `true` and deleted the record. |
| One editable Length and one hidden, locked Length | The object query refused the whole batch. The element form omitted the hidden record and removed the other one. The locked record survived. |

**Deletion check.** The [bulk path](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationState.ts#L420-L479)
checks stored locks and read-only flags on the selected families. It never
checks the pane's edit mode. This is distinct from overriding a stored lock.
The two OHIF SR drawing tools inspected apply their own display filter after
lookup. No direct OHIF call to the bulk element overload was found.

### DISP-02 decision

**Agreed 2026-12-14 · Option B.** Use the object query for stored reads and
bulk removal. Remove the `(toolName, element)` overloads of `getAnnotations`
and `removeAnnotations`. Remove **all** forms of `getNumberOfAnnotations`.
Use `getAnnotations(query).length` or reuse the array already read. Reject
legacy positional selectors clearly in JavaScript as well as TypeScript.
Keep presentation in `display.forViewport(viewport)`. Draw and hit-test
through the same display filter, once per path.

```ts
// Existing APIs. This example intentionally selects one collection.
const state = annotation.state
const query = { toolName: 'Length', collectionId: 'default' }
const stored = state.getAnnotations(query)
const count = stored.length

const view = display.forViewport(viewport)
const onThisSlice = stored.filter(({ annotationUID }) =>
  view.inspect({ annotationUID })?.wouldDraw
)
```

For a pane command, let bulk removal accept the same optional viewport context
as single removal. The query determines the records. The viewport checks
permission for the whole batch before any mutation. A refused record stops
the batch. Closing an eye does not narrow an explicit collection clear.
If a pane cannot remove every selected item, refuse the whole command.
A stored query and a list of eligible viewport rows serve different tasks.

```ts
// Existing application-level operation on stored data
state.removeAnnotations(query)

// Agreed 6.0 form for a user command originating in a pane
state.removeAnnotations(query, { viewport })
```

**Migration and tests.** Preserve the original selection when converting a
legacy call. Replace unambiguous counts with `getAnnotations(query).length`.
Flag ambiguous calls, especially deletes, for review. Dropping the
element and keeping only `toolName` can broaden the operation to the whole
store. Each [contour with holes](./contour-holes.md) counts once.
Update the guide and codemods together. Cover the four cases above,
custom tool drawing and hit testing, and OHIF SR overlays.

## DISP-03

### Two drawings on one image can have different reviewers

**Agreed · 2026-12-14 · P2 · Option D · Reproduced in Chrome**

Keep filtering under `scope`. Cornerstone supplies the generic mechanism
to register rules and apply them to records. Apps choose the names, data
fields and matching logic. Reviewer, lesion, status and organ are examples
for the documentation. Leave them out of the built-in keys and data model.
No extra viewport method or collection is needed.

Alice and Bob each draw a Length on the same image in the same dimension
group and collection. The left viewport should show Alice's work and the
right should show Bob's. Both drawings have exactly the same source.
A key derived from that source cannot tell them apart.

**What the reviewer found.** The [resolver](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/types.ts#L43-L55)
receives only a display set ID, dimension group, volume ID, image ID and
frame of reference. It sees neither the record nor its ID. The original
[scope design](./viewport-display-proposal.md#L2235-L2255) compares places
such as the cardiac phase of two different cines. It explicitly
[excluded content rules and tags](./viewport-display-proposal.md#L6190-L6198).
There was no equivalent scope API in 5.x.

**Why passing the annotation alone would fail.** The [reviewed matcher](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/scope.ts#L164-L212)
compares the value for a finding with the value for an image source in
the viewport. A CT image has no reviewer. If every source returns
`undefined`, the key places no restriction on the finding. Returning
`false` on both sides is a match. The viewport needs an application
choice such as “show Alice”, independent of which image it displays.

**Seven temporary Chrome checks** used synthetic data on the reviewed
Cornerstone3D head. The first four observations concern stored Lengths.
The surface checks covered eligibility and settings, without rendering
a 3D mesh or running an OHIF session.

| Check | Observed result |
| --- | --- |
| Two Lengths with different `metadata.reviewer` values | Both resolver inputs had the same five fields and values. Both lines rendered. A boolean key returning `false` for both places also admitted both records. |
| Two panes on the same source | Hiding Bob's target on the left and Alice's on the right produced the correct two drawings, one per pane, in the same default collection. Both panes still listed both eligible records. |
| A later import | Hiding the first Bob target left his next Length visible. The override covered only the enumerated IDs. |
| Clearing the workaround | Applying `setVisible(target, null)` to remove the exclusion also erased an earlier manual hide on that target. |
| A native surface | `scope.surface` threw before changing settings. A Surface import retained its declared `source` but skipped custom location keys. A separate matcher check rejected a different known frame. |

**A collection is one possible solution.** Use it when a review is a
separate unit of ownership, editing or saving. A reviewer, lesion and
status can overlap within the same collection. The reviewer overstated
the need for additional collections. Per-target visibility works today
for a fixed list, with the limitations above.

### DISP-03 options

**A. Keep the current API.** Let the app maintain per-viewport visibility
overrides, track incoming records and preserve manual choices. Document
the distinction between eligibility and the eye. This works for small,
static selections.

**B. Add a viewport callback.** A `view.setFilter(fn)` callback can read
the drawing directly. I initially recommended this to keep source matching
simple. It would also give the app a second place to configure a viewport.
[OHIF downloads](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/CornerstoneViewportDownloadForm.tsx#L50-L63)
copy `snapshot('effective')` to a capture pane. A separate callback would
need its own copy step because [settings accept only JSON data](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L325-L340).

**C. Give each key a finding resolver and a viewport resolver.** Apps
could assign a reviewer to a pane and compare it to each drawing's reviewer.
They would need to define how to match missing values on both sides.

**D. Keep the choice in `scope.where`. Agreed for 6.0.**
Extend [`display.addScopeKey`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L77-L96)
with handlers for rules that read records. [Source rules](#custom-source-rules)
compare the finding's reference with a viewport source. A record handler
compares a field on the finding with an app choice such as the reviewer.
The app registers the functions once before restoring any saved settings.

**Documentation examples.** Show how an app can add its own rule using
any field it chooses. The examples below require the new registration
form and `where` setting. The current API accepts only source resolvers.

```ts
// This app stores the reviewer and status on annotation.data.
display.addScopeKey('reviewer', {
  annotation: (record, reviewer) => record.data.reviewer === reviewer,
})
display.addScopeKey('status', {
  annotation: (record, status) => record.data.status === status,
})

const left = display.forViewport(leftViewport)
const right = display.forViewport(rightViewport)

left.configure({ scope: { where: { reviewer: 'alice' } } })
right.configure({ scope: { where: { reviewer: 'bob' } } })

// Only approved drawings by Alice on the left.
left.configure({ scope: { where: { status: 'approved' } } })

// Clear this pane's reviewer condition and keep its status condition.
left.configure({ scope: { where: { reviewer: null } } })
```

The same API works for individual segments. This app uses the segment
label to identify an organ. Its rule leaves ordinary annotations alone.

```ts
display.addScopeKey('organ', {
  segment: (segment, organ) => segment.label === organ,
})

left.configure({ scope: { where: { organ: 'Liver' } } })
```

**Why a separate field inside scope?** Setting a [category's source rules](#flat-scope-keys)
replaces the whole object. Changing `where.reviewer` preserves those rules,
including custom phase checks. On the reviewed branch, the same replacement
behavior applied to [arrays](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L530-L551).
In a Chrome control test on one 4D volume,
`scope.measurement: ['reviewer']` dropped both `displaySet` and
`dimensionGroup`. The left pane in group 10 listed all four Lengths from
groups 10 and 20. Appending the key to the old list kept the groups apart
but still admitted both reviewers. The [agreed name](#annotation-and-measurement)
is `scope.annotation`. Apply reviewer filters through `scope.where` to
preserve the [source and phase rules](#cross-series-defaults).

- Apply all applicable conditions together after the collection and source
  checks. A rule may narrow eligibility only. Exclusions report
  `eligible: false`, `reason: 'scope'` and the failing `scopeKey`, such as
  `'reviewer'`. Preserve manual visibility, locks,
  storage queries, exports of stored records and undo history.
- A rule can supply handlers for `annotation`, `contour` (a stored segment
  contour annotation), `segmentation` or `segment`. Each handler receives
  a read-only record and the configured value. A missing handler adds no
  check of its own. An excluded owner still excludes its children. A
  `contour` handler filters stored records within `scope.segmentation`.
  It adds no separate source category. Evaluate once per record per
  pass, never per voxel.
- Merge `where` by name. Use strings, numbers or booleans. A named
  `null` deletes just that condition. `where: null` clears all conditions
  in this pane. Neither operation changes the source rules or looks up
  shared filters. To bring back an initial filter, supply its value again.
  Save the remaining values with the [pane's scope](#scope-at-initialization).
  Reject unknown or misused keys before changing any settings. Removing
  a registration must never silently broaden an active selection.
- Use the same eligibility result for `view.inspect`, `view.list`,
  [drawing and hit testing](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L210-L257),
  viewport commands, [segment rendering](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/render.ts#L80-L113)
  and [contour cuts](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L991-L1014).

**Earlier prototype evidence.** Eight isolated Chrome checks passed with synthetic
data and an in-memory change to the display layer. Alice's group 10 Length
rendered on the left and Bob's group 20 Length on the right. Switching
the right pane to Alice kept group 20. Tests also covered later imports,
combined rules, manual hiding, the earlier shared settings, a JSON round trip to a
capture pane, invalid keys, edit checks, segment visibility in the labelmap
binding and eligibility of stored contours and native surfaces.

**Redraw matters.** In the first prototype, changing a reviewer with
`annotation.state.updateAnnotationData` updated the list but left the
old line on screen. The [annotation listener](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/eventListeners/annotations/annotationModifiedListener.ts#L15-L19)
needs a viewport ID and the [display binding](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/render.ts#L32-L65)
skips annotation edits. Listening for `ANNOTATION_MODIFIED` in panes with
active rules moved the line between panes in both directions, even when
the edit named no viewport. Skip updates to cached statistics to avoid
render loops. App data changed outside Cornerstone also needs a signal
before the display can refresh.

**Still to verify during implementation.** Run the OHIF download flow,
fusion views, projected contour cuts and rendered 3D meshes. These flows
were outside the prototype.

**Surfaces.** On the reviewed branch, a [native surface](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/scope.ts#L382-L409)
checks its frame for source eligibility and a labelmap rendered as a surface
still follows labelmap scope. Under the [agreed flat keys](#flat-scope-keys)
both belong to `scope.segmentation`. Preserve the [DISP-07](#disp-07) frame
check. A native surface can lack [source information](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/types/SegmentationStateTypes.ts#L151-L163).
Cover that case in tests without introducing a separate `scope.surface`.

## Annotation and measurement

**Agreed 2026-12-14 · Cornerstone3D 6.0.** Use *annotation* for the drawing
and *measurement* for a quantitative result such as length or area. One
annotation can have zero, one or many measurements. Keep OHIF's
`MeasurementService` as its application model for tracking and reporting.

**Why the names diverged.** Cornerstone stores drawings as annotations with
an `annotationUID`. The [display list](../../packages/tools/src/display/index.ts)
uses `measurement` for registered annotations outside the segment contour
category. It does not test whether a numeric value exists. The raw annotation
store also holds segment contours and some tool state, such as crosshairs.
[Snapshot selection](../../packages/tools/src/stateManagement/annotation/annotationState.ts)
excludes segment-linked records and tool state.

**Checked in Chrome.** Two temporary tests used synthetic data on the reviewed
6.0 head. The results describe the current implementation.

| Record | In `view.list('measurement')` | In `annotation.state.save().records` for its collection | What it represents |
| --- | --- | --- | --- |
| Text label | Yes | Yes | Text at a point |
| Labeled arrow | Yes | Yes | A pointer with text |
| Elliptical ROI | Yes, one row | Yes, one record | One drawing with area, mean, minimum, maximum and standard deviation |
| Segment bidirectional | Yes | No | Two axes linked to a segment |

A display category and a persistence rule answer different questions. A
segment-linked drawing can appear in the pane while its segment owns the data.
Changing the name must preserve this distinction.

**Other applications.** [3D Slicer](https://slicer.readthedocs.io/en/latest/user_guide/modules/markups.html#measurements-section)
associates measurements with a markup. [QuPath](https://qupath.readthedocs.io/en/stable/docs/concepts/measurements.html)
calculates shape statistics for annotation objects. [Weasis](https://weasis.org/en/tutorials/draw-measure/)
shows measured properties for a selected graphic. [OHIF](https://docs.ohif.org/platform/services/data/measurementservice/)
maps annotations from different sources to its own measurement records.
Its [arrow mapper](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/measurementServiceMappings/ArrowAnnotate.ts#L39-L68)
uses the Cornerstone annotation UID as the OHIF record UID.

### Agreed public names for 6.0

| Reviewed name | Agreed name | Meaning |
| --- | --- | --- |
| `annotation.state.getAnnotations(query)` | Unchanged | Stored records matching the query |
| `view.list('measurement')` and `display.list('measurement')` | `view.list('annotation')` and `display.list('annotation')` | The existing display category, including labels and arrows |
| `scope.measurement` | `scope.annotation` | Standalone drawings use [named rules](#flat-scope-keys). The [default](#cross-series-defaults) matches display set and dimension group. |
| `scope.contour` and `scope.labelmap` | `scope.segmentation` | One set of [source rules](#flat-scope-keys) for the segmentation across representations. |
| `MeasurementSnapshot` | `AnnotationSnapshot` | Standalone annotations saved by the annotation store |
| `annotationUID` | Unchanged | Identity of the drawing |
| `AnnotationTool` and `ANNOTATION_ADDED` | Unchanged | Tool base class and event |
| OHIF `MeasurementService` | Unchanged | Application-level tracking and reporting |

**Migration and tests.** Update Cornerstone types, examples, guides, codemods
and OHIF callers of the renamed Cornerstone APIs. Preserve stored identifiers,
display rules and snapshot membership. [Legacy hole UIDs](./contour-holes.md#migration)
map to boundaries inside the owning annotation. Keep segment contours in `contour` and
temporary guides out of the user annotation display list. Check the four rows
above and a temporary guide. Earlier examples in this log use the reviewed
commit's names.

### Calculated values

**Decision 12 · Option A agreed 14 December 2026.** Keep the existing
`data.cachedStats` API and its tool-specific results. Keep source and
dimension group selection intact. Do not add an `annotation.measurements`
accessor. The [naming decision](#agreed-public-names-for-60) still applies.

### Temporary tool state

**13 · Existing distinction, storage follow-up.** The [original decision](./viewport-display-proposal.md#L2622-L2638)
classifies tools such as [Crosshairs](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/CrosshairsTool.ts#L150)
as `toolState`. Temporary guides already stay out of the findings list and
[saved readings](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationState.ts#L303-L318).
The earlier wording left the raw storage query unspecified.

**Reproduced on `2e0c94376`.** An isolated Jest check added a synthetic
Length and a Crosshairs record with CrosshairsTool registered. The display
list and saved snapshot each contained only the Length.
[`getAnnotations({})`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationIndex.ts#L83-L106)
returned both records. [`removeAnnotations({})`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationState.ts#L468-L479)
removed both. The test exercised stored records, not the on-screen tool.

**Recommended alignment with [DISP-02](#disp-02-decision).** Keep tool
state out of public finding queries and ordinary bulk deletion. Preserve
the tool's own lookup and cleanup paths. Check that a hidden Length still
counts, stored segment contours remain accessible, and clearing drawings
leaves crosshairs functional. This is a follow-up to the existing rule,
without a new public state manager.

## Locks, previews and undo

**14 December 2026 · All seven lock and six preview findings have an agreed direction.**
The [original proposal](./editing-proposal.md)
compares three options, the released 5.29.5 behavior and interaction patterns
in 3D Slicer, MITK and QuPath. The [walkthrough](./editing-walkthrough.html)
shows the consequences for a reader. The [evidence](./editing-evidence.md)
separates the reviewer’s claims, local reproductions and planned checks.

### Lock API

**Revised 14 December 2026 · Agreed · Cornerstone3D 6.0.** The
[object API and migration examples](./lock-api.md) supersede the earlier
top-level `setLocked` proposal and the exclusion of collection user locks.

- **User action.** Call `.lock()` or `.unlock()` on a live annotation,
  segmentation, segment or collection. Read `.isLocked` and `.isReadOnly`.
  A user lock is undoable. Inherited protection leaves each child's direct
  lock intact. Validate a mixed selection together and keep it one Undo step.
  Wrap the loop in [`batch()`](./batch-api.md#lock-a-selection).
- **Application policy.** Import protected data with `readOnly: true`.
  For permissions that change while data is loaded, use the single
  application-level `setReadOnly(target, readOnly)` export. Objects have
  no `.setReadOnly()` method. User unlock and Undo cannot remove this
  restriction. Restoring access preserves user locks and pending previews.
- **Viewport access.** A collection in `view` mode prevents edits from
  that pane, including [its panel and dialogs](#ohif-06). Other panes
  keep their own access. Keep `display.inspect`, `display.check` and their
  viewport equivalents for status and action availability. Verify the
  [lock toggle](./lock-api.md#what-an-application-writes) distinguishes
  an item's own lock from a lock inherited from its parent.
- Keep a single chronological history. Explain a live restriction that
  blocks the next step. Load protected references outside edit history.
  OHIF owns reversible dismissal, tracking, save and finalization.
  Permanent release retires only dependent actions, including bulk release.

### Decision 4 · Batch operations

**Agreed 14 December 2026 · Cornerstone3D 6.0.** Export one
synchronous [`batch()`](./batch-api.md) from `@cornerstonejs/tools`.
Use the usual object methods and display setters inside the callback.
This replaces the temporary `group(items)` and `view.batch` proposals.

- **Data edits.** A selection may include several kinds of stored items.
  Validate all locks and unlocks together. Record one Undo step for the
  changed direct locks. Pass `{ viewport }` for pane-originated commands.
- **Presentation.** Apply [display changes](#api-03-walkthrough) across
  one or more panes. Notify each changed display once. Preserve Undo and
  Redo, including the Redo of an accepted preview.
- **Keep these separate in 6.0.** Refuse a call that mixes data edits
  and presentation before either takes effect. Separate calls commit
  independently. A refusal or no change adds no history step.

### Preview ownership

**Agreed · Cornerstone3D 6.0.** The segmentation owns its preview.
For a dynamic labelmap, each dimension group has independent pending work.
An axial, sagittal or coronal view of the same mask and phase can show the
same preview. A reader can draw in axial, refine in coronal and accept in
sagittal, subject to edit permissions. Accept and Reject target that one
preview. Accepting group 10 leaves group 20 untouched.

Resolve pending state and explicit actions against the same segmentation
instance and dimension group. A viewport provides the current selection,
phase and permissions. Sharing a collection alone never selects a preview.
If there is no matching target, leave other previews and jobs untouched.

Scrolling, switching tools, closing a viewport and [removing a layer from
one pane](#ohif-04) leave the preview and stored mask unchanged. Unloading
the segmentation releases its preview.
This supersedes the pane ownership and reject-on-close rules in the
original Proposal B. [TEST-02](#test-02) describes how to verify the new behavior.

**Decision 11 · Option B agreed 14 December 2026.** Keep the ownership
and behavior above. The entry point for a pending preview is
`segmentation.getPreview(viewport)`. It returns `undefined` when the
selected segmentation and phase have no pending preview.

```ts
const preview = segmentation.getPreview(viewport)
if (accept) preview?.accept()
else preview?.reject()
```

Bind the result to the original viewport, segmentation instance, phase
and pending preview. Recheck selection, identity and permissions when the
action runs. A stale handle cannot act on replacement work. Matching
panes share the underlying preview and keep their own access checks.
Migrate the [reviewed display lookup](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/types.ts#L204-L208)
and OHIF shortcuts to this single entry point.

### PREV-06

**Agreed 14 December 2026 · Cornerstone3D 6.0.** When a segmentation
or its target segment becomes read-only, the pending preview stays with
the segmentation in its original dimension group. The reader can inspect
it and [reject it from a pane with edit access](#rejecting-a-shared-preview).
Explain why refining the preview and accepting it are disabled.

Scrolling away and returning preserves the preview. Once edit access
returns, the reader can continue refining or accept the same preview.
Neither the permission change nor navigation writes to the stored mask.

### Rejecting a shared preview

**Decision 1 · Option B agreed 14 December 2026 · Cornerstone3D 6.0.**
Reject requires [editing enabled in the initiating pane](#active-segment-and-editing)
and `edit` mode for the preview's collection in that pane. Check both when
the command runs, whether it comes from a button or Escape. Use the
[selected segmentation and phase](#preview-ownership). Any compatible pane
that meets these conditions can reject the preview, even if the reader
started it in a different pane.

| Initiating pane | Stored target | Accept | Reject |
| --- | --- | --- | --- |
| Editing on, collection in `edit` | Writable | Allowed if the preview is ready | Allowed |
| Editing on, collection in `edit` | Locked or read-only | Blocked | Allowed |
| Editing off or collection in `view` | Either | Blocked | Blocked |

Reject removes the shared preview from every pane showing it and leaves
stored pixels unchanged. If the pane lacks access, leave the preview, jobs
and history intact. Never redirect the command to an editable peer. Escape
can still close a focused dialog. No separate Reject permission is needed.

### Undo after Accept

**Agreed 14 December 2026 · Cornerstone3D 6.0.** When the shared
[history](#arch-02-decision) can replay Accept, Undo restores the previous
stored mask and reopens the same editable preview on the segmentation
and dimension group where the reader accepted it.
The same edit and [Reject rules](#rejecting-a-shared-preview) apply
to the restored preview.
Undo and Redo reuse the recorded result without rerunning the AI model.

| Action | Stored mask | Shared preview |
| --- | --- | --- |
| Accept | Includes the accepted changes | Closed |
| Undo Accept | Restored to its state before Accept | Restored and editable |
| Scroll, change phase or close the original pane | Unchanged | Still pending on the original phase |
| Redo without intervening edits | Reapplies the accepted changes | Closed |

While the preview is pending, export and statistics read the stored mask.
For example, undoing an acceptance in group 10 restores the preview there
and leaves any pending work in group 20 alone. This supersedes Proposal B's
suggestion to end the review permanently on Accept.

The [reviewed branch](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/commitDrafts.ts#L158-L171)
resumes a draft on Undo. In isolated brush and history checks on 5.0.0 and
5.29.5, a separately recorded stroke followed by Accept restored temporary
label 255 on the first Undo. A single combined edit restored the original
pixels immediately. Restoring a temporary label alone does not establish
that the tool could resume an editable session. Document the chosen behavior
in the migration guide.

**Related workflow guidance.** Keep ordinary brushing immediate. While
reviewing a preview, allow corrections through the shared chronological
history before explicit acceptance.

### Redo after Reject

**Decision 2 · Option B agreed 14 December 2026 · Cornerstone3D 6.0.**
After **Accept → Undo → Reject**, the stored mask still has its pre-Accept
pixels and the preview is closed. **Redo** reapplies the recorded edit to
the same segmentation and dimension group. The preview stays closed and
the AI model does not run again.

Reject closes the pending preview without creating a new edit. A new edit
still invalidates Redo as usual. Rejecting a preview that was never accepted
creates no accepted edit to replay. The usual [history protections](#arch-02-decision)
and [unload rules](#lock-04-decision) still apply.

The [reviewed branch](./editing-evidence.md#additional-findings-from-the-combined-checks)
loses Redo when Reject clears the draft. History must retain enough
information to replay Accept and to reopen the preview on a later Undo,
even after the reader has closed it.

### Interrupted brush strokes

**Decision 3 · Option B agreed 14 December 2026 · Cornerstone3D 6.0.**
If the initiating pane loses edit access while the pointer is down,
cancel only the unfinished stroke. Apply this rule to immediate painting
and preview mode. It covers disabling editing, changing the collection
to `view`, locking the target or making it read-only.

Restore the pixels touched by that stroke to their values just before it
started, including any earlier pending paint underneath. Preserve earlier
completed strokes, the shared preview and work in other phases. Do not
invoke [Reject](#rejecting-a-shared-preview) or global Undo.

The cancelled stroke adds no history step and consumes no Undo or Redo.
An independent action such as locking the segmentation keeps its own
history semantics. Ignore the rest of the interrupted gesture, including
pointer release, even if access returns before release. The reader can
start a fresh stroke once editing is allowed again.

## LOCK-04

### A lock can prevent a programmatic delete or clear

**Recorded 2026-12-14 · P1 · Reviewer rank 3 of 10 · Reproduced · Option C agreed**

The reviewer reproduced refusals in Jest (`locks.jest.js`, A3, A5, A6 and A8).
The [5.29.5 annotation removal](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/annotation/annotationState.ts#L214-L235)
and [segment removal](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/segmentation/removeSegment.ts#L27-L64)
did not enforce a stored lock. A 5.x caller could assume removal succeeded
and ignore the return value.

**Intent.** The [original 6.0 proposal](https://github.com/cornerstonejs/cornerstone3D/blob/90fb19572d2f0afa0093fbe7cb3e5d6dded2c7ce/proposals/viewport-display/viewport-display-proposal.md#L4578-L4607)
explicitly requires a locked annotation to survive a direct removal call.
Keyboard shortcuts, erasers, panel actions and application code can all call
the same functions. Enforcing the rule at the write prevents a shortcut or
custom command from silently deleting protected data.

| 6.0 operation | Effect of protection |
| --- | --- |
| [`annotation.state.removeAnnotation(uid)`](../../packages/tools/src/stateManagement/annotation/annotationState.ts) | Keeps the annotation and its family intact. |
| [`segmentation.removeSegment(id, index)`](../../packages/tools/src/stateManagement/segmentation/removeSegment.ts) | Keeps the segment, pixels and linked annotations. |
| [`segmentation.removeSegmentation(id)`](../../packages/tools/src/stateManagement/segmentation/removeSegmentation.ts) | One locked child can prevent removal of the whole segmentation. |
| [`segmentation.helpers.clearSegmentValue(id, index)`](../../packages/tools/src/stateManagement/segmentation/helpers/clearSegmentValue.ts) | Leaves the protected segment's pixels intact. |

The [write check](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts) returns `false`
and fires `CHANGE_REFUSED` with `locked` or `readOnly` on these refusals.
A `false` result alone means no change. For example, clearing an already
empty segment returns `false` without a refusal. A user lock and application
read-only state are independent. Removing the latter preserves the former.

**Migration gap.** The [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md)
mentions the boolean return and child checks for annotation removal and
describes segmentation removal. The [editing guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md)
covers protection and unloading. An upgrader still needs an explicit warning
about all four changed calls and an example distinguishing deletion from cleanup.

### OHIF impact and independent checks

**Four Chrome tests** with synthetic data confirmed direct and inherited
annotation locks, segment locks, read-only segmentations, refusal events,
unchanged pixels and successful edits after protection was lifted.
[`display.unload({ collectionId: 'A' })`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/unload.ts)
removed protected data in A. The data in B survived, but B also lost undo
history because unloading clears the shared history.

**Four OHIF Jest cases** exercised the actual
[store command](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L1825-L1842),
[service removal method](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L1246-L1248),
report success handling and linked Cornerstone build. The save, display set
lookup and viewport grid were simulated. The service discards the boolean
result. The command requests the saved display set in every case.

| Working segmentation at cleanup | Original still in memory | Notification |
| --- | --- | --- |
| Editable | No | Save succeeded |
| One locked segment | Yes | Save succeeded |
| Read-only segmentation | Yes | Save succeeded |
| Segment locked while save was pending | Yes | Save succeeded |

OHIF's [refusal notifier](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/notifyChangeRefused.ts#L5-L31)
does not warn for these two reasons. Other paths do check protection, including
[annotation commands](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/initMeasurementService.ts#L419-L426).
OHIF already [unloads certain dedicated imported reads](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L278-L305)
and [clears both stores on mode exit](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/index.tsx#L205-L218).
A later export containing stale data is a risk. These tests did not run a
real DICOM save, a full viewer session or a subsequent export.

### LOCK-04 decision

**Agreed 2026-12-14 · Option C.** Ordinary edits, deletes and pixel clears
respect locks and read-only data. An application explicitly unloads data
when its lifetime ends, including protected data. Avoid automatic unlocks
and a general `force` flag. Unloading A must preserve independent undo and
redo steps for B. This supersedes the global reset in the original proposal.

**Agreed API for 6.0.** Replace the reviewed collection-only `display.unload`
with a named `unload` export from `@cornerstonejs/tools`. Pass exactly one
target. The caller supplies no viewport, unlock step or force flag.

```ts
import { display, unload } from '@cornerstonejs/tools'

// Hide an overlay in one pane and keep the data loaded
display.forViewport(leftViewport).setVisible({ segmentationId }, false)

// Choose one of these alternatives when releasing stored data
unload({ annotationUID })
unload({ segmentationId })
unload({ collectionId })
```

**Viewport behavior.** One call removes the target from shared local state.
Every viewport showing it refreshes automatically. A pane where it was
hidden cannot show it again until the application reloads it. The viewports,
underlying images, unrelated findings and independent history stay intact.
Unloading creates no undo step and does not delete anything from a server.

| Target | Data released |
| --- | --- |
| `annotationUID` | One standalone annotation and its children |
| `segmentationId` | The segmentation, its segments, contours and other owned records |
| `collectionId` | All annotations and segmentations in the collection, including protected items |

Removing one segment or a segment-owned contour remains a protected edit.
Clean up previews and per-target display settings when their data is unloaded.
Retire only dependent history, including for individual targets.

- **OHIF.** Return the boolean from the service and its delete commands. After
  a successful save, check that the original is still the same working copy.
  If cleanup is refused and the copy remains, preserve it and tell the user
  that the save succeeded and the working copy is still open. Avoid treating
  a refusal as a save failure or silently discarding newer edits.
- **Migration.** Document all four changes and flag ignored removal results
  for review in the codemod. Never convert an ordinary delete to an unload
  automatically. Test a locked child, a mixed collection, a lock acquired
  during save, a replacement under the same ID and a later export.
- **Viewport test.** Show the same segmentation in two panes and hide it
  in a third. Unload it once. Check that both visible overlays disappear,
  the third pane cannot redisplay it, and another segmentation in the same
  collection remains available.

### Undo and redo when closing one collection

The original implementation clears the shared timeline to prevent an old
undo step from restoring unloaded data. [Core history](../../packages/core/src/utilities/historyMemo/index.ts)
can already skip steps whose original targets have gone away. The
[target registry](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts) distinguishes
two lifetimes of a collection even when they reuse the same ID.

**Recommended implementation.** Keep one chronological history. Record
the item and collection instances each action depends on, including
deletes, pending edits and OHIF tracking callbacks. A collection ID alone
cannot distinguish two masks in `default`. On unload, discard
dependent steps in both directions and release their references. Preserve
the order and undo position of independent steps. Cancel only work tied to
the unloaded data. Reserve a full history reset for session teardown.

**Agreed rule for a mixed action.** If a single undo step changes A and B
together, retire that entire step when A closes. Leave the applied data in
B intact. Keep independent B steps available. Never replay half an action.

**Five temporary Chrome checks, 2026-12-14.** The unmodified branch lost both
undo and redo for B when A closed. Four experiments suppressed only the call
to `history.clear()`. Independent B steps survived, a deleted A annotation
could not replace a reload with the same IDs, and a mixed group was skipped
as a whole. A custom callback without an ownership check still ran. Simply
removing the clear call is insufficient. The selective cleanup has yet to
be implemented and tested with OHIF, previews and in-flight work.

## Smooth labelmap edges

**Visual target agreed 2026-12-14 · Option C.** Offer an optional smooth
boundary on 2D labelmap overlays. At high zoom, the fill and outline follow
the same crisp curve along the voxel edge. Blurring a staircase leaves its
steps visible. Keep the voxel view available. Display smoothing leaves
label values, editing, measurements and exports unchanged.

**Performance question open.** The current vtk.js WebGL image mapper
already samples neighboring labels in a fragment shader. That makes GPU
rendering a candidate. No CPU or GPU approach has been chosen or timed.
Compare interaction latency and frame time at equal visual quality during
painting, scrolling and repeated redraws of an unchanged slice, including
multi-viewport layouts. Check that small regions and thin structures survive
visually and that neighboring segments share a boundary.

## DISP-05

### A closed collection eye and an excluded collection have the same reason

**Recorded 2026-12-14 · P3 · Reviewer reproduced in Jest, S3 · Source checked here · Two modes agreed · Cornerstone3D 6.0**

The two behaviors are intentional. Imagine comparing Alice's and Bob's
annotations. Temporarily hiding Bob's drawings should leave his rows in the
panel so the reader can bring them back. A pane assigned to Alice alone
should omit Bob's rows even if their eyes are open. Both operations leave
the stored findings intact. Collections are new in 6.0.

| Bob's collection in this pane | Bob's annotation in `view.list()` | `view.inspect(target)` today |
| --- | --- | --- |
| Mode `view`, collection eye closed | Yes | `eligible: true`, `visible: false`, `eye: true`, `reason: 'hidden'` |
| Mode `hidden`, eyes open | No | `eligible: false`, `visible: false`, `eye: true`, `reason: 'hidden'` |

Assume the annotation matches the pane and its own eye is open. The
[eye](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L251-L264) belongs to
the target. Ancestor eyes affect effective visibility. The
[list](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L263-L269) filters by
eligibility. Today `row.mode === 'hidden'` identifies collection exclusion.
The reviewer is right about the reason alone. The full inspection already
distinguishes the cases.

**What was overlooked.** The [original proposal](./viewport-display-proposal.md#L2544-L2557)
distinguished `collection` from `hidden` in diagnostics. The branch returns
`hidden` for both [membership](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L77-L85)
and [presentation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L129-L136).
There is a related inconsistency. Given an explicitly excluded collection,
[checking creation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L283-L297)
and [adding an annotation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/annotationStore.ts#L91-L99)
can report `view` while checking an existing target reports `hidden`.

### DISP-05 decision

**Agreed 2026-12-14.** Support two collection modes in 6.0, `edit` and
`view`. Remove the branch's explicit `hidden` mode and drop the proposed
`excluded` replacement. Keep the default collection. Applications that
only use it need no configuration.

Use one flat map per viewport. A new pane starts with
`{ default: 'edit' }`. A supplied map replaces the previous map.
Omitting the field leaves it unchanged. An empty map includes no
collections. No global map, shared list or `collections: null` reset is
needed. An omitted collection stays out unless it matches the `'*'`
fallback. Its data remains available in storage and in other panes.
Use the eye to hide drawings temporarily
while preserving panel membership and the [API-02 navigation rule](#api-02).

```ts
// Include Bob's findings for comparison.
view.configure({ collections: { default: 'edit', bob: 'view' } })

// Keep Bob's rows in the panel while hiding his drawings.
view.setVisible({ collectionId: 'bob' }, false)

// Return to the default collection only. Bob's rows leave this pane.
view.configure({ collections: { default: 'edit' } })
```

**New drawings.** Use an explicit, valid viewport `drawTo` first.
Without one, prefer an editable `default`, then the sole editable
collection. If no destination is clear, refuse creation. If an explicit
choice becomes invalid, refuse the write until a valid choice is made.
Never redirect it to another reader. A contour belonging to an existing
segmentation keeps that segmentation's collection. A viewport cannot
reassign stored work by changing its map or `drawTo`. Apply the
[editing switch](#active-segment-and-editing) separately.

[OHIF already selects collections this way](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L27-L80).
Opening a SEG or RTSTRUCT by itself gives the pane a single collection
in `view` mode.

**Possible future extension.** A viewer might want to include all current
and future collections except one, such as an AI result. In 6.0, name the
included collections explicitly for that layout. A later release can add
a per-collection exception to the wildcard if a workflow needs it. Closing
an eye still leaves the collection in the panel.

**Diagnostic recommendation.** Reserve `reason: 'hidden'` for a closed
eye. Use the original `reason: 'collection'` when the pane omits the
collection. Keep `scope` for [scope filters](#disp-03). The diagnostic
spelling is a recommendation separate from the two-mode decision.

**Checks after GO.** Verify omission, wildcard fallback, restoring a
collection with its previous eye settings, explicit creation, and
[OHIF navigation and replacement](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L711-L725).
Update the public types, validation, saved settings, callers, guide and
examples. Flag wildcard exceptions for manual migration because removing
a named override could admit the collection through the wildcard.

## DISP-06

### One representation per segmentation per viewport

**Agreed 2026-12-14 · P2 · Intentional change from 5.x · Documentation only**

**Migration guide task.** Add this warning to
[Add the data once](../../packages/docs/docs/migration-guides/6x/6-display-layer.md#add-the-data-once)
and the [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md)
entry for `addSegmentationRepresentations`.

> In 5.x you could overlay a labelmap and an independent contour for the
> same segmentation in one viewport. In 6.0 each viewport shows at most
> one representation of each segmentation. Calling `setRepresentation`
> again switches the type in that viewport. Both data sets remain available.
> To compare them side by side, select a different type in each viewport.
> A viewport can still show several different segmentations.

For a filled mask with its own outline, style a single 2D labelmap. The
outline follows the mask boundary. It does not draw a stored contour.

```ts
const liver = { segmentationId: 'liver' };
const view = display.forViewport(viewport);
view.setRepresentation(liver, 'Labelmap');
view.setStyle(liver, {
  renderFill: true,
  renderOutline: true,
  fillAlpha: 0.35,
  outlineWidth: 2,
}, 'Labelmap');
```

**Evidence.** In 5.29.5 the state manager checked for duplicates by ID
and type. The [6.0 renderer](../../packages/tools/src/display/render.ts)
keeps one entry per segmentation per viewport. A temporary Chrome test
on `2e0c94376` confirmed the style values and one mounted type at each
step of Labelmap → Contour → Labelmap. Both data sets remained in state.
The test checked the mounted types and settings, without a pixel comparison.

## DISP-07

### A surface and a 3D volume in different frames of reference

**Agreed 2026-12-14 · P2 · Intentional change from 5.x · Documentation only**

**Migration guide task.** Add this rule to the 3D surface section of
[Rendering changes](../../packages/docs/docs/migration-guides/6x/2-rendering-changes.md)
and [Add the data once](../../packages/docs/docs/migration-guides/6x/6-display-layer.md#add-the-data-once).
Correct the [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md)
row “Surface in a 3D viewport” that still tells applications to call
`addSegmentationRepresentations`.

> In 5.x a surface could appear over a 3D volume with a different frame
> of reference. In 6.0 a segmentation surface with a known frame is
> excluded when all viewport sources have known, different frames. Selecting
> `'Surface'` cannot override that check. An empty 3D viewport can take
> its frame from the first surface.
>
> If the surface is missing, check
> `display.forViewport(viewport).inspect({ segmentationId })?.reason`.
> For `'frameOfReference'`, use a viewport in the surface's frame or
> transform the geometry into the volume's frame using a valid registration.
> Changing the UID alone does not transform the points.

**Evidence.** The reviewer found a changed frame in the
[3D fixture](../../packages/tools/test/next3DSurfaceRepresentation_test.js).
The [intersection test](../../packages/tools/test/segmentationIntersectionNext_test.js)
also checks that the other frame has no actor. A temporary Chrome test on
`2e0c94376` used the same two meshes with both fixture frame IDs. The
matching frame mounted two surface actors. The other mounted zero and
returned `reason: 'frameOfReference'`. The [cross-series rules](#cross-series-defaults)
preserve this frame check.

## Rendering dependency upgrade

**Agreed 2026-12-14 · Upgrade Cornerstone3D and OHIF to the latest stable
`@kitware/vtk.js` and handle all required migrations.**

Both reviewed branches pin `36.4.1`. Resolve the latest stable release at
implementation time and record the exact version in both repositories.

- [ ] Review the intervening release and migration notes. Check imports,
      types, custom mappers, shaders and rendering backends for breaking
      changes. Adapt affected code and document any changes for consumers.
- [ ] Align Cornerstone3D core, tools, polymorphic segmentation and labelmap
      interpolation with OHIF's Cornerstone, DICOM SEG and DICOM PMAP
      extensions. Refresh both lockfiles and verify the resolved versions.
- [ ] Run the [full verification steps](verification.md#repeat-the-checks)
      in both repositories before and after the upgrade. Check OHIF with
      the upgraded Cornerstone3D build and its normal dependency installation.
- [ ] Verify stack, volume, fusion, 3D, labelmap fill and outline, contours
      and surfaces on the supported rendering paths, including WebGL, WebGPU
      and CPU fallback where applicable. Include both display cases above.
- [ ] Require passing builds, tests and rendering comparisons. Investigate
      every visual difference before changing an expected image. Record the
      commands, results and any unrun or failing checks. Keep the upgrade
      open until the checks pass.

## MIG-05

### Two polySeg exports changed behavior under their 5.x names

**Agreed 2026-12-14 · P2 · Option B · Reproduced on 6.0**

| Public call | 5.29.5 source | Reviewed 6.0 branch |
| --- | --- | --- |
| `computeContourData` | Stored annotations, set contour fill alpha to zero and returned `{ annotationUIDsMap }`. | Returns a map of clipped geometry by segment. No annotations are stored. |
| `createAndAddContourSegmentationsFromClippedSurfaces` | Stored annotations and returned a map of their UIDs by segment. | Aliases `createContoursFromClippedSurfaces`. It builds an array of annotation objects and stores none. |

**Intent.** The [proposal](viewport-display-proposal.md) separates temporary
slice intersections from stored contours. A sagittal view of axial contours
must not create extra source records that an application might later export.
[Q7](cut-decisions.md#q7-deleting-public-calls-only-what-is-sure-to-lose-nothing)
kept the old helper name. The release risk is that `AndAdd` still promises
a write. The 6.0 migration guide and codemod miss both changed calls.

**Verification.** A temporary Chrome test on `2e0c94376` cut a box across
three slices. Computation returned three cuts for one segment. The old
helper returned three objects. Neither call wrote to annotation state.
Selecting `'Contour'` drew one shape on the displayed slice with zero stored
annotations. Explicitly saving to a separate contour segmentation stored
three UIDs and left the source surface unchanged. TypeScript accepted a
call that ignored the helper result and rejected destructuring
`annotationUIDsMap` with TS2339. In JavaScript that property was undefined.
OHIF at `93198eedf` registers the add-on. No direct application calls to
either export were found. The 5.x comparison and OHIF check were source only.

**Decision.** Retire both 5.x exports without compatibility aliases. This
supersedes Q7 for the polySeg helper. Keeping either name could silently
drop writes in existing JavaScript applications.

- `polySeg.computeContourCuts` returns clipped geometry by segment.
- `polySeg.createContourAnnotations` builds unsaved annotation objects.
- `annotation.state.addAnnotations` explicitly stores those objects.

For a closed region, preserve the [outer boundary and holes](./contour-holes.md)
through computation, display and explicit storage. Create one annotation
per region. A temporary cut never registers a hole or its owner in state.

For display alone, an eligible planar viewport with polySeg registered
already supports this call.

```ts
display.forViewport(viewport).setRepresentation({ segmentationId }, 'Contour');
```

**Agreed 6.0 API for saving an independent copy.** The example assumes
`targetId` identifies an existing writable contour segmentation.

```ts
const cuts = await polySeg.computeContourCuts(sourceId, { viewport });
const contours = polySeg.createContourAnnotations(cuts, {
  viewport,
  segmentationId: targetId,
});
const uids = annotation.state.addAnnotations(contours);
```

The Chrome test used the current names `computeContourData(sourceId, { viewport })`
and `createContoursFromClippedSurfaces(cuts, viewport, targetId)`.

**Pending migration tasks.** Update the [exports](../../packages/polymorphic-segmentation/src/index.ts),
[add-on types](../../packages/tools/src/config.ts), [renderer](../../packages/tools/src/tools/displayTools/Contour/contourCuts.ts),
examples, JSDoc, API map and 6.0 guide together. Require a viewport for
computation. Make the builder's empty result consistent with its array
type. Flag both old calls for manual review in the codemod, including
aliased imports and namespace calls. A rename alone cannot tell whether
the caller needed display, geometry or saved annotations. Cover all three
paths in tests, including repeated display with no extra stored records.

**Coordination.** A separate thread is optimizing polySeg. Before applying
this migration, check its final exports and the [contour planning
changes](#arch-03) against the updated code to avoid duplicating work.

## MIG-04

### Undo and redo shortcuts were removed from two drawing tools

**Recorded 2026-12-14 · P3 · Intentional change · Option B agreed**

In 5.29.5, [Length](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/annotation/LengthTool.ts#L115-L127)
and [UltrasoundPleuraBLine](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/annotation/UltrasoundPleuraBLineTool/UltrasoundPleuraBLineTool.ts#L192-L204)
bound plain `Z` and `Y` while active in a focused viewport. Both tools used
the same history. The [6.0 proposal](viewport-display-proposal.md#L1824)
deliberately removed the bindings. The [migration guide](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/6-display-layer.md#L374-L379)
explains shared history but omits the shortcut change. An application that
relied on those keys loses keyboard undo and redo when it upgrades.

**Evidence.** The reviewer read the source. Four temporary headless Chrome
checks passed against the reviewed revisions. With synthetic keyboard events,
plain `Z` and `Y` left the history unchanged for both tools. Calling shared
undo and redo worked on a Length drawn with a drag and on a test history step
with the pleura tool active. Restoring the old `Z` binding on both tools and
activating both caused one keydown to undo **two** test steps. The
[dispatcher](../../packages/tools/src/eventDispatchers/keyboardEventHandlers/keyDown.ts)
calls every matching active tool. The fourth check loaded the
[OHIF defaults](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/core/src/defaults/hotkeyBindings.ts)
and verified `Z` for Zoom, `Ctrl+Z` for undo and `Ctrl+Y` for redo. The 5.x
runtime and the full OHIF UI were not exercised for this finding.

### Follow-up audit of shortcuts across tools and viewers

The [hotkey audit](hotkey-audit.md) compares eight
libraries and traces keyboard input through Cornerstone, its examples and
OHIF. Twenty temporary Chrome checks, including the four above, passed on the reviewed branches,
including tests that demonstrate the current problems. The integration
checks used the real OHIF hotkey manager and a test command dispatcher.

Backspace in a text input nested in a viewport removed a Spline point.
Livewire needed the application to invoke the drawing helper. Arrow Down
closed the magnifier's zoom picker. Custom keyboard actions on two active
tools could still undo twice. Ordinary Escape stopped after Cornerstone
handled the drawing, so OHIF received no second command in that test.

### MIG-04 options

- **A. Document application bindings only.** Existing apps such as OHIF can
  call `utilities.HistoryMemo.DefaultHistoryMemo.undo()` and `.redo()` from
  their own commands. Standalone viewers must implement keyboard handling.
- **B. Offer one opt-in binding per viewer container. Agreed.** Provide
  standard shortcuts and let apps override individual keys or supply callbacks.
  A tool switch or a second tool group needs no update to the key map.
- **C. Bind on each tool group.** Useful when groups need different keys,
  but requires repeated configuration for a viewer with several groups.
  All groups still use the same undo history.

### MIG-04 decision

**Agreed 2026-12-14 · Option B · Cornerstone3D 6.0.** Each application
owns its shortcut map. Cornerstone exposes imaging operations that a button,
menu or shortcut can call. One press can trigger at most one action.

### Who owns shortcuts when Cornerstone runs inside OHIF?

OHIF keeps its `HotkeysManager`, `CommandsManager` and user preferences.
Its Cornerstone extension calls the library directly. OHIF never installs
`hotkeys.bind()` or forwards a keyboard event to a second shortcut handler.

| Intent | OHIF responsibility | Cornerstone responsibility |
| --- | --- | --- |
| Next study, layout or hanging protocol stage | Run the application command. | None. |
| Activate Length, rotate or resize a brush | Choose the active viewport or tool group. | Apply the operation to that target. |
| Enter or Escape | Give a focused control, dialog or menu first use. Otherwise resolve the active pane and its intended action. | Accept only the selected segmentation's preview in the current phase, or cancel one relevant interaction. |
| Undo or redo | Determine which editor owns the command. Text fields keep native undo. | Apply the shared chronological imaging history, including unfinished work. |
| Backspace or Delete | Give the drawing first use. Delete a permitted selection through the measurement service only when the drawing and held gesture both leave the key unused. | Handle the drawing step, protect held gestures and enforce edit permissions. A refused edit ends the command. |

Resolve [OHIF's active pane](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/app/src/components/ViewportGrid.tsx#L214-L225)
when the command runs. The [extension's viewport resolver](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L147-L162)
supports an explicit target as well. If the target is missing, skip that
viewport operation. Never silently redirect it to another pane.

For example, with PET active beside CT, clicking Rotate on the toolbar
rotates PET even though focus moved to the button. Undo can still reverse
the most recent CT edit. Switching panes preserves the shared timeline.

Bind a shortcut and its toolbar button to the same OHIF command.
Undo and Redo use the shared timeline. They do not search the active
pane for an earlier editable step.

```ts
import { utilities } from '@cornerstonejs/core'
const history = utilities.HistoryMemo.DefaultHistoryMemo

const actions = {
  undo: () => history.undo(),
  redo: () => history.redo(),
}
```

For Enter and Escape resolve [`segmentation.getPreview(viewport)`](#preview-ownership)
in the initiating pane when the command targets a preview.
The reviewed `view.preview` and `view.cancel()` paths can reach another
pane's work through its collection. Do not use that behavior as a
migration example. A matching preview can be shared across compatible
panes. A different segmentation or phase must stay untouched.

### Standalone Cornerstone viewers

The proposed helper in `@cornerstonejs/tools` is opt-in. An unbound viewer
has no automatic command shortcuts. Preserve keyboard event reporting,
modifier tracking, native control navigation and pointer gestures such as
Shift plus click. Move the reviewed branch's automatic Escape, Enter and
Spline bindings into the standalone map.

```ts
import { hotkeys } from '@cornerstonejs/tools'

const unbind = hotkeys.bind(viewerElement)

// When the viewer closes
unbind()
```

| Default shortcut | Operation |
| --- | --- |
| `Mod+Z` | Undo one step. |
| `Mod+Shift+Z` or `Ctrl+Y` | Redo one step. |
| `Escape` | Cancel the current interaction. If it targets a preview, apply the [Reject rules](#rejecting-a-shared-preview). |
| `Enter` | Accept the selected segmentation's pending preview for this phase if permitted. |
| `Backspace` or `Delete` | Take back a drawing point or cancel the unfinished drawing when appropriate. Deleting a completed selection requires an explicit app command. |

`Mod` means Command on macOS and Control elsewhere. Scope the listener to
the focused viewport inside the viewer. To add plain Z and Y or a custom
action, replace the default binding call with this one.

```ts
const unbind = hotkeys.bind(viewerElement, {
  ...hotkeys.defaults,
  z: 'undo',
  y: 'redo',
  r: ({ viewport }) => viewport.resetViewState(),
})
```

### Implementation and migration checklist

- Remove standalone key bindings from tool `configuration.actions` and
  Spline's separate listener. Keep mouse and touch actions. Custom tools
  expose operations that the application can bind.
- Remove `BaseTool.undo()` and `BaseTool.redo()` in favor of shared history.
  Replace `annotation.state.handleBackspace()` with a drawing operation
  named for what it does. Preserve the distinction between an unused key
  and a protected or refused edit.
- Guard native controls, text editing, composition and previously handled
  events before dispatch. Ignore repeats for edits. Allow repeat where
  explicitly useful, such as slice navigation. Fix the magnifier selector
  so Arrow Down navigates and Escape dismisses it.
- Update the examples, API map, migration guide and codemods. Document the
  removed Z/Y and Brush I/E bindings and the new home for Enter, Escape and
  point deletion. Flag custom key bindings and `lastControlPointDeletionKeys`
  for manual migration. A codemod cannot infer the application's key choices.
- Test two active tools, Spline and Livewire, switching panes and tools,
  nested inputs, held drags, two viewers, teardown and remount. Verify OHIF
  preferences, Z for Zoom, E for Eraser, single-step history, and that one
  Escape closing a dialog leaves the underlying drawing intact.

## PREV-05

### Large mask previews block the main thread

**Agreed 2026-12-14 · P2 · Option A · Reproduced on 6.0**

The reviewer measured 4.95 s to show 6.3 million changed voxels, 3.3 s to
accept and 3.4 s to undo on an M2 Ultra. The reported 0.6–1.2 GB is an
estimate from Node map sizes. Browser peak memory and 5.x performance
remain unmeasured.

**Independent Chrome check on `2e0c94376`.** A temporary test on an M4 Max
used one 512 × 512 × 60 labelmap with all 60 images cached. It called
`segmentation.editSegmentMask` with `preview: true` and a synchronous
binary fill, then accepted, undid and rejected the reopened preview.
Each row reports one run in milliseconds, from the API call to its
return or resolution. The subsequent render is excluded.

| Changed voxels | Show | Accept | Undo | Reject after undo |
| --- | ---: | ---: | ---: | ---: |
| 157,286 | 306 | 34 | 39 | 7 |
| 1,572,864 | 982 | 522 | 502 | 69 |
| 6,291,456 | 3,949 | 2,206 | 2,557 | 273 |

For the largest case, filling the input took 0.5 ms. The browser could
not run a queued timer before the preview call resolved. Publishing the
draft took 2,547 ms of show time. Reopening it took 1,996 ms of undo.
Even returning an unchanged mask took 269 ms. A separate no-op through
the job wrapper, including both fingerprint passes, took 33 ms on this
one layer. Other layer counts and storage formats can cost more.

**Why it happened on the reviewed branch.** Keeping previews separate protects committed labels,
statistics and exports. A sparse map is convenient for small brush strokes.
For a full mask, [the writer](../../packages/tools/src/utilities/segmentation/labelmapWrite.ts)
collects accepted voxels, [the draft](../../packages/tools/src/display/draft.ts)
copies them, and [the projection](../../packages/tools/src/display/draftProjection.ts)
indexes ownership again for the volume and its cached images.
[Accept and undo](../../packages/tools/src/display/commitDrafts.ts) keep
another map of accepted changes and rebuild the projection on undo.
[VoxelRuns](../../packages/tools/src/utilities/segmentation/voxelRuns.ts)
already compresses contiguous history entries, but replay visits each voxel.

**Initial decision.** Keep the sparse maps and cut redundant work.

- Let the draft take ownership of the writer's validated map to avoid a copy.
- When a render layer has a single source of pending pixels, read it
  directly. Build the per-voxel ownership index only when several sources
  share the layer. Showing one preview in two panes still counts as one
  preview. Both panes edit and accept the same pending work.
- When the last draft leaves a layer, detach its overlay and refresh the
  affected slices without walking every changed voxel again.

**Performance integration, 15 December.** Brush strokes keep sparse edits.
For a full prediction, [MaskDelta](../../packages/tools/src/utilities/segmentation/maskDelta.ts)
stores a single span for a contiguous row and two bits per position for a
fragmented row. The preview, projection and replay use that same change
set. Accept records one edit. Undo restores the pending preview. A later
edit of a voxel takes precedence when history replays. See the
[integration checks](performance-integration.md) and
[mask conflict tests](../../packages/tools/test/maskDelta.jest.js).

**One workflow for all mask sizes.** The optimization requires no
size-specific API. The benchmark used `segmentation.editSegmentMask`
with `preview: true` on the reviewed branch. Follow the
[segmentation-owned preview decision](#preview-ownership) for pending
state, Accept and Reject. Measure [Undo after Accept](#undo-after-accept)
with the restored preview included.

**Keep stale-result protection.** [Jobs using runLabelmapJob](../../packages/tools/src/utilities/segmentation/labelmapJob.ts)
check the backing buffers because direct array writes can bypass revision
events. A separate Chrome check changed one raw byte during computation.
The job correctly refused to publish. Preserve detection of writes on
sibling layers too. Revisit the scans separately if profiling warrants it.

**Verification.** The [preview measurements](measurements.md#preview-and-replay)
cover small and large masks, scattered writes, render checks, the longest
task, heap samples and all four transitions. The [preview tests](../../packages/tools/test/displayPreview.jest.js)
and [two-phase browser tests](../../tests/vitest-browser/dimensionGroupDisplay.browser.test.ts)
cover committed-only reads, access changes, overlapping writes and replay.
Heap samples are a lower bound on peak memory. Measure full AI prompts and
threshold workflows in the viewer before drawing conclusions about OHIF
responsiveness.

## ARCH-01

### Give each relationship one owner and preserve identity across edits

**Agreed 2026-12-14 · P2 · Option B · Cornerstone3D 6.0**

The reviewer identified a real duplication of ownership information. The
[registry](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts#L53-L119) reads
the current record through `data()`. It does not copy geometry or voxel
buffers. [Moving an annotation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/annotationStore.ts#L152-L175)
updates links and record fields. [Refreshing a segmentation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/segmentationStore.ts#L130-L153)
reconciles its rows with registered children. The three files total 847
lines, including validation, events and history. This review established
a consistency risk. It did not measure memory overhead.

**Why the registry exists.** A public ID tells us what to look up now.
Undo must know whether the result is still the item that the user edited.
The [state manager](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/segmentation/SegmentationStateManager.ts#L126-L165)
can [replace both JavaScript objects](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/segmentation/helpers/applySegmentationPatch.ts#L16-L52)
during an ordinary update. A pending selection can also exist before the
first painted voxel creates a segment.

**Ten temporary Chrome checks on the reviewed 6.0 source** used synthetic
records. They included the failure cases below. No OHIF session or DICOM
import was used.

| Operation | Result |
| --- | --- |
| Edit a segment label, then update the mask name and segment color | Both object references changed. The entry survived. Undo restored just the label and kept the new name and color. The earlier revision check correctly expired. |
| Remove and re-add the very same annotation object with the same UID | The new entry had a different identity. Undo skipped the old lock operations. Comparing the public object by reference would treat the two as identical. |
| Undo a segment deletion, then redo it and import the same index and segment UID | Undo first restored the original entry. The later import had a new identity and the old undo could no longer touch it. |
| Select an unpainted index, switch away and select it again | No segment appeared in the store or display list. The first pending edit expired. |
| Lock the collection, then inspect a member | The effective lock was true while the member's own flag was false. This is expected inheritance. Separately, direct writes to the legacy annotation lock and visibility fields or the segment lock field did not update display decisions. |

**Decision · Option B.** State owns the existing stable identity, revision,
collection membership, parent link, locks and read-only restrictions.
For relationships between independent records, update the parent link
and its ordered child index in one state operation. Derive public
relationship fields for reads and serialization. [Contour holes](./contour-holes.md)
are geometry and have no entry in that index. Display,
history, previews and background jobs use the same records. Remove the
independently maintained display hierarchy. Keep the public target syntax.
The [lock API decision](#lock-api) puts user lock methods on live objects
and keeps application policy separate. Existing state getters still return
serializable records. An old live object cannot act on a reloaded record
with the same ID.

Display owns visibility, styles and scopes. [Shared visibility](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L239-L265)
and viewport overrides stay separate. Import legacy flags once and avoid
independently writable copies. Serialize direct choices only. Derive
inherited protection at read time as agreed in [LOCK-03](./lock-api.md#implementation-rules).

**Acceptance checks.** Preserve the first four behaviors above. An edit
keeps the original identity, a fresh import gets a new one and undo of
a deletion restores the original. A selected index must still work
before painting creates a segment. Keep revision checks for
[background work](#arch-04) and collection identity for
[selective unload](#lock-04).

**Alternatives considered.** Option A still requires every writer to keep
two hierarchies synchronized. Option C uses raw JavaScript object identity,
which fails to distinguish an ordinary snapshot update from a fresh import
that reuses an object.

### Imported annotation links and Undo

**Decision 7 · [Option C agreed 14 December 2026](./contour-holes.md) · Cornerstone3D 6.0.**
Each connected region on a plane is one contour annotation. Store its
holes in `data.contour.holes`. A hole has a local ID for editing and
shares the contour's scope, visibility, lock and history. A filled island
inside a hole is another contour. Use `contour.addHole(points)` and
`contour.fillHole(holeId)` on the live contour. No child annotations are
created for holes. This decision supplements [ARCH-01](#arch-01).

**Reproduced on the reviewed branch · Proposed P1.**

[Insertion](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationState.ts#L240-L300)
accepts one-sided links. [History](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationPresence.ts#L32-L48)
walks the children that registration inferred from `parentAnnotationUID`.
[Removal](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/removeRecords.ts#L16-L45)
walks the supplied `childAnnotationUIDs`. They can select different records.

```ts
// Two fresh, otherwise valid annotations. The parent has no child list.
child.parentAnnotationUID = parent.annotationUID
annotation.state.addAnnotations([parent, child])
annotation.state.removeAnnotation(parent.annotationUID, { recordHistory: true })

annotation.state.getAnnotation(child.annotationUID) // child remains
display.inspect({ annotationUID: child.annotationUID }) // undefined
utilities.HistoryMemo.DefaultHistoryMemo.undo() // throws on the duplicate child UID
```

The reverse case affected a separate collection. A parent in A listed
an existing annotation in B as a child. B had no parent link. The viewport
allowed edits in A and only viewing in B. The direct delete check for B
returned `view` and the delete call returned `false`. Deleting A's parent
through the same viewport removed both records. Undo returned true and
restored only A's parent. An explicit
`display.setReadOnly({ collectionId: 'B' }, true)` blocked the deletion.
This was a local state change on inconsistent input. No server deletion
or failure on a correctly linked family was demonstrated.

**Legacy hole imports only · Option B.** Validate the complete input
before changing state. Accept either link direction if it identifies
one valid owner within the import. Convert the linked records to
[one contour and a mapping of old UIDs](./contour-holes.md#migration).
Reuse the consistency checks in [snapshot restore](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationState.ts#L357-L390).
Keep any independent relationships used by other tools separate.

**Checks after GO.** Import a one-sided link and a fully linked child-first
batch. Each must produce one contour. Delete it and Undo once. Verify the
owner, boundaries, order and controls return without orphan records.
Reject an attempt to claim an existing record in another collection or
segment. Check that records, events and history remain unchanged after
rejection. For any remaining linked records, permission checks, deletion
and Undo must cover the same validated set.

## ARCH-02

### Which package should own interactive undo and redo?

**Recorded 2026-12-14 · P2 · Reviewer rank 6 of 10 · Option A agreed**

The reviewer compared [5.29.5](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/core/src/utilities/historyMemo/index.ts)
with [6.0](../../packages/core/src/utilities/historyMemo/index.ts) in source.
The implementation grew from 292 to 438 lines. The design question is
which package gets to decide what the next Undo will do.

**Intent.** The [earlier decision](cut-decisions.md#L351-L358) preserved
`utilities.HistoryMemo.DefaultHistoryMemo` so 5.x callers could use the
same entry point for buttons, hotkeys and direct calls. They would all
respect an unfinished drawing, a held drag, preview order and access changes.
Keeping one timeline also avoided seven duplicate methods on collections.

**What crossed the package boundary.** Core schedules a replaceable
[interaction handler](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/core/src/utilities/historyMemo/index.ts#L66-L78).
[Tools](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/eventListeners/interactionHistory.ts#L78-L118)
implements the click, drawing and preview rules. Its window listeners also
resolve pending clicks before unrelated input and finish lost gestures.
Core itself has no drawing logic or DOM listeners in this module. Outside
the history implementation, core source only re-exports its types and
utility. The only production caller of `intercept()` in the two repositories
is tools. Yet the local build exposes `intercept()`, `markInteraction()` and
`afterGroup()` in its public declarations, including methods marked internal.

**Independent Chrome reproduction.** Record one application edit, then
place two points on an unfinished Spline. Undo takes the drawing from two
points to one. Redo restores the second point. Install a second interceptor
that declines every request, then immediately dispose it. Now Undo leaves
both points in place and reverses the older application edit. The
[single slot](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/core/src/utilities/historyMemo/index.ts#L136-L142)
lost the tools handler. This required an explicit second registration in
the test. We found no evidence that OHIF registers one.

### ARCH-02 decision

**Agreed 2026-12-14 · Option A · Cornerstone3D 6.0.** Keep one
shared history in `@cornerstonejs/core` and preserve the existing entry
point. Future core features must be able to record edits without importing
or initializing tools. OHIF, tools and core can all contribute steps to
the same timeline. [MIG-04](#mig-04) keeps OHIF responsible for choosing
the keyboard shortcut.

```ts
import { utilities } from '@cornerstonejs/core'

const history = utilities.HistoryMemo.DefaultHistoryMemo
history.undo()
history.redo()
```

**Why this changes the earlier recommendation.** Moving the shared
history to tools (B) would make a future core feature depend on tools
to participate in the same history. Separate public undo paths (C) could
disagree about the next step. Keeping the existing core entry point
preserves the 5.x integration and allows core to work independently.

**Mixed timeline check.** A temporary Chrome test explicitly recorded
a horizontal viewport flip with `history.push()`, drew a brush preview,
then explicitly recorded a vertical flip. Three Undo calls reversed
the vertical flip, the preview and the horizontal flip in that order.
Redo restored them in forward order. Availability matched the next
operation and committed labelmap pixels stayed unchanged. The test
recorded the flips itself. It does not establish automatic history for
viewport changes.

### Proposed implementation for A

- Core owns chronological order, capacity, groups, replay and availability.
  A normal core feature records an edit through `history.push()`. It needs
  no new interceptor. Core must work with tools absent.
- Tools owns pending clicks, held gestures, drawing nodes, previews and
  target checks. Give core only the information it needs to pause, choose
  the next step or continue with committed history. Keep DOM handling in
  tools.
- Protect the internal connection. Reject a conflicting registration before
  replacing a live handler. Cleanup must release only the caller's own
  registration. Test repeated initialization, disposal and reinitialization.
  Keep integration details out of the public application declarations.
- Keep the current public history API, including `canUndo`, `canRedo`,
  counted undo and redo, boolean results, grouping and notifications.
  A synchronous `history.group(callback)` convenience remains a separate
  suggestion. The ownership decision requires no new public method.

The [measurement listener](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/initMeasurementService.ts#L446-L468)
records annotation removals and tracking state. They must remain one
undoable action with [end reading](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/measurement-tracking/src/contexts/TrackedMeasurementsContext/endReading.ts).
An unrelated [asynchronous labelmap job](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/utilities/segmentation/labelmapJob.ts#L54-L98)
must still validate and commit separately after the group closes.

### Behavior and upgrade checks

- Use one internal decision for button availability and execution. Queries
  stay read-only. Before execution, finish pending input and recheck.
  A held drag blocks undo. Drawing nodes get first use. Then compare
  [preview steps](../../packages/tools/src/display/previewSteps.ts) with
  committed steps in chronological order. Re-evaluate for every counted step.
- Keep the distinction between a read-only step that stops undo and a
  [retired target](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts#L321-L346)
  that history can skip. Validate complete groups, preserve unrelated
  fields and apply [LOCK-04](#lock-04) on unload. Keep the checks for
  dependent creates and deletes inside the library.
- Separate input handling from history storage. Audit window listeners
  independently of [MIG-04](#mig-04). A panel click can finish a pending
  drawing click even when the application supplies every hotkey.
- Preserve the existing OHIF import, button availability, capacity and
  tracking behavior. No history import rewrite is needed. Document how
  core features and applications record reversible changes. Add regression
  tests for a core-only consumer, mixed ordering and competing registrations.

**Verification on the reviewed revision.** Twenty existing core Jest
checks and 55 existing Chrome checks passed. Two additional temporary
Chrome checks reproduced the interceptor issue and verified the mixed
timeline. These results exclude the [TEST-03 model](#test-03) and the
full OHIF application. The proposed safeguards have not been implemented.

## ARCH-03

### Reading the contour UID map rebuilds every segment

**Recorded 2026-12-14 · P3 · Reviewer identified a risk · Measured in Chrome · Option A selected · Measured in this pass**

In [5.29.5](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/utilities/contourSegmentation/addContourSegmentationAnnotation.ts#L24-L51)
the stored map and sets were updated directly. In 6.0 the
[getter](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/segmentationStore.ts#L69-L103)
returns a fresh snapshot of committed top-level contours for the entire
segmentation. On the reviewed branch it excludes unfinished drawings,
child contours and automatically generated annotations. Mutating a returned map or one of its
sets leaves state intact. The benchmark verified both properties.

**Intent and oversight.** Defensive reads were intentional. The cost of
reading a full snapshot inside a segment loop was overlooked. A single
`contour.annotationUIDsMap.get(7)` builds the index for every segment
before looking up segment 7.

### Which reads matter?

- The [border hover helper](../../packages/tools/src/utilities/segmentation/getHoveredContourSegmentationAnnotation.ts)
  and the [inside test](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/utilities/segmentation/getSegmentIndexAtWorldPoint.ts#L181-L224)
  each read the map once. [Segment Select](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/segmentation/SegmentSelectTool.ts#L34-L74)
  waits 100 ms by default after pointer movement stops. Other tools can
  configure different delays.
- [Cut planning](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L321-L348)
  reads all roots once to [filter membership](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L991-L1014)
  for the viewport. For each segment needing a cut, the
  [surface lookup](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L916-L937)
  rebuilds the entire map just to check whether that segment's filtered set
  contains all roots. A fresh plan with S such segments made S + 1 reads.
  An unchanged plane with the same inputs made one read in the test.
- By source inspection, [OHIF navigation](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L1684-L1705)
  reads once to check for the map and again to iterate. Also check
  [surface creation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/polymorphic-segmentation/src/Surface/createAndCacheSurfacesFromRaw.ts#L137-L181)
  with [frame lookup](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/polymorphic-segmentation/src/Surface/createAndCacheSurfacesFromRaw.ts#L64-L77)
  and [polyline extraction](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/segmentation/utilities/extractSegmentPolylines.ts#L40-L49)
  through [its helper](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/segmentation/utilities/getPolylineMap.ts#L61-L68).
  Those paths were not timed.

### Independent measurements

Five temporary Vitest browser cases passed on `2e0c94376` in headless
Chrome 158. Each used cached synthetic contour geometries with four points
per closed contour, evenly distributed across segments. All segments were
eligible and perpendicular to the viewport plane. We ran the real import,
map getter, hover helpers and cut planner. PolySeg conversion and clipping
were stubbed. The experiment reset a test-only cached snapshot at the
start of each plan. No application or library code was modified.

| Contours | Segments | Full builds per fresh plan | One getter read | Current plan | One snapshot per plan |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 10 | 11 | 0.018 ms | 0.7 ms | 0.5 ms |
| 5,000 | 50 | 51 | 0.113 ms | 6.0 ms | 2.0 ms |
| 10,000 | 10 | 11 | 0.217 ms | 7.1 ms | 5.3 ms |
| 10,000 | 100 | 101 | 0.217 ms | 20.6 ms | 4.1 ms |
| 10,000 | 200 | 201 | 0.183 ms | 40.1 ms | 5.1 ms |

Planning time is the median of nine alternating measurements per variant,
from calling `updateContourCuts` until it returned its promise. Each sample
started with the previous cuts removed. The comparison still paid for
one full build per plan. Getter times are medians of eleven batches after
warmup. These are local planning costs. They exclude the worker, the final
render, a real RTSTRUCT, the full OHIF UI and a 5.x timing comparison.

With 100 segments and 10,000 contours, a border hover miss took 0.30 ms.
An inside miss took 5.5 ms, including filtering. Reusing an already-built
map for the latter still took 5.3 ms. The repeated work in cut planning
is the stronger reason to make a change.

### Implementation decision

Use **Option A**. Keep the public getter and its detached sets. Read once
per cut plan and reuse a whole-segment surface only when every source
contour passed the viewport's visibility and scope checks. Reuse local
snapshots in surface conversion, frame lookup, polyline extraction and OHIF
navigation. Read fresh state on the next operation. Leave hover alone.
Revisit direct access to the state index with ARCH-01 if profiling warrants it.

A temporary local trial with 10,000 contours across 200 segments reduced
the number of full builds from 201 to one. Median planning time went from
40.1 ms to 5.1 ms under the synthetic conditions above. The trial was
reverted. Implementation waits for an explicit **GO**.

### ARCH-03 options

- **A. Reuse one snapshot per operation. Selected.** Keep the public
  getter and the protection it gives callers. While filtering the roots,
  record which segments retained all of them. Pass that information to
  surface lookup so it never needs to reread the map. Release the unfiltered
  snapshot after planning. Use one local read in OHIF navigation.
- **B. Query the state index directly.** With [ARCH-01](#arch-01), internal
  callers needing one segment can traverse just that segment's children.
  Use one shared definition of a committed root. Consider this if a single
  read remains costly. No additional public query is required for A.
- **C. Cache a map across edits.** This introduces invalidation on drawing
  completion, reparenting, changes of segment, undo, redo, imports and
  unload. Returning the same mutable sets also lets one caller corrupt
  another caller's results. Avoid this approach for the measured problem.

**Example for A.** Derive completeness during the existing filter pass.
A surface built from every contour is valid only when the viewport's
included IDs cover every source contour in that segment.

```ts
const roots = contour.annotationUIDsMap
const completeSegments = new Set<number>()
for (const [index, ids] of roots) {
  const included = filterForViewport(ids) // existing eye and scope checks
  if (!included.size) continue
  inputs.set(index, included)
  if (included.size === ids.size) completeSegments.add(index)
}
```

**Checks after GO.** Assert one full build per plan independent
of segment count. Verify that hidden contours and other dimension groups
cannot leak through reuse of a whole-segment surface. Cover edits, undo,
redo, moving contours between segments and unload between plans. A
[hole edit](./contour-holes.md) changes the owner's revision and invalidates
derived geometry even when the set of annotation UIDs stays the same.
Document in the
[migration guide](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/2-rendering-changes.md#L4265-L4284)
that the returned map is a snapshot. Callers must read again after edits.
Flag direct writes to the map or its nested sets for migration review.

## ARCH-04

### Background labelmap checks scan every layer of the target segmentation

**Agreed 2026-12-14 · P3 · Option A · Reproduced on 6.0**

**Intent.** The [6.0 proposal](viewport-display-proposal.md) calls for
rejecting stale work even when an application writes directly to cached
pixels without sending a change event. A [revision check](../../packages/tools/src/utilities/captureRevision.ts)
alone misses those writes. This protection was intentional.

**Scope.** [runLabelmapJob](../../packages/tools/src/utilities/segmentation/labelmapJob.ts)
is used by `editSegmentMask` (including interpolation), ClickSegment and
GrowCut. It checks the target segmentation's backing buffers,
including sibling layers, once before computation and again before applying
a current result. It deduplicates voxel managers. Cancellation or a stale
revision can skip the second pass. A mismatch stops the remaining checks.
Unrelated segmentations and ordinary brush strokes incur no such scans.

**Independent Chrome check on `2e0c94376`.** Median milliseconds over seven
runs after warm-up on an M4 Max. Each layer had 60 cached 512 × 512 byte
images. A no-op callback isolated the job wrapper, including both scans,
from mask generation, rendering and preview storage.

| Layers | Before compute | Before apply | Total |
| ---: | ---: | ---: | ---: |
| 1 | 16.0 | 16.0 | 32.0 |
| 2 | 32.4 | 32.3 | 64.5 |
| 4 | 64.9 | 64.1 | 129.0 |

With four layers, the wrapper read 240 buffers at each stage. Aborting
during computation skipped all 240 final reads. A direct byte change in
the fourth layer left the first segment's revision check valid. The
fingerprint caught it and `editSegmentMask` refused the result with
`changedWhileRunning`. Reporting the write via
[`triggerSegmentationDataModified`](../../packages/tools/src/stateManagement/segmentation/events/triggerSegmentationDataModified.ts)
invalidated the revision. Editing a different segmentation let the job
finish. The one-layer cost explains little of the 3,949 ms measured in
[PREV-05](#prev-05). The scans also apply to small edits on large volumes.

**Decision.** Keep fingerprinting. The verification step requires no new
public API. Preserve detection of unreported writes on the target and
sibling layers. Recheck the buffers immediately before applying a current
result.

**Performance integration, 15 December.** The job now combines the initial
fingerprint with worker input preparation where storage matches. When the
binary input contains every original label, it can compare the bytes
directly. Empty sibling buffers get an explicit emptiness check. The general
fingerprint path still protects multiple labels and other storage formats.
The [job tests](../../packages/tools/test/editSegmentMask.jest.js) and
[mask tests](../../packages/tools/test/maskDelta.jest.js) cover cancellation,
replay, raw sibling writes and buffer ownership. See the
[layer measurements](interactive-performance.md#editing-a-segment-mask).

## Performance review

**Agreed 2026-12-14 · Investigate all five findings.** Track PERF-04
separately as a release priority. Follow a contour from hydration through
surface conversion, clipping and completion on all three MPR panes.
Investigate PERF-01, PERF-02, PERF-03 and PERF-05 together. Trace how many
records each change visits, which subscribers wake up and how much work
OHIF repeats. Fixes and public API changes remain undecided.

The review measurements below refer to the [reviewed revisions](#reviewed-revisions).
The independent checks used those same source revisions with Node 24.18.0,
Jest, jsdom and synthetic data. Timings cover the named operations only.
The checks used seven timed runs for reads and three for writes after
warm-up. The tables give the median.

## PERF-04

### RTSTRUCT contours take longer to appear after switching to MPR

**P1 · Regression against the development bases · Investigation agreed**

For an RTSTRUCT with 31 segments and 2,265 contours, the reviewer timed
the interval from clicking the MPR layout to completed cuts in three panes.
The two baseline runs took 18.9 s each. The two implementation runs took
56.4 s and 49.3 s, a 2.6–3.0× slowdown. The comparison used the paired
development bases. Released 5.x was unmeasured.

Separately, the [OHIF test](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/RTHydrationThenMPR.spec.ts#L19-L69)
passed on the baseline in 32.5 s overall and timed out in all three
implementation runs. The [contour wait](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/utils/waitForContourCuts.ts#L14-L56)
defaults to 60 s. The reviewer reported the failure was missing from
[verification notes](./verification.md).

The reviewer found the main thread idle for 59 of 64 seconds. Worker
conversion and the scheduling of [per-segment surfaces](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L916-L1010)
remain hypotheses. [ARCH-03](#arch-03) measured planning in milliseconds
with conversion and clipping stubbed. Its optimization leaves this
end-to-end delay open.

**Independent check · Repeated conversion reproduced.** With 31 segments,
2,265 synthetic axial contours and three panes, both versions shared
surface work across the sagittal and coronal panes. The axial pane needed
no conversion. I counted conversion starts using the real task queue with
one worker slot and stubbed geometry operations.

| Three requests for cuts on all panes | Development base | Reviewed branch |
| --- | ---: | ---: |
| Contours unchanged | 31 | 31 |
| Two invalidations before the first conversion started | 31 | 93 |
| Two invalidations just after the first conversion started | 62 | 93 |

The base checked for obsolete work before starting a queued conversion.
The reviewed branch [checks after conversion](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L963-L991).
All cases ultimately clipped 31 surfaces in each of the two other planes.

**What can trigger it without an edit?** In a separate test on the reviewed
branch, a [volume loading event](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/core/src/cache/classes/BaseStreamingImageVolume.ts#L262-L274)
in the same frame [invalidated all 2,265 contours](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationIndex.ts#L140-L152).
Rendering one of them [reported a segmentation data change](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/annotation/PlanarFreehandContourSegmentationTool.ts#L39-L56).
The [change listener](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/eventListeners/segmentation/segmentationDataModifiedEventListener.ts#L21-L24)
then [cleared the surface cache](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/displayTools/Contour/contourCuts.ts#L1127-L1138).
Two such load and render cycles brought the conversion count from 31 to
62 to 93 with identical contour coordinates. A redraw alone and an update
in another frame added zero conversions.

**Still open.** The base also invalidates annotations on volume updates.
The tests establish a way to repeat work. They do not establish how often
it happens in OHIF or explain the reported 49–56 s. Trace both builds
on the same study. Record volume updates, segmentation changes, conversion
starts and discarded results per segment, worker time, clipping time and
the last pane to finish. Check that genuine contour edits still refresh
the cuts and different dimension groups keep their own inputs.

## PERF-01

### Rendering and hit testing scan annotations across series

**P2 · Investigation agreed**

The [tool lookup](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationIndex.ts#L111-L138)
starts with all records of that tool. [Display filtering](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L229-L256)
then checks each candidate. The reviewer timed one filter call for Length
annotations across ten series, with one tenth in the pane's series. In
Node 24 on an M2 Ultra, 1,000, 5,000 and 20,000 records took 5, 20 and
82 ms respectively. The 5.x comparison was by source inspection only.

[DISP-02](#disp-02-decision) separates stored queries from viewport
filtering. [The renewed measurements](measurements.md#display-queries-and-subscriptions)
cover the default and PET/CT override. Per-pointer costs in an actual
OHIF layout still need profiling.

**Independent check · PERF-01 and PERF-02.** I kept the same 500 matching
Length annotations and added records in nine other display sets in the
same frame. Both operations still returned 500 results.

| Stored Lengths | Filter all candidates | Filter the 500 known matches | List measurements |
| ---: | ---: | ---: | ---: |
| 1,000 | 3.19 ms | 1.45 ms | 8.85 ms |
| 5,000 | 15.40 ms | 1.49 ms | 35.43 ms |
| 20,000 | 63.14 ms | 1.50 ms | 143.45 ms |

The middle filter used a prepared list and excludes the cost of selecting
it. Investigate narrowing the candidates while preserving fusion, custom
scope, frame-only annotations and different dimension groups.

## PERF-02

### A panel can rebuild its full list on every drag event

**P2 · Investigation agreed**

The reviewed [subscription](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L87-L143)
listens to 16 global and four element events, including
`ANNOTATION_MODIFIED`. A subscriber that calls [`view.list('measurement')`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L147-L215)
each time pays for every row. The reviewer measured 9, 43 and 176 ms per
list at 1,000, 5,000 and 20,000 measurements respectively in Node 24 on
an M2 Ultra. [PERF-05](#perf-05) covers the OHIF consumer separately.

**Independent check.** Forty Length modification events in dimension
group 10 notified both pane subscribers 40 times each. The pane on group
20 listed zero matching measurements. A subscriber decides whether to
rebuild the list. [PERF-01](#perf-01) measures that cost separately.
Check how a panel can skip irrelevant events while keeping edits to
shared findings visible in every affected pane.

## PERF-03

### Repeated single-target writes get slower as the store grows

**P2 · Investigation agreed**

The reviewer measured 2,000 individual shared visibility changes at
0.66 s with 5,000 records and 2.3 s with 20,000. The corresponding lock
loops took 0.17 s and 0.55 s. A single viewport visibility call with
2,000 targets took 7 ms at 20,000 records. The calls differ in both
batching and shared versus viewport scope. Separately, 1,500 individual
segment style calls took 227 ms. These are Node 24 measurements on an
M2 Ultra.

Check [settings copies and comparisons](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L478-L579),
[shared eye updates](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/annotationStore.ts#L187-L207)
and [lock event construction](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts#L366-L372)
separately. [API-03](#api-03) discusses batching and the [lock decision](#lock-api)
covers mixed selections. See the [individual and combined write results](measurements.md#display-queries-and-subscriptions).

**Independent check.** I changed the same 250 targets with individual
calls and with one array call at the same scope. Each cell gives the
total time for that operation.

| Operation | 5,000 stored, loop | 5,000, batch | 20,000 stored, loop | 20,000, batch |
| --- | ---: | ---: | ---: | ---: |
| Hide globally | 51.09 ms | 0.64 ms | 452.83 ms | 1.51 ms |
| Hide in one pane | 2.66 ms | 0.46 ms | 3.10 ms | 0.45 ms |
| Lock | 15.45 ms | 0.13 ms | 75.77 ms | 0.40 ms |

On five masks with 300 segments each, 1,500 individual shared style
changes took 62.84 ms with no annotations and 364.10 ms with 5,000
unrelated annotations. One shared update took 5.36 ms in the latter case
and produced identical settings. Even a [shared style override](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L570-L579)
runs the visibility listener. Investigate skipping unrelated work for
single writes. Preserve change notifications and the distinction between
a single undoable selection and multiple lock commands.

## PERF-05

### OHIF rebuilds the segmentation panel while an unrelated Length moves

**P2 · Investigation agreed**

In an OHIF session with one pane and a 13-segment SEG, the reviewer
reported 94 list rebuilds and 1,222 inspections during 40 Length handle
moves. Rebuilds took 58 ms in total on an M2 Ultra. Twenty wheel steps
triggered 40 rebuilds. The reviewer used `zzreviewPanel.spec.ts`.

The [OHIF hook](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/hooks/useViewportSegmentations.ts#L175-L187)
updates on unrelated annotation changes. The [service](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L240-L298)
inspects each segment individually. Track both the number of refreshes
and the cost of each refresh alongside [PERF-02](#perf-02).

**Independent check.** I mounted the OHIF hook in React with its panel
and subscription methods, real Cornerstone display events and stubbed
application services. With one 13-segment SEG, 40 unrelated Length
modification events caused 40 rebuilds and 520 segment inspections.
Forty camera events caused zero rebuilds. One segmentation change caused
one rebuild and 13 inspections. After unmount, the next Length event
caused no work.

These counts are per dispatched event. Trace which events a physical drag
produces to explain the reviewer's 94 rebuilds. Check that skipping a
Length change still allows contour edits, segment changes and relevant
viewport changes to refresh the panel.

## OHIF-01

### Three screenshot differences also appeared on the development base

**Agreed 2026-12-14 · Investigate later.** The reviewer reported all
three differences on both [builds](#reviewed-revisions). The observations
below come from `OHIF-01.html`. Their causes and the correct reference
images remain open.

| Order | Test | What to investigate |
| --- | --- | --- |
| First | `Scoord3dProbe:27` | Verify that navigation reaches the intended point and shows the probe. Check whether the expected view should use an acquired or interpolated slice. The reviewer found the implementation closer to the reference than the base. |
| Next | `SEGDataOverlayForUnreferencedDisplaySetNoHydration` | Locate the differences in each pane. The reviewer flagged a brighter overlay at top right and noise at bottom left. Isolate the SEG overlay from the underlying image before attributing either change to segmentation. |
| Lower priority | `DataOverlayMenu:4` | Investigate why the study panel lists studies in a different order. Check the Undo and Redo buttons separately. The reviewer reported identical output on both builds. |

The reviewer reported six repeatable failures and one intermittent failure.
The other three repeatable cases were two `SEGHydrationFrom3DFourUp` cases
under [OHIF-02](#ohif-02) and the [RTSTRUCT timeout](#perf-04). Keep the intermittent
`ManuallyDrawnSegmentation:432` result separate when [reconciling runs](#test-04).

## OHIF-02

### Opening and accepting a SEG in a linked four-up or a manual grid

**Decision 9 · Option B agreed 14 December 2026 · P2 · OHIF implementation pending.**
OHIF uses the active hanging protocol to choose which panes change their
image source when a reader opens a SEG. The [import prompt](#ohif-seg-import)
and the unaccepted SEG stay in the initiating pane. No new Cornerstone
API or change to [scope defaults](#cross-series-defaults) is needed.

| Reader action | Linked four-up sharing one volume | Manual 3×2 grid |
| --- | --- | --- |
| Open the SEG | Switch axial, coronal, sagittal and 3D to the referenced volume. Preserve each pane's role. | Switch only the selected pane to the referenced series. Leave the other panes alone. |
| Choose Yes | Keep all four image sources. Show the working SEG in eligible panes. | Keep each pane's image source. Show the working SEG in eligible panes. |
| Choose No | Leave working data untouched. | Leave working data untouched. |

Use the protocol's shared source assignment. In the four-up preset all
four panes use `activeDisplaySet`, including the 3D pane outside the
MPR overlay and window synchronization groups. A matching frame of
reference, a common series or a grid shape alone cannot establish a link.
Acceptance still respects collection membership, scope, geometry and
visibility. It cannot switch another pane's series or grant edit access.

**Evidence from the reviewed branch.** I compared
the supplied `OHIF-02.html` images with the checked-in screenshots, saved
Playwright results, test study metadata and [reviewed code](#reviewed-revisions).
No fresh browser run or screenshot update.

**Case 1 · Linked four-up.**
Opening the SEG already puts its referenced CT in the axial pane. The
coronal, sagittal and 3D panes keep the original CT. The [four-up preset](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/hps/fourUp.ts#L42-L118)
initially assigns one display set to all four panes. The [old hydration logic](https://github.com/OHIF/Viewers/blob/db5a0c3e5395e5869d564e7a6b2f89256d70f238/extensions/cornerstone/src/utils/hydrationUtils.ts#L135-L186)
could replace the other panes' series on acceptance. The [reviewed command](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L2229-L2245)
updates only the target pane.

| Source in the test study | Images | Slice spacing | Window width | Level |
| --- | ---: | ---: | ---: | ---: |
| Series 2 · PRE LIVER | 20 | 10 mm | 100 | 40 |
| Series 5 · Recon 3, referenced by the SEG | 79 | 2.5 mm | 400 | 40 |

The [fixture](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/SEGHydrationFrom3DFourUp.spec.ts#L64-L68)
has one shared frame of reference. The DICOM width and level match the
saved OHIF readouts. Comparing the [image just before Yes](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/screenshots/chromium/SEGHydrationFrom3DFourUp.spec.ts/threeDFourUpAfterSEG.png)
with the supplied result, all 281,398 pixels that were grayscale in both
lower panes across both captures were identical. The narrower window and
coarser slices were already there. Changing window width alone would
still leave different series in a linked reconstruction.

**Check after GO.** Record sources, cameras and window settings before
opening, before Yes and after Yes. In this fixture all four panes must
switch from series 2 to series 5 before Yes. Only the initiating pane
shows the pending SEG. Yes should preserve each pane's source, orientation,
focal point and window settings. Keep the 3D display preset. Verify these
assertions before reviewing any screenshot change.

**Case 2 · Manual 3×2 grid.**
The old image showed the SEG only in the top-right pane. On the reviewed
branch, the [accepted collection](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L227-L250)
reached all five compatible panes in this fixture. The sixth is empty. Under
[the agreed model](#ohif-viewport-settings), each pane must include the
working collection and pass its scope checks. Accepting a SEG must
leave unrelated readers' maps alone.
All 38,357 pixels flagged in the supplied diff fall in the four other
populated panes. The target pane and empty cell have zero flagged pixels.
The [test](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/SEGHydrationFrom3DFourUp.spec.ts#L42-L62)
checks each populated pane's sources, orientation, focal point and mask.
Rerun those assertions before refreshing the [3×2 reference](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/SEGHydrationFrom3DFourUp.spec.ts#L161-L180).
Verify the subsequent return to four-up separately.

## OHIF-03

### What ViewportReadings recomputes and what it protects

**Investigated 2026-12-14 · Mostly confirmed.** The [reviewed OHIF class](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L83-L90)
has 349 lines including helpers. OHIF on [Cornerstone 5.x](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L1823-L1845)
added representations per viewport. OHIF now groups imported [SEG](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/assembleSegmentationDataForSEG.ts#L55)
and [RTSTRUCT](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L821-L837) data by display set.
Each [hydrated SR revision](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L252-L262) uses the display set and SOP
instance together. This lets OHIF open, accept and dismiss a read independently.
A collection can also group a reader's work.

**Which changes reach other panes?** I measured the [mount and selection logic](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L128-L192)
with synthetic panes and real display subscriptions, without an OHIF panel.

| Action | Collection calculations | Segmentation list calls |
| --- | ---: | ---: |
| Mount a fourth ordinary pane | 1 | 1 on that pane |
| Mount a fifth pane with an explicit overlay and three linked peers | 4 | Unlinked pane received none |
| Accept or dismiss a SEG with four panes mounted | 4 each | 1 per pane each time |
| Repeat the same acceptance | 4 | 0 |
| Send 40 unrelated Length modification events | 0 | 160, with no change to the active mask |

[Page changes](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L227-L250) recompute policy for every live pane.
Linked overlays scan the pane registry but refresh peers only in the same group.
On the reviewed branch, an ordinary pane could [inherit the shared map](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L27-L81). One camera
event reached just its own pane. The list reads above are additional to
the panel work in [PERF-05](#perf-05).

**Why selection matters.** With A and B visible and B active, hiding B
kept B active in OHIF. A paint check on B refused with `hidden`. Without
the OHIF selection, [Cornerstone chose A](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L103-L130)
and allowed painting there. This is why [the proposal](./viewport-display-proposal.md#L5388)
explicitly picks a mask when it becomes eligible. Preserve this behavior
when narrowing subscriptions. Separately, [Cornerstone resolves the drawing destination](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L194-L205).
OHIF uses the editable default or sole editable collection unless a
protocol chooses another. Two editable non-default collections without
a choice refused creation with `noDestination`.

**Report edits.** With `panelMeasurement.disableEditing` enabled, I ran
[SR hydration](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-sr/src/utils/hydrateStructuredReport.ts#L212-L255)
on a synthetic Length. [OHIF](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/initMeasurementService.ts#L419-L426)
and the pane refused editing. The shared check allowed it and
`annotation.state.updateAnnotationData` changed the working copy's label.
The [original SR graphic](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-sr/src/utils/addSRAnnotation.ts#L46-L68)
refused the same write and stayed unchanged. With editing enabled the
working copy was editable through all three paths. Follow the existing
[lock decision](./lock-api.md) for protected imports and keep a
[pane-only restriction](./editing-evidence.md#ohif-integration) local.

**Who can unload?** [OHIF compares target objects](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L278-L305).
The [current implementation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L196-L208)
returns the same target until unload. Reusing the ID correctly prevented
the old owner from unloading the replacement. The [public type](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/types.ts#L128-L137)
does not guarantee object identity. Simulating equal copies broke recognition.
In a separate test, another caller removed and reapplied protection on the
same live collection. OHIF still allowed unload, and in a separate run
`clear()` removed the new restriction. This required a second caller in
the test. I found no second writer in standard OHIF.

**Evidence.** The same 32 Jest checks passed against the linked build
and directly against Cornerstone source. They used synthetic panes,
stubbed DICOM parsing and a test measurement mapping with the actual
OHIF hydration, measurement service and Cornerstone bridge. These are
event counts and behavior checks. Browser timings remain unmeasured.

### OHIF viewport settings

**Agreed 14 December 2026 · OHIF implementation pending.** OHIF chooses what
the user opens, accepts and dismisses. Resolve its hanging protocol,
site settings, source compatibility and local or linked overlays before
applying [each pane's settings](./display-api.md#ohif-hanging-protocols).
Cornerstone handles collection membership, matching, display and edit
checks. Use [startup defaults](#scope-at-initialization) for new panes.
Reapply the intended layout settings when reusing a pane. Changing
layouts must clear stale reader choices and stage-specific filters.

- **Preserve scope.** When the stage sets `display.scope` and a pane
  supplies only `display.collections`, keep both. A shallow replacement
  of the entire `display` object loses the scope.
- **Replace collections.** Switching from A to B must drop A unless
  the new map explicitly includes A or a matching wildcard. The reviewed
  [grid update](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/ui-next/src/contextProviders/ViewportGridProvider.tsx#L184-L198)
  deep-merges maps and retained both readers in an isolated React check.
- **Respect the current layout.** [Restore compatible presentation](#ohif-07)
  and apply the current layout's explicit scope constraints last.
  Recompute the reading's collection map, destination and editing
  permissions. A saved layout cannot grant access.

### OHIF SEG import

**Decision 6 · Agreed 14 December 2026 · OHIF implementation pending.**
Keep one working segmentation per accepted SEG revision in the ordinary
OHIF session. A [thumbnail double-click](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/default/src/customizations/studyBrowserCustomization.ts#L63-L92)
targets the active viewport. The [confirmation dialog](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/promptHydrationDialog.ts#L149-L193)
offers Yes and No. There is no reader selection step.

- **Open.** Review the pending SEG in the selected pane. Apply the
  [hanging protocol's source assignment](#ohif-02) to the underlying
  images. Bind the prompt to the original pane, destination collection
  and source revision.
- **Yes.** Recheck identity and access. Register or reuse the working
  segmentation in the intended collection, ordinarily `default`. Preserve
  data protections and each pane's image source. Eligible panes can
  show the SEG. Moving focus cannot redirect the import.
- **No.** Leave working data untouched.
- **Reopen.** Reuse the loaded segmentation and preserve local edits.
  Opening the same SEG in another pane does not create another copy.

Keep the pending source isolated for review. A data restriction alone
does not hide a source. Test an ordinary pane with an editable `default`
and a pane with a wildcard while a private review is open.
An existing segmentation [cannot change collection through a patch](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/segmentationStore.ts#L155-L177).
Keep source review separate from a segmentation's brush preview.

**Custom applications.** Apps that need independent edits within one
session own the decision to create distinct working data and assign it to
separate collections. Leave per-reader duplication, reader management
and copy-on-write out of the standard workflow.

**Evidence.** The reviewed branch registered a SEG under its display-set
ID. With two custom reader maps, accepting it through the page map left
it out of both panes. Twenty synthetic checks covered the protocol engine,
React grid, SEG prompt and Cornerstone state, plus an isolated prototype.
They covered accepting after focus moved, stale prompts, blocked writes,
repeat acceptance, independent pixel edits and late panes. Real-file OHIF
validation is pending. Keep import lifetime separate from permission to
remove a restriction. Revisit active selection only when eligible masks
or the user's choice change.

### Active segment and editing

**Agreed 14 December 2026 · OHIF implementation pending**

**The viewport selects a segmentation. The segmentation owns its active
segment index.** Preserve [the shared selection](../../packages/tools/src/stateManagement/segmentation/segmentIndex.ts)
for every pane editing that segmentation. Selecting segment 3 in axial
must make the next sagittal or coronal stroke paint segment 3. Keep a
different segmentation's choice independent. Inspecting a segment in a
comparison pane must leave the brush selection unchanged. This supersedes
the proposal to store a separate brush segment index per viewport.

**Give each viewport an independent editing switch.** With
`view.configure({ editing: false })`, refuse edits from that pane,
including creating or changing annotations, painting, editing segmentation
contours, deleting, changing locks, accepting a preview and
[rejecting a preview](#rejecting-a-shared-preview). Report a distinct
reason through `view.check`. Apply the same restriction to [panel edits
and pending dialogs](#ohif-06) from that pane. Leave the collection modes,
drawing destination, active segmentation, active segment, scope, visibility
and preview intact.
Other panes retain their own access. Re-enabling editing still respects
collection modes, user locks and application restrictions. See the
[lock API](./lock-api.md#where-restrictions-belong) and [PREV-06](#prev-06).

**Regression check.** With A editable, B view-only and inactive masks hidden,
the prototype converted both modes to `view` when editing stopped.
[Automatic selection](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L103-L145)
then switched the displayed mask from A to B. An explicit selection of A
stayed stable. Test both selection paths and both directions of the toggle.
Three isolated Jest checks on synthetic panes reproduced the difference
and confirmed that the branch shares the segment index across MPR panes.
Verify the fixed behavior with a real brush stroke. Exercise the
[interrupted stroke rule](#interrupted-brush-strokes) while toggling
access in the drawing pane. Switching a different pane to view-only must
leave the drawing pane's stroke alone.

## OHIF-04

### What does Remove from Viewport remove?

**Agreed 14 December 2026 · Finding partly confirmed · OHIF implementation pending.**
The [5.x panel](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/cornerstone/src/commandsModule.ts#L2011-L2032)
removed the representation from the active viewport. It also
[cleared shared hydration](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/default/src/commandsModule.ts#L177-L210),
which affected later mounts. The [6.0 plan](./implementation-plan.md#L868)
deliberately extended dismissal to panes that already displayed the read.
The [panel](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L1887-L1902)
and the [viewport overlay menu](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/components/ViewportDataOverlaySettingMenu/ViewportDataOverlayMenu.tsx#L68-L108)
call the same command with different options.

| Action on the reviewed branch | Observed result |
| --- | --- |
| Panel removal of a local segmentation | The eye closed on the left. Its row stayed. The right pane and a second mask in `default` were unchanged. |
| Panel removal of an accepted SEG or RTSTRUCT | Ordinary panes dropped the row. A separate review pane, an explicit overlay and an explicit collection map could retain it. The record stayed in storage. |
| Overlay menu removal of an automatically displayed SEG | Only the local eye closed. The read stayed accepted. |

**A pending stroke can disappear in another pane.** [Dismissal](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L306-L330)
calls [collection cancellation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/interactions.ts#L95-L105).
In Chrome, the right pane explicitly included the imported SEG. After
removal on the left, the right pane still included it, but its finished,
unaccepted stroke [lost its only changed voxel](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/draft.ts#L303-L307). Committed pixels
stayed unchanged. A separate check also aborted a running edit. Removing a
local mask preserved its draft. This conflicts with [preview ownership](#preview-ownership).
The agreed removal of the shared page map also changes how dismissal will work.

**Decision.** Give each action one meaning for local segmentations,
imported SEG and RTSTRUCT. Apply the same removal rule in the panel
and the viewport overlay menu. This supersedes the page-wide removal
in [OH28](./implementation-plan.md#L868) and [R48](./implementation-plan.md#L1581).

| Action | Effect |
| --- | --- |
| Eye | Hide or show the drawing in this pane. Keep the selector row. |
| Remove from this viewport | Remove the drawing and selector row for this segmentation in this pane only. Leave its siblings and other panes alone. |
| Add as Layer | Bring a local or imported segmentation back to a compatible pane. |
| Dismiss reading | Explicitly dismiss an imported reading through OHIF's review workflow. |
| Delete | Remove the underlying data subject to [edit and lock checks](#lock-04-decision). |

The first four actions preserve stored data and [pending previews](#preview-ownership).
Removing a layer must never cancel work in a peer, dismiss the reading,
or unload its collection. Keep multiple masks in `default` when they
share ownership. No new public Cornerstone API is required.

**Implementation check.** A collection map cannot exclude one of two
masks in `default`. The eye leaves the row present. Verify removal through
the pane's eligibility rules so the panel, rendering, hit testing and
editing agree. One candidate is an OHIF [record filter](#disp-03-options)
with a saved selection ID. Its value must fit the agreed scalar
`scope.where` contract. Check repeated removals, restoration and re-addition
without changing a peer or relaxing other scope constraints. The storage
of this selection in OHIF remains an implementation choice.

**Coverage.** The [rewritten tests](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/tests/ContourSegmentationCrudInteractions.spec.ts#L210-L257)
still check the empty selector for issue 6090 after the last imported read.
Restore the mixed case with one import and two local masks. Remove and
re-add each, check the last row, and verify a peer's pending work survives.

## OHIF-05

### Jump to a hidden measurement

**Agreed 14 December 2026 · [API-02 option A](#api-02-options) confirmed · OHIF implementation pending.**
The [reviewed selector](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L685-L725)
uses visibility for direct navigation. With the eye open, the actual OHIF
command moved the active pane from slice 1 to 0 in a service test. With
the eye closed it requested content replacement instead. With a compatible
peer it could select that peer. The reviewer observed no movement in a live
OHIF session. The command test stopped at the grid request.

**Decision.** Clicking a hidden measurement goes to its location and
leaves its eye closed. Select an eligible pane using core reference
checks. Keep collection, scope, dimension group, orientation, review
and replacement rules. No new navigation API is needed. In Chrome a real
planar viewport navigated back to the Length using this rule and its SVG
line stayed hidden.

## OHIF-06

### What must still be true when a dialog saves?

**Agreed 14 December 2026 · Finding partly confirmed · OHIF implementation pending.**
The [public utility](../../packages/tools/src/utilities/captureRevision.ts)
checks identity and revision. Passing a viewport adds lifetime, source and
dimension-group checks. [Internal `runEdit`](../../packages/tools/src/display/runEdit.ts)
also checks the starting location, edit permission and cancellation.
Ten calls to `captureRevision` serve three purposes.

| Calls | Work | Relevant check |
| ---: | --- | --- |
| 5 | [Measurement label](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L738-L764), [measurement color](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L863-L903), [segmentation and segment labels and segment color](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L1914-L1972) | Is the original item still editable? |
| 1 | [Segment bidirectional measurement](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L519-L561) | Does the result still belong to the selected segment and viewport? |
| 4 | [Statistics and scheduling](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/segmentationHandlers.ts#L17-L105), [TMTV and export](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/tmtv/src/commandsModule.ts#L209-L258) | Are all inputs still current? Read operations can be valid on protected data. |

**The important gap is pane access.** The [original proposal](./viewport-display-proposal.md#L1317)
treated panel edits as operations on stored data. In a view-only pane the
segment row reported `canChange: true` and `canEdit: false`. The rename
command saved a label there. It also saved after the original pane switched
to view-only, excluded the collection or was replaced while the prompt was
open. A lock, a competing edit or replacement of the segmentation with the
same ID prevented the stale save. The command returned silently.

**Cancellation has two paths.** The [text dialog](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/default/src/utils/callInputDialog.tsx#L35-L69)
enables Escape. Its close callback ignored a subsequent save. Viewport
cancellation stopped a tracked `runEdit` job and left a standalone
revision check alone. The dialog test exercised callbacks only.

**Decision.** Use one OHIF helper for the five label and color dialogs.
Bind a pane's panel action to the original viewport instance, target and
revision. Check [pane editing access](#active-segment-and-editing),
membership, collection mode and data protection when opening and saving.
Changing focus cannot redirect a save. Refuse a stale result if the pane
or target was replaced, even if the ID was reused. Explain a refused save
and keep deliberate cancellation quiet.

Scrolling or closing the eye alone leaves a rename valid. The reviewed
[`view.check('edit')`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L270-L318)
also checks drawing visibility. The shared check alone omits the pane.
Test the helper against both a hidden, editable row and a visible,
view-only row. Keep [data-only operations](#api-02-options), the
bidirectional measurement calculation, statistics and exports on their
own checks. Keep `runEdit` internal to Cornerstone.

**Checks after GO.** Open a rename in A. Move focus to B and verify the
save still targets A. Repeat with A switched to view-only, the item
removed from A, the target locked or changed, and A recreated. Each
must prevent the save. Verify Escape leaves the label unchanged.

## OHIF-07

### Restore presentation without overriding a new layout

**Agreed 14 December 2026 · Finding partly confirmed · OHIF implementation pending.**
[Full OHIF loads](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L507-L591)
re-enable the element. [Core](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/core/src/RenderingEngine/BaseRenderingEngine.ts#L142-L159)
retires the old viewport, and [tools](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L345-L353)
release its settings. Reusing its ID produced a fresh handle in Chrome.
[Metadata refresh](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/Viewport/OHIFCornerstoneViewport.tsx#L231-L289)
uses [an in-place update](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L1446-L1469).
A dimension-group change on a live viewport also kept its settings.

**What survived.** The [presentation key](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/stores/useSegmentationPresentationStore.ts#L13-L48)
distinguishes duplicate panes and can stay the same when adding an overlay.
A matching key restored the closed eye. A fresh key started with it open.
[OHIF drops collections and `drawTo` from the snapshot](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L217-L225)
and applied the new view-only policy correctly.

**Separate risk reproduced.** [Mount merges the saved scope over the incoming scope](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L154-L169).
With the same presentation key, a saved `scope.measurement: []` replaced
a new requirement to match dimension groups. The OHIF service admitted
a group 10 Length on group 20. A fresh key excluded it. In Chrome,
replaying that scope drew the line on group 20. Applying the current rule
alone removed it. This requires a broader saved scope and a conflicting
new rule. It is independent of ordinary scrolling.

**Decision.** Keep display settings on each live viewport instance.
OHIF restores compatible choices such as eyes, styles and scope.
The [current layout](#ohif-viewport-settings) has the final say on
explicit constraints, collections, drawing destination and editing
permissions. A saved scope cannot relax an explicit dimension-group
rule, even when the presentation key matches. Measure full loads before
optimizing viewport recreation.

**Checks after GO.** Return to the same layout and verify compatible
choices survive. Switch stages with the same sources and presentation
key. Require matching groups and confirm a group 10 Length stays out
of group 20 in the panel and on screen. Cover duplicate panes and a
change from editable to view-only.

### Verification for OHIF-04 through OHIF-07

On 14 December 2026 both remote `viewport-display` branches still matched
the [reviewed commits](#reviewed-revisions). All 28 isolated Jest checks
and six Chrome checks passed. These tests describe the current behavior,
including the regressions. Jest exercised OHIF commands, services and
Cornerstone state with synthetic inputs and test doubles for the grid,
rendering and dialogs. Chrome used real planar viewports and synthetic
data. Removal checks used SEG and RTSTRUCT display-set metadata, with a
labelmap draft for the stroke. The 5.x comparison was source-only. Full
OHIF UI and real-file end-to-end validation remain pending.

## TEST-01

### The overlap screenshot changed its selected segment

**Agreed 2026-12-14 · P2 · Source and saved images**

The [test](../../tests/genericViewport/genericLabelmapOverlapPlayground.spec.ts)
used to capture the state after painting segment 2. It now selects empty
segment 3 for the screenshot, then returns to 2. It checks that the count
of full-color outline pixels falls and recovers on two panes. That covers
the direction of the change but misses the exact active appearance.

The [example](../../packages/tools/examples/labelmapOverlapPlayground/index.ts)
requested `activeSegmentOutlineWidthDelta: 2` on both revisions. The wider
active outline is intentional. An archived failing image contained 2,743
pixels of segment 2's full color versus 1,731 in the reference. This
comparison uses the saved images, without a fresh Playwright capture.

**Decision.** Capture the actual post-paint state with segment 2
selected. Review the active image on all four panes before accepting a new
baseline. Keep the existing image as a separate normal-width case with
segment 3 selected. Retain the numeric checks and existing tolerances.

## TEST-02

### Rejection needs a real draft and a second tool

**Agreed 2026-12-14 · P2 · Source and Chrome checks**

The [unit test](../../packages/tools/src/tools/segmentation/__tests__/rejectPreview.spec.ts)
mocks `getEnabledElement` to return a viewport. With an element supplied,
[rejectPreview](../../packages/tools/src/tools/segmentation/LabelmapBaseTool.ts)
reaches the shared preview controller. The fixture has no real pending draft
to reject. Checking that a stale pointer cannot invoke a strategy is useful.
The old strategy callback was replaced when the viewport took ownership.

**Temporary Chrome checks on the reviewed branch**

| Sequence | Observed result |
| --- | --- |
| Brush A paints a real preview. Brush B has no cursor and calls `rejectPreview()`. | Returned false. The preview remained. |
| Brush B calls `rejectPreview(element)` with the same enabled pane. | Returned true. The overlay disappeared. No committed pixel or undo step remained. |
| Accept a brush stroke, undo it, then scroll one slice (PREV-01). | Undo cleared the committed pixels. Scrolling committed 76 voxels again. |
| Disable the viewport with a pending manual stroke (PREV-02). | Closing the pane committed 76 voxels. |

**Decision updated for [segmentation ownership](#preview-ownership) and [Undo after Accept](#undo-after-accept).**
Keep the stale-pointer tests. Add the positive brush test, direct rejection
and a second independent collection.
Exercise [navigation](../../packages/tools/src/display/draft.ts) and
[teardown](../../packages/tools/src/display/index.ts) separately. Undo Accept
and check both the previous stored pixels and an editable preview. Scrolling
must preserve both. Disable the initiating pane and verify the preview
remains usable in a second compatible pane. Redo from there without
intervening edits and verify the accepted mask returns and the preview closes.
In a separate run, refine the restored preview and accept the correction.
Cover [Redo after Reject](#redo-after-reject) separately. Verify the
accepted pixels return with the preview closed and another Undo restores
the editable preview. Repeat with an intervening edit that invalidates Redo.
With a preview pending, close the last pane and reopen the same loaded
segmentation. The preview must survive. Unloading the segmentation must
release it. Check committed pixels, overlay, pending state and history
after every transition. Verify `segmentation.getPreview(viewport)`
returns `undefined` without a matching preview. Retain a handle, switch
phase or replace the pending work, and verify neither action on that
handle can affect the replacement.

## TEST-03

### An undo model checks the design

**Agreed 2026-12-14 · P2 · Both model modes rerun**

[The model](undo-model-v36/run.ts) imports local implementations. Its
1,273/1,273 default checks and 1,287/1,287 earlier-rule checks reproduced.
The [verification notes](verification.md#repeat-the-checks) already describe
the separation. Neither number measures coverage of [shipped history](../../packages/core/src/utilities/historyMemo/index.ts).

**Decision.** Keep the model as a design tool with separate totals.
Replay high-risk sequences against the public API. Include read-only
history blocking, undo and redo after unloading another collection,
reused IDs, mixed groups and the two preview transitions in TEST-02.
Use the same operation sequences and expected outcomes where possible.
Keep library pass counts independent of the model.

## TEST-04

The [local verification record](verification.md#cornerstone3d-results)
separates the new Cornerstone runs from earlier OHIF results. The
[OHIF comparison](ohif-plan.md) remains a separate test pass.

### Verification results depend on the build and test environment

**Agreed 2026-12-14 · P2 · Partial reproduction**

| Claim in [verification.md](verification.md#evidence-and-limits) | Evidence and recommended action |
| --- | --- |
| Four OHIF differences | Saved runs include six failures in one group and four in a later group. Two volume-cropping cases failed in the former and passed in the latter. The later groups support 259 passes, four skips and four differences across 267 cases. Compare the [six repeatable failures in OHIF-01](#ohif-01), including the [RTSTRUCT timeout](#perf-04), case by case on identical builds. No fresh OHIF suite was run in this review. |
| 230 Cornerstone browser passes | Reproduced on Chrome 158 with software WebGPU. All 232 cases ran across 20 files, including two declared expected failures. The [GrowCut test](../../tests/vitest-browser/dimensionGroupDisplay.browser.test.ts) can skip without an adapter. Record the adapter and the skipped test name before attributing the reviewer's 229/2/1 split to a cause. |
| Released 5.x comparison | The notes identify 5.29.5 but limit the comparison to selected behaviors. Record evidence for each [post-fork change](#post-fork-inventory) and verify the [agreed compatibility rule](#reg-01-decision) before claiming release parity. |
| 584 codemod executions | The [validation](../../packages/codemods/scripts/validate-registry-packages.mjs), [test](../../packages/codemods/scripts/test-registry-packages.mjs) and [migration](../../packages/codemods/scripts/run-registry.mjs) scripts invoke unversioned `npx codemod`. Pin a tested version, verify the report file and rerun from a clean install. [MIG-07](#mig-07) records the independent comparison of 1.18.7 and 2.2.1. |

**Decision.** Save the commit pair, package resolution, browser,
rendering backend, fixtures, commands and case-level reports for each run.
Report ordinary passes, expected failures, skips and unexpected failures
separately. Compare the same OHIF cases on the base and implementation
before classifying regressions. Keep unexplained differences open.

Six focused Jest suites passed 226 tests during this review. Five temporary
Chrome checks exercised TEST-02 and MIG-01, MIG-02 and MIG-06. Two of the
five observed the current lifecycle outcomes. They do not establish that
those outcomes are correct.

## TEST-05

The [revised inventory](../../v6-test-parity.tsv) now tracks location
and behavior separately. See the
[inventory results](verification.md#test-inventory) for coverage and limits.
Row numbers in the original review below refer to the
[reviewed inventory](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/v6-test-parity.tsv).

### A test can move and change its assertion

**Agreed 2026-12-14 · P3 · Inventory and source review**

The reviewed inventory marked all four examples as
`moved`. Some notes explain the difference, but the status hides it.

| Row at the reviewed commit | Change that needs an explicit decision |
| --- | --- |
| 1073 | Removing a locked annotation now fails until it is unlocked. |
| 1102 | The demo list wraps at the end. The old group returned null. |
| 1107 | A repeated representation choice is silent. The old event was retired. |
| 1120 | JSON restore now preserves locks and starts with fresh selection. |

**Decision.** Track location and behavior separately. Record the
old expectation, new expectation, decision link and executable replacement
for a changed test. Audit against both the development base and 5.29.5.
The old inventory lacked the released `stripPrivateTags.jest.js` and
`renderToImageDataCPU.jest.js`. The revised inventory includes both and
[REG-01](#reg-01) records the behavior. The reviewer's count of 21
missing tests is not a count of lost assertions. See the
[comparison by revision](verification.md#test-inventory).

## MIG-01

### Public names that still compile can change application behavior

**Agreed 2026-12-14 · P2 · Selected cases reproduced**

The reviewer's helper reported 1,298 public tools names, 166 removals
covered by the guides, 81 retained names with changed contracts and 59
of those absent from the guides. These are reported counts. The full
TypeScript inventory and the claim of complete removal coverage have
not been independently reproduced. The [removed-names test](../../packages/tools/test/removedNames.jest.js)
checks that specific exports are absent. It cannot establish migration
coverage for names that still resolve.

**Verified annotation contracts on the reviewed branch**

| Call | Behavior |
| --- | --- |
| `annotation.state.addAnnotation(record)` | One `ANNOTATION_ADDED` event with `annotation`. The 5.x frame-based path could emit once per matching tool-group viewport. |
| Add with an enabled element or `{ viewport }` | A single event includes the originating `viewportId` and `renderingEngineId`. The Chrome hydration check observed both. |
| Add the same UID a second time | Throws before publishing a second addition. The 5.x default manager appended records without this check. |
| `addAnnotations`, snapshot restore, contour-set import | Nonempty additions publish `ANNOTATIONS_ADDED` with `annotations` and `collectionIds`. Chrome observed batches of two and four for add and restore. Contour import was checked in source. |

The [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md)
already mentions single and batch events under removed helper names.
Explain the 5.x change where users look up `addAnnotation`, including
the optional IDs and duplicate-UID error. [OHIF](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/initMeasurementService.ts#L381-L391)
already listens to both events. Verify exactly one measurement row per
eligible record after hydration, import and restore.

**Decision.** Add a “Same name, changed behavior” section to the
6.0 guide. List the 5.x result, 6.0 result, migration and executable check
for each entry. Start with events, duplicate UIDs, ignored boolean returns,
[protected deletion](#lock-04) and [keyboard handling](#mig-04).
Show how [legacy contour holes](./contour-holes.md#migration) change
annotation counts, lookup, editing and export. Flag callers that use
child UIDs for holes or treat the outer polyline as the entire region.
Verify one imported region with two holes produces one stored annotation,
retains both cutouts on export and survives deletion and Undo.
Cross-link a separate list of removed signatures and exports, including
the [positional selectors and count API](#disp-02-decision) and
[both retired polySeg exports](#mig-05). Report ambiguous uses in the codemod.
Verify the released declarations against the final 6.0 exports, then
review runtime changes that type comparison cannot detect.

## MIG-02

### Correct three migration instructions

**Agreed 2026-12-14 · P2 · All three discrepancies confirmed**

| Guide at the reviewed commit | Correction |
| --- | --- |
| [API map, line 987](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/3-api-map.md#L987) | [LengthTool.hydrate](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/annotation/LengthTool.ts#L150) returned the annotation in Chrome. Read `result?.annotationUID` for its ID. Check each tool's declaration before generalizing. |
| [Rendering changes, lines 4142–4146](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/2-rendering-changes.md#L4142-L4146) | The [event enum](../../packages/tools/src/enums/Events.ts) has neither `SEGMENTATION_REPRESENTATION_ADDED` nor `SEGMENTATION_REPRESENTATION_MODIFIED`. Explain display changes via `DISPLAY_MODIFIED` and render completion via `SEGMENTATION_RENDERED`. Their timing and payloads differ. |
| [Rendering changes, lines 4187 and 4276–4290](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/2-rendering-changes.md#L4276-L4290) | The text already distinguishes temporary cuts from the stored UID map. The example incorrectly tries to retrieve them with `getAnnotations`. The [rendering tool](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/base/ContourBaseTool.ts#L156-L160) adds projected cuts separately. Use `segmentation.getContourCutsState(viewport, segmentationId)` for completion and [MIG-05](#mig-05) for independent computation on supported sources. |

**Decision.** Correct both guides in the same pass. Compile the
snippets against the public package and run examples that depend on
events, return values or what is actually stored. Link each correction
from the behavior section in [MIG-01](#mig-01).

## MIG-03

### Wildcard imports into annotation and segmentation internals

**Agreed 2026-12-14 · P2 · Reproduced with Node**

The [package exports](../../packages/tools/package.json) dropped the two
5.x wildcard patterns. Node rejected `@cornerstonejs/tools/segmentation/getSegmentation`
and `@cornerstonejs/tools/annotation/annotationState` with
`ERR_PACKAGE_PATH_NOT_EXPORTED`. The root, `/annotation` and
`/segmentation` still resolve. Two explicit segmentation subpaths also
resolve, `helpers/getSegmentationActor` and
`labelmapModel/labelmapPrimaryLayerFields`.

**Decision.** Keep explicit exports so applications cannot depend
on internal writers that bypass validation. Document the wildcard removal
and migrate routine reads to the public namespaces. This example passed
a strict TypeScript check.

```ts
import { annotation, segmentation } from '@cornerstonejs/tools';

const mask = segmentation.state.getSegmentation('liver');
const record = annotation.state.getAnnotation('a1');
```

The [codemod](../../packages/codemods/registry/cornerstone3d/6/api-names/scripts/families/display.ts)
already reports unsupported literal state imports for manual review and
exempts the two explicit subpaths. Rewrite only unambiguous equivalents.
Test named imports, aliases, re-exports, `require` and dynamic imports
against the built package. No affected literal imports were found in
the reviewed OHIF extensions or platform.

## MIG-06

### Preserve the workflows behind five removed capabilities

**Agreed 2026-12-14 · P2 · Option A · Document existing alternatives**

The [API map](../../packages/docs/docs/migration-guides/6x/3-api-map.md)
already suggests alternatives for four workflows. They cover common
uses but do not reproduce every 5.x guarantee.

| 5.x workflow | Reviewed branch and remaining gap | Agreed migration guidance |
| --- | --- | --- |
| Replace the annotation manager or preprocess every add | Applications can normalize their own imports before `addAnnotations`. A custom scope key controls display. Neither intercepts every tool-created record. | Keep one store. Document the lost pre-insertion hook and the limits of import normalization. Consider a narrow hook only for a concrete use case requiring every creation path. |
| Organize overlapping annotation lists | App-owned ordered UID sets and viewport overrides can express list membership and visibility. The demo wraps where `findNearby` returned null. | Show how to stop at a boundary and optionally wrap. Keep list navigation in the application. |
| Reuse a live color lookup table | Import segment colors once, update stored colors with `segmentation.updateSegment`, and use `view.setStyle` for local overrides. A later change to the original palette does not propagate. | Show an app-owned palette applied to multiple segmentations, including how to propagate later changes. |
| Read the exact MPR cuts on screen | [Projected contours](../../packages/tools/src/display/projectedContours.ts) are temporary. Completion status and recomputed geometry do not supply the current visible set. | Keep projections out of annotation state. Document the limitation and the independent computation path in [MIG-05](#mig-05). |
| Clear annotations and retain unrelated history | [`removeAnnotations({})`](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/annotation/annotationState.ts#L463-L479) is an ordinary delete. It refuses the whole batch if a match is protected. On the reviewed branch, `removeAllAnnotations()` cleared the shared history. | Check ordinary delete results. Use [unload](#lock-04-decision) only when the data’s lifetime ends. Bulk release must also preserve independent Undo and Redo. |

**Chrome evidence.** With a locked record, `removeAnnotations({})` returned
false. After unlocking, it returned true and an unrelated undo step still
ran. `removeAllAnnotations()` erased a second unrelated undo step.
Retaining unrelated history does not make the bulk deletion itself undoable.

**Decision.** Keep one annotation store and document the five migration
paths and their limits. Do not add `view.getContourCuts` in this pass.
Applications own their lists and palettes. Generated contours stay out
of the store unless the application explicitly saves an independent copy.

## MIG-07

### The documented command fails and a successful local run can lose its report

**Agreed · 2026-12-14 · P1 · Reproduced with both CLI versions**

The [upgrade guide](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/4-upgrade-step-by-step.md#L103-L112)
and [codemod README](../../packages/codemods/registry/cornerstone3d/6/README.md#usage)
direct users to `@cornerstonejs/cornerstone3d-6`. Both 1.18.7 and 2.2.1
returned `Package not found` on a registry dry run. The aggregate workflow
references eight separately published steps. A clone can run each step
locally. A successful local run says nothing about registry availability.

| Independent check on disposable copies | CLI 1.18.7 | CLI 2.2.1 |
| --- | --- | --- |
| Registry validation and API map | Passed | Passed |
| Fixture executions, including repeat runs | 584 passed | 10 passed for 5.x. All 574 for 6.0 failed to load `codemod:metrics`. |
| Local `api-names` on four files, read by the [current parser](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/scripts/run-registry.mjs#L132-L172) | 11 rewritten, 2 manual, 3 review | Identical edits, exit 0, all three counts reported as zero |
| All eight local steps on seven examples and two released OHIF files | 23 rewrite entries, 44 manual, 9 review | Identical files and all 76 entries matched when read from `run_finished.output.metrics` with `--format jsonl` |

**Cause.** The 2.2.1 workflow runs in compatibility mode and still emits
metrics. The runner expects a text block starting with `Metrics:`. It accepts
an unrecognized format as an empty list. The fixture runner independently
fails on the [old metrics import](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/registry/cornerstone3d/6/api-names/scripts/rules.ts#L3).
Changing the parser alone would leave those tests broken.

The [runner](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/scripts/run-registry.mjs#L278-L314)
records positions in each step's input. In one example, lifting a multiline
segmentation config moved a lock and a style read from lines 10 and 11 to
7 and 8. The report still pointed to 10 and 11. The reviewer counted 59 of
605 misplaced entries on OHIF and 139 of 739 on the examples, and reported
134 rewrites, 492 manual items and 32 reviews on the examples. Those totals
were not independently rerun.

**Option A, implemented.** Apply [TEST-04](#test-04) with 1.18.7 now.
Give users one versioned entry point that runs the same eight local steps
as CI with the same pinned executable. Package the runner and steps
together so migrating an application does not require a repository clone.
Keep the registry command out of the main instructions until a clean
consumer install can resolve and run the full chain.

**Option B.** Move the transforms, fixture runner and reporting to the
2.2 API together before release. This removes reliance on the text format
but makes the upgrade depend on revalidating every transform. Do that
separately after the workflow below is covered.

**Checks for either option.** Prove the reporting channel works with a
known example containing one edit, one manual item and one review. Test
a genuine zero-result input separately. Fail before [writing files back](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/scripts/run-registry.mjs#L830-L865)
on a failed step, incomplete run or unreadable report. Show final file
positions and a snippet. Label any position that can only be tied to an
input snapshot. Test the documented dry run, apply and repeat run from
outside the repository.

## MIG-08

### A valid rewrite can change what a user can see, undo or delete

**Agreed · 2026-12-14 · P1 · Local codemod runs, 5.x source and 6.0 Chrome checks**

The [annotation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/registry/cornerstone3d/6/api-names/scripts/families/annotations.ts#L104-L128)
and [segmentation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/registry/cornerstone3d/6/api-names/scripts/families/segmentations.ts#L448-L460)
rules recognize the target. They cannot always infer the caller's intent.
Independent eyes, undoable user locks and protected deletes are deliberate.
The migration risk comes from choosing one interpretation for the application.

| 5.x use | What changed and what to tell the caller |
| --- | --- |
| Lock a loaded annotation | The reviewed rewrite carries a review note. In Chrome, Undo reversed the branch's `display.setLocked` and left `display.setReadOnly` in place. Migrate to the [agreed lock API](./lock-api.md) for user actions and data protection. Use `editing: false` for a whole pane or `view` for one reading. |
| Show a segment or its parent | [5.x](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/segmentation/config/segmentationVisibility.ts#L99-L106) opened the parent when showing a child. Setting the representation also set every child. In Chrome, changing either 6.0 eye preserved the other. The direct viewport rewrite gave no warning. |
| Replace one annotation's style | 5.x assigned a new style. The unflagged rewrite merged it. A prior `lineDash` survived a color change. Calling `display.setStyle(target, null)` before setting the replacement removed that override. |
| Remove a segmentation | The rewrite left an unchecked delete. With a locked child, Chrome returned `false` and kept the segmentation. Handle refusal for user deletes. For explicit application cleanup see the agreed [unload API](#lock-04). Never infer an unload from a delete. |
| Read a lock or visibility | An empty or undefined ID can throw before optional chaining runs. A valid ID with no matching row returned `undefined` in the 6.0 checks. The rewritten segment eye defaults to `false` where 5.x tested absence from the hidden set and returned `true`. Guard optional IDs and preserve each caller's missing-data behavior. |

**Two corrections.** The visibility read also gets a review note about
`wouldDraw`. It does not warn about invalid IDs. The old reads had different
fallbacks. [Annotation visibility](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/annotation/annotationVisibility.ts#L59-L65)
returned `undefined` for a missing record. An unknown annotation lock
returned `false`. [Segment locking](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/segmentation/segmentLocking.ts#L44-L57)
already threw for a missing segmentation.

**OHIF.** Running all steps on [5.x SR hydration](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/cornerstone-dicom-sr/src/utils/hydrateStructuredReport.ts#L248-L250)
produced an undoable lock. The [reviewed OHIF implementation](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L254-L261)
already uses collection viewing policy for imported reports. The risk is
real for a mechanical upgrade. The separate unchecked OHIF removal is
confirmed in [LOCK-04](#lock-04).

**Option A, implemented.** Automate equivalent changes. Leave ambiguous
calls in place with a manual item showing the alternatives and the behavior
to check. For example, if the intended command is “show this segment and
open its parent”, the migration can use the existing batch setter.

```ts
const view = display.forViewport(viewport)
view.setVisible([{ segmentationId }, { segmentationId, segmentIndex }], true)
```

**Option B.** Rewrite to a likely default and attach a mandatory review
item. This yields more compiling code but makes a missed warning change
behavior. Test both intent branches for each row, including Undo just
after import, a hidden sibling and an ignored deletion result.

## MIG-09

### Some 5.x calls receive neither an edit nor a warning

**Agreed · 2026-12-14 · P2 · Reproduced on representative inputs**

All eight local steps ran on both CLIs. The [API-map check](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/scripts/check-api-map.mjs#L244-L255)
also passed. It accepts a match on any eligible word of a name. This
cannot establish whether the rule finds a call or gives useful advice.

| Case checked | Observed result and proposed handling |
| --- | --- |
| `getAnnotations`, `getNumberOfAnnotations` and `removeAnnotations` with `viewport.element` | All three passed through silently. The [current rule](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/registry/cornerstone3d/6/api-names/scripts/families/display-signatures.ts#L26-L86) deliberately preserves the element form. Follow [DISP-02](#disp-02). Ask which data to select before converting. Count the resulting array with `.length`. |
| `getAnnotations('Length', forUID)` | A literal frame UID was converted. A variable called `forUID` was missed and the positional string threw in Chrome. When the value is known to be a frame, use `getAnnotations({ toolName: 'Length', FrameOfReferenceUID: forUID })`. Report an unknown selector. |
| `Segment.active` | The [rule](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/codemods/registry/cornerstone3d/6/api-names/scripts/families/segmentations.ts#L172-L219) correctly converted inline literals, including `false`. A separate rows object and an `addSegment` call retained the invalid flag without a specific warning. Chrome rejected `active: false`. Use `activeSegmentIndex` on the segmentation or the `select` option of `addSegment` when the original intent is known. |
| `annotation.metadata.enabledElement` | A read from the result of `annotation.state.getAnnotation(uid)` was missed. For editing, keep the originating viewport. Finding a compatible viewport does not establish where the action began. |
| `annotation.state.removeAnnotation(uid)` | An unchecked deletion had no warning. Flag ignored results and distinguish protected deletion from cleanup as in [LOCK-04](#lock-04). |
| `require('@cornerstonejs/tools')` | A CommonJS-only file with a destructured `annotation` and a lock call received no edit or report. Some moved subpaths already have separate handling. Detect root imports and aliases, or give a file-level warning if the binding cannot be followed. |

The reviewer counted seven OHIF `active` sites. In the [5.x segmentation service](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L671-L692)
three flags survived all steps. A general configuration warning elsewhere
in the file did not identify these flags. The full seven-site count was
not independently established.

**Option A, implemented.** Add an input, expected output and expected
diagnostics for each changed behavior. Run the complete workflow and
check rule, file and location. Include JavaScript, aliases, an indirect
segment map, and unrelated application objects with `active` or `metadata`
that must remain untouched. Keep the name scan as an inventory check.

**Option B.** Restrict the supported input forms and report unsupported
files for manual migration. This is a reasonable fallback for dynamic
imports. A blanket skip would leave common 5.x applications without help.

## MIG-10

### Explain migration by task and check the result in a viewer

**Agreed · 2026-12-14 · P2 · Guide and Chrome checks**

The reviewer's 207-line viewer needed 29 changed lines, 70 manual lines,
three rewrites revisited and roughly seven unreported sites. These figures
describe that example. The viewer was not supplied for an independent rerun.

The [API map](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/3-api-map.md#L1026)
offers `collections: {}` to clear segmentation representations. It excludes
every collection, including annotations. The [display guide](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/6-display-layer.md#L310-L334)
already explains empty collection maps and independent eyes. Put the
consequence at the 5.x call and link to the rule there. This example
only hides drawings. It keeps selector rows and cannot substitute for
[Remove from this viewport](#ohif-04), Delete or Unload.

```ts
// Hide the segmentations currently eligible in this viewport.
const view = display.forViewport(viewport)
const targets = view.list('segmentation').map(row => row.target)
view.setVisible(targets, false)
```

Chrome confirmed that the annotation remained visible and both records
stayed in the store. The [MIG-08](#mig-08) example opened a segment and
its parent while a hidden sibling stayed hidden. These are checks of
display state with synthetic data.

| Task | Example or check to include |
| --- | --- |
| Read an optional target | Guard the ID before calling `inspect`. Optional chaining on the result handles a missing record. It cannot catch a rejected input. |
| Delete or restore | Check the returned boolean. A protected child can block its family, a protected match can block a batch, and a protected current record can block a restore. Chrome returned `false` for all three operations and retained both annotations. |
| Show one segment or all segments | Show how to set both eyes when required. Explain `eye`, effective `visible` and `wouldDraw` where the 5.x visibility functions are listed. |
| Read default styles | Replace `getDefaultToolStyles().global` with `display.getStyle({ toolName: '*' })`. Chrome returned a flat style without `.global`. The nested read appears in [5.x OHIF](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/cornerstone/src/initCornerstoneTools.js#L134-L140). |

**Option A, implemented.** Extend the [agreed behavior guide](#mig-01)
with a small 5.x viewer fixture. Run the documented dry run and migration,
check the manual items, apply the documented choices and test the result
in Chrome. Include imported data, Undo, optional IDs, mixed overlays,
locked deletes and style replacement. Compare the results against explicit
5.x expectations and the agreed 6.0 changes.

**Option B.** Correct the API map and add isolated snippets only. These
are cheaper to maintain but would have missed the interaction between
collection filtering and annotation visibility. In either case, replace
the [November table](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/docs/docs/migration-guides/6x/4-upgrade-step-by-step.md#L195-L211)
with reproducible results by revision and CLI. Report compile failures,
behavior changes and missed diagnostics separately.

## API-02

### Keep display facts separate from decisions about actions

**Agreed 2026-12-14 · P2 · Before API freeze · Option A · Cornerstone3D 6.0**

The reviewer identified two places where OHIF infers an action from a
display row. One affects [measurement navigation](#ohif-05). The other mixes
permission to change data with readiness to use a tool. See the follow-up
[dialog checks](#ohif-06) for the difference between stored and pane access.

The [four fields](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/types.ts#L128-L148)
answer different questions. [Membership and presentation](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L77-L100)
are evaluated before [tool and position checks](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L148-L199).
A Length on another slice illustrates why each answer is useful.

| Same Length in a compatible pane | `eye` | `eligible` | `visible` | `wouldDraw` |
| --- | --- | --- | --- | --- |
| Own eye closed | false | true | false | false |
| Own eye open, ancestor eye closed | true | true | false | false |
| Eyes open, tool enabled, another slice | true | true | true | false |
| Eyes open, tool enabled, current slice | true | true | true | true |

`view.list()` already filters to eligible rows. `view.inspect(target)`
can also explain why a stored item is ineligible. On the reviewed branch,
the `hidden` collection mode and a closed eye both report `reason: 'hidden'`.
Only the former excludes the item from membership. [DISP-05](#disp-05-decision)
replaces that mode with omission from the pane's collection map. A closed
eye can also mask a disabled tool in the reported reason.

**Navigation.** [5.x OHIF](https://github.com/OHIF/Viewers/blob/18b95bc298df30c0e421ecd2f0b3bd37e1120b15/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L675-L708)
checked whether the viewport could reach the reference. The [6.0 proposal](./viewport-display-proposal.md#L6045-L6051)
deliberately required a shown annotation for a direct jump. The
[reviewed selector](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L685-L725)
therefore skips a compatible ordinary pane when the eye is closed.
The [command](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L348-L417)
can choose another pane or try replacing content. The [OHIF-05 checks](#ohif-05)
confirmed both routes. The reviewer observed a failed jump in OHIF.

**Editing.** [OHIF](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L264-L297)
derives `canEdit` for both segments and segmentations from mode and protection.
Its [panel test](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.test.ts#L319-L338)
explicitly expects a hidden parent to retain `canEdit: true`. That is
intentional. The [toolbar](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-seg/src/getToolbarModule.ts#L71-L100)
uses that broad signal for a tool. It can offer an action that the
[viewport check](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L258-L318)
refuses, for example when the active segment is hidden or locked.

### API-02 options

**A. Use the existing API for each question. Agreed.** Keep the
inspection fields for display and diagnostics. Use action checks at the
command or control that needs them. Recheck on execution. Keep any
additional application restrictions on stored edits.

```ts
const view = display.forViewport(viewport)
const segment = { segmentationId, segmentIndex }

display.check('edit', segment)    // Check a data change independent of any pane
view.check('edit', segment)       // Check an interactive edit in this pane
view.check('paint', segment)      // Use the brush on this segment
view.check('addContour', segment) // Draw a contour on this segment
```

For a label or color dialog opened from a pane, [OHIF-06](#ohif-06)
requires that pane's permissions and membership as well as data access.
An eye can be closed while the user edits a label.

For an explicit row click, navigate to the location and leave the eye
unchanged. In an ordinary pane with a known annotation, use membership
to select candidates. Keep the existing core navigation and orientation
checks and OHIF's ranking.

```ts
// Existing pane, known annotation, first pass without reorientation
const row = view.inspect({ annotationUID })
const canJumpHere = row?.eligible === true &&
  viewport.isReferenceViewable(metadata, { withNavigation: true, withOrientation: false })
```

Allow a location jump even when the drawing tool is disabled.
Keep reveal as a separate action. Preserve the separate rules for missing
records, the sole review pane and content replacement. Replacement can
change the source and must still respect collection access.

**B. Add `view.check('navigate', { annotationUID })`.** Consider this if
multiple viewers need a shared navigation policy beyond membership, such
as requiring an enabled drawing tool even when the eye is closed. Define
how reorientation is requested. Keep pane ranking and replacement in OHIF.
Avoid adding a permission flag per action to every row.

**Checks after GO.** Click a hidden Length on another slice. Verify the
correct pane moves, the eye stays closed and no display set is replaced.
Cover an excluded collection, a closed collection eye, a disabled tool,
groups 10 and 20, the sole review pane and replacement. Check a hidden
parent, a locked active child, view-only mode and an incompatible
representation against the command actually offered. Document the
distinction in the migration guide.

## API-03

### Shortcuts, batch changes and style checks

**Decision 10 · Option D agreed 14 December 2026 · P2 · Cornerstone3D 6.0.**
Use one display per viewport. Keep pane settings on `configure()` and
visibility, styles and representation on [typed setters](./display-api.md#display-actions).
Combine those same calls with [`batch()`](./batch-api.md). Reserve
`restore(snapshot)` for deliberate replacement. Retire both display
`set(settings)` and `update(settings)`. Applications no longer construct
`overrides` arrays or `styles` maps. OHIF still respects the
[current layout's constraints and permissions](#ohif-07).

**Reviewed branch.** The examples below show why this change is needed.
Use the [agreed walkthrough](#api-03-walkthrough) for the new API.

**What the reviewer got right.** The three setters can express changes
also available through `update`. A [single style type](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/types.ts#L56-L99)
combines fields from several renderers. It checks known names and some
value types, but loses the relationship between the target and its style.
[Runtime checks](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L342-L372)
reject access and visibility flags but accept unknown style keys.

For a Length, `view.setStyle({ annotationUID }, { fillAlpha: 0.3 })`
compiled and the setting survived in `getStyle` and `snapshot`. The
[rendered line](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/tools/annotation/LengthTool.ts#L661-L674)
stayed unchanged. Setting `color` to cyan changed its stroke. Both
[labelmaps](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/types/LabelmapTypes.ts#L12-L17)
and [contours](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/types/ContourTypes.ts#L14-L20)
support `fillAlpha`. An annotation can use `fillOpacity` when its tool
draws a fill. A Length has no filled region.

**Why keep the shortcuts?** The [original design](./viewport-display-proposal.md#L2397-L2405)
distinguishes individual actions from saving a layout. The
[public methods](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L227-L253)
already share a [settings writer](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L499-L578).
[OHIF](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L1028-L1049)
toggles one segment with `setVisible` and uses `update` to open its parent
and set several children together. [Mounting an OHIF viewport](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L154-L168)
sets a default for the entire pane. A [per-segmentation choice](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L231-L237)
takes precedence over that local default.

```ts
view.update({ representation: 'Labelmap' }) // Default for this pane
view.setRepresentation({ segmentationId: 'liver' }, 'Contour') // Liver only
view.setRepresentation({ segmentationId: 'liver' }, null) // Inherit again

// Make all three changes together.
view.update({
  styles: { Labelmap: { fillAlpha: 0.3 } },
  overrides: [
    { target: { annotationUID }, visible: false },
    { target: { segmentationId: 'liver' }, representation: 'Contour' },
  ],
})

const saved = view.snapshot()
view.set(saved) // Replace local settings, including any existing overrides
```

**Additional bug found in Chrome.** The shared [visibility shortcut](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L628-L646)
treats a missing value as `true` and skips the write. The batch path saves
an explicit `true`. This matters when the app sets visibility before import.

```ts
display.setVisible({ annotationUID: 'a' }, true)
display.update({ overrides: [{ target: { annotationUID: 'b' }, visible: true }] })
// Now import both Lengths with legacy isVisible set to false.
```

Only the Length with UID `b` appeared. The [import](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/annotationStore.ts#L111-L118)
[seeds the eye](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L239-L244)
when no override exists. This case concerns shared `display` settings.
The viewport shortcut records an explicit `true`. Make both shared paths
keep an explicit choice until `null` clears it. Cover this in the
[ownership change](#arch-01).

### API-03 options

These earlier alternatives explain the trade-offs. Option D retains
the style checks from B and uses the same setters inside a batch.

**A. Keep only settings writes.** Remove the three shortcuts and use
`update` for each change. This reduces method count but makes a single
eye toggle require an overrides array. It also needs migration of callers.

**B. Keep the shortcuts and enforce one contract.** Teach
the setters for direct actions, `update` for patches and atomic batches,
and `set` for replacing or restoring settings. Make equivalent writes
produce the same saved state and notifications, including explicit `true`.

- Type styles by target and representation on the setters, `getStyle`,
  `setHighlight`, `styles` and `overrides`. Keep shared segment colors,
  styles that apply to both masks and contours, collection styles and
  tool defaults. Preserve [OHIF's representation-specific styling](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L916-L935).
- Apply the same checks to JavaScript and saved JSON before committing a
  batch. Only a segmentation can override its representation. A tool
  override accepts style alone. Check invalid combinations even when the
  style comes from a variable. Audit custom tool fields before rejecting
  unknown keys. A UID alone cannot tell TypeScript which tool drew it.
- Add parity tests and compile the migration examples and codemod output.
  Verify that a style patch merges fields and `null` resets the override,
  including [MIG-08](#mig-08). Check OHIF single and batch actions.

**C. Only document the two forms.** Lowest migration cost. Invalid styles
would still be stored silently and the import discrepancy would remain.

**Verification.** Seven temporary Chrome checks passed on `2e0c94376`.
The reviewer's three setters and one combined update produced identical
snapshots and respectively three and one `DISPLAY_MODIFIED` events.
An invalid later override left the entire batch unchanged. Earlier
standalone writes stayed committed. The representation check measured
preferences for two segmentations. The drawing checks inspected SVG lines.
A separate TypeScript 5.5.4 experiment accepted 12 valid examples and
rejected 13 invalid ones with narrower types. It covered a subset of the
public API. OHIF `93198eedf` was read in source only.

### API-03 reconsidered from the application workflows

**D. Keep one display per viewport.** The [core viewport](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/core/src/RenderingEngine/Viewports/BaseViewport.ts#L983-L1005)
owns image navigation, phase and framing. [Tools](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L259-L293)
provides controls for the annotations and segmentations drawn there.
`view` in earlier examples was simply a local variable for those controls.
Use `leftViewport` and `leftDisplay` in examples. A new lookup for the same
live viewport sees the same settings. Keep tools optional for core users.

**Why reconsider B?** Core's `setViewState` merges a change. The tools
[`set` and `update` methods](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/index.ts#L227-L241)
accept the same type and [differ in whether they discard other settings](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L499-L517).
An app changing one checkbox can accidentally clear unrelated choices.
Also, [OHIF's isolate action](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L1026-L1049)
has to translate a few eye changes into the saved override format.

### API-03 walkthrough

**Option D · Agreed 6.0 API.** [Try all five examples](./display-api-walkthrough.html)
with simulated data and matching TypeScript. These examples assume the
app has loaded its viewports and enabled the relevant tools.

**One viewport.** Drawing needs no display configuration. Get the display
controls when the user needs to change an eye or a style.

```ts
import { display } from '@cornerstonejs/tools'

const axialDisplay = display.forViewport(axialViewport)

function onVisibilityChange(annotationUID: string, visible: boolean) {
  axialDisplay.setVisible({ annotationUID }, visible)
}
```

**Side by side.** Both panes share one volume and the default collection.
Core selects the phase. The default scope already respects that choice.

```ts
leftViewport.setViewState({ dimensionGroupNumber: 10 })
rightViewport.setViewState({ dimensionGroupNumber: 20 })
leftViewport.render()
rightViewport.render()

const leftDisplay = display.forViewport(leftViewport)
const rightDisplay = display.forViewport(rightViewport)

leftDisplay.setVisible(lesion, false)
leftDisplay.setVisible(lesion, null) // Follow the shared choice again
```

**Optional reviewer comparison.** Register the app's rule once, then
choose the reviewer independently in each pane. The phase stays unchanged.

```ts
display.addScopeKey('reviewer', {
  annotation: (item, name) => item.data.reviewer === name,
})

leftDisplay.configure({
  scope: { where: { reviewer: 'alice' } },
  defaultRepresentation: 'Labelmap',
})
rightDisplay.configure({
  scope: { where: { reviewer: 'bob' } },
})

leftDisplay.setRepresentation(liver, 'Contour')
leftDisplay.setStyle('Labelmap', { fillAlpha: 0.3 })
```

- Use `configure` for [`editing`](#active-segment-and-editing), `collections`,
  `drawTo`, `scope`, `activeSegmentationId`, `defaultRepresentation` and
  `renderInactiveSegmentations`. Follow the [startup](#scope-at-initialization)
  and [source rule](#flat-scope-keys) decisions. A supplied collection
  map replaces the map. Omitting the map preserves it. A supplied source
  category replaces that category's rule object. [`scope.where`](#disp-03)
  remains additive.
- Remove the public `set(settings)` and `update(settings)` pair. Keep
  per-item changes and styles on typed setters. No `overrides` or `styles`
  arrays or maps in `configure`. Validate styles by target and
  representation in TypeScript, JavaScript and restored JSON. For example,
  reject `fillAlpha` for an annotation while allowing it for Labelmap and
  Contour. Preserve supported custom tool styles. Keep explicit visibility
  choices, including `true`, consistent across single calls, batches and
  import. Examples documenting branch behavior retain the names tested.
- Accept arrays for a single visibility choice. For different changes
  that must succeed or fail together, the [batch API](./batch-api.md)
  collects the same typed calls synchronously. Validate everything before
  committing and notify each changed display once. A normal parent toggle
  preserves sibling eyes. Isolating a child is a distinct request.

**Isolate a segment.** The parent was hidden. Show only the selected segment.

```ts
import { batch } from '@cornerstonejs/tools'

batch(() => {
  leftDisplay.setVisible([liver, lesion], true)
  leftDisplay.setVisible(otherLiverSegments, false)
})
```

**Save and restore.** Restoring the display leaves the image phase and
camera alone.

```ts
const saved = leftDisplay.snapshot()
leftDisplay.setVisible(lesion, false)
leftDisplay.restore(saved)
```

- Keep `snapshot()` for local settings and `snapshot('effective')` for a
  [capture](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/utils/CornerstoneViewportDownloadForm.tsx#L50-L67).
  Reserve `restore(snapshot)` for deliberate replacement. Keep snapshots
  JSON-compatible. Both forms need the viewport's own resolved scope,
  independent of later startup settings. They carry item settings without
  requiring callers to construct override rows for ordinary actions.
- [OHIF saves presentation without collections and drawTo](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L217-L224).
  Preserve its current collection policy on [mount](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L154-L168)
  and [partial restore](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/ViewportService/CornerstoneViewportService.ts#L255-L268).
  Apply the [agreed layout precedence](#ohif-07) to scope and access
  before replacement. Verify
  [temporary tool styles](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/measurement-tracking/src/viewports/TrackedCornerstoneViewport.tsx#L28-L59)
  can revert their own changes without overwriting a later eye choice.
  Migrate Cornerstone and OHIF callers, examples, guides and codemods.
  Check each old settings write for intent. Map pane options to
  `configure`, item changes to setters, coordinated changes to a batch
  and replacement of saved presentation to `restore`. A blanket
  rewrite of `set` to `configure` would change replacement into a patch.

**Four follow-up Chrome checks at the reviewed revision.** Re-reading the
display controls preserved a local hide while navigating from group 10 to
20 and back. The other pane and the four stored annotations were unchanged.
Changing `renderInactiveSegmentations` with `update` preserved a hidden
Length and a local view-only collection. The same input to `set` restored
the line and the inherited editable mode. No data lock was involved.
A local snapshot followed a later shared visibility change while an
effective copy preserved the earlier hide. Finally, opening the parent
and child together also revealed two siblings. A mixed update isolated
the chosen segment in one display event. These checks used synthetic
data. The [new API](./display-api.md) has [Cornerstone coverage](verification.md#cornerstone3d-results).
The [OHIF migration](ohif-plan.md) is a separate step.
