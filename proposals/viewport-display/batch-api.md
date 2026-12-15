# One batch operation for Cornerstone3D 6.0

**Decision 4 · Agreed 14 December 2026 · Implemented in Cornerstone3D.**
Use the same `batch` export from `@cornerstonejs/tools` for a
[lock selection](./lock-api.md) or [display changes](./review-decisions.md#api-03-walkthrough).
Keep data edits and presentation in separate calls for 6.0.

The benefit is visible in the [PERF-03 measurements](./review-decisions.md#perf-03).
With 20,000 stored records, locking 250 items took 75.77 ms in a loop
and 0.40 ms in one array call. That comparison used the reviewed branch.
The [current measurements](measurements.md#display-queries-and-subscriptions) compare individual calls with the batch callback.

## Lock a selection

A single item still uses `item.lock()`. For a panel command, pass the
originating viewport and use the same methods on existing live objects.

```ts
import { batch } from '@cornerstonejs/tools'

const result = batch(() => {
  for (const item of selected) {
    item.lock()
  }
}, { viewport })

if (!result.ok) {
  showReason(result.reason, result.target)
}
```

The selection can include annotations, segments, segmentations and
collections. If the last item is read-only, the first item stays unchanged.
If all eligible items already have the requested direct lock, the call
succeeds with `changed: false`.
Undo restores each changed item's own prior lock. An item that was locked
before the command stays locked.

The optional `{ viewport }` follows [pane-originated edits](./review-decisions.md#disp-02-decision).
Check that exact instance, its editing switch, membership and collection
mode when committing. A lock applies everywhere. An application acting
directly on data can omit the viewport. Stored restrictions always apply.

## Isolate a segment

Use the existing array form for one visibility choice. Use a batch when
values differ or the command also changes style.

```ts
const liver = { segmentationId: 'liver' }
const lesion = { ...liver, segmentIndex: 2 }
const siblings = [1, 3].map(segmentIndex => ({ ...liver, segmentIndex }))

batch(() => {
  view.setVisible([liver, lesion], true)
  view.setVisible(siblings, false)
  view.setStyle('Labelmap', { fillAlpha: 0.3 })
})
```

The viewport publishes the final appearance once, so the entire mask
doesn't flash on before the siblings disappear. The next Undo still
targets the same history step.

## Compare two panes

```ts
batch(() => {
  left.configure({ scope: { where: { reviewer: 'alice' } } })
  right.configure({ scope: { where: { reviewer: 'bob' } } })
})
```

Both panes must accept their settings. If the right pane was replaced,
the left pane keeps its previous filter. Both displays are ready before
the first subscriber runs. Each pane keeps its own configuration.

## Contract

**One synchronous call.** Collect supported writes, validate all of them,
then commit once. Getters see the starting state during the callback.
Read the final state after it returns. Inside the callback a setter's
boolean only reports whether it staged a change. The callback's return
value is ignored. Check `result.ok` for the outcome of the whole command.
A refusal anywhere invalidates the batch, even when the caller ignores
a setter's return value.

| Result | Meaning |
| --- | --- |
| `{ ok: true, changed: true }` | Applied the changes. |
| `{ ok: true, changed: false }` | Empty or no net change. Preserve Undo and Redo. |
| `{ ok: false, reason, target? }` | Refused. Keep all prior state and history. Emit one `CHANGE_REFUSED` with the first reason. |

Bad input and callback exceptions throw before commit. A failed batch
publishes no change events. Keep networking, dialogs and arbitrary app
mutations outside the callback. Cornerstone cannot roll them back.
Resolve asynchronous inputs first. Use ordinary synchronous helpers
inside the callback. Reject async callbacks and nested batches.

**One kind of change per call for 6.0.** The operations determine the
kind. Callers supply no mode flag.

| First supported operations | Commit and Undo |
| --- | --- |
| Stored `.lock()` and `.unlock()` | Validate identities and permissions together. Record one step in the shared history for all changed direct locks. |
| Display `configure`, `setVisible`, `setStyle`, `setRepresentation` | Prepare one next settings object per affected display. Notify once per changed display. Preserve data history and Redo. |

Reject a mix before applying any changes. For example, a batch containing
both `item.lock()` and `view.setVisible(target, false)` must leave the
lock, eye and history untouched, in either order. A command also cannot
grant itself pane access and write data in the same batch.

When an app needs both effects, check the data result before making the
display change. The calls commit independently. Undo reverses the lock
and leaves the eye as the app set it.

## Implementation and acceptance checks

- Use the existing setter paths. A setter outside a batch commits
  immediately. Inside a batch the same setter records a proposed change
  for the duration of the synchronous call. Clear that context on every
  exit, including exceptions. Plan changes to touched fields only.
  [Settings](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/display/settings.ts#L499-L579) already
  validate a patch before publication. Build each settings map once.
  Apply repeated style patches in order and keep the final value per field.
- For locks, deduplicate live identities. If a segmentation and one of
  its segments are selected for the same lock action, change the parent
  and preserve the child's direct lock. Refuse conflicting lock requests
  on the same item or ancestor chain. Reject stale handles even after
  ID reuse. Preserve [selective unload](./review-decisions.md#lock-04-decision).
- Validate before touching history, cancelling a stroke or notifying
  listeners. A failed lock batch must leave an in-progress stroke intact.
  A successful lock applies the [interrupted stroke rule](./review-decisions.md#interrupted-brush-strokes)
  once. Preserve existing domain events. Coalesce panel and render work.
  Close the batch before notifying subscribers so their edits are separate.
- Test a refusal on the last item, no change, an exception, a replaced
  pane, two display updates and Undo with a previously locked member.
  Try a mixed call in both orders. Verify there is no partial update,
  history step or render. Verify a display-only batch preserves Redo.
  Compare like-for-like workloads in [PERF-03](./review-decisions.md#perf-03).
- Extend support only when an operation can prepare its changes without
  publishing them. A label change is a useful next candidate. Keep preview
  acceptance, unload and application policy changes outside the first
  version. Guard these calls before writing. Raw pixel and object mutations
  bypass library methods and cannot participate. A history group alone
  cannot provide this guarantee.

**OHIF boundary.** [End Reading](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/measurement-tracking/src/contexts/TrackedMeasurementsContext/endReading.ts#L10-L41)
can use a batch for its unlocks. Its removal and tracking callbacks still
need the existing outer history step. Stop on refusal. Wrapping a service
call that has already changed OHIF state cannot undo that side effect.
