# Contours with holes

**Decision 7 · Option C agreed 14 December 2026 · Implemented in Cornerstone3D**

[Review finding and reproduced failures](./review-decisions.md#imported-annotation-links-and-undo)

**One connected region on a plane has one annotation UID.** Store the
outer boundary in `data.contour.polyline` and the inner boundaries in
`data.contour.holes`. Never create a child annotation for a hole.
This applies to a standalone ROI and to each stored segment contour.
Open lines have no holes. An ordinary viewer needs no new setup.

| What the reader draws | Stored annotations |
| --- | --- |
| One region with two cutouts | One contour with two holes |
| A filled island inside one of those holes | Two contours in the same segment. The island is independently editable. |
| A second, unrelated ROI inside the first | Two independent annotations. Drawing the second ROI leaves the first one's area unchanged. |

## What an application sees

On the reviewed branch, a region with two holes can require three
annotation records and links in both directions. The agreed 6.0 input
for the same region fits in one `data.contour` object.

```ts
const geometry = {
  closed: true,
  polyline: outerPoints,
  holes: [{ polyline: firstCutout }, { polyline: secondCutout }],
}
```

Omit `holes` for the common case. Keep the existing world coordinates and
`polyline` field. Each hole can carry its own spline controls or livewire
handles. The owner supplies the UID, source, collection, segment, scope,
locks, visibility, style and history. Queries return one annotation.

For a programmatic edit, get the contour from the
[live annotation](./lock-api.md#what-an-application-writes).
`annotation.state.getAnnotation(uid)` continues to return plain data.

```ts
// Cut one hole. Undo fills just this hole.
const contour = annotation.get(uid)?.contour
if (contour?.closed) contour.addHole(innerPoints)

// A later action fills the hole the reader clicked.
if (contour?.closed && hit.annotationUID === uid && hit.holeId != null) {
  contour.fillHole(hit.holeId)
}
```

Cornerstone assigns a local ID to each hole. Tools get it from a boundary
hit. It survives edits, reordering and Undo within that contour. A hole ID
cannot be passed to annotation lookup, deletion, display or locking. A stale
hit must fail if the owner or hole has been replaced. A separate
optional interpolation key pairs corresponding boundaries across slices.
[Match boundaries](../../packages/tools/src/utilities/contours/interpolation/matchHoles.ts)
by their key or unambiguous geometry. Leave ambiguous pairs
unmatched. A point inside the empty area misses the region.

## What the reader can do

| Action | Result |
| --- | --- |
| Draw a cutout or drag its boundary | Change the existing contour. Cancel restores its prior shape. One completed gesture makes one Undo step. |
| Move, hide, lock, copy or delete the region | The holes go with it. One Undo of a deletion restores the entire contour and its editing controls. |
| Fill Holes | Fill the chosen holes. Merge any islands the fill absorbs in that segment. |
| Create New Segment from Holes | Preserve the [OHIF command](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L2465-L2491). Fill the original holes and create independent contours in the destination. One Undo restores both sides. |

If a boundary needs its own lock, label, eye or export identity, make the
enclosed area an independent contour. Existing apps that address holes by
annotation UID need to migrate. This is the main breaking change.

## Geometry and editing rules

- Direct `addHole` accepts a simple, coplanar boundary whose entire interior
  is inside the filled area, clear of all edges. Reject invalid input before any
  mutation. Interactive subtraction continues to handle a notch, a split
  or removal of the entire region.
- Preserve the owner's identity for direct edits and unambiguous
  one-region to one-region stroke edits. Retire replaced identities on
  splits and merges. Undo restores them. See
  [rule I7](../../packages/tools/src/utilities/contourSegmentation/SEMANTICS.md#2-universal-invariants)
  and [the replacement operation](../../packages/tools/src/utilities/contourSegmentation/replaceContours.ts).
- A surface cut or imported boundary can meet another ring at one shared
  vertex. The [region check](../../packages/tools/src/utilities/contours/region.ts)
  accepts the contact only when the interiors stay separate. Crossing
  edges or more than one contact per pair fail validation. Direct
  `addHole` still requires space between the new ring and every edge.
- Validate every affected source and destination, including absorbed
  islands, before committing a change. One protected item blocks the
  operation. Keep source, plane and dimension group boundaries intact.
- Rendering, hit tests, area, intensity sampling, labelmaps, surfaces and
  export must use the same region. For example, a 100 mm² region with a
  4 mm² hole reports 96 mm². Check [region edits](../../packages/tools/test/contourRegions.jest.js),
  [adapter round trips](../../packages/adapters/test/contourSource.jest.js)
  and [MPR cuts](../../packages/tools/test/contourCutsMprNext_test.js).
  Projected cuts stay out of annotation state.

## Migration

**Breaking change.** Only the legacy importer reads `parentAnnotationUID`
and `childAnnotationUIDs` for holes. It uses option B's validation once.

1. Validate the complete import before publishing events, data or history.
   Accept either link direction, in any input order, if there is exactly
   one valid owner in the same collection, frame of reference, source,
   plane, dimension group and, where applicable, segmentation and segment.
2. Reject missing, cyclic, conflicting or cross-owner links. Never adopt
   an existing record outside the import. Stop for manual migration if a
   hole has independent protection or conflicting metadata.
3. Preserve the owner's UID, boundary order and editing controls. Return
   a mapping from each old hole UID to `{ annotationUID, holeId }`.
   Save only the new geometry. Do not retain shadow annotation records
   or write the old links back on export.

Keep generic links used by other tools separate. Flag child UID lookups,
`addChildAnnotation` and outer-only geometry consumers in the migration
guide and codemod report. Check OHIF measurement mapping and
[End Reading](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/measurement-tracking/src/contexts/TrackedMeasurementsContext/endReading.ts#L17-L31).

Respect [DICOM RTSTRUCT keyhole and XOR encoding](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.8.6.3.html)
at import and export. Require round-trip tests for holes and islands.
Preserve narrow channels. Keep [legacy unlinked rings](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/test/contourDisplay.jest.js#L130-L142)
in the migration fixtures. Resolve them using the source format or an
explicit user operation. Report ambiguous geometry for review.

## Evidence on the reviewed branch

The [geometry specification](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/utilities/contourSegmentation/SEMANTICS.md#L15-L50)
and [Boolean operations](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/utilities/contourSegmentation/clipperBooleanOps.ts#L79-L123)
already express this topology. [Writing results](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/utilities/contourSegmentation/sharedOperations.ts#L198-L227)
creates children, and [reading for conversion](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/stateManagement/segmentation/utilities/getAnnotationMapFromSegmentation.ts#L32-L77)
assembles the holes again.

On `2e0c94376`, 85 existing tests passed across contour display,
annotation queries and the two geometry suites. Five direct geometry
checks also passed. Subtracting two holes produced one region. Adding an
island produced two regions. Filling one hole left one. An edge cut made
a notch. A full cut split the region. These checks exercise existing code.
For the new model see the [library checks](verification.md) and the
[remaining OHIF acceptance tests](ohif-plan.md).
