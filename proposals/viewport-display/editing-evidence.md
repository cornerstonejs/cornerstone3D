# Evidence for the editing proposal

[Proposal B](./editing-proposal.md) · [Walkthrough](./editing-walkthrough.html) · [Revision references](./review-decisions.md#reviewed-revisions)

On 14 December 2026 I checked Cornerstone3D `2e0c94376` and OHIF
`93198eedf`. The review is about those revisions of `viewport-display`.
The checks below describe those revisions. The [agreed preview rules](./review-decisions.md#preview-ownership)
and [lock API](./lock-api.md) guide the next implementation pass. The
[original proposal](./editing-proposal.md) is historical.

## What I ran

| Check | Scope |
| --- | --- |
| 36 Chrome cases on 6.0 | Tools and Core from source. Synthetic annotations, GPU-backed test volumes, brush input, DOM keyboard events and history. Two planar viewports shared the default collection. Dynamic groups 10, 12 and 20 each contained five images. I counted nonzero values in cached labelmap pixels separately from pending controls and draft ownership. |
| One separate Chrome benchmark | Two sizes, direct and preview, three trials each. Timings below. |
| Six OHIF Jest cases | Actual MeasurementService, the Cornerstone bridge, ViewportReadings and linked Cornerstone build. Synthetic report data, a test mapping, stub viewport and services. Includes a controlled protected-import alternative. |
| Three 5.29.5 Jest cases | Isolated `7a6af7983` sources for annotation state, the default preprocessing path and Core history. Used the released annotation fixture's event and viewport stubs. |
| Existing suites rerun on the reviewed branches | 60 Tools preview tests, 20 Core history tests and 21 OHIF measurement and reading tests passed. See the behavior changes below. |
| Previous independent checks | [Protected deletion and OHIF save cleanup](./review-decisions.md#ohif-impact-and-independent-checks), [selective retirement experiment](./review-decisions.md#undo-and-redo-when-closing-one-collection), [large mask benchmark](./review-decisions.md#prev-05) and [history tests](./review-decisions.md#arch-02). Excluded from the counts above. |

All temporary checks completed. Several deliberately assert the bug. Their
passing counts describe the probes. They do not certify the proposed design.
I used no patient data, trained model, DICOM network save, full OHIF browser
session or 5.x browser replay for this comparison. The new findings about
export describe what is in the committed buffer. An actual exported file
was not tested.

## The 5.29.5 baseline

| Workflow | Released 5.29.5 | Worth keeping for 6.0 |
| --- | --- | --- |
| Ordinary brush | [Preview defaults to off. The Brush tool binds keys and confirms a plain click](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/segmentation/BrushTool.ts#L93-L125). [Click handling](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/segmentation/BrushTool.ts#L699-L712) is source evidence. | Keep the fast default. In explicit review mode a first click would now wait for acceptance, just like a drag. |
| Preview | [Labelmap tools shared preview data](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/segmentation/LabelmapBaseTool.ts#L248-L274). [Brush writes used a preview label](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/segmentation/strategies/compositions/setValue.ts#L32-L86). | Keep 6.0's independent rendering overlay, real label 255, erasing and committed-only reads. The 5.x instance methods did not guarantee independent ownership. |
| Lock and delete | In Jest, locking a fresh annotation added no undo step. [Code could remove it](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/annotation/annotationState.ts#L183-L235). | Keep 6.0's protection on ordinary deletes, with a separate release operation. Document the change. |
| Import | The [default manager](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/annotation/resetAnnotationManager.ts#L12-L23) resolved flags from UID state. Fresh `true, false` became `false, true` in Jest. | Import explicit state once. Document the fresh-UID difference. Existing UID state and custom managers can differ. |
| Clear | [Removing all annotations](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/stateManagement/annotation/annotationState.ts#L236-L250) left an independent callback undoable in Jest. | Keep independent history while preventing old edits from restoring released data. |

## Preview findings

Priorities follow the reviewer. The last column incorporates the agreed
[preview ownership](./review-decisions.md#preview-ownership),
[Undo after Accept](./review-decisions.md#undo-after-accept) and
[read-only preview](./review-decisions.md#prev-06) decisions.
The [original preview rules](./viewport-display-proposal.md#L1539-L1585)
explain why individually intentional choices interact.

| Finding | Current behavior and cause | Agreed direction |
| --- | --- | --- |
| PREV-01 · P1 | Accept → Undo → phase change produced **114 → 0 → 114** committed voxels in group 10. Redo changed from available to unavailable. [Undo resumes strokes](../../packages/tools/src/display/commitDrafts.ts#L137-L175) and [navigation writes them](../../packages/tools/src/display/draft.ts#L420-L462). | **114 → 0 → 0** committed voxels. Undo restores an editable preview in group 10. Changing phase preserves it. Redo reapplies the 114 voxels and closes the preview. |
| PREV-02 · P1 | [Disabling the viewport](../../packages/tools/src/display/index.ts#L345-L358) wrote 114 pending voxels and left an undo step. Closing after Undo also wrote 114. The same leave routine handles browsing and teardown. | Closing a viewport preserves the segmentation's pending preview, including one restored by Undo. Another compatible pane can continue the review. |
| PREV-03 · P2 | Unbound [Enter and Escape](../../packages/tools/src/eventDispatchers/keyboardEventHandlers/keyDown.ts#L50-L71) dispatched to an empty left pane committed or rejected the right stroke in separate tests. | Keep the [shortcut decision](./review-decisions.md#mig-04). OHIF dispatches once to the active pane. Standalone hosts opt in. |
| PREV-04 · P2 | [Collection reach](../../packages/tools/src/display/interactions.ts#L35-L93) selected both drafts. One left Accept committed 114 voxels each in groups 10 and 20. With disjoint strokes on the same phase it committed 229 together. After switching the left owner to view mode, only the empty right pane reported pending. In the right pane, Accept failed and Reject still removed the left draft. | Resolve the same segmentation and dimension group for pending state, Accept and Reject. Compatible panes share that preview. Recheck pane access on both actions. |
| PREV-05 · P2 | [Draft storage](../../packages/tools/src/display/draft.ts#L48-L64), [render indexes](../../packages/tools/src/display/draftProjection.ts#L13-L81) and replay do repeated work per voxel. | Keep the [agreed sparse map optimizations](./review-decisions.md#prev-05). Measure the cost of restoring the editable preview on Undo without repeating AI inference. |
| PREV-06 · P3 | A read-only target refused explicit acceptance. Changing groups then discarded the work with no distinct loss reason. Restoring access before moving let acceptance succeed. | Keep the preview on its original segmentation and phase. Allow [Reject from a pane with edit access](./review-decisions.md#rejecting-a-shared-preview). Explain why refining and accepting are disabled. Resume the same preview when edit access returns. |

### Additional findings from the combined checks

- **A pane restriction can be bypassed by leaving.** With a left preview
  pending I changed the left collection to `view`. A phase change alone
  committed 114 voxels in group 10. The explicit acceptance path refused
  the equivalent work. [Settlement](../../packages/tools/src/display/commitDrafts.ts#L25-L45)
  checks stored protection and skips the pending-prompt check. It omits the
  [pane check](../../packages/tools/src/display/interactions.ts#L47-L58).
  A data-level `readOnly` restriction did prevent the write. Resolve before release.
- **The shortcut reaches workers.** Calling `leftDisplay.cancel()` aborted
  a test job that was computing a mask for the right pane. Calling
  `cancel({ all: true })` on the left discarded both panes' strokes.
  OHIF [uses that call before certain replacements](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L202-L220).
  A worker whose *own* pane became view-only was correctly refused at publication.
- **Other implicit writes remain.** With preview enabled, a plain click
  committed 28 voxels. A drag waited. [Starting a normal brush](../../packages/tools/src/display/draft.ts#L412-L418)
  after switching off preview committed the old stroke first. The total was
  229. One Undo left the first 114. A one-voxel synthetic candidate plus
  a manual correction committed 115 on phase change. The candidate alone
  disappeared without a write. No inference ran.
- **Reject removed Redo on the reviewed branch.** Accept → Undo → Reject
  removed the accepted edit through [`dropRedo`](../../packages/tools/src/display/draft.ts#L266-L307).
  [Replay](../../packages/tools/src/display/commitDrafts.ts#L137-L151) also
  depended on the draft retaining a reference to the edit. The [agreed
  behavior](./review-decisions.md#redo-after-reject) preserves Redo for that
  accepted edit. Separately, undoing the last unaccepted stroke and then
  changing phase lost the Redo for that pending stroke.
- **Independent previews can already be ordered.** With strokes on the
  left then right, Undo removed the right overlay and Redo restored it.
  Stored pixels stayed zero throughout. Preserve this behavior.

## Lock and history findings

The [agreed lock API](./lock-api.md) covers all seven findings. The middle
column describes the reviewed branch. The last column guides implementation.

| Finding | Current behavior and cause | Agreed outcome |
| --- | --- | --- |
| LOCK-01 · P2 | A restriction on the middle of three edits let me undo the newest and then stopped Undo, including `undo(5)`. Removing the restriction restored the original order. A mixed group blocked Redo as a whole. [Core stops at a live blocked step](../../packages/core/src/utilities/historyMemo/index.ts#L152-L197). | Preserve temporary holds and show the reason. Open a final revision without recording it as a new edit. Retire the finished copy separately. |
| LOCK-02 · P2 | [Unload A](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/unload.ts#L12-L33) lost both Undo and Redo for B. [Clearing annotations](../../packages/tools/src/stateManagement/annotation/annotationState.ts#L462-L467) also discarded an unrelated mask preview and mask lock history. [Clearing segmentations](../../packages/tools/src/stateManagement/segmentation/removeSegmentation.ts#L40-L54) erased a label edit's history while leaving the edit in place. | Apply selective retirement to every release path. Keep independent undo and redo. Only a full session reset clears the whole history. |
| LOCK-03 · P2 | Writing `isLocked = true` and `isVisible = false` left the effective status unlocked and visible. A label update succeeded. A parent lock made the effective segment locked while the segment field stayed false. Toggling from the copy created a child lock that survived parent unlock. [The copies represent direct flags](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts#L349-L381). | One owner per fact. Use inspection and action checks. Disable child toggles when a parent owns the restriction. Keep visibility separate. |
| LOCK-04 · P1 | Protected edits now refuse removal. The [earlier OHIF save test](./review-decisions.md#ohif-impact-and-independent-checks) observed successful save notification with the original retained. | Keep the agreed option C. Check ordinary delete results. Use top-level `unload` for final cleanup only. |
| LOCK-05 · P3 | [Target lookup](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/targets.ts#L409-L449) created a missing collection. A first lock also added history. Unlocking an unknown collection returned false but still created it. Setting read-only created another. | Allow an existing collection to lock and unlock. Lookup and permission changes must never create missing collections or add history for a missing target. |
| LOCK-06 · P3 | [6.0 imports flags](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/annotationStore.ts#L102-L119). A new hidden locked annotation remained hidden and locked, had no lock undo step, and ordinary deletion failed. | Keep explicit import once and describe the 5.x difference. A persistent policy must come from the app. |
| LOCK-07 · P2 | A user lock was a reversible step. Read-only prevented Undo and unlock. A view-only pane blocked tool edits while data access and shared history still worked. These are distinct effects. The import option initializes the same read-only field. | Expose `.lock()` and `.unlock()` on live objects. Use `readOnly: true` on import and one application-level function for later permission changes. Keep view mode local to a pane. |

### OHIF integration

The test ran the actual [measurement bridge](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/initMeasurementService.ts#L410-L535)
and [reading policy](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.ts#L235-L270).
It fed a synthetic Length through `addRawMeasurement`, the entry point used by
[report hydration](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-sr/src/utils/hydrateStructuredReport.ts#L212-L260).
This is the working record created from the report. The
[original report shapes](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone-dicom-sr/src/utils/addSRAnnotation.ts#L46-L68)
already enter state with `readOnly: true`.

| Case | What happened |
| --- | --- |
| Read-only report setting | OHIF `canChange` was false, and the pane refused with `view`. The data-level check allowed a direct label update, which succeeded. The import had history. |
| Editable report | All three paths allowed editing. |
| Add data restriction after an undoable import | The new restriction held the import step and prevented reaching an older edit. |
| Parent user lock | The OHIF record showed `isLocked: false` while `canChange` correctly denied editing. Parts of the [segmentation panel](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L264-L296) already use inspection. The [toggle](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/SegmentationService.ts#L1017-L1024) reads a direct field. |
| Controlled alternative | In the connected test, I inserted a protected record directly at intake without `recordHistory`. Direct editing and ordinary Clear were refused. An earlier edit remained undoable. The current collection unload removed the row from both stores. Selective history after unload is still pending. |
| Existing undoable Clear | The reviewed OHIF allowed Clear for a view-only report. Undo restored the row. The [agreed workflow](./lock-api.md#where-restrictions-belong) separates reversible dismissal of a protected read from permanent release. |

The site setting determines a UI policy. These tests establish a discrepancy
between API paths. They do not establish the legal or signed status of any
real-world report or a server authorization failure.

## Mask timings

On the reviewed build, I ran `editSegmentMask` on a 512 × 512 × 60 volume
with one layer. The callback filled the first N voxels of the supplied
binary mask. The direct operation set `recordHistory: true`. Each preview
was explicitly accepted. Values are median elapsed milliseconds for three
trials per mode and size, alternating order, excluding the following render.
All runs checked stored values, the rendered overlay, Undo and Redo.

| Changed voxels | Path | Compute and publish | Accept | Undo | Redo |
| ---: | --- | ---: | ---: | ---: | ---: |
| 157,286 | Direct | 279 | — | 8 | 8 |
| 157,286 | Preview | 310 | 32 | 34 | 15 |
| 1,572,864 | Direct | 373 | — | 91 | 91 |
| 1,572,864 | Preview | 879 | 523 | 570 | 157 |

The two paths do different work. We need to measure Undo again after
implementation. The [earlier 6.29 million voxel probe](./review-decisions.md#prev-05)
attributed 1,996 of 2,557 ms of Undo to reopening. Its no-op job wrapper
including both full scans took 33 ms for that one layer. Keep stale-write
detection. These measurements do not establish peak memory, time to first
paint or performance on other machines.

## Expectations that need a deliberate change

The existing suites pass because several disputed behaviors are specified
today. Keep the old sequences and review the changed assertions explicitly.

- [Reopen and cross-pane reach](../../packages/tools/test/displayPreview.jest.js#L104-L157)
  and [mixed input order](../../packages/tools/test/displayPreview.jest.js#L318-L378)
  should still verify protection, one notification and chronological input.
  Keep the check that Undo reopens the preview. Verify that Accept affects
  only the selected segmentation and phase, even when other previews exist.
- [Marker correction and advance](../../packages/tools/test/displayPreview.jest.js#L437-L585)
  should preserve correction of an unfinished result and reuse of a completed
  mask. Test the tool-specific behavior of prior markers on advance separately
  from the shared preview restored by Undo.
  Undo of a segment deletion likewise should not resurrect unfinished strokes.
- [Core history](../../packages/core/test/utilities/guardedHistory.jest.js#L17-L129)
  must still check the whole group, roll back on failure, hold restricted edits
  and ignore retired records. Retain [the original history suite](../../packages/core/test/utilities/historyMemo.jest.js).
- [OHIF report restore and End Reading](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/initMeasurementService.test.ts#L98-L165)
  distinguish reversible tracking from a protected source. Preserve the
  visible result, lock and tracking after Undo. Check the protected source
  stays unchanged. Keep [reading placement and protection tests](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/services/SegmentationService/ViewportReadings.test.ts).

The [historical comparison](./editing-walkthrough.html) uses scripted
examples. I checked its 22 steps at four widths in Chrome. I also type-checked
the six proposal snippets together against local declarations with temporary
declarations for the two proposed checks and the agreed top-level unload.
These checks cover the explanation only.

## Verification after approval

| Scenario | Required assertion in the shipped implementation |
| --- | --- |
| Ordinary click, drag and erase | Commit on release, one Undo, no pending work. In explicit review mode test both mouse and touch. A first click stays staged. |
| [Edit access lost mid-stroke](./review-decisions.md#interrupted-brush-strokes) | Complete two strokes, then paint or erase over them during a third. Disable editing, change collection mode to `view`, lock the target or make it read-only in separate runs. In immediate and preview modes, verify exact pre-stroke pixels and earlier pending work in both panes. The interrupted stroke adds no Undo step. The lock keeps its own step. |
| Pointer release after cancellation | Restore access before release. Moving and releasing the same pointer must change nothing. Start a fresh stroke and verify it succeeds. In a separate run, disable editing only in a peer pane and verify the original stroke can finish. |
| Accept, Undo, scroll, change phase and close | Start with a nonempty mask. Undo restores its exact pre-Accept pixels and the editable preview. Navigation preserves both. Return to the same group in another pane. Redo restores the accepted mask and closes the preview without inference. |
| Refine after Undo | In a separate run, change the restored preview from a compatible pane. Export and statistics still use the pre-Accept mask. Accept the correction and verify its pixels. |
| Accept → Undo → Reject → Redo | Reject closes the preview and leaves the pre-Accept mask intact. Redo reapplies the exact accepted pixels in the original phase, leaves the preview closed and runs no inference. Undo again and verify the editable preview returns. Keep another phase's preview intact throughout. |
| Redo boundaries | After Accept → Undo → Reject, make a new edit and verify the old Redo is gone. Separately reject a never-accepted preview and verify no accepted edit can be replayed for it. |
| Same collection, left 10 and right 20 | Left Accept writes only 10. Reject on the right affects only 20. Empty-pane keys, cancel and content changes cannot act on a peer's draft or job. |
| Same mask in axial and sagittal panes | Draw in axial, refine in sagittal and accept once. Undo restores one shared preview in both panes. A different phase keeps its own pending work. |
| View-only comparison pane | Start a preview in axial. In sagittal, test `editing: false` and collection mode `view` separately. Neither Escape nor the Reject command may remove the shared preview, cancel jobs or alter history. Enable editing with the collection in `edit` and reject from sagittal. Both panes lose the preview. The stored mask and other phases stay unchanged. |
| Read-only during preview (PREV-06) | Preview a stroke in group 10. Make the target read-only. Verify editing and Accept are blocked with a reason. Visit group 20 and return to 10. Verify the same preview and unchanged stored mask. Restore access, refine and accept. Repeat with a read-only target and a locked target. Reject from a pane with edit access must leave stored pixels unchanged. |
| Direct and inherited locks | Lock segment 2, then lock its segmentation. Both panes show inherited protection and disable child toggles. Unlock the segmentation. Only segment 2 keeps its lock. Repeat after a save and reload. |
| Collection lock and application policy | Lock a collection. Verify its children inherit the lock and new edits are blocked. Undo the lock and check independent child locks. With the collection locked again, apply read-only. Unlock and Undo must leave the restriction intact. Restore access and verify the user's lock remains. |
| Selection and invalid IDs | A valid mixed selection takes one Undo step. A missing member leaves all members and history unchanged. A missing collection lookup and a failed read-only change create no collection or history. |
| [Data and presentation batches](./batch-api.md#contract) | Combine a lock and an eye change in either order. Both must be refused without changing pixels, preview, locks, eyes or history. In separate calls, verify Undo reverses the lock and leaves the eye unchanged. Make a display-only change after Undo and confirm Redo is still available. |
| Live objects and saved records | Keep a segment reference across a label update. Verify it still controls that segment. Unload and reload the same IDs. Verify the old reference cannot lock the replacement. Check that state snapshots contain data only. |
| Temporary restriction and protected import | Explain a blocked step, then restore access and resume in order with the user's lock intact. Loading a protected reference leaves older edits reachable. |
| Navigation and protection | Keep a draft anchored during browsing. Allow returning and enforce the [Reject rules](./review-decisions.md#rejecting-a-shared-preview). View mode, a new lock, read-only, a hidden target, stale source and unfinished AI work each prevent a write. Forced loss notifies once. |
| Multiple segments, overlap, AI correction and Accept and next | Respect locked occupants and other layers. One explicit edit produces one patch group. Late masks never reopen it. Undo and Redo require no inference. |
| Interleaved Core, drawing, preview and OHIF tracking | Check one chronological operation at a time, including grouped callbacks, held pointer, pending clicks, lock undo and temporary holds. No keyboard handler runs twice. |
| Unload, bulk resets, reused IDs | Keep independent actions on both sides of history. Cover a mixed group, older edits to the same field, a reversible deletion, linked contours, callbacks and reused viewport, UID and segment index. |
| Protected and editable SR, SEG and RTSTRUCT | Verify the panel, tool, direct write, ordinary clear, reversible dismissal, permanent close and subsequent export. Check a failed save and newer edits during save. |
| Performance | Profile small brush edits, scattered and contiguous masks, multiple layers and 6.29 million changed voxels. Report show, first render, accept, reject, undo, redo, peak browser memory and longest main-thread task. |
