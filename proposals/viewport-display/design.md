# Viewport display for Cornerstone3D 6

This is the current design. The original analysis and the December 11 decision log explain the existing workflows. Where their draft APIs or behavior differ, use this document. Preserve released 5.x capabilities, including OHIF's choices of mask per phase or shared mask. See [verification](verification.md) for implementation evidence.

## The questions a viewport answers

A finding belongs to one collection. The built-in `default` collection exists even when empty and survives a clear. Normal drawing needs no configuration. Tool state such as the crosshairs has no reader. The public identity of a finding includes its kind. A viewport binding includes the rendering engine and the actual viewport instance. An undo step or a worker also identifies the lifetime of its target. Reusing a UID, segment index or viewport ID cannot revive old work.

```ts
import { display } from '@cornerstonejs/tools'

const left = display.forViewport(leftViewport)
const right = display.forViewport(rightViewport)
const lesion = { segmentationId: 'liver', segmentIndex: 2 }

left.set({ collections: { A: 'edit', B: 'view' } })
right.set({ collections: { A: 'view', B: 'edit' } })
left.setVisible(lesion, false)
right.check('paint', lesion)
```

- Shared settings live under `display`. A bound view replaces settings with `set`, patches supplied fields with `update`, and can save local overrides or effective settings with `snapshot`. Copying presentation leaves data and access policies alone.
- A pane starts with `{ default: 'edit' }`. A map replaces its inherited map. A missing entry follows the wildcard or is hidden. A sole editable collection receives new work. With several, prefer an explicit editable `drawTo`, then an editable default. Without either, request a destination before drawing. Existing findings and segment contours keep their owner.
- Scope is a list of keys for each kind. A measurement matches display set and dimension group by default. A labelmap or contour matches dimension group in its frame of reference. Check each contour independently, including before conversion. All requested keys must agree on *one* source of a fusion. The renderer still checks spatial compatibility, position and representation. Applications can register extra keys. An unregistered key must never silently broaden a result.
- A 3D pane draws source surfaces by default. Converting a static mask or contours to a surface and uploading a labelmap texture both require a representation choice. OHIF chooses a surface by default. A protocol can request a labelmap for a phase-specific mask.
- A panel uses `view.list()`, `view.inspect(target)` and `view.subscribe(listener)`. An eye belongs to its target. A parent can hide a child without changing the child's own eye. `view.check(action, target)` evaluates an operation. A locked sibling protects its voxels but allows a brush stroke on an editable segment.
- The viewport selects its dimension group. Two panes can share a volume while one shows group 10 and the other 20. Use that choice for sampling, frame references, rendering, statistics, previews, painting, undo, cine and magnification. Panes on the same group share the edits. A viewport without an explicit choice follows the volume. An image-backed cine uses the displayed frame's group. A fixed MIP keeps its own group.

## Editing and undo

`display.setLocked(target, true)` is one user action. `display.setReadOnly(target, true)` is an independent application restriction. The parent protects its children. A repeated value changes nothing. Read-only holds undo or redo at the newest affected step, including a lock action, until the app reopens the data. A signed-off item keeps its user lock on reopening. Reopening is outside history. Pane-local view mode applies only to gestures from that pane. This is an editing contract, not an authorization mechanism.

Keep one chronological history. Validate a group before changing anything. A retired target must never change its replacement or trap earlier steps. An async operation verifies identity, owner and revision immediately before writing. Advance revisions on undo too. Only actual changes add history. At an unload, invalidate pending work and release settings, protection and history with the data.

Paint and erase previews live in a separate sparse layer. Zero means erase, and 255 is a valid segment value. Render with the draft. Statistics, export, conversion and workers read committed pixels. Query, accept and reject resolve the same editable collections. Accept rechecks protection and applies a single undoable change. Reject discards the draft. Undo of acceptance can reopen it on its original slice. Escape cancels one interaction. A content replacement can cancel all reachable work in one call.

## Public API choices

- Select a segment with `segmentation.segmentIndex.setActiveSegmentIndex`. Read `Segmentation.activeSegmentIndex`. A segment has no second selection flag.
- Pass `dimensionGroupNumber` to `utilities.getVolumeViewReferenceId` to keep cached results separate by phase. Group numbers are one-based. The group belongs to the source series, even for a mask that covers only groups 10 and 20.
- For cleanup, give `IslandRemoval` a binary mask of the prediction and keep the existing labels in the committed image. This removes the need for an extra option or a reserved label. On a supplied labelled buffer the utility fills only empty voxels with the requested value.
- Replace static `LabelmapBaseTool.previewData` and tool preview queries with `view.preview.pending`, `view.preview.accept()` and `view.preview.reject()`. Use `segmentation.editSegmentMask` for a new preview.
- Store the source and dimension group with each threshold ROI. A saved ROI must remain usable after the original viewport closes. Use `annotation.state.setSliceRange` to move its boundaries. For a DICOM RT structure set, pass the regions to `generateRTSSFromAnnotations`. Supply `{ segmentation }` when those regions belong to a stored segmentation.

## Application integration

Keep interpretation of reports in OHIF. Tracking a read-only measurement and changing its geometry are different operations. Restore the same report revision and tracking on undo. Avoid writing access or lock state back on unrelated events. Keep synchronized 4D playback for existing protocols and support explicit independent groups. Maintain explicit reader boundaries when reusing a pane. Preserving 5.x capabilities takes precedence over deleting a working path before its replacement has coverage.
