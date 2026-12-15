# Editing in Cornerstone3D 6.0

**Design history · Original Proposal B · 14 December 2026**

> **Agreed changes to this proposal.** The [segmentation owns the preview](./review-decisions.md#preview-ownership).
> [Undo after Accept](./review-decisions.md#undo-after-accept) restores the
> previous mask and reopens the editable preview. Redo reapplies the result
> and closes the preview. The [agreed lock API](./lock-api.md) uses
> `.lock()` and `.unlock()` on live objects, including collections. Runtime
> read-only changes use one application-level function. Use the
> [decision log](./review-decisions.md#decision-audit) for implementation.
> The original alternatives, API sketches and checklist below preserve
> the earlier design, including behavior that was later rejected.

[Try the side-by-side walkthrough](./editing-walkthrough.html) · [Inspect the evidence for all 13 findings](./editing-evidence.md) · [Decision log](./review-decisions.md)

A user paints, accepts, presses Undo and scrolls. On the reviewed branch this
sequence wrote 114 voxels, removed them, then wrote all 114 back. Closing the
pane after Undo did the same thing. The most useful change we can make is to
give **Accept** a precise meaning. It finishes a review and creates one edit.
Undo reverses that edit. The user can scroll, change layout or close the pane
without changing the stored mask.

## Original proposal at a glance

| What the user does | Recommended behavior |
| --- | --- |
| Paint normally | Keep the default. A click or drag finishes on release. One Undo reverses it. No preview controls to learn. |
| Choose preview or run an AI tool for review | Show a distinct overlay with **Accept** and **Discard**. An ordinary click, another stroke or erasing only refines the result. |
| Work in two panes | Control a preview from its originating pane. The same mask can be visible elsewhere. A collection specifies whose data to show. It never chooses what Accept will write. |
| Undo while reviewing | Reverse the latest user action in time order. A pending stroke can be removed or restored without changing stored voxels. |
| Undo after Accept | Restore the previous stored data. Redo reapplies the edit, even if the pane has closed. Neither operation restarts a review or calls an AI model. |
| Lock a finding | Keep one user lock action that Undo can reverse. A restriction set by the application survives Undo. |
| Open a protected report | Load the records read-only, outside edit history. A pane can still independently allow viewing only. |
| Close a reading permanently | Unload its data and retire its dependent work. Keep unrelated annotations, segmentations and both sides of history. |

**The main tradeoff** is that a reader must finish a review before starting
a competing one on the same mask and phase. After Accept, the reader can
undo the result or edit it again. The original strokes and AI prompts are
no longer an editable session.

These choices keep the [shared Core history](./review-decisions.md#arch-02),
[protected deletion and top-level unload](./review-decisions.md#lock-04),
[app-owned shortcuts](./review-decisions.md#mig-04) and
[sparse overlay](./review-decisions.md#prev-05) already agreed. The
examples that follow capture the proposal before the changes above.

## Why the cases multiply

1. **Several events can write the same draft.** Accept checks the original
   pane. Leaving a plane and starting a regular brush take shorter paths.
   Undo recreates an active draft, giving those paths another chance to write.
   Replacing auto-accept with unconditional cancellation also fails. Discarding
   a reopened preview currently deletes its committed Redo.
2. **Three different questions use the collection.** Which items belong to
   this reading, which panes may edit it, and which gesture is this button
   acting on? Two panes can edit the same collection and different phases.
   The current code can accept, reject or even abort the other pane's work.
3. **The same flag is used to tell different stories.** The lock a user set
   on a segment, protection inherited from a parent and permission to draw
   here can differ. A writable copy on a row cannot answer all three.
4. **History keeps too much or forgets too much.** An accepted edit retains
   live strokes and prompts so it can reopen them. Closing one collection
   clears all history to avoid bringing it back. A data edit should retain
   only what is needed to restore its result and identify its dependencies.

The large-mask delay has an additional cause. Several maps store information
per voxel. Removing the reopen path reduces the work on Undo. It leaves the
cost of creating and displaying a large preview to address separately.

## What I would cut

| Choice | Benefit | Cost |
| --- | --- | --- |
| A · Patch each transition | Preserves automatic acceptance on a fresh scroll and refinement after Undo. | Must distinguish fresh, undone, mixed AI and manual work, lost access, teardown and ordinary browsing at every transition. Users still have to remember when a scroll means Apply. |
| **B · Finish each review explicitly** | Preserves direct painting, brush review, AI corrections, per-stroke undo, one shared history and side-by-side phases. Removes implicit writes and replay of live tools. | A review needs an explicit finish. After acceptance, refine by editing the result again. No implicit batch across panes. |
| C · Remove manual preview or split Undo into separate app commands | Fewer internal interactions. | Loses brush-assisted review of a mask or makes every app coordinate drawing, AI, undo and redo. The lock, unload and cross-pane bugs still need fixes. |

I recommend **B**. To reduce the API further, omit collection-wide *user*
locks. Keep locking a concrete annotation, segment, segmentation or a
selection. A viewer can still protect a reading or show it in review mode.
See [Protection](#protection) for the cost of that change.

## What other editors get right

| Editor | Observed in its documentation | What to borrow |
| --- | --- | --- |
| [3D Slicer · Segment Editor](https://slicer.readthedocs.io/en/v5.12.0/user_guide/modules/segmenteditor.html#grow-from-seeds) | Grow from seeds lets the user inspect a proposed segmentation, apply it or cancel while retaining the seeds. | Give the user an explicit decision. A tool can retain its inputs separately when that helps refinement. |
| [MITK Workbench · nnInteractive](https://docs.mitk.org/latest/org_mitk_views_segmentation.html) | An unfinished result has interaction undo. Confirming it adds one step to application history. MITK also protects locked label pixels within their group. | Keep the distinction between correcting a proposal and undoing an accepted change. Preserve Cornerstone's single chronological shortcut. |
| [QuPath · Locking annotations](https://qupath.readthedocs.io/en/stable/docs/starting/annotating.html#locking-unlocking) | A user can lock an annotation from its context menu to prevent accidental edits. | Keep the padlock about the item a reader selected. Software that manages permissions decides whether a report is editable. |

These are design precedents. The source and runtime comparisons with 5.29.5
are in [the evidence](./editing-evidence.md#the-5295-baseline).

## One viewport

Most applications can skip preview setup. Ordinary tools record their own
edits. An application that computes a binary mask chooses the workflow at
the call site. These are alternative actions taken by the user.

```ts
import { utilities } from '@cornerstonejs/core'
import { display, segmentation } from '@cornerstonejs/tools'

const history = utilities.HistoryMemo.DefaultHistoryMemo
const axialDisplay = display.forViewport(axialViewport)
const lesion = { segmentationId: 'liver', segmentIndex: 2 }

// Apply a user-requested operation immediately, with Undo.
function applyThreshold() {
  return segmentation.editSegmentMask(lesion, threshold, {
    viewport: axialViewport,
    recordHistory: true,
  })
}

// Let the reader inspect and correct the proposed result.
function reviewPrediction() {
  return segmentation.editSegmentMask(lesion, predict, {
    viewport: axialViewport,
    preview: true,
  })
}

function onAccept() {
  return axialDisplay.preview.accept()
}

function onDiscard() {
  return axialDisplay.preview.reject()
}

function onUndo() {
  return history.undo()
}
```

Only the chosen action runs. Built-in brush review uses the same Accept and
Discard buttons. Export, statistics, segmentation conversion and save read
committed data. OHIF should indicate **Preview · not saved** and ask the
user to finish a pending review before saving that result. A manual save
must never imply acceptance.

### Button state

Keep `preview.pending` as an existence check for this pane's review. A
blocked draft still needs a Discard button. Add one action to the existing
`check` method. It needs no target because the pending review already
identifies the data.

```ts
function reviewControls() {
  const pending = axialDisplay.preview.pending
  const accept = axialDisplay.check('acceptPreview') // Proposed
  return {
    showReview: pending,
    enableAccept: accept.allowed,
    enableDiscard: pending,
    reason: pending && 'reason' in accept ? accept.reason : undefined,
  }
}
```

Use one resolver for the button and the action. The check is read-only and
cheap. Execution checks the live state again and validates the actual pixels.
A no-op, a late change or a stale result can still return `false`. A user
who loses edit access should see **This segmentation is read-only. You can
discard the preview.** Restore access and the same valid preview can be
accepted. Never require a writable target to discard temporary work.

## Side by side

```ts
leftViewport.setViewState({ dimensionGroupNumber: 10 })
rightViewport.setViewState({ dimensionGroupNumber: 20 })

const leftDisplay = display.forViewport(leftViewport)
const rightDisplay = display.forViewport(rightViewport)

// The reader draws in both panes in the default collection.
leftDisplay.preview.accept()   // Commits only the change in group 10
rightDisplay.preview.pending   // true
rightDisplay.preview.reject()  // Discards only the change in group 20
history.undo()                 // Removes the accepted pixels in group 10
history.redo()                 // Restores just those pixels
```

The reviewed branch committed **114 voxels in each group** on the left
Accept. With B it should commit **114 in group 10 and zero in group 20**.
Undo is shared and chronological. Accept, Discard and Escape use the active
pane. The toolbar resolves the pane at the time of the click. The
[example](../../packages/tools/examples/viewportDisplay/example.ts#L133-L154)
must stop binding both buttons permanently to the left pane.

### What counts as one review

- Keep one unresolved review per live viewport instance. Capture the source,
  segmentation lifetime, actual labelmap and dimension group. Use the image
  or plane for a 2D edit. A volume result spans slices. Several brush strokes,
  erasures, segment changes within the same segmentation and AI corrections
  can form one review. No app-created session ID.
- Pan, zoom and tool changes preserve work. Browsing the same source never
  writes data. A slice-specific draft stays attached to its original place.
  Show **Return to slice 8, phase 10 to finish** when away. Reuse the original
  view reference to return. A volume mask remains reviewable across its
  slices in that phase. Other phases never inherit it.
- Derive whether the place is current from the stored reference. Keep the
  originating controls available to discard. Refuse an incompatible new
  review or a switch to direct painting over this work until it is resolved.
  For a location mismatch, return the original view reference with the
  refusal so the app can offer a return action. Unedited hover feedback can
  disappear freely. An untouched automatic suggestion may be replaced with
  the next suggestion. A requested mask, marker or manual correction waits
  for a decision. Undoing the last input leaves no active review to block
  other work. Keep the pending Redo tied to its original pane and source.
  New user work or disposal can retire it. Accept requires a change to apply.
- For two views of the **same** underlying mask and phase, show the shared
  overlay and identify the editing pane. Start with a single working review
  on that data. If the other pane attempts a conflicting edit, point back to
  the first pane. Return the owner with the existing `previewShown` reason.
  Use the existing draft's identity for this check. Do not
  set a user lock or create a second permissions system. This gives up
  simultaneous independent corrections to the same mask in two orientations.
  Distinct phase buffers, other segmentations and annotations remain usable.
- A source replacement, actual teardown or unload discards affected work and
  cancels pending jobs. Include the owner, original reference and cause on
  the existing display notification when a review is lost. OHIF can ask
  **Finish or discard?** before a deliberate layout replacement. A forced
  close writes zero voxels. Reusing a viewport ID cannot revive the old draft.

## Protection

> **Historical proposal.** Use the [revised lock API](./lock-api.md) for
> implementation, including the collection rules and migration examples.

An ordinary viewer uses one lock button. Show the inherited state and use the
action check to determine whether this row can change it. If the parent owns
the lock, identify the parent and disable the child's toggle. This avoids
leaving a second lock behind when the parent is unlocked.

```ts
function onLockClick() {
  const row = axialDisplay.inspect(lesion)
  if (!row || !axialDisplay.check('lock', lesion).allowed) return false
  return display.setLocked(lesion, !row.locked)
}
```

| Need | What the app uses | Undo |
| --- | --- | --- |
| Prevent an accidental change to a finding | `display.setLocked(lesion, true)` | One user action. Undo unlocks it before reaching an older edit. |
| Show the same work as a reference on the right | `rightDisplay.configure({ collections: { default: 'view' } })` | Only the right pane's tools are restricted. The left pane and shared history remain usable. |
| Load a protected version | `annotation.state.addAnnotation(record, { collectionId, readOnly: true })` | Loading this reference contributes no edit. Use the same flag on a segmentation input. |
| Temporarily withdraw editing of loaded data | `display.setReadOnly({ collectionId }, true)` | Hold the next dependent step. Restoring access lets it run in the same order. |
| Permanently close a copy | `unload({ collectionId })` | Retire its dependent work. No reversible delete or automatic unlock. |

`configure` is the [API-03 proposal](./review-decisions.md#api-03-walkthrough).
The reviewed branch uses `update`. `unload` is the [agreed top-level
export](./review-decisions.md#lock-04) pending implementation.

**Why keep a user lock in history?** In 5.29.5 locking did not create a step.
With protected writes in 6.0, taking locks out of history forces a choice
between Undo changing locked data and each user lock blocking earlier edits.
One small reversible lock action avoids both. A selection is one action.
The application decides which records are protected and enforces permissions
when persisting data. The import option and the runtime setter initialize
or change the same restriction. A user unlocking an item cannot remove it.

**What gets simpler.** Drop `setLocked({ collectionId }, …)` from the public
user action. OHIF uses concrete items or a selection for user locks. A user
can still lock the current selection in one action. Future additions to a
reading are covered only by application policy. Keep a segmentation lock
because it protects all its structures and their owned contours. Require
existing targets for every setter. Creating data or explicitly configuring
a collection can establish it. A typo and even an unlock of an unknown ID
must leave no entry, event of success or undo step.

State owns the direct lock, ancestry and identity. Display owns eyes and
presentation. Read `inspect(target).locked` and `.readOnly` for effective
protection, `.eye` for the local switch, `.visible` for the displayed
result and `check(action, target)` for an operation. Make `check('lock')`
reject inherited protection on children. Keep legacy flags as import and
serialization data only. Translate them once, serialize the direct choices,
and deprecate writable mirrors. A fresh import with stale 5.x fields may now
start hidden and locked. Document how to strip those fields deliberately
when the application means to import geometry alone.

## Undo and the end of a reading

Keep `utilities.HistoryMemo.DefaultHistoryMemo` as the only public Undo and
Redo route. One press changes one thing. Core owns order, groups, capacity
and replay. Tools supplies the behavior of unfinished gestures, pending
previews, protected items and retired data.

- While drawing, keep node undo for Spline and Livewire. A held drag cannot
  be replayed. After release, compare pending steps and committed edits in
  time order. If the reader corrects a brush stroke and then records a
  rename, Undo reverses the rename first. The next Undo removes the
  correction. Hover takes no step.
  Preserve the existing rule that new user edits end Redo. A background
  suggestion, visibility change or scroll cannot consume committed Redo.
- Accept folds just that review's active inputs into a single reversible
  change at acceptance time. Keep the before and after voxel runs, layer
  changes, affected identities and validation needed for replay. Release the
  strokes, renderer indexes, callbacks and prompt state. Discard removes
  the review's temporary steps only. A review with no net change adds no
  data step. Undo of a deletion restores stored data without relaunching a
  discarded tool.
- Keep **Accept and next** as an explicit tool command for marker workflows.
  Group the accepted change and the tool's intentional advance. The AI tool
  owns marker carry and reuse of a completed prediction. Undo drops untouched
  carry and reverses that command without reopening the prior review.
  Ordinary scroll never invokes it. Pending inference, lost access or a
  failed commit prevents the advance. Plain Accept and ordinary mask Undo
  have no reason to drive the camera.
- A temporary restriction can hold Undo **or** Redo, including a whole
  compound step. Do not skip a live edit and apply an older dependent one.
  Expose the reason before a disabled button is pressed. For example,
  **Undo is waiting for edit access to Reader A**. Add a read-only
  `history.check('undo')` and its `'redo'` equivalent using the same decision as `canUndo`,
  `canRedo` and execution. Core can pass through a reason from the owner
  without importing Tools. Preserve the booleans and refusal event.
- A permanent closure retires steps for the original **instances** on both
  sides of the cursor, including reversible deletes and pending redo. Keep
  independent steps in order. Retire all of a mixed A+B action. Leave its
  applied B result intact. Check the expected prior value or revision before
  replaying an older overlapping B edit. Never restore half a group or apply
  a stale edit to an ID that has been reused.
- Reuse that retirement rule for `removeAllAnnotations()` and
  `removeAllSegmentations()` when used to release a store. Check owned
  contours and linked children too. Reserve `history.clear()` for a full
  session reset. Group related OHIF tracking changes with their records.
  An independent app callback must identify the data it depends on if it
  can restore it. An arbitrary closure cannot be inspected reliably.

For example, an app can explain why Undo is unavailable without trying it.
An empty history has no blocked target. The restriction is checked again
when the command runs.

```ts
const undo = history.check('undo') // Proposed, no side effects
if (!undo.allowed && undo.reason === 'readOnly') {
  showUndoHint('Undo is waiting for edit access to this reading.')
}
```

### An OHIF report

Opening a reference, ending tracking and permanently releasing a revision
are different user actions. OHIF needs to say which one the user requested.

```ts
import { annotation, unload } from '@cornerstonejs/tools'

// A protected import uses the existing options. Do this at intake.
annotation.state.addAnnotation(record, { collectionId, readOnly: true })

// The user can hide this reading and come back to it.
rightDisplay.setVisible({ collectionId }, false)

// When its lifetime actually ends, release the original local copy.
unload({ collectionId })
```

A site setting that only hides editing commands is a presentation choice.
If a record must remain unchanged through every API, set the data restriction
at import. The format of a report alone does not establish that policy.
Apply the same distinction to SR, SEG and RTSTRUCT. Keep the original
report shapes separate from the records OHIF creates for a working copy.

For **editable** work, preserve OHIF's grouped End Reading with tracking
and direct user locks restored together on Undo. For a **protected**
reference, an undoable dismissal can change OHIF's display and tracking
state while the immutable records stay loaded. The current clear and
re-add behavior must change if those records become read-only. When a
revision is final, verify the save succeeded and the working copy still
matches the one saved. Retire that copy and load the protected revision
outside history. If the save failed or someone edited in the meantime,
keep the working copy and explain the outcome. Never substitute unload for
ordinary Delete.

## Who implements what

| Component | Responsibility |
| --- | --- |
| Core | Keep the existing shared history. Make availability explainable. Retire dependent groups in both directions. No drawing, permission or keyboard rules in Core. |
| Tools state | Own each finding's lifetime, direct protection and relationships. Guard edits, deletes, clears, jobs, acceptance and replay. |
| Tools display and interaction | Resolve the owner and location once. Show staged changes, keep pending inputs ordered, recheck before writing and notify on loss. Keep generic viewports free of segmentation logic. |
| AI and individual tools | Produce candidate masks, interpret markers and implement explicit tool commands such as Accept and next. Never write from navigation or a late decoder callback. |
| OHIF and other apps | Choose shortcuts, active pane, prompts, presentation, import policy, save and finalization. Give text fields and dialogs the first chance at keys. Applications never have to calculate voxel diffs or manage a second Undo stack. |

### Implementation boundaries after approval

1. Remove the write paths from navigation, disposal and switching back to a
   direct brush. Separate hover from a review. Scope `pending`, `accept`,
   `reject`, `cancel` and `cancel({ all: true })` to the same owner. Keep
   explicit collection cleanup separate.
2. Reuse the existing labelmap write planner for both direct edits and
   accepted reviews. Check pane access, target lifetime, source, phase,
   storage, protected occupants and readiness. A blocked target refuses the
   review before any writes. Keep the existing protection of locked voxels
   on other layers. Preserve a valid review after a refusal. Remove the
   special settlement bypass, reopen-on-undo path and per-stroke retention.
3. Use [state-owned identity](./review-decisions.md#arch-01) and one
   retirement path. Preserve child ownership, mixed groups, original
   revision checks and the [background write checks](./review-decisions.md#arch-04).
   Optimize the sparse maps as agreed. Measure large contiguous and scattered
   masks before deciding whether another storage format is necessary.
4. Update the OHIF extension commands, tracking, rows, save cleanup and
   active-pane examples. Update both migration guides and the codemod.
   Rewrite unambiguous lock calls. Flag direct flag writes, imports with
   legacy flags, implicit keys, hard-coded preview owners, ignored deletion
   results, global resets and ambiguous cleanup for review. A codemod cannot
   infer consent to apply work, the meaning of a signed report or which
   copy should be permanently released.
5. Run the [behavior checks](./editing-evidence.md#verification-after-approval)
   against the shipped library and real OHIF flows. Keep model results,
   browser measurements, screenshots and application tests separate.
