---
id: visibility
title: Visibility
summary: Show and hide measurements locally or everywhere and explain what the viewport draws.
---

# Visibility

Set an eye in one viewport, or set the shared eye for every viewport
that inherits it. A local choice wins until it is reset.

```ts
import { display } from '@cornerstonejs/tools';

const target = { annotationUID };
const view = display.forViewport(viewport);
display.setVisible(target, false);
view.setVisible(target, true);
view.setVisible(target, null);
```

An eye does not override collection membership, scope or the current
slice. Hiding a collection also hides its children while keeping their
individual eyes. To update a list on a change, subscribe to the view.

```ts
function refresh() {
  for (const { target, eye, visible, wouldDraw, reason } of view.list('measurement')) {
    console.log(target.annotationUID, eye, visible, wouldDraw, reason);
  }
}
refresh();
const unsubscribe = view.subscribe(refresh);
// When the panel closes
unsubscribe();
```

An absent row can still be stored. Use `view.inspect(target)` to check
its scope and collection. If the UID has been removed the result is
`undefined`. See [scope and panel queries](../../../migration-guides/6x/6-display-layer.md).
