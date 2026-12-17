---
id: two-viewport-example
title: Two-viewport example
summary: Replace 5.x representation calls with shared appearance, local overrides and explicit edit targets. Verify the result on two viewports.
---

# Two-viewport example

A 5.x viewer added a segmentation representation to each viewport.
In 6.0, [register the mask once](./6-display-layer.md#add-the-data-once).
These examples assume `leftViewport` and `rightViewport` are enabled,
both can display the `organs` segmentation, and its first segment is a kidney.
The blocks share their imports and variables.

## Give each pane its own presentation

Use one shared color and hide the kidney in the right pane only. Select
the segmentation on the left when the reader chooses it. Check that
hiding it on the right leaves both the stored mask and the edit target alone.

```ts
import {
  batch,
  collections,
  context,
  display,
  segmentation,
  setReadOnly,
  unload,
} from '@cornerstonejs/tools';

const organs = segmentation.get('organs');
const kidney = organs?.segment(1);
if (kidney) {
  kidney.display.setStyle({ color: 'gold' });
  const right = kidney.display.forViewport(rightViewport);
  right.setVisible(false);
  // Later, right.resetVisibility() resumes the shared eye.
}

// Only when the user chooses the edit target on the left.
context.forViewport(leftViewport).configure({ activeSegmentationId: 'organs' });
```

## Set up a comparison

For a regular viewer, the default collection is enough. If a second
collection named `review` holds an imported reading, show it on the
right and disable editing in that pane. The left still edits the default
collection.

```ts
const left = context.forViewport(leftViewport);
const rightPane = context.forViewport(rightViewport);
left.configure({ collections: { default: 'edit' } });
rightPane.configure({ collections: { default: 'edit', review: 'view' } });
rightPane.configure({ editing: false }); // Both collections stay listed.
```

To clear an explicit edit choice, set `activeSegmentationId` to `undefined`.
When the layout no longer needs an explicit drawing destination, restore
the settings without `drawTo`.

```ts
left.configure({ collections: { default: 'edit' } });
left.configure({ activeSegmentationId: undefined });
const { drawTo, ...withoutDestination } = left.snapshot();
left.restore(withoutDestination);
```

## Choose the representation per viewport

A viewport shows one representation of each segmentation. Compare a
labelmap and its contour in separate panes. The mask below starts hidden
on the left. Reopen its eye to compare it with the contour on the right.

```ts
left.configure({ defaultRepresentation: 'Labelmap' });
if (organs) {
  const mask = organs.display.forViewport(leftViewport);
  mask.setStyle({ fillAlpha: 0.3 }, 'Labelmap');
  mask.setVisible(false);
  // To show this segmentation as a contour on the right only:
  organs.display.forViewport(rightViewport).setRepresentation('Contour');
}
```

## Check the panel and the saved layout

Compare the left panel with a list across the application. Save and
restore the editing setting. Check the return value of `restore` before
reporting success. Use a [state query](./7-display-migration.md#count-and-export-the-stored-records)
for export.

```ts
const rows = left.list('annotation');
const allRows = display.list('annotation');
const saved = left.snapshot();
left.configure({ editing: false });
const changed = left.restore(saved);
```

## Keep user actions separate from closing a study

A lock is a user action. Batch locks that have to succeed together.
Inspect the batch result before updating the controls.

```ts
function lockMasks(ids: string[]) {
  return batch(() => {
    for (const id of ids) {
      const mask = segmentation.get(id);
      if (!mask) throw new Error('Missing mask');
      mask.lock();
    }
  });
}
```

For an imported report, apply read-only protection when the app owns
that policy. Use `unload` only when closing the reading everywhere.
A local hide action must leave the other pane and its undo history intact.

```ts
function protectImportedReport() {
  const report = collections.get('review');
  if (!report) throw new Error('Register the report first');
  setReadOnly({ collectionId: 'review' }, true);
  if (!report.isReadOnly) throw new Error('Report protection failed');
}

// Call only when closing this dataset in every pane.
function closeReport() {
  return unload({ collectionId: 'review' });
}
```
