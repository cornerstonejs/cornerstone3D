import {
  Enums,
  eventTarget,
  getEnabledElement,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { Events, ToolModes } from '../enums';
import type { Annotation } from '../types';
import {
  annotationEntry,
  onAccessChange,
  onDetach,
  type Entry,
} from '../stateManagement/records';
import { canContinueEdit, editing, modeFor } from './settings';

const history = utilities.HistoryMemo.DefaultHistoryMemo;

type Tool = {
  toolGroupId: string;
  getToolName(): string;
  cancel(
    element: HTMLDivElement,
    options?: { keepAnnotation: boolean }
  ): unknown;
};

/** Mouse and touch dispatch allow one active drawing at a time. A node
 * carries its own redo so livewire can retain the exact path, not a guess
 * made later from the position of the cursor. */
type Drawing = {
  entry: Entry;
  viewport: Types.IViewport;
  tool: Tool;
  removeNode?: () => () => void;
  redo: Array<() => void>;
  dispose: () => void;
};

let drawing: Drawing | undefined;

export function cancelSegmentDrawing(segment: Entry) {
  if (drawing?.entry === segment || drawing?.entry.parent === segment)
    cancelDrawing();
}

export function isDrawing(record: Annotation) {
  return (
    !!record &&
    !!drawing?.entry.target.annotationUID &&
    drawing.entry.data() === record
  );
}

export function beginDrawing(
  tool: Tool,
  element: HTMLDivElement,
  record: Annotation,
  removeNode?: Drawing['removeNode']
) {
  const entry = annotationEntry(record.annotationUID);
  const viewport = getEnabledElement(element)?.viewport;
  if (!viewport || entry?.data() !== record) return;
  trackDrawing(tool, viewport, entry, removeNode);
}

/** A scissors outline targets an existing or as yet unpainted segment.
 * It never needs a stored annotation, even between clicks. */
export function beginSegmentDrawing(
  tool: Tool,
  viewport: Types.IViewport,
  entry: Entry
) {
  trackDrawing(tool, viewport, entry);
  return () => {
    if (drawing?.tool === tool) finishDrawing();
  };
}

function trackDrawing(
  tool: Tool,
  viewport: Types.IViewport,
  entry: Entry,
  removeNode?: Drawing['removeNode']
) {
  if (drawing) cancelDrawing();
  const { element } = viewport;
  const reference = viewport.getViewReference();
  const events = [
    Enums.Events.NEW_IMAGE,
    Enums.Events.CAMERA_MODIFIED,
    Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
    Enums.Events.DISPLAY_SETS_CHANGED,
  ];
  const moved = () => {
    if (reference && !viewport.isReferenceViewable(reference)) cancelDrawing();
  };
  const switched = (event: CustomEvent) => {
    const { toolName, toolGroupId, mode } = event.detail;
    if (
      toolName === tool.getToolName() &&
      toolGroupId === tool.toolGroupId &&
      mode !== ToolModes.Active
    )
      cancelDrawing();
  };
  for (const name of events) element.addEventListener(name, moved);
  eventTarget.addEventListener(Events.TOOL_MODE_CHANGED, switched);
  drawing = {
    entry,
    viewport,
    tool,
    removeNode,
    redo: [],
    dispose() {
      for (const name of events) element.removeEventListener(name, moved);
      eventTarget.removeEventListener(Events.TOOL_MODE_CHANGED, switched);
    },
  };
  history.notify();
}

export function endDrawing(record: Annotation) {
  if (isDrawing(record)) finishDrawing();
}

function finishDrawing() {
  drawing.dispose();
  drawing = undefined;
  history.notify();
}

export function cancelDrawing(
  viewport?: Types.IViewport,
  collectionId?: string,
  keepAnnotation = false
) {
  if (!drawing) return;
  const { entry, tool, viewport: owner } = drawing;
  if (viewport && viewport !== owner) return;
  if (collectionId !== undefined) {
    if (entry.collectionId !== collectionId) return;
  } else if (
    viewport &&
    (!editing(viewport) || modeFor(viewport, entry.collectionId) !== 'edit')
  ) {
    return;
  }
  finishDrawing();
  tool.cancel(owner.element, { keepAnnotation });
  return entry.target.annotationUID ?? entry.target.segmentationId;
}

export function leaveDrawing(viewport: Types.IViewport) {
  if (drawing?.viewport === viewport) cancelDrawing();
}

onAccessChange(() => {
  if (drawing && !canContinueEdit(drawing.viewport, drawing.entry))
    cancelDrawing();
});

onDetach((entry) => {
  if (entry === drawing?.entry) cancelDrawing();
});

export function clearNodeRedo() {
  if (drawing?.redo.length) {
    drawing.redo.length = 0;
    history.notify();
  }
}

export function canMoveNode(undo: boolean) {
  if (drawing) return undo || !!drawing.redo.length;
}

/** Undefined means the normal history list has the next turn. */
export function moveNode(undo: boolean, viewport?: Types.IViewport) {
  if (!drawing || (viewport && viewport !== drawing.viewport)) return;
  const { entry, removeNode, redo } = drawing;
  if (undo) {
    if (
      !removeNode ||
      (entry.data() as Annotation).data.handles.points.length <= 1
    ) {
      cancelDrawing();
      return true;
    }
    redo.push(removeNode());
  } else {
    const restore = redo.pop();
    if (!restore) return false;
    restore();
  }
  history.notify();
  return true;
}
