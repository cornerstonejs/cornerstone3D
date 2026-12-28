---
id: locking
title: Locking
summary: Protect a measurement and keep user locks separate from read-only data.
---

# Locking

For an ordinary lock button, use a live annotation handle. A successful
change adds one step to Undo and affects every pane. A missing annotation
has no handle. A stale handle cannot change another annotation that reused
its UID.

```ts
import { annotation, context, setReadOnly } from '@cornerstonejs/tools';

const item = annotation.get(annotationUID);
item?.lock();
console.log(item?.isLocked);
item?.unlock();
```

When loading a signed report, pass `readOnly: true` on import. To change
application protection later, use `setReadOnly`. Undo cannot override it.
Removing the restriction preserves user locks.

```ts
const target = { annotationUID };
setReadOnly(target, true);
const result = context.forViewport(viewport).check('edit', target);
if (!result.allowed) console.log(result.reason);
```

Use `view.configure({ editing: false })` for a whole comparison pane, or
give one reading `'view'` access in its [collection map](./annotationGroups.md).
Other panes can continue editing. See [segment locks](../segmentation/locking.md)
and [protected deletion](../../../migration-guides/6x/for-agents/7-display-migration.md#delete-restore-or-close-a-study).
