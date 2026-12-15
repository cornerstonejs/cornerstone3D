# Hotkeys in Cornerstone3D 6.0 and OHIF

**Agreed 14 December 2026 · [MIG-04 option B](review-decisions.md#mig-04-decision) · Implementation pending**

Binding a key should be a viewer decision. A tool should implement what the
operation does. In 6.0 the same Delete key already removes a point from two
kinds of contour, but only one of them needs OHIF to get that result by
default. The application should be able to change the key once for both.

## What other libraries do

I reviewed the following public documentation and source. These are design
comparisons. The browser checks below used Cornerstone and OHIF code only.

| Project | Where the key goes | Useful precedent |
| --- | --- | --- |
| [3D Slicer Segment Editor](https://slicer.readthedocs.io/en/latest/user_guide/modules/segmenteditor.html#keyboard-shortcuts) | The editor supports plain Z and Y for undo and redo. It [installs and uninstalls shortcuts](https://github.com/Slicer/Slicer/blob/main/Modules/Scripted/SegmentEditor/SegmentEditor.py#L98-L125) as the user enters and leaves the module. | Offer letter shortcuts for a dedicated editor. Keep the choice independent of the active brush. |
| [DWV application](https://ivmartel.github.io/dwv/doc/stable/src_app_application.js.html) | Its default handler maps Ctrl+Z and Ctrl+Y to the application history. The [Draw tool](https://ivmartel.github.io/dwv/doc/stable/src_tools_draw.js.html) also has temporary shape and deletion logic. | Distinguish a shared history operation from work in progress. |
| [NiiVue](https://niivue.com/docs/guide/interaction/#keyboard) | The viewer under the pointer receives keys. Text fields and selects keep their keyboard input. | Make the target rule explicit. For Cornerstone I favor keyboard focus because the pointer can rest over a different pane. |
| [napari](https://napari.org/workshops/extend/widgets/) | A binding can live on the viewer or be specific to the active layer. Its [keymap API](https://napari.org/api/napari.Viewer.html#napari.Viewer.bind_key) supports unbinding and blocking fallback. | A context can take priority without every tool registering the same shortcut. |
| [vtk.js interactor](https://github.com/Kitware/vtk-js/blob/master/Sources/Rendering/Core/RenderWindowInteractor/index.js#L267-L368) | The interactor attaches keydown to its container and tracks release on the document. The [interaction style](https://github.com/Kitware/vtk-js/blob/master/Sources/Rendering/Core/InteractorStyle/index.js#L58-L91) maps keys such as R to camera reset. | Separate listening for input from choosing the action. Cornerstone's [offscreen interactor](../../packages/core/src/RenderingEngine/vtkClasses/vtkOffscreenMultiRenderWindow.js#L42-L45) does not call this DOM binding method there. |
| [tldraw](https://tldraw.dev/sdk-features/actions) | Shortcuts, menus and toolbar buttons call the same action. Its [multiple editors example](https://tldraw.dev/examples/multiple) gives one editor focus at a time. | Make the key and the button use the same function, with the same availability check. |
| [OpenLayers](https://openlayers.org/en/latest/apidoc/module-ol_Map.html) | The map has a configurable keyboard event target. [Keyboard pan](https://openlayers.org/en/latest/apidoc/module-ol_interaction_KeyboardPan-KeyboardPan.html) skips editable targets by default. | Bind to a specific container and respect focus inside it. |
| [CodeMirror](https://codemirror.net/docs/ref/#view.KeyBinding) | The [keymap](https://github.com/codemirror/view/blob/main/src/keymap.ts#L26-L45) supports a platform modifier and ordered handling. A command can decline a key so the next binding gets a chance. | Stop at the first handler that owns the key. Distinguish a declined shortcut from a refused edit. |

## Where Cornerstone handles keys

The 6.0 review found **zero built-in standalone keyboard shortcuts declared
through tool `configuration.actions`**. The two remaining built-in action
tables configure mouse gestures. Keyboard shortcuts still enter through the
following paths.

| Path in 6.0 | Behavior and consequence | Recommendation |
| --- | --- | --- |
| [Native keydown listener](../../packages/tools/src/eventListeners/keyboard/keyDownListener.ts#L38-L60) | Forwards a bubbling event as `Events.KEY_DOWN` on the enabled element, even when it came from a nested input, is composing, or was already prevented. The custom event loses that context. | **First priority.** Check the original event and its path before dispatch. Protect editable regions, controls, menus and dialogs. |
| [Active tool matching](https://github.com/cornerstonejs/cornerstone3D/blob/2e0c943760a6a34e2c1da32dee1bcdf16dc828ee/packages/tools/src/eventDispatchers/shared/getToolsWithActionsForKeyboardEvents.ts#L14-L48) and [dispatch](../../packages/tools/src/eventDispatchers/keyboardEventHandlers/keyDown.ts#L31-L48) | The first matching action on **each** active tool runs. Dispatch claims the key before any method runs. A callback returning false cannot release it. | Route each shortcut once. Migrate custom keyboard actions to the viewer map. Preserve pointer actions. |
| [Viewport fallback](../../packages/tools/src/eventDispatchers/keyboardEventHandlers/keyDown.ts#L50-L71) | Plain Escape calls `view.cancel()`. Enter accepts a pending preview. Both work after switching tools. A tool binding can block them. | Route each action once. When Escape targets a preview, use the same [Reject rules](review-decisions.md#rejecting-a-shared-preview) as the button. |
| [Spline ROI](../../packages/tools/src/tools/annotation/SplineROITool.ts#L493-L516) and [its segmentation subclass](../../packages/tools/src/tools/annotation/SplineContourSegmentationTool.ts#L8) | Spline installs a separate listener while drawing. Its `lastControlPointDeletionKeys` are Backspace and Delete. It calls `moveNode(true)` directly. Livewire has no matching listener. | Let a single drawing action take back the last point for both tools, including the last-point cancellation case. |
| [Interaction history](../../packages/tools/src/eventListeners/interactionHistory.ts#L24-L36) and [shared drawing](../../packages/tools/src/display/drawing.ts#L176-L196) | Public `annotation.state.handleBackspace()` actually handles both deletion keys, consumes a held drag and can cancel an unfinished drawing. Its [window listener](../../packages/tools/src/eventListeners/interactionHistory.ts#L55-L57) finishes pending click recognition before a key. | Give the operation a name based on the drawing. Retain the held-drag and click-order protections. The window listener does not bind undo. |
| [BaseTool](../../packages/tools/src/tools/base/BaseTool.ts#L770-L778) | Each tool exposes `undo()` and `redo()` that forward to the same shared history. Using a tool instance to call them suggests the history belongs to it. | Document the shared history as the integration point. The focused pane routes the key. History still follows chronological order. |
| [Advanced Magnify](../../packages/tools/src/tools/AdvancedMagnifyTool.ts#L901-L911) | The zoom selector tests `evt.keyCode ?? evt.which === 27`. Any nonzero keyCode is truthy. Arrow Down closed the list as if Escape had been pressed. This expression [also occurs in 5.29.5](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/AdvancedMagnifyTool.ts#L883-L891). | Keep the selector local. Test `event.key === 'Escape'` and preserve native navigation. |

**Keep pointer gestures on tools.** Examples include Shift/Ctrl click in
[Spline](../../packages/tools/src/tools/annotation/SplineROITool.ts#L198-L218),
Shift plus secondary click in [Magnify](../../packages/tools/src/tools/AdvancedMagnifyTool.ts#L196-L208),
Shift at the start of a [Livewire contour](../../packages/tools/src/tools/annotation/LivewireContourTool.ts#L333-L335),
[Freehand contour](../../packages/tools/src/tools/annotation/planarFreehandROITool/drawLoop.ts#L48-L50)
or Spline contour, [Shift movement in World Crosshair](../../packages/tools/src/tools/WorldCrosshairTool.ts#L636-L657)
and [Shift drag in Volume Cropping](../../packages/tools/src/tools/VolumeCroppingTool.ts#L874-L880).
The public [KeyboardBindings enum](../../packages/tools/src/enums/ToolBindings.ts#L31-L44)
represents modifiers. A name such as `KeyboardModifiers` would describe it more accurately.

## What changed from 5.29.5

| 5.x defaults | Reviewed 6.0 behavior |
| --- | --- |
| [Length](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/annotation/LengthTool.ts#L115-L127) and [Ultrasound Pleura B-Line](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/annotation/UltrasoundPleuraBLineTool/UltrasoundPleuraBLineTool.ts#L192-L204) bound Z and Y. | Removed by design. The application can call shared undo and redo. |
| [Brush](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/segmentation/BrushTool.ts#L108-L169) bound Enter and Escape for previews, and I and E for two interpolation configurations. | Enter and Escape moved to viewport handling. I and E have no default. [Brush interpolation](../../packages/tools/src/tools/segmentation/BrushTool.ts#L663) is still callable. OHIF uses E for Eraser. |
| [Livewire](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/annotation/LivewireContourTool.ts#L150-L161) and [Click Segment](https://github.com/cornerstonejs/cornerstone3D/blob/7a6af79837f5eb727e8326e4f4199b2d121bae14/packages/tools/src/tools/annotation/ClickSegmentTool.ts#L156-L167) bound Escape. | Cancellation moved to the viewport, so it can still work after a tool switch. |
| Spline listened directly for Backspace and Delete. | That separate listener remains. Point undo and redo now use the shared drawing implementation. |

## Examples to migrate

These examples teach three different ways to attach a shortcut. The source
was inspected. The example pages themselves were not run.

- [Click Segment](../../packages/tools/examples/clickSegment/index.ts#L238-L261)
  and [Freehand contour segmentation](../../packages/tools/examples/planarFreehandContourSegmentationTool/index.ts#L190-L205)
  each implement undo and redo on `document`. Neither excludes text editing
  or limits history shortcuts to its own viewer.
- [Bidirectional volume](../../packages/tools/examples/segmentBidirectionalTool/index.ts#L228-L231)
  and [stack](../../packages/tools/examples/segmentBidirectionalToolStack/index.ts#L236-L239)
  add C to an active tool just to invoke the Find Bidirectional button's function.
- [Manual contour conversion](../../packages/tools/examples/labelmapEditWithContour/index.ts#L239-L254)
  and [automatic conversion](../../packages/tools/examples/labelmapEditWithContourAutomatic/index.ts#L262-L268)
  listen for Escape again without checking whether the viewport already
  handled it. The manual example also maps Enter to conversion.
- [Cancel drawing](../../packages/tools/examples/cancelAnnotationDrawing/index.ts#L137-L150)
  uses capture to override Escape when keeping a measurement.
  [SAM](../../packages/ai/examples/SAMClientSide/index.ts#L309-L315)
  implements N with its own modifier and repeat checks.
  [Display set rules](../../packages/core/examples/displaySetRules/index.ts#L828-L834)
  has a local Enter handler on a text field. Keep that local.

## OHIF integration

[OHIF's key map](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/core/src/defaults/hotkeyBindings.ts)
maps Z to Zoom, E to Eraser, Ctrl+Z and Ctrl+Y to history, and includes
Escape, Enter, Backspace, Delete and N. The [manager](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/core/src/classes/HotkeysManager.ts#L299-L318)
uses Mousetrap, user preferences and [native keyboard exclusions](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/platform/core/src/utils/hotkeys/allowNativeKeysPlugin.js#L56-L72).
A key consumed at the viewport stops before this handler. The two definitions
do not automatically cause a second action. OHIF normally
[prevents mouse focus on its viewport element](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/Viewport/OHIFCornerstoneViewport.tsx#L292-L310).

[Delete](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L1983-L1994)
gives the drawing the first chance before deleting a permitted selection.
[Undo and redo](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L2010-L2015)
call shared history. Unlike [preview and cancel](https://github.com/OHIF/Viewers/blob/93198eedff374cb37d266e21901ba070ecea145d/extensions/cornerstone/src/commandsModule.ts#L2115-L2128),
they currently pass repeated keydowns through. Decide repeat behavior per
command. Allow continuous slice navigation and require a fresh press for edits.

## Agreed shortcut ownership for 6.0

Use one routing decision for a press. Give a focused control or a previously
handled native event priority. Resolve an explicit application binding before
the default. Let an applicable drawing or preview command handle its key once.
Only consider selection deletion when no drawing or held gesture owns the
key. A refused edit must stop there. It must never trigger a second edit.

Use one opt-in [standalone viewer map](review-decisions.md#standalone-cornerstone-viewers).
Keep each command callable from a button. For a preview command, resolve
[the selected segmentation and phase](review-decisions.md#preview-ownership).
Escape in a view-only pane cannot reject a shared preview or redirect
the command to an editable pane. An unrelated pane's work must survive
even when both use `default`.

```ts
// Standalone example for the next pass. The reviewed branch lacks this helper.
import { hotkeys } from '@cornerstonejs/tools'

const unbind = hotkeys.bind(viewerElement, {
  ...hotkeys.defaults,
  c: () => measure(),
  r: ({ viewport }) => viewport.resetViewState(),
})

// When the viewer closes
unbind()
```

For OHIF, keep its map and existing user preferences. Let OHIF invoke the
same commands directly. Avoid installing a second set of default shortcuts.
The viewer element determines which keyboard events reach the commands.
It does not create another history stack.

Document the 5.x changes in the [migration guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md#L442-L458).
Flag custom tool key bindings and `lastControlPointDeletionKeys` for manual
review if the API changes. Preserve mouse and touch bindings. A codemod
cannot infer the owning viewer or resolve a conflict with an app shortcut.

## Verification

Twenty temporary Vitest checks passed in headless Chrome on Cornerstone3D
`2e0c94376` and OHIF `93198eedf`. They assert the behavior on the reviewed
branch, including the defects. No proposed API was implemented.

- **Four baseline checks** covered real Length drawing, a pleura tool with a
  test history entry, two active tools with the old Z explicitly restored,
  and OHIF defaults. One Z undid two entries only in the restored setup.
- **Ten Cornerstone checks** covered focused Spline and Livewire, Backspace
  inside and outside the viewport, native and custom event prevention,
  composition, a declining tool action, propagation and the magnifier list.
  A nested input kept its text and lost a Spline point. The outside input
  lost one text character and preserved both points. The magnifier's own
  selector treated Arrow Down (keyCode 40) as cancellation.
- **Six integration checks** used OHIF's real HotkeysManager, defaults and
  Mousetrap plugins with a test command dispatcher. They covered Zoom
  shadowed by a custom Z binding, both drawing tools, Escape on an active
  and idle viewport, a nested dialog and repeated Ctrl+Z. Spline consumed
  Delete locally. Livewire reached the OHIF command and the test dispatcher
  called the shared drawing helper. One initial Ctrl+Z plus a repeat sent
  two undo requests.

The tests used synthetic imaging data, browser key presses and targeted
synthetic events for composition, repeat and baseline cases. The integration
tests deliberately focused the viewport or a child. They did not run the full
OHIF UI, a native input method, the 5.x runtime or cross-browser checks.
