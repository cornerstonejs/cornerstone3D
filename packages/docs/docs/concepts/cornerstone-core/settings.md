---
id: settings
title: Settings
summary: Runtime settings of Cornerstone3D, such as useCursors, which decides whether an active tool changes the mouse cursor
---

# Settings

`Settings` of `@cornerstonejs/core` holds values that you can change while the
application runs. The [configuration of `init`](../../how-to-guides/configuration.md)
is separate: it is read once, when the library starts.

## useCursors

| Key          | Type      | Default | Read by                              |
| ------------ | --------- | ------- | ------------------------------------ |
| `useCursors` | `boolean` | `true`  | The tool groups of Cornerstone Tools |

A tool with a primary mouse button binding shows its own mouse cursor over the
viewports of its tool group. To keep the cursor of your application, turn this
off before you add viewports to a tool group and activate its tools:

```js
import { Settings } from '@cornerstonejs/core';
import {
  Enums,
  LengthTool,
  ToolGroupManager,
  addTool,
} from '@cornerstonejs/tools';

Settings.getRuntimeSettings().set('useCursors', false);

addTool(LengthTool);

const toolGroup = ToolGroupManager.createToolGroup('myToolGroup');

toolGroup.addTool(LengthTool.toolName);
toolGroup.addViewport(viewportId, renderingEngineId);
toolGroup.setToolActive(LengthTool.toolName, {
  bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
});
```

A tool group reads the value each time it sets a cursor, for example when you
activate a tool. A later change does not touch the cursor that an element shows
at that moment. Set `element.style.cursor` yourself if you turn the setting off
while a tool is active.

## Reading and resetting a value

```js
const settings = Settings.getRuntimeSettings();

settings.get('useCursors'); // false after the code above
settings.unset('useCursors'); // back to the default
settings.get('useCursors'); // true
```
