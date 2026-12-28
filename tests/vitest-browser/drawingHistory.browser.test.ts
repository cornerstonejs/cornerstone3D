import { context } from '@cornerstonejs/tools';
import {
  annotation as lockAnnotations,
  setReadOnly,
} from '@cornerstonejs/tools';
import { afterEach, describe, expect, test } from 'vitest';
import { eventTarget, utilities, type Types } from '@cornerstonejs/core';
import {
  hotkeys,
  BidirectionalTool,
  RectangleROITool,
  CircleROITool,
  HeightTool,
  PlanarFreehandROITool,
  EllipticalROITool,
  ArrowAnnotateTool,
  LabelTool,
  KeyImageTool,
  AngleTool,
  CobbAngleTool,
  SplineROITool,
  SplineContourSegmentationTool,
  segmentation,
  Enums,
  LivewireContourTool,
  LengthTool,
  annotation,
  display,
  cancelActiveManipulations,
} from '@cornerstonejs/tools';
import {
  mouseClick,
  mouseDrag,
  mouseMove,
  renderAndWait,
  setupTools,
  waitForAnnotationRendered,
  type ToolsContext,
} from './harness';

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const records = () => annotation.state.getAllAnnotations();
let ctx: ToolsContext;
afterEach(() => {
  ctx?.cleanup();
  history.clear();
});
async function start(Tool: { toolName: string }) {
  history.clear();
  ctx = await setupTools({
    tools: [Tool],
    activeTool: Tool.toolName,
    viewport: { width: 400, height: 400 },
  });
  return ctx;
}

const node = (x: number, y: number): Types.Point2 => [x, y];
const points = [node(84, 84), node(280, 84), node(280, 280), node(84, 280)];

function key(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key }));
  window.dispatchEvent(new KeyboardEvent('keyup', { key }));
}

async function place(point: Types.Point2) {
  mouseMove(ctx.element, point);
  mouseClick(ctx.element, point);
  // A key after release resolves the pending click without a timer.
  key('F2');
  await waitForAnnotationRendered(ctx.element);
}

function canCreateTouch(): boolean {
  try {
    return !!new Touch({ identifier: 1, target: document.body });
  } catch {
    return false;
  }
}

describe('drawing history', () => {
  test('a Length released outside the image before the next render leaves no record or undo step', async () => {
    const { toolGroup, element } = await start(LengthTool);
    toolGroup.setToolConfiguration(LengthTool.toolName, {
      preventHandleOutsideImage: true,
    });
    let completed = 0;
    const onComplete = () => completed++;
    eventTarget.addEventListener(Enums.Events.ANNOTATION_COMPLETED, onComplete);
    try {
      mouseDrag(element, node(130, 130), node(442, 180));
      expect(records()).toHaveLength(0);
      expect(completed).toBe(0);
      expect(history.canUndo).toBe(false);

      mouseDrag(element, points[0], points[1]);
      expect(completed).toBe(1);
      expect(records()).toHaveLength(1);
      expect(history.undo()).toBe(true);
      expect(records()).toHaveLength(0);
      expect(history.canUndo).toBe(false);
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.ANNOTATION_COMPLETED,
        onComplete
      );
    }
  });

  for (const Tool of [SplineROITool, LivewireContourTool]) {
    test(
      Tool.toolName +
        ' takes back points, including the click that has just landed, before touching older history',
      async () => {
        const { element } = await start(Tool);
        let previous = 0;
        history.push({ restoreMemo: () => previous++ });
        await place(points[0]);
        await place(points[1]);
        const [record] = records();
        expect(record.data.handles.points).toHaveLength(2);
        const before = structuredClone(record.data.contour.polyline);
        mouseMove(element, points[2]);
        mouseClick(element, points[2]);
        expect(history.undo()).toBe(true);
        await waitForAnnotationRendered(element);
        expect(record.data.handles.points).toHaveLength(2);
        expect(record.data.contour.polyline).toEqual(before);
        expect(previous).toBe(0);
        expect(history.canRedo).toBe(true);
        expect(history.redo()).toBe(true);
        expect(record.data.handles.points).toHaveLength(3);
        expect(history.undo()).toBe(true);
        await place(points[3]);
        expect(history.canRedo).toBe(false);
        expect(history.redo()).toBe(false);
        expect(record.data.handles.points).toHaveLength(3);
        expect(history.undo(2)).toBe(true);
        expect(record.data.handles.points).toHaveLength(1);
        expect(history.redo(2)).toBe(true);
        expect(record.data.handles.points).toHaveLength(3);
        expect(history.undo(2)).toBe(true);
        history.undo();
        expect(records()).toHaveLength(0);
        expect(previous).toBe(0);
        expect(history.canRedo).toBe(false);
        expect(history.undo()).toBe(true);
        expect(previous).toBe(1);
      }
    );

    test(
      Tool.toolName +
        ' commits once on close and never undoes earlier work on an idle Escape',
      async () => {
        const { element } = await start(Tool);
        for (const point of points) await place(point);
        await place(points[0]);
        const [record] = records();
        expect(record.data.contour.closed).toBe(true);
        const handles = structuredClone(record.data.handles.points);
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );
        element.dispatchEvent(
          new KeyboardEvent('keyup', { key: 'Escape', bubbles: true })
        );
        expect(records()[0]).toBe(record);
        expect(history.undo()).toBe(true);
        expect(records()).toHaveLength(0);
        expect(history.canUndo).toBe(false);
        expect(history.redo()).toBe(true);
        expect(records()[0].data.handles.points).toEqual(handles);
      }
    );

    test(
      Tool.toolName +
        ' releases its listeners on deletion, tool switch and cancellation',
      async () => {
        const { element, toolGroup, viewport } = await start(Tool);
        await place(points[0]);
        await place(points[1]);
        const [record] = records();
        annotation.state.removeAnnotation(record.annotationUID, {
          recordHistory: true,
        });
        expect(records()).toHaveLength(0);
        expect(history.canUndo).toBe(false);
        await place(points[1]);
        expect(records()[0].data.handles.points).toHaveLength(1);
        expect(context.forViewport(viewport).cancel()).toBe(true);
        expect(records()).toHaveLength(0);
        await place(points[0]);
        (toolGroup as { setToolDisabled(name: string): void }).setToolDisabled(
          Tool.toolName
        );
        mouseMove(element, points[1]);
        expect(records()).toHaveLength(0);
        expect(history.canUndo).toBe(false);
      }
    );
  }
  for (const Tool of [AngleTool, CobbAngleTool]) {
    test(
      Tool.toolName +
        ' cancels the first line without a step and commits both lines together',
      async () => {
        const { element } = await start(Tool);
        mouseDrag(element, points[0], points[1]);
        expect(records()).toHaveLength(1);
        expect(history.undo()).toBe(true);
        expect(records()).toHaveLength(0);
        expect(history.canRedo).toBe(false);
        mouseDrag(element, points[0], points[1]);
        mouseDrag(
          element,
          Tool === AngleTool ? points[1] : points[3],
          points[2]
        );
        await waitForAnnotationRendered(element);
        const [record] = records();
        expect(record.data.handles.points).toHaveLength(
          Tool === AngleTool ? 3 : 4
        );
        expect(history.undo()).toBe(true);
        expect(records()).toHaveLength(0);
        expect(history.canUndo).toBe(false);
        expect(history.redo()).toBe(true);
        expect(records()[0]).toBe(record);
      }
    );
  }

  for (const Tool of [
    LengthTool,
    HeightTool,
    CircleROITool,
    RectangleROITool,
    EllipticalROITool,
    BidirectionalTool,
    ArrowAnnotateTool,
  ]) {
    test(
      Tool.toolName +
        ' takes back a first click without completing a new annotation',
      async () => {
        const { element, viewport } = await start(Tool);
        const view = context.forViewport(viewport);
        let previous = 0,
          completed = 0;
        history.push({ restoreMemo: () => previous++ });
        const listener = () => completed++;
        eventTarget.addEventListener(
          Enums.Events.ANNOTATION_COMPLETED,
          listener
        );
        try {
          await place(points[0]);
          expect(records()).toHaveLength(1);
          mouseMove(element, points[1]);
          expect(history.undo()).toBe(true);
          expect(previous).toBe(0);
          expect(records()).toHaveLength(0);
          mouseMove(element, points[2]);
          await place(points[1]);
          expect(view.cancel()).toBe(true);
          expect(view.cancel()).toBe(false);
          expect(records()).toHaveLength(0);
          expect(completed).toBe(0);
          expect(history.undo()).toBe(true);
          expect(previous).toBe(1);
        } finally {
          eventTarget.removeEventListener(
            Enums.Events.ANNOTATION_COMPLETED,
            listener
          );
        }
      }
    );
  }

  function pointer(element: HTMLDivElement, kind: string, point: Types.Point2) {
    const rect = element.getBoundingClientRect();
    const node = kind === 'mousedown' ? element : document;
    node.dispatchEvent(
      new MouseEvent(kind, {
        clientX: rect.left + point[0],
        clientY: rect.top + point[1],
        buttons: kind === 'mouseup' ? 0 : 1,
        bubbles: true,
        cancelable: true,
      })
    );
  }

  test('an application can end a drag early and keep it as one completed measurement', async () => {
    const { element } = await start(LengthTool);
    const completed: string[] = [];
    const listener = (event: CustomEvent) =>
      completed.push(event.detail.annotation.annotationUID);
    eventTarget.addEventListener(Enums.Events.ANNOTATION_COMPLETED, listener);
    try {
      pointer(element, 'mousedown', points[0]);
      pointer(element, 'mousemove', points[1]);
      const [record] = records();
      const geometry = structuredClone(record.data.handles.points);
      expect(cancelActiveManipulations(element)).toBe(record.annotationUID);
      pointer(element, 'mousemove', points[2]);
      pointer(element, 'mouseup', points[2]);
      expect(completed).toEqual([record.annotationUID]);
      expect(record.data.handles.points).toEqual(geometry);
      expect(history.undo()).toBe(true);
      expect(records()).toHaveLength(0);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(records()[0].data.handles.points).toEqual(geometry);
      pointer(element, 'mousedown', points[3]);
      pointer(element, 'mousemove', points[2]);
      cancelActiveManipulations(element, { keepAnnotation: false });
      pointer(element, 'mouseup', points[2]);
      expect(completed).toHaveLength(1);
      expect(records()).toHaveLength(1);
      expect(history.undo()).toBe(true);
      expect(records()).toHaveLength(0);
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.ANNOTATION_COMPLETED,
        listener
      );
    }
  });

  for (const Tool of [LengthTool, PlanarFreehandROITool]) {
    test(
      Tool.toolName +
        ' clears the drawing when deleted before pointer release, without recording a half shape',
      async () => {
        const { element } = await start(Tool);
        const completions: string[] = [];
        const listener = (e: CustomEvent) =>
          completions.push(e.detail.annotation.annotationUID);
        eventTarget.addEventListener(
          Enums.Events.ANNOTATION_COMPLETED,
          listener
        );
        try {
          pointer(element, 'mousedown', points[0]);
          pointer(element, 'mousemove', points[1]);
          const [record] = records();
          expect(
            annotation.state.removeAnnotation(record.annotationUID, {
              recordHistory: true,
            })
          ).toBe(true);
          pointer(element, 'mousemove', points[2]);
          pointer(element, 'mouseup', points[2]);
          expect(completions).toHaveLength(0);
          expect(records()).toHaveLength(0);
          expect(history.canUndo).toBe(false);
        } finally {
          eventTarget.removeEventListener(
            Enums.Events.ANNOTATION_COMPLETED,
            listener
          );
        }
      }
    );
  }

  for (const restriction of ['collection', 'pane', 'measurement'] as const) {
    for (const moved of [true, false]) {
      test(`changing ${restriction} access ${moved ? 'during a drag' : 'before the first move'} rolls back only that gesture`, async () => {
        const { element, viewport } = await start(LengthTool);
        mouseDrag(element, points[0], points[1]);
        await waitForAnnotationRendered(element);
        const [record] = records();
        const before = structuredClone(record.data.handles.points);
        const view = context.forViewport(viewport);
        history.clear();
        const started = new Promise<void>((resolve) =>
          element.addEventListener(Enums.Events.MOUSE_DOWN, () => resolve(), {
            once: true,
          })
        );
        pointer(element, 'mousedown', points[1]);
        if (!moved) await started;
        if (moved) {
          pointer(element, 'mousemove', points[2]);
          expect(record.data.handles.points).not.toEqual(before);
        }
        const restrict = (value: boolean) => {
          if (restriction === 'collection')
            setReadOnly({ collectionId: 'default' }, value);
          if (restriction === 'pane')
            view.configure({
              collections: { default: value ? 'view' : 'edit' },
            });
          if (restriction === 'measurement')
            if (value) lockAnnotations.get(record.annotationUID)?.lock();
            else lockAnnotations.get(record.annotationUID)?.unlock();
        };
        const restored: Types.Point3[][] = [];
        const update = (event: CustomEvent) => {
          if (event.detail.annotation === record)
            restored.push(structuredClone(record.data.handles.points));
        };
        eventTarget.addEventListener(Enums.Events.ANNOTATION_MODIFIED, update);
        try {
          restrict(true);
        } finally {
          eventTarget.removeEventListener(
            Enums.Events.ANNOTATION_MODIFIED,
            update
          );
        }
        try {
          if (moved) expect(restored.at(-1)).toEqual(before);
          expect(record.data.handles.points).toEqual(before);
          pointer(element, 'mousemove', points[3]);
          pointer(element, 'mouseup', points[3]);
          expect(record.data.handles.points).toEqual(before);
          if (restriction === 'measurement') expect(history.undo()).toBe(true);
          expect(history.canUndo).toBe(false);
        } finally {
          restrict(false);
        }
        mouseDrag(element, points[1], points[2]);
        expect(record.data.handles.points).not.toEqual(before);
        expect(history.undo()).toBe(true);
        expect(record.data.handles.points).toEqual(before);
      });
    }
    test(`changing ${restriction} access during an unfinished spline releases its listeners`, async () => {
      const { viewport } = await start(SplineROITool);
      await place(points[0]);
      await place(points[1]);
      const [record] = records();
      const view = context.forViewport(viewport);
      if (restriction === 'collection')
        setReadOnly({ collectionId: 'default' }, true);
      if (restriction === 'pane')
        view.configure({ collections: { default: 'view' } });
      if (restriction === 'measurement')
        setReadOnly({ annotationUID: record.annotationUID }, true);
      try {
        expect(records()).toHaveLength(0);
        expect(history.canUndo).toBe(false);
      } finally {
        if (restriction === 'collection')
          setReadOnly({ collectionId: 'default' }, false);
        if (restriction === 'pane')
          view.configure({ collections: { default: 'edit' } });
      }
      await place(points[2]);
      expect(records()[0].data.handles.points).toHaveLength(1);
    });
  }

  for (const cause of [
    'disable',
    'blur',
    'pointercancel',
    'touchcancel',
    'touch-blur',
  ] as const) {
    // Desktop Firefox and Safari let no page create a touch.
    test.skipIf(cause.startsWith('touch') && !canCreateTouch())(
      cause +
        ' during a handle drag ends one undoable step and releases history',
      async () => {
        const { element, viewport, renderingEngine } = await start(LengthTool);
        mouseDrag(element, points[0], points[1]);
        await waitForAnnotationRendered(element);
        const [record] = records();
        const before = structuredClone(record.data.handles.points);
        history.clear();
        const touch = (type: string, [x, y]: Types.Point2) => {
          const rect = element.getBoundingClientRect();
          const contact = new Touch({
            identifier: 1,
            target: element,
            clientX: x + rect.left,
            clientY: y + rect.top,
            pageX: x + rect.left + scrollX,
            pageY: y + rect.top + scrollY,
          });
          element.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              changedTouches: [contact],
              touches: type === 'touchcancel' ? [] : [contact],
            })
          );
        };
        if (cause.startsWith('touch')) {
          touch('touchstart', points[1]);
          touch('touchmove', points[2]);
        } else {
          pointer(element, 'mousedown', points[1]);
          pointer(element, 'mousemove', points[2]);
        }
        const after = structuredClone(record.data.handles.points);
        expect(after).not.toEqual(before);
        expect(history.canUndo).toBe(false);
        if (cause === 'disable') renderingEngine.disableElement(viewport.id);
        else if (cause === 'pointercancel')
          element.dispatchEvent(
            new PointerEvent('pointercancel', {
              bubbles: true,
              pointerType: 'mouse',
            })
          );
        else if (cause === 'touchcancel') touch('touchcancel', points[2]);
        else window.dispatchEvent(new Event('blur'));
        try {
          expect(record.data.handles.points).toEqual(after);
          expect(history.undo()).toBe(true);
          expect(record.data.handles.points).toEqual(before);
          expect(history.canUndo).toBe(false);
          pointer(element, 'mousemove', points[3]);
          expect(record.data.handles.points).toEqual(before);
          expect(history.redo()).toBe(true);
          expect(record.data.handles.points).toEqual(after);
        } finally {
          window.dispatchEvent(new Event('blur'));
        }
      }
    );
  }

  test('deleting a measurement while dragging a handle restores the last complete geometry, never the unfinished edit', async () => {
    const { element } = await start(LengthTool);
    mouseDrag(element, points[0], points[1]);
    await waitForAnnotationRendered(element);
    const [record] = records();
    const before = structuredClone(record.data.handles.points);
    history.clear();
    pointer(element, 'mousedown', points[1]);
    pointer(element, 'mousemove', points[2]);
    expect(record.data.handles.points).not.toEqual(before);
    expect(
      annotation.state.removeAnnotation(record.annotationUID, {
        recordHistory: true,
      })
    ).toBe(true);
    pointer(element, 'mousemove', points[3]);
    pointer(element, 'mouseup', points[3]);
    expect(history.undo()).toBe(true);
    expect(records()[0]).toBe(record);
    expect(record.data.handles.points).toEqual(before);
    expect(history.canUndo).toBe(false);
    mouseDrag(element, points[1], points[2]);
    expect(record.data.handles.points).not.toEqual(before);
    expect(history.undo()).toBe(true);
    expect(record.data.handles.points).toEqual(before);
  });

  test('matches only the bound modifiers, honors repeat opt-in and leaves browser shortcuts alone', async () => {
    const { element } = await start(LengthTool);
    const fired: string[] = [];
    const calls: KeyboardEventInit[] = [];
    const listen = (evt: Event) =>
      calls.push((evt as CustomEvent<KeyboardEventInit>).detail);
    element.addEventListener(Enums.Events.KEY_DOWN, listen);
    const unbind = hotkeys.bind(element, {
      q: () => fired.push('plain'),
      'Ctrl+q': { run: () => fired.push('ctrl'), repeat: true },
      'Shift+Ctrl+q': () => fired.push('shiftCtrl'),
    });
    const press = (key: string, options: KeyboardEventInit = {}) =>
      element.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          ...options,
        })
      );
    const up = (key: string, options: KeyboardEventInit = {}) =>
      element.dispatchEvent(
        new KeyboardEvent('keyup', { key, bubbles: true, ...options })
      );
    expect(press('q')).toBe(false);
    press('q', { repeat: true });
    up('q');
    expect(fired).toEqual(['plain']);
    expect(press('Control', { ctrlKey: true })).toBe(true);
    expect(press('q', { ctrlKey: true })).toBe(false);
    press('q', { ctrlKey: true, repeat: true });
    up('q', { ctrlKey: true });
    press('Q', { ctrlKey: true, shiftKey: true });
    up('Q', { ctrlKey: true, shiftKey: true });
    up('Control');
    expect(press('q', { metaKey: true })).toBe(true);
    up('q');
    expect(press('q', { altKey: true })).toBe(true);
    up('q');
    expect(press('Q', { ctrlKey: true, shiftKey: true, altKey: true })).toBe(
      true
    );
    up('Q');
    expect(press('z', { metaKey: true })).toBe(true);
    up('z');
    expect(calls[4]).toMatchObject({
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      repeat: true,
    });
    expect(fired).toEqual(['plain', 'ctrl', 'ctrl', 'shiftCtrl']);
    unbind();
    expect(press('q')).toBe(true);
  });

  test('delivers a second click before a panel command can delete and restore the measurement', async () => {
    const { element } = await start(LengthTool);
    await place(points[0]);
    mouseMove(element, points[1]);
    mouseClick(element, points[1]);
    const panel = document.createElement('button');
    document.body.appendChild(panel);
    panel.addEventListener('pointerdown', () => {
      annotation.state.removeAnnotation(records()[0].annotationUID, {
        recordHistory: true,
      });
    });
    try {
      panel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(records()).toHaveLength(0);
      expect(history.undo()).toBe(true);
      expect(records()).toHaveLength(1);
      expect(history.undo()).toBe(true);
      expect(records()).toHaveLength(0);
    } finally {
      panel.remove();
    }
  });

  for (const interrupt of ['modifier', 'repeat', 'wheel', 'key']) {
    test(`keeps a double click only across a modifier or repeat (${interrupt})`, async () => {
      const { element } = await start(LengthTool);
      const events: string[] = [];
      for (const event of [
        Enums.Events.MOUSE_CLICK,
        Enums.Events.MOUSE_DOUBLE_CLICK,
      ]) {
        element.addEventListener(event, () => events.push(event));
      }
      const { left, top } = element.getBoundingClientRect();
      const press = (type: string, detail: number, buttons: number) =>
        element.dispatchEvent(
          new MouseEvent(type, {
            clientX: left + 120,
            clientY: top + 120,
            detail,
            buttons,
            bubbles: true,
            cancelable: true,
          })
        );
      press('mousedown', 1, 1);
      press('mouseup', 1, 0);
      if (interrupt === 'wheel')
        window.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
      else if (interrupt === 'repeat')
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'a', repeat: true })
        );
      else key(interrupt === 'modifier' ? 'Shift' : 'a');
      const interrupted = interrupt === 'key' || interrupt === 'wheel';
      expect(events.length).toBe(interrupted ? 1 : 0);
      press('mousedown', 2, 1);
      press('mouseup', 2, 0);
      press('dblclick', 2, 0);
      key('F2');
      expect(events).toEqual(
        interrupted
          ? [Enums.Events.MOUSE_CLICK, Enums.Events.MOUSE_CLICK]
          : [Enums.Events.MOUSE_DOUBLE_CLICK]
      );
    });
  }

  test('a held Delete drops one spline node even with Shift held for a hole', async () => {
    const { element } = await start(SplineROITool);
    const unbind = hotkeys.bind(element);
    for (const point of points.slice(0, 3)) await place(point);
    const [record] = records();
    for (const repeat of [false, true]) {
      element.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Delete',
          shiftKey: true,
          repeat,
          bubbles: true,
          cancelable: true,
        })
      );
    }
    element.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Delete', bubbles: true })
    );
    expect(record.data.handles.points).toHaveLength(2);
    element.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Delete',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    element.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Delete', bubbles: true })
    );
    unbind();
    expect(record.data.handles.points).toHaveLength(2);
  });

  test('does not undo during a drag and does not claim an application’s Z or Y hotkey', async () => {
    const { element, viewport } = await start(LengthTool);
    let previous = 0;
    history.push({ restoreMemo: () => previous++ });
    const rect = element.getBoundingClientRect();
    const pointer = (event: string, x: number, buttons: number) =>
      new MouseEvent(event, {
        clientX: rect.left + x,
        clientY: rect.top + 160,
        buttons,
        bubbles: true,
        cancelable: true,
      });
    const availability: boolean[] = [];
    const refresh = () => availability.push(history.canUndo);
    eventTarget.addEventListener(Enums.Events.UNDO_STATE_CHANGED, refresh);
    try {
      element.dispatchEvent(pointer('mousedown', 80, 1));
      document.dispatchEvent(pointer('mousemove', 200, 1));
      expect(history.canUndo).toBe(false);
      expect(history.undo()).toBe(false);
      expect(context.forViewport(viewport).cancel()).toBe(false);
      expect(annotation.removeLastPoint(viewport)).toBe(true);
      document.dispatchEvent(pointer('mouseup', 200, 0));
      expect(annotation.removeLastPoint(viewport)).toBe(false);
    } finally {
      eventTarget.removeEventListener(Enums.Events.UNDO_STATE_CHANGED, refresh);
    }
    expect(availability).toContain(false);
    expect(availability.at(-1)).toBe(true);
    await waitForAnnotationRendered(element);
    const [record] = records();
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', bubbles: true })
    );
    element.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'z', bubbles: true })
    );
    expect(records()[0]).toBe(record);
    expect(history.undo()).toBe(true);
    expect(records()).toHaveLength(0);
    expect(previous).toBe(0);
  });
});
test('deleting a segment forgets its half drawing, even if the delete is undone', async () => {
  const segmentationId = 'draw-seg';
  ctx = await setupTools({
    tools: [SplineContourSegmentationTool],
    activeTool: SplineContourSegmentationTool.toolName,
    viewport: { width: 400, height: 400 },
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: { type: Enums.SegmentationRepresentations.Contour },
    },
  ]);
  context
    .forViewport(ctx.viewport)
    .configure({ activeSegmentationId: segmentationId });
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
  await renderAndWait(ctx.element, ctx.viewport);
  await place(points[0]);
  await place(points[1]);
  await place(points[2]);
  expect(records()).toHaveLength(1);
  const index = () =>
    segmentation.state.getSegmentation(segmentationId).representationData
      .Contour.annotationUIDsMap;
  const indexed = index().has(1);
  expect(segmentation.removeSegment(segmentationId, 1)).toBe(true);
  expect(records()).toHaveLength(0);
  expect(history.undo()).toBe(true);
  expect(records()).toHaveLength(0);
  expect(indexed).toBe(false);
  expect(index().size).toBe(0);
  expect(history.redo()).toBe(true);
});
describe('labels and deferred replies', () => {
  for (const Tool of [ArrowAnnotateTool, LabelTool, KeyImageTool]) {
    test(
      Tool.toolName +
        ' commits a new label once and discards canceled or late replies',
      async () => {
        ctx = await setupTools({
          tools: [Tool],
          activeTool: Tool.toolName,
          viewport: { width: 400, height: 400 },
        });
        const { element } = ctx;
        const t = (
          ctx.toolGroup as {
            getToolInstance(name: string): {
              configuration: Record<string, unknown>;
            };
          }
        ).getToolInstance(Tool.toolName);
        let reply: (text?: string) => void;
        let signal: AbortSignal;
        t.configuration.getTextCallback = (next, details) => {
          reply = next;
          signal = details?.signal;
        };
        function draw() {
          if (Tool === ArrowAnnotateTool)
            mouseDrag(element, points[0], points[1]);
          else {
            mouseClick(element, points[0]);
            key('F2');
          }
        }
        draw();
        expect(records()).toHaveLength(1);
        reply(undefined);
        expect(records()).toHaveLength(0);
        expect(history.canUndo).toBe(false);
        let previous = 0;
        history.push({ restoreMemo: () => previous++ });
        draw();
        expect(history.undo()).toBe(true);
        expect(signal.aborted).toBe(true);
        reply('discarded');
        expect(records()).toHaveLength(0);
        expect(previous).toBe(0);
        draw();
        reply('Liver');
        expect(records()[0].data.label).toBe('Liver');
        reply('late');
        expect(records()[0].data.label).toBe('Liver');
        expect(history.undo()).toBe(true);
        expect(records()).toHaveLength(0);
        expect(history.redo()).toBe(true);
        expect(records()[0].data.label).toBe('Liver');
        expect(previous).toBe(0);
      }
    );
  }
});

describe('opt-in viewer shortcuts', () => {
  function press(
    element: HTMLElement,
    key: string,
    options: KeyboardEventInit = {},
    before?: (e: KeyboardEvent) => void
  ) {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key,
      ...options,
    });
    before?.(event);
    const native = element.dispatchEvent(event);
    element.dispatchEvent(
      new KeyboardEvent('keyup', { bubbles: true, key, ...options })
    );
    return native;
  }

  test('two active tools share one undo binding, and a replaced binding has an independent disposer', async () => {
    const { element, toolGroup } = await start(LengthTool);
    toolGroup.addToolInstance('another length', LengthTool.toolName);
    toolGroup.setToolActive('another length', {
      bindings: [{ mouseButton: Enums.MouseBindings.Secondary }],
    });
    const hits: number[] = [];
    history.push({ restoreMemo: () => hits.push(1) });
    history.push({ restoreMemo: () => hits.push(2) });
    const mod = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    expect(press(element, 'z', mod)).toBe(true);
    expect(hits).toEqual([]);
    const old = hotkeys.bind(element);
    const unbind = hotkeys.bind(element);
    old();
    expect(press(element, 'z', mod)).toBe(false);
    expect(press(element, 'z', { ...mod, repeat: true })).toBe(false);
    expect(hits).toEqual([2]);
    press(element, 'Z', { ...mod, shiftKey: true });
    expect(hits).toEqual([2, 2]);
    unbind();
    expect(press(element, 'z', mod)).toBe(true);
    expect(hits).toHaveLength(2);
  });

  test('leaves controls, composed text and handled keys to the application', async () => {
    const { element } = await start(SplineROITool);
    let calls = 0;
    const unbind = hotkeys.bind(element, { Escape: () => calls++ });
    for (const tag of ['input', 'textarea', 'select', 'button', 'div']) {
      const node = document.createElement(tag);
      if (tag === 'div') node.contentEditable = 'true';
      element.appendChild(node);
      expect(press(node, 'Escape')).toBe(true);
      node.remove();
    }
    expect(press(element, 'Escape', { isComposing: true })).toBe(true);
    press(element, 'Escape', {}, (e) => e.preventDefault());
    expect(calls).toBe(0);
    expect(press(element, 'Escape')).toBe(false);
    expect(calls).toBe(1);
    unbind();
  });

  for (const tool of [SplineROITool, LivewireContourTool]) {
    test(`${tool.toolName} keeps point deletion under the focused viewer's map`, async () => {
      const { element, viewport } = await start(tool);
      for (const point of points.slice(0, 3)) await place(point);
      const [record] = records();
      const count = record.data.handles.points.length;
      expect(press(element, 'Backspace')).toBe(true);
      expect(record.data.handles.points).toHaveLength(count);
      const unbind = hotkeys.bind(element);
      expect(press(element, 'Backspace')).toBe(false);
      expect(record.data.handles.points).toHaveLength(count - 1);
      expect(history.redo()).toBe(true);
      expect(record.data.handles.points).toHaveLength(count);
      expect(annotation.removeLastPoint(viewport)).toBe(true);
      expect(record.data.handles.points).toHaveLength(count - 1);
      unbind();
    });
  }
});

test('a hole draws in the same path, moves by itself, and replays with its owner', async () => {
  const { element, viewport } = await start(SplineROITool);
  for (const point of points) await place(point);
  await place(points[0]);
  const [owner] = records();
  const outer = structuredClone(owner.data.handles.points);
  const live = annotation.get(owner.annotationUID).contour;
  const cut = [node(136, 136), node(204, 136), node(204, 204), node(136, 204)];
  const painted = waitForAnnotationRendered(element);
  const id = live.addHole(cut.map((p) => viewport.canvasToWorld(p)));
  expect(id).toBeTruthy();
  await painted;
  const path = Array.from(element.querySelectorAll('path')).find(
    (p) =>
      p.getAttribute('fill-rule') === 'evenodd' &&
      p.getAttribute('d')?.split('M').length === 3
  );
  expect(path).toBeDefined();
  const hit = () =>
    viewport.worldToCanvas(owner.data.contour.holes[0].polyline[0]);
  mouseDrag(element, node(170, 136), node(194, 136));
  await waitForAnnotationRendered(element);
  expect(records()).toEqual([owner]);
  expect(hit()[0]).toBeCloseTo(160, 0);
  expect(owner.data.contour.holes[0].holeId).toBe(id);
  expect(owner.data.handles.points).toEqual(outer);
  expect(history.undo()).toBe(true);
  expect(hit()[0]).toBeCloseTo(136, 0);
  expect(history.redo()).toBe(true);
  expect(hit()[0]).toBeCloseTo(160, 0);
  mouseDrag(element, node(194, 136), node(371, 136));
  expect(hit()[0]).toBeCloseTo(160, 0);
  expect(history.undo()).toBe(true);
  expect(hit()[0]).toBeCloseTo(136, 0);
  expect(history.undo()).toBe(true);
  expect(owner.data.contour.holes).toBeUndefined();
  expect(history.undo()).toBe(true);
  expect(records()).toHaveLength(0);
});
