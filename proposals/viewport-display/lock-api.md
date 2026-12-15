# One lock action for Cornerstone3D and OHIF

**Agreed 14 December 2026 · LOCK-01 through LOCK-07 · Implemented in Cornerstone3D**

[Decision log](./review-decisions.md#lock-api) · [Evidence and verification](./editing-evidence.md#lock-and-history-findings)

Use **`.lock()` and `.unlock()`** when a reader wants to prevent accidental
changes. The stored item owns its lock. All panes see it, including panes
opened later. Closing a pane never changes a lock.

## What an application writes

```ts
import { annotation, collections, segmentation } from '@cornerstonejs/tools'

const length = annotation.get('length-1')
const liver = segmentation.get('liver')
const lesion = liver?.segment(2)
const reading = collections.get('reader-A')

// Independent examples for existing items
length?.lock()
lesion?.lock()
liver?.unlock()
reading?.lock()
```

Read `.isLocked` for the effective user lock and `.isReadOnly` for the
application restriction. Both properties are read-only. A collection lock
protects its members and blocks new edits in the collection. A segmentation
lock protects every segment and its contours across dimension groups.
Locking a [contour](./contour-holes.md) protects its outer boundary and
all holes. A local hole ID never identifies a separate lock target.
Each group's [preview](./review-decisions.md#preview-ownership) stays separate.

For example, segment 2 keeps its own lock after the liver is unlocked.
Start with an editable segmentation in an unlocked collection.

```ts
if (liver && lesion) {
  lesion.lock()
  liver.lock()
  liver.unlock()
  console.log(lesion.isLocked) // true
}
```

Each change above is a separate Undo step. A single action on several
items must validate the entire selection and produce one Undo step. A loop
of independent calls cannot guarantee that. Use [`batch()`](./batch-api.md#lock-a-selection)
around the loop. Keep any visibility and style changes in a separate call.

In a viewport, use `view.check('lock', target)` to enable the control and
recheck pane permissions when acting. An inherited lock disables the child's
toggle. Never copy inherited locks to children. [Panel actions](./review-decisions.md#ohif-06)
also respect the originating pane's editing switch, target membership and
collection mode. For a dialog, recheck the same pane and target before saving.

**Migration check.** The [reviewed lock check](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/evaluation.ts#L258-L303)
returns after checking collection mode and application protection. It skips
scope membership and inherited user locks. Verify the new check refuses a
child under a locked parent and a finding excluded from the pane. A user
must still be able to unlock a directly locked item when access allows it.

## Where restrictions belong

| Intent | Application code | Effect on history |
| --- | --- | --- |
| Protect a finding from accidental edits | `lesion.lock()` | Undo reverses this user action. |
| Suspend editing in one pane | [`view.configure({ editing: false })`](./review-decisions.md#active-segment-and-editing) | Keep the same drawings, selection and history. Other panes keep their access. |
| Compare one reading while editing another | Use `'view'` for the reference collection and `'edit'` for the working collection in that pane. | No history change. Other panes keep their access. |
| Open a protected reference | Add data with `readOnly: true` outside edit history. | No new step to block older edits. |
| Temporarily suspend an existing reading | `setReadOnly({ collectionId }, true)` | Hold the next affected Undo or Redo step. Passing `false` restores access and preserves user locks. |
| Release a local reading permanently | `unload({ collectionId })` | Retire dependent actions. Keep independent Undo and Redo. |

Most viewers only need the object methods. To open a protected reference,
set `readOnly: true` when loading it. The user can inspect it, but cannot
remove the application restriction with `.unlock()` or Undo.

```ts
annotation.state.addAnnotation(record, {
  collectionId: 'prior',
  readOnly: true,
})

segmentation.addSegmentations([{ ...priorSegmentation, readOnly: true }])
```

Only applications that change permissions while data is loaded need the
top-level `setReadOnly` function. Individual objects have no such method.

```ts
import { setReadOnly } from '@cornerstonejs/tools'

const target = { collectionId: 'reader-A' }
setReadOnly(target, true)
// Later, when the application restores edit access
setReadOnly(target, false)
```

The import option initializes the same restriction. Restoring access leaves
user locks and pending previews intact. Apply the same policy
consistently to protected SR, SEG and RTSTRUCT data. OHIF can dismiss a
protected report reversibly by changing visibility and tracking. When a
save finalizes a revision, verify that the working copy still matches the
saved version before releasing it. Preserve newer edits and failed saves.

## Implementation rules

The new getters return lightweight live objects backed by state. Keep
`annotation.state.getAnnotation` and `segmentation.state.getSegmentation`
for plain data. A live object follows updates to the same item. Unloading
that item invalidates the object, even if the same ID is used again.

- **LOCK-03, LOCK-06** · Use [state-owned identity](./review-decisions.md#arch-01).
  Store each direct lock once. Resolve effective protection through the
  existing parent links. Import old lock and visibility flags once. Serialize
  direct choices only. Display owns visibility. Move OHIF rows, toggles and
  exports off writable copies. When a parent changes, refresh affected rows.
  Keep the existing fallback for transient tool drawings outside stored state.
- **LOCK-05, LOCK-07** · Share one lock implementation across annotations,
  segments, segmentations and collections. Look up existing records before
  writing. A typo cannot create a collection, even within a failed
  batch. Deduplicate a selection, validate it together and apply it once.
  When parent and child are selected together, change the parent and preserve
  the child's own choice. A child selected alone cannot override a parent.
  Return `true` for a change, `false` for a no-op
  or refusal. Only refusals emit `CHANGE_REFUSED`.
- **LOCK-01** · Keep [one chronological history](./review-decisions.md#arch-02).
  Explain which read-only item blocks the next step. Never skip a live
  restriction. Load final references outside history so the restriction
  cannot strand earlier edits behind an import. Keep OHIF's unlock, removal
  and tracking updates together in one Undo step for editable End Reading.
- **LOCK-02, LOCK-04** · Guard ordinary edits, deletes and pixel clears.
  Apply [selective cleanup](./review-decisions.md#lock-04-decision) to bulk
  release too. Retire a dependent group together. Keep unrelated actions,
  previews and jobs. Only a full session reset clears everything.
- **Brush strokes** · If a lock, application restriction or pane setting
  removes edit access during a stroke, [cancel only that stroke](./review-decisions.md#interrupted-brush-strokes).
  Preserve earlier paint and the lock itself. The cancelled stroke adds
  no history step.
- **Preview** · Check every affected target again before applying changes.
  A stored lock or read-only restriction preserves the pending preview
  and prevents Accept. [Reject](./review-decisions.md#rejecting-a-shared-preview)
  remains available only from a matching pane with editing enabled and
  the collection in `edit` mode. Protect locked sibling voxels while
  painting an editable segment. Undo of Accept restores the shared
  preview. Never rerun inference on Undo or Redo.

## Upgrade and verification

The object methods replace the proposed top-level `setLocked`. Keep
`setReadOnly` and `unload` as named exports from `@cornerstonejs/tools`.
Keep `display.inspect`, `display.check` and their viewport equivalents.
Both 5.x lock setters default to `true`, so an omitted value means
`.lock()`. Flag ambiguous targets, dynamic booleans, missing-ID behavior,
direct flag writes and ignored delete results for review. Never convert a
user lock into a read-only restriction.

| 5.x call | Agreed 6.0 call |
| --- | --- |
| `annotation.locking.setAnnotationLocked(uid)` | `annotation.get(uid)?.lock()` |
| `segmentation.segmentLocking.setSegmentIndexLocked(id, index, false)` | `segmentation.get(id)?.segment(index)?.unlock()` |

At [the reviewed revisions](./review-decisions.md#reviewed-revisions), 174
Cornerstone and 139 OHIF tests passed. Seven isolated checks on that
branch also reproduced the inherited-toggle problem, creation of a collection
during a failed selection and a protected import blocking older history.
Those runtime checks cover the reviewed code. With temporary TypeScript
declarations for the agreed object methods, all four examples and both
migration snippets type-checked. Nine invalid uses were rejected, including
per-object read-only setters and direct writes to either status flag.

The [public contract tests](../../packages/tools/test/displayContract.jest.js)
and [history checks](../../packages/tools/test/displayPreview.jest.js)
now exercise the actual APIs, including mixed batches and reused IDs.
[OHIF End Reading and read-only dismissal](ohif-plan.md) still need viewer
verification.
