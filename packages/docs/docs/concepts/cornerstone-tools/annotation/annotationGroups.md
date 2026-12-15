---
id: annotationGroups
title: Collections and annotation lists
summary: Use a collection for ownership and UID lists for ordering and overlapping groups.
---

# Collections and annotation lists

Use a **collection** when a finding belongs to a particular reader or
report. A collection can include measurements, segmentations and their
contours. With one editable collection, tools choose it automatically.

```ts
import { display } from '@cornerstonejs/tools';

const view = display.forViewport(viewport);
view.configure({ collections: { reader: 'edit', prior: 'view' } });
```

Use an **application list** for bookmarks or a sequence that the user can
step through. One UID can occur in multiple lists. To switch between lists,
apply visibility to the entire set of rows managed by this control. A UID
that belongs to both lists must stay visible when either is active.

```ts
const bookmarks = new Set([uid1, uid2]);
const teaching = new Set([uid2, uid3]);
const managed = new Set([...bookmarks, ...teaching]);

function showList(chosen: Set<string>) {
  for (const annotationUID of managed) {
    const target = { annotationUID };
    if (view.inspect(target)) view.setVisible(target, chosen.has(annotationUID));
  }
}

showList(teaching);
```

A `Set` preserves insertion order. Find the next entry by that order and
skip UIDs that are no longer stored. Release each local visibility override
with `view.setVisible(target, null)` when the control is removed.

The [display guide](../../../migration-guides/6x/6-display-layer.md) covers
multiple editable collections, `drawTo` and filtering by phase.
