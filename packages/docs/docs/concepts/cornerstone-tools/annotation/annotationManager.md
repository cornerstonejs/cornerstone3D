---
id: annotationManager
title: Save and restore measurements
summary: Persist a selection of measurements and restore exactly that selection.
---

# Save and restore measurements

For example, save the lengths of one reader. Restore them without replacing
another reader's drawings on the same series.

```ts
import { annotation } from '@cornerstonejs/tools';

const { state } = annotation;
const snapshot = state.save({ collectionId: 'reader-a', toolName: 'Length' });

// After editing
if (!state.restore(snapshot)) {
  console.log('The saved selection could not be restored.');
}
```

A `Types.AnnotationSnapshot` contains `selector` and a copy of the matching
`records`. A selector can use `collectionId`, `toolName` and
`FrameOfReferenceUID`. Keep the selector even when the list is empty.
Restoring an empty selection removes matching measurements added since the
save. With no selector, `save()` covers all measurements.

Restore checks identities, ownership, links and protection before replacing
data. A selector must include a complete parent and child family. Save
segmentation contours with their segmentation. Tool state such as a crosshair
is excluded. Use `view.snapshot()` to save presentation separately.

## Migrating a custom annotation manager

In 6.0 the store owns annotation identity and parent links. Read stored
records through [annotation state](./state.md). Convert your old per-frame
and per-tool dictionaries into records with the correct metadata and
collection IDs. Use `state.addAnnotations` for an import, or `restore` to
replace a known selection. Keep application indexes and
[ordered lists](./annotationGroups.md) outside the store. Use
[scope keys](../../../migration-guides/6x/for-agents/6-display-layer.md#add-application-rules)
to customize which records belong in a viewport.
