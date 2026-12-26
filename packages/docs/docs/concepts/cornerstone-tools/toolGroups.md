---
id: toolGroups
title: ToolGroups
summary: System for organizing tools and defining their behavior across viewports, allowing coordinated tool configuration, modes, and shared functionality
---

## Introduction

To use a [tool](./tools.md), first register it with `addTool` of `@cornerstonejs/tools`. Then add
it to a tool group, and make it active there.

A tool group says which tools a set of viewports has, with their configuration and their modes.

Consider the following set of viewports, and the desired behavior for scrolling and panning.

<div style={{textAlign: 'center'}}>

![](../../assets/toolGroup-intro.png)

</div>

For `ct-axial` and `ct-sagittal` viewports, we want to enable scrolling by mouse wheel and panning by mouse middle button drag.
However, for the `pt-coronal` which is a Maximum Intensity Projection (MIP) viewport, scrolling through slices
has no meaning, and desired behavior is to rotate the MIP volume by mouse wheel and disable panning.

<div style={{textAlign: 'center'}}>

![](../../assets/toolGroup-Annotated.png)

</div>

:::note Important
A viewport can be part of one tool group only. A tool group can have many viewports.
:::

## ToolGroup Creation and Tool Addition

`ToolGroups` are managed by a `ToolGroupManager`. Tool Group Managers are used to create, search for, and
destroy Tool Groups.

ToolGroupManager can be utilized to create a tool group using `createToolGroup`.

```js
import {
  Enums,
  LengthTool,
  PanTool,
  StackScrollTool,
  ToolGroupManager,
  ZoomTool,
} from '@cornerstonejs/tools';

const { MouseBindings } = Enums;

const toolGroupId = 'ctToolGroup';
const ctToolGroup = ToolGroupManager.createToolGroup(toolGroupId);

// Add tools to ToolGroup
// Manipulation tools
ctToolGroup.addTool(PanTool.toolName);
ctToolGroup.addTool(ZoomTool.toolName);
ctToolGroup.addTool(StackScrollTool.toolName);
// Annotation tools
ctToolGroup.addTool(LengthTool.toolName);
```

### Adding Viewports to ToolGroups

Viewports should be added to the `ToolGroup` using `addViewport`.

```js
// Apply tool group to viewport or all viewports rendering a scene
ctToolGroup.addViewport(viewportId, renderingEngineId);
```

<details>
<summary>
Why we need to pass `renderingEngineId`?
</summary>

The reason is `viewportId`s are unique to a rendering engine. You can have multiple rendering engines that
include different viewports with the same `viewportId`.

</details>

### Activating a Tool

You can use `setToolActive` for each toolGroup to activate a tool providing a corresponding mouse bindings key.

```js
// Set the ToolGroup's ToolMode for each tool
// Possible modes include: 'Active', 'Passive', 'Enabled', 'Disabled'
ctToolGroup.setToolActive(LengthTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Primary }],
});
ctToolGroup.setToolActive(PanTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Auxiliary }],
});
ctToolGroup.setToolActive(ZoomTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Secondary }],
});
ctToolGroup.setToolActive(StackScrollTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Wheel }],
});
```

Set the other [modes](./tools.md#tool-modes) with `setToolPassive`, `setToolEnabled` and `setToolDisabled`. A tool without a mode is disabled, and its measurements do not show.

## ToolGroup Manager

Other methods for managing ToolGroups are available via `ToolGroupManager`.

### `getToolGroupForViewport`

returns the ToolGroup for a given viewport, read more [here](/docs/api/tools/namespaces/ToolGroupManager/functions/getToolGroupForViewport)

### `getToolGroup`

returns the ToolGroup for a given toolGroupId

### `destroyToolGroup`

destroys a ToolGroup. Do it when you
[close the viewer](../../how-to-guides/open-and-close-a-viewer.md).
