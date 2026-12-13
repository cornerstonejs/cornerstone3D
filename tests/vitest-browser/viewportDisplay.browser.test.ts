import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  imageLoader,
  utilities,
  eventTarget,
} from '@cornerstonejs/core';
import {
  LengthTool,
  CircleScissorsTool,
  RectangleScissorsTool,
  SphereScissorsTool,
  BrushTool,
  Enums,
  display,
  segmentation,
  utilities as toolUtilities,
  type Types,
} from '@cornerstonejs/tools';
import {
  mouseClick,
  mouseDrag,
  mouseMove,
  setupTools,
  type ToolsContext,
} from './harness';

let ctx: ToolsContext;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const target = { segmentationId: 'mask', segmentIndex: 255 };
const missing = () =>
  ctx.viewport.getActors().filter((item) => item.representationUID).length;
const colors = () => {
  const actor = ctx.viewport
    .getActors()
    .find((item) => item.representationUID)?.actor;
  const input = actor?.getMapper().getInputData();
  return (
    input?.getPointData?.().getScalars().getData() ?? input?.getScalarData?.()
  );
};
const hasPaint = () => colors()?.some((value) => value === 255) ?? false;

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});

async function setup(preview = true) {
  ctx = await setupTools({ tools: [BrushTool, LengthTool] });
  const view = display.forViewport(ctx.viewport);
  const instance = 'preview brush';
  const tools = ctx.toolGroup as Types.IToolGroup;
  tools.addToolInstance(instance, BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
    preview: { enabled: preview },
  });
  tools.setToolActive(instance, {
    bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
  });
  toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 3);
  return { view, ...(await mountMask()) };
}

async function mountMask() {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(ctx.imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 255: { color: [0, 200, 150] } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { imageIds: images.map((item) => item.imageId) },
      },
    },
  ]);
  await expect.poll(missing).toBe(1);
  return { bytes: () => cache.getImage(images[0].imageId).getPixelData() };
}

describe('viewport display via the public API', () => {
  for (const Tool of [
    CircleScissorsTool,
    RectangleScissorsTool,
    SphereScissorsTool,
  ]) {
    test(
      Tool.toolName +
        ' refuses an invalid start, cancels an open outline and keeps older history',
      async () => {
        ctx = await setupTools({ tools: [Tool], activeTool: Tool.toolName });
        const { element, viewport } = ctx;
        const view = display.forViewport(viewport);
        const click = (point: [number, number]) => {
          mouseClick(element, point);
          // Flush double-click detection before inspecting the result of a single click.
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
          window.dispatchEvent(new KeyboardEvent('keyup', { key: 'F2' }));
        };
        const refused: string[] = [];
        const onRefuse = (event: CustomEvent) =>
          refused.push(event.detail.reason);
        eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, onRefuse);
        try {
          click([140, 142]);
          expect(refused).toEqual(['noTarget']);
          const { bytes } = await mountMask();
          display.setLocked(target, true);
          click([142, 143]);
          expect(refused).toEqual(['noTarget', 'locked']);
          expect(view.cancel()).toBe(false);
          display.setLocked(target, false);
          history.clear();
          let previous = false;
          history.push({
            restoreMemo: () => {
              previous = true;
            },
          });
          click([140, 140]);
          mouseMove(element, [200, 200]);
          expect(history.undo()).toBe(true);
          expect(previous).toBe(false);
          expect(view.cancel()).toBe(false);
          expect(bytes().some(Boolean)).toBe(false);
          click([144, 145]);
          expect(view.cancel()).toBe(true);
          mouseMove(element, [202, 205]);
          expect(view.cancel()).toBe(false);
          expect(history.undo()).toBe(true);
          expect(previous).toBe(true);
          expect(bytes().some(Boolean)).toBe(false);
          expect(refused).toEqual(['noTarget', 'locked']);
        } finally {
          eventTarget.removeEventListener(
            Enums.Events.CHANGE_REFUSED,
            onRefuse
          );
        }
      }
    );
  }

  test('Escape cancels the open drawing once without also rejecting a preview or reaching a page shortcut', async () => {
    const { view } = await setup();
    const { element } = ctx;
    mouseDrag(element, [85, 100], [135, 100]);
    expect(view.preview.pending).toBe(true);
    const tools = ctx.toolGroup as Types.IToolGroup;
    tools.setToolPassive('preview brush');
    tools.setToolActive(LengthTool.toolName, {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
    mouseClick(element, [151, 155]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'F2' }));
    let pageCalls = 0;
    const escape = () => {
      pageCalls++;
      view.cancel();
    };
    document.addEventListener('keydown', escape);
    try {
      const press = (repeat = false) =>
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            repeat,
            bubbles: true,
            cancelable: true,
          })
        );
      const release = () =>
        element.dispatchEvent(
          new KeyboardEvent('keyup', { key: 'Escape', bubbles: true })
        );
      expect(press()).toBe(false);
      expect(view.preview.pending).toBe(true);
      expect(pageCalls).toBe(0);
      press(true);
      release();
      expect(view.preview.pending).toBe(true);
      expect(press()).toBe(false);
      release();
      expect(view.preview.pending).toBe(false);
      expect(pageCalls).toBe(0);
      expect(press()).toBe(true);
      release();
      expect(pageCalls).toBe(1);
    } finally {
      document.removeEventListener('keydown', escape);
    }
  });

  test('one add projects the default collection, changing access unmounts the overlay and restores the same eye', async () => {
    const { view } = await setup(false);
    expect(view.drawTo).toBe('default');
    expect(view.activeSegmentationId).toBe('mask');
    expect(view.check('paint', target).allowed).toBe(true);
    view.setVisible(target, false);
    expect(view.inspect(target).visible).toBe(false);
    view.setVisible({ segmentationId: 'mask' }, false);
    await expect.poll(missing).toBe(0);
    view.setVisible({ segmentationId: 'mask' }, true);
    await expect.poll(missing).toBe(1);
    expect(view.inspect(target).eye).toBe(false);
    view.update({ collections: { other: 'edit' } });
    await expect.poll(missing).toBe(0);
    view.update({ collections: { default: 'view' } });
    await expect.poll(missing).toBe(1);
    expect(view.inspect(target).eye).toBe(false);
    expect(view.check('paint', target)).toEqual({
      allowed: false,
      reason: 'view',
    });
  });

  test('refuses a locked hover silently, and a hover over another edit never consumes undo', async () => {
    const { view, bytes } = await setup();
    const tool = (ctx.toolGroup as Types.IToolGroup).getToolInstance(
      'preview brush'
    ) as BrushTool;
    const refused: Event[] = [];
    const record = (event: Event) => refused.push(event);
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, record);
    try {
      display.setReadOnly(target, true);
      mouseMove(ctx.element, [174, 190]);
      tool.previewCallback();
      expect(view.preview.pending).toBe(false);
      expect(refused).toEqual([]);
      display.setReadOnly(target, false);
      let undone = false;
      history.push({
        restoreMemo: () => {
          undone = true;
        },
      });
      mouseMove(ctx.element, [165, 210]);
      tool.previewCallback();
      await expect.poll(hasPaint).toBe(true);
      expect(view.preview.pending).toBe(true);
      expect(history.undo()).toBe(true);
      expect(undone).toBe(true);
      expect(view.preview.pending).toBe(false);
      expect(bytes().some(Boolean)).toBe(false);
    } finally {
      eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, record);
    }
  });

  test('a real draft paint appears in the actor only, and remains erasable after undo', async () => {
    const { view, bytes } = await setup();
    const events: string[] = [];
    const changed = () => events.push('write');
    eventTarget.addEventListener(
      Enums.Events.SEGMENTATION_DATA_MODIFIED,
      changed
    );
    try {
      mouseDrag(ctx.element, [140, 140], [235, 200], { steps: 5 });
      await expect.poll(() => view.preview.pending).toBe(true);
      await expect.poll(hasPaint).toBe(true);
      expect(bytes().some(Boolean)).toBe(false);
      expect(events).toEqual([]);
      expect(history.canUndo).toBe(true);
      expect(history.undo()).toBe(true);
      expect(view.preview.pending).toBe(false);
      await expect.poll(hasPaint).toBe(false);
      expect(history.redo()).toBe(true);
      await expect.poll(hasPaint).toBe(true);
      expect(events).toEqual([]);
      display.setReadOnly(target, true);
      expect(view.preview.accept()).toBe(false);
      display.setReadOnly(target, false);
      expect(view.preview.accept()).toBe(true);
      expect(bytes().some((value) => value === 255)).toBe(true);
      expect(events).toEqual(['write']);
      expect(history.undo()).toBe(true);
      expect(bytes().some(Boolean)).toBe(false);
      expect(view.preview.pending).toBe(true);
      expect(view.cancel()).toBe(true);
      await expect.poll(hasPaint).toBe(false);
      expect(history.canRedo).toBe(false);
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.SEGMENTATION_DATA_MODIFIED,
        changed
      );
    }
  });
});
