---
id: locking
title: Locking
summary: Protect a measurement and keep user locks separate from read-only data.
---

# Locking

For a lock button use `display.setLocked`. A successful change is one
action in the user's undo history. The same lock applies in every pane.

```ts
import { display } from '@cornerstonejs/tools';

const target = { annotationUID };
display.setLocked(target, true);
console.log(display.inspect(target)?.locked);
display.setLocked(target, false);
```

For an application rule such as a signed report use `setReadOnly`.
Reopening a report keeps each user's lock. Undo cannot change protected
data while the restriction is in place.

```ts
const report = { collectionId: 'signed-report' };
display.setReadOnly(report, true);
const result = display.forViewport(viewport).check('edit', target);
if (!result.allowed) console.log(result.reason);
```

For a comparison pane that should only show a reading, set that
collection to `view` in the pane's [collection map](./annotationGroups.md).
Other panes can continue editing. Use the
[same commands for segments](../segmentation/locking.md).
