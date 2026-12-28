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
import { getAnnotation } from '../stateManagement/annotation/annotationIndex';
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
  /** What access rules and a removal reach. Tool state has no entry. */
  entry?: Entry;
  /** The unfinished annotation. A scissors outline has none. */
  record?: Annotation;
  viewport: Types.IViewport;
  tool: Tool;
  removeNode?: () => () => void;
  redo: Array<() => void>;
  dispose: () => void;
};

let drawing: Drawing | undefined;

export function cancelSegmentDrawing(segment: Entry) {
  const entry = drawing?.entry;
  if (entry && (entry === segment || entry.parent === segment)) cancelDrawing();
}

export function isDrawing(record: Annotation) {
  return !!record && drawing?.record === record;
}

export function beginDrawing(
  tool: Tool,
  element: HTMLDivElement,
  record: Annotation,
  removeNode?: Drawing['removeNode']
) {
  const viewport = getEnabledElement(element)?.viewport;
  if (!viewport || getAnnotation(record.annotationUID) !== record) return;
  trackDrawing(tool, viewport, {
    entry: annotationEntry(record.annotationUID),
    record,
    removeNode,
  });
}

/** A scissors outline targets an existing or as yet unpainted segment.
 * It never needs a stored annotation, even between clicks. */
export function beginSegmentDrawing(
  tool: Tool,
  viewport: Types.IViewport,
  entry: Entry
) {
  trackDrawing(tool, viewport, { entry });
  return () => {
    if (drawing?.tool === tool) finishDrawing();
  };
}

function trackDrawing(
  tool: Tool,
  viewport: Types.IViewport,
  subject: Pick<Drawing, 'entry' | 'record' | 'removeNode'>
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
  // `onDetach` reports only what has an entry.
  const removed = (event: CustomEvent) => {
    if (event.detail.annotation === subject.record) cancelDrawing();
  };
  for (const name of events) element.addEventListener(name, moved);
  eventTarget.addEventListener(Events.TOOL_MODE_CHANGED, switched);
  if (!subject.entry)
    eventTarget.addEventListener(Events.ANNOTATION_REMOVED, removed);
  drawing = {
    ...subject,
    viewport,
    tool,
    redo: [],
    dispose() {
      for (const name of events) element.removeEventListener(name, moved);
      eventTarget.removeEventListener(Events.TOOL_MODE_CHANGED, switched);
      eventTarget.removeEventListener(Events.ANNOTATION_REMOVED, removed);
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
  const { entry, record, tool, viewport: owner } = drawing;
  if (viewport && viewport !== owner) return;
  if (collectionId !== undefined) {
    if (entry?.collectionId !== collectionId) return;
  } else if (
    viewport &&
    entry &&
    (!editing(viewport) || modeFor(viewport, entry.collectionId) !== 'edit')
  ) {
    return;
  }
  finishDrawing();
  tool.cancel(owner.element, { keepAnnotation });
  return record?.annotationUID ?? entry.target.segmentationId;
}

export function leaveDrawing(viewport: Types.IViewport) {
  if (drawing?.viewport === viewport) cancelDrawing();
}

onAccessChange(() => {
  if (drawing?.entry && !canContinueEdit(drawing.viewport, drawing.entry))
    cancelDrawing();
});

onDetach((entry) => {
  if (drawing && entry === drawing.entry) cancelDrawing();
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
  const { record, removeNode, redo } = drawing;
  if (undo) {
    if (!removeNode || record.data.handles.points.length <= 1) {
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
