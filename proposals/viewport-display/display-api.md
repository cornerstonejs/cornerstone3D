# Cornerstone3D 6.0 viewport display

**[Model approved 14 December 2026](./review-decisions.md#approved-viewport-display-model) · Implemented in Cornerstone3D**

An app can choose starting scope rules once. Each viewport then owns its
scope and editing settings. Most apps can use the built-in defaults and
skip configuration entirely.

See the [migration guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md)
for public types and the [OHIF plan](./ohif-plan.md) for downstream changes.

## Everyday use

Draw a Length or add a segmentation. Both belong to the built-in `default`
collection unless the app chooses another one. Multiple segmentations can
share this collection.

To make a comparison pane view-only, change one setting.

```ts
import { display } from '@cornerstonejs/tools'

const right = display.forViewport(rightViewport)
right.configure({ editing: false })
```

The user can navigate, inspect findings and change visibility. The same
annotations, masks, contours and previews stay on screen. The pane cannot
create, modify or delete findings, change locks, or accept or reject a
preview. Pressing Escape here leaves the shared preview in place.
`right.configure({ editing: true })` resumes permitted edits. The other
pane keeps its own settings throughout.

**[Interrupted brush stroke](./review-decisions.md#interrupted-brush-strokes).**
If a reader finishes two strokes and loses edit access during a third,
only the third stroke is cancelled. The first two stay where they were,
whether already committed or still in the preview. Releasing the pointer
cannot apply the cancelled stroke.

**Selection and preview.** The pane selects the segmentation. The
segmentation shares one active segment index across panes and owns a
separate [pending preview](./review-decisions.md#preview-ownership)
for each phase. A stroke started in axial can be refined in coronal and
accepted in sagittal for the same segmentation and phase. [Undo after
Accept](./review-decisions.md#undo-after-accept) restores both the previous
mask and the editable preview. Switching phases or closing a pane leaves
the pending work in its original phase.

Use [`segmentation.getPreview(viewport)`](./review-decisions.md#preview-ownership)
when the reader clicks a button. If the selected segmentation has no
pending preview for that phase, the lookup returns `undefined`.

```ts
function onAccept() {
  return segmentation.getPreview(viewport)?.accept() ?? false
}

function onReject() {
  return segmentation.getPreview(viewport)?.reject() ?? false
}
```

The preview belongs to the segmentation. Each action checks the
initiating pane's current access. A stale lookup cannot change a new
preview, even if the segmentation ID is reused.

**[Reject](./review-decisions.md#rejecting-a-shared-preview)** is available
from any matching pane with editing enabled and the collection in `edit`
mode. Reject clears the preview everywhere it appears. It leaves the stored
mask unchanged, so a locked or read-only mask still permits Reject from
such a pane.

**[Redo after Reject](./review-decisions.md#redo-after-reject).** If you
accept a preview, undo the edit and reject the restored preview, you can
still redo the accepted edit. Redo restores the accepted mask with the
preview closed. A new edit invalidates Redo as usual.

## Display actions

**[Decision 10 · Option D](./review-decisions.md#api-03-walkthrough) · Agreed 14 December 2026 · Implemented in Cornerstone3D.**
Use `configure()` for the pane's options. Change individual items with
`setVisible`, `setStyle` and `setRepresentation`.

```ts
const left = display.forViewport(leftViewport)

left.configure({ defaultRepresentation: 'Labelmap' })
left.setVisible({ annotationUID }, false)
left.setStyle('Labelmap', { fillAlpha: 0.3 })
left.setRepresentation({ segmentationId: 'liver' }, 'Contour')
```

This hides one annotation and gives labelmaps in the left pane a fill
opacity of 0.3. The liver uses its contour representation when available
or computable. Other segmentations retain their own choices or use the
pane default. The right pane keeps its settings.

Style fields depend on the target and representation. For example,
`fillAlpha` belongs to Labelmap and Contour styles. Reject
`left.setStyle({ annotationUID }, { fillAlpha: 0.3 })` in TypeScript and
at runtime. A style patch preserves omitted fields. For a local item
override, `left.setVisible(target, null)` resumes the shared visibility
choice. A collection map always follows its [own rules](#independent-readings).

## Save and restore

```ts
const saved = left.snapshot()
left.setVisible({ annotationUID }, true)
left.restore(saved)
```

`snapshot()` saves local presentation and the resolved scope. Inherited
styles and visibility can still follow later shared changes. Use
`snapshot('effective')` to include their current values for a capture.
`restore()` validates and replaces saved presentation without moving
the camera, changing the image phase or accepting a preview. OHIF keeps
the [current layout's constraints and permissions](./review-decisions.md#ohif-07).

The reviewed branch has display `set()` and `update()`. In the agreed
API, use `restore()` for replacement and `configure()` for pane options.
Application code no longer builds `overrides` arrays or `styles` maps.

## Batch display changes

Use [`batch()`](./batch-api.md#isolate-a-segment) from `@cornerstonejs/tools`
when several presentation changes must succeed together. For example,
show a lesion and hide its siblings, or [apply reviewer filters to two
panes](./batch-api.md#compare-two-panes). Each changed display refreshes
once. Undo and Redo stay intact.

Use a separate [data batch](./batch-api.md#lock-a-selection) for locks
and unlocks. Combining a lock and a visibility change in one batch
refuses both changes.

## Default scope

Cornerstone applies these [default rules](./review-decisions.md#cross-series-defaults)
automatically. A Length drawn on CT can appear on CT and CT + PET fusion.
An ordinary PET pane excludes that CT Length. A CT segmentation can also
appear on a compatible PET pane. Both rules keep phase-specific findings
in the matching dimension group.

```ts
const scope = {
  annotation: { displaySet: 'same', dimensionGroup: 'same' },
  segmentation: { dimensionGroup: 'same' },
} as const
```

**Upgrading from 5.x.** Volume viewports could show a measurement from
another series on a matching slice in the same frame of reference. In
6.0, opt into this behavior for the comparison panes that need it.
OHIF does this through the [PET/CT hanging protocol](#ohif-petct-comparison).

## Optional application defaults

To restrict both categories to the source display set throughout an app,
supply one rule at initialization.

```ts
import * as cornerstoneTools from '@cornerstonejs/tools'

const sourceOnly = {
  displaySet: 'same',
  dimensionGroup: 'same',
} as const

cornerstoneTools.init({
  display: { scope: { default: sourceOnly } },
})
```

Each new viewport starts with an independent copy of the resolved rules.
Changing a pane or the original configuration object leaves every other
pane and the startup defaults alone.

For PET/CT comparison, let a particular PET pane show CT annotations on
matching slices. Choose the original rules again to leave comparison mode.

```ts
const pet = cornerstoneTools.display.forViewport(petViewport)

pet.configure({ scope: { annotation: { dimensionGroup: 'same' } } })
// Later, return this pane to the app's ordinary annotation rules.
pet.configure({ scope: { annotation: sourceOnly } })
```

A supplied category replaces its complete source rule. Here the first
call drops the display-set requirement and keeps the phase check. It can
change which drawings appear. Both calls preserve segmentation rules,
reader filters, eye settings and editing permissions.
To update several open panes, apply the same configuration to those panes.
There is no live global scope setter.

- Use `scope.default` for both categories. A category named in the same
  call takes precedence. `scope.segmentation` covers labelmaps, segment
  contours and surfaces. Frame and spatial checks still apply.
- Register [custom rules](./review-decisions.md#custom-source-rules) once
  with `display.addScopeKey`. Each pane chooses the values it uses.
  [`scope.where`](./review-decisions.md#disp-03) adds filters such as
  reviewer or approval status without replacing source rules.
- Core selects each viewport's dimension group. A left pane on group 10
  and a right pane on group 20 can share one volume. Matching the group
  keeps phase-specific work separate.

## Independent readings

Use named collections when work needs independent ownership, editing,
saving or unloading. In a separate layout with two editable panes, each
reader can edit one reading and see the other.

```ts
const a = display.forViewport(readerAViewport)
const b = display.forViewport(readerBViewport)

a.configure({ collections: { readerA: 'edit', readerB: 'view' } })
b.configure({ collections: { readerA: 'view', readerB: 'edit' } })
```

New drawings go to the sole editable collection in each pane. A supplied
map replaces the previous map. Omitting `collections` preserves it. An
empty map excludes all collections, including `default`. An omitted
reader stays out unless a [wildcard](./review-decisions.md#disp-05-decision)
includes that reader.

```ts
a.configure({ collections: { readerA: 'edit' } }) // Show A alone
a.configure({ collections: { default: 'edit' } }) // Return to ordinary work
```

When more than one collection is editable, `drawTo` can name the destination
for new work. Without an explicit choice, prefer the editable default,
then the sole editable collection. Refuse ambiguous or stale destinations.
A contour added to a segmentation always stays with that segmentation.

## Who owns each choice?

| Choice | Owner |
| --- | --- |
| Starting scope | Library defaults and optional application settings at initialization |
| Scope, editing, collections, drawing destination and active segmentation | Each viewport |
| Active segment index | The segmentation, shared across axial, sagittal and coronal views |
| Preview | The segmentation and its dimension group, shared across matching views |
| [Contour holes](./contour-holes.md) | The contour annotation. All boundaries share its scope, visibility and style. |
| Lock or application protection | The [stored item](./lock-api.md), across all panes |
| Style | Shared defaults and local customization |
| Rule definitions | Registered once by the app |
| Hanging protocols, import review, acceptance and dismissal | OHIF |

## OHIF hanging protocols

### OHIF PET/CT comparison

OHIF enables annotation sharing on the CT, PET and fusion panes in
PET/CT comparison layouts, including TMTV. Supply this setting alongside
the pane's other `viewportOptions`.

```ts
const viewportOptions = {
  display: {
    scope: { annotation: { dimensionGroup: 'same' } },
  },
} as const
```

This lets CT annotations appear on PET and PET annotations appear on CT
when the frame, geometry and phase allow it. A PET annotation from group
10 stays out of group 20, including on fusion. Segmentation rules stay
unchanged. Apply the destination layout's scope when switching away from
PET/CT, even if the pane or saved presentation is reused.

### Opening a SEG

Double-click a SEG thumbnail to review it in the active pane. Only that
pane shows the pending SEG. OHIF uses the [hanging protocol](./review-decisions.md#ohif-02)
to decide where to open the SEG's referenced images.

- **Linked four-up.** Axial, coronal, sagittal and 3D share one volume.
  Opening the SEG switches all four to the referenced volume.
- **Manual grid.** Opening the SEG switches only the selected pane.

**Yes** opens one working segmentation in the intended collection,
usually `default`. Each eligible pane can show it while keeping its
image source and camera. Editing respects existing permissions. **No**
leaves working data untouched. Reopening the same loaded SEG reuses it
and preserves edits. See the [OHIF import decision](./review-decisions.md#ohif-seg-import).

### Independent readers in a protocol

This optional example is for custom applications that manage two
independent readings in one session. The app creates any separate
working data it needs. The protocol assigns collections to panes through
`viewportOptions.display`. The example assumes a `ct` display set selector.

```ts
const stageViewports = [
  {
    viewportOptions: {
      viewportId: 'left',
      display: { collections: { readerA: 'edit' } },
    },
    displaySets: [{ id: 'ct' }],
  },
  {
    viewportOptions: {
      viewportId: 'right',
      display: { collections: { readerB: 'edit' } },
    },
    displaySets: [{ id: 'ct' }],
  },
]
```

OHIF preserves the stage's scope when a pane only supplies collections.
A replacement collection map drops omitted readers unless its wildcard
includes them. When OHIF [restores a presentation](./review-decisions.md#ohif-07),
the current layout's explicit constraints and permissions take precedence.
For example, if the layout requires matching dimension groups, an old
setting cannot bring a group 10 Length into the group 20 pane.

## OHIF panel actions

- [Hide or remove a segmentation](./review-decisions.md#ohif-04).
  The eye hides the drawing and keeps its row. **Remove from this
  viewport** also removes the row in that pane. **Add as Layer** brings
  it back. These actions preserve previews and stored data. Dismissing
  an imported reading and deleting data are separate commands.
- [Jump to a hidden measurement](./review-decisions.md#ohif-05).
  Clicking the row navigates to its location and leaves its eye closed.
- [Rename or recolor a finding](./review-decisions.md#ohif-06).
  Check the original pane and target when the dialog opens and again
  on save. If the pane becomes view-only, refuse the save. Scrolling
  alone leaves a rename valid.

See the [decision audit](./review-decisions.md#decision-audit) for the
remaining API details, layout choices and release work.
