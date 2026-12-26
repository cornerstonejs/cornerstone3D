import { context } from '@cornerstonejs/tools';
import {
  segmentation as lockSegmentations,
  setReadOnly,
} from '@cornerstonejs/tools';
import { afterEach, describe, expect, test } from 'vitest';
import {
  Enums as CoreEnums,
  type PlanarViewport,
  cache,
  imageLoader,
  utilities,
  eventTarget,
} from '@cornerstonejs/core';
import {
  unload,
  hotkeys,
  LengthTool,
  CircleScissorsTool,
  RectangleScissorsTool,
  SphereScissorsTool,
  BrushTool,
  Enums,
  segmentation,
  utilities as toolUtilities,
  type Types,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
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
const colors = (viewport = ctx.viewport) => {
  const actor = viewport
    .getActors()
    .find((item) => item.representationUID)?.actor;
  const input = actor?.getMapper().getInputData();
  return (
    input?.getPointData?.().getScalars().getData() ?? input?.getScalarData?.()
  );
};
// The projected color can use a renderer-only lookup key. The committed
// brush label must be exactly 255 for every painted voxel.
const hasPaint = () => colors()?.some(Boolean) ?? false;
const committedPaint = (paint: ArrayLike<number>) =>
  Uint8Array.from(paint, (value) => (value ? 255 : 0));

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});

async function setup(
  preview = true,
  renderMode: 'vtkFrame' | 'canvasFrame' = 'vtkFrame',
  previewColors?: Record<number, number[]>,
  fullPalette = false
) {
  ctx = await setupTools({
    tools: [BrushTool, LengthTool],
    viewport: { renderMode },
  });
  const view = context.forViewport(ctx.viewport);
  const instance = 'preview brush';
  const tools = ctx.toolGroup as Types.IToolGroup;
  tools.addToolInstance(instance, BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
    preview: { enabled: preview, previewColors },
  });
  tools.setToolActive(instance, {
    bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
  });
  toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 3);
  return { view, ...(await mountMask('mask', 'default', fullPalette)) };
}

async function mountMask(
  segmentationId = 'mask',
  collectionId = 'default',
  fullPalette = false
) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(ctx.imageIds);
  segmentation.addSegmentations([
    {
      segmentationId,
      collectionId,
      activeSegmentIndex: 255,
      segments: {
        ...(fullPalette
          ? Object.fromEntries(
              Array.from({ length: 254 }, (_, i) => [i + 1, {}])
            )
          : {}),
        255: { color: [0, 200, 150] },
      },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { imageIds: images.map((item) => item.imageId) },
      },
    },
  ]);
  await expect.poll(missing).toBe(1);
  context
    .forViewport(ctx.viewport)
    .configure({ activeSegmentationId: segmentationId });
  return { bytes: () => cache.getImage(images[0].imageId).getPixelData() };
}

describe('viewport display via the public API', () => {
  test('captures the final display during ELEMENT_DISABLED without reopening the viewport', async () => {
    const { view } = await setup();
    const { viewport, renderingEngine } = ctx;
    segmentation.get('mask').display.forViewport(viewport).setVisible(false);
    const saved = view.snapshot();
    const effective = view.snapshot('effective');
    const results = [];
    const errors = [];
    const listener = () => {
      try {
        results.push(view.snapshot());
        const closing = context.forViewport(viewport);
        results.push(closing.snapshot('effective'));
        closing.configure({ editing: false });
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    };
    eventTarget.addEventListener(CoreEnums.Events.ELEMENT_DISABLED, listener);
    try {
      renderingEngine.disableElement(viewport.id);
    } finally {
      eventTarget.removeEventListener(
        CoreEnums.Events.ELEMENT_DISABLED,
        listener
      );
    }
    expect(results).toEqual([saved, effective]);
    expect(errors).toEqual(['Viewport is not enabled']);
    expect(() => view.snapshot()).toThrow('Viewport is not enabled');
    expect(() => context.forViewport(viewport)).toThrow(
      'Viewport is not enabled'
    );
  });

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
        const view = context.forViewport(viewport);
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
          lockSegmentations
            .get(target.segmentationId)
            ?.segment(target.segmentIndex)
            ?.lock();
          click([142, 143]);
          expect(refused).toEqual(['noTarget', 'locked']);
          expect(view.cancel()).toBe(false);
          lockSegmentations
            .get(target.segmentationId)
            ?.segment(target.segmentIndex)
            ?.unlock();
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

  test('viewport shortcuts work inside a grid or dialog and respect nested controls', async () => {
    await setup(false);
    const { element } = ctx;
    const container = document.createElement('div');
    element.before(container);
    container.append(element);
    const control = document.createElement('div');
    control.setAttribute('role', 'button');
    const icon = document.createElement('span');
    control.append(icon);
    element.append(control);
    const calls: string[] = [];
    const unbind = hotkeys.bind(container, { x: () => calls.push('hotkey') });
    const down = () => calls.push('down');
    const up = () => calls.push('up');
    element.addEventListener(Enums.Events.KEY_DOWN, down);
    element.addEventListener(Enums.Events.KEY_UP, up);
    const press = (target: HTMLElement) => {
      for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(
          new KeyboardEvent(type, {
            key: 'x',
            code: 'KeyX',
            bubbles: true,
            cancelable: true,
          })
        );
      }
    };
    try {
      for (const role of ['grid', 'dialog']) {
        container.setAttribute('role', role);
        press(icon);
        expect(calls).toEqual([]);
        press(element);
        expect(calls.splice(0)).toEqual(['down', 'hotkey', 'up']);
      }
    } finally {
      unbind();
      element.removeEventListener(Enums.Events.KEY_DOWN, down);
      element.removeEventListener(Enums.Events.KEY_UP, up);
      container.replaceWith(element);
    }
  });

  test('respects controls, literal plus, physical and logical bindings and declined actions', async () => {
    await setup(false);
    const { element } = ctx;
    const calls: string[] = [];
    const unbind = hotkeys.bind(element, {
      'Mod++': () => calls.push('+'),
      'Ctrl+Z': () => {
        calls.push('z');
        return false;
      },
      'Alt+R': () => calls.push('r'),
      'Ctrl+KeyS': () => calls.push('save'),
    });
    const press = (
      key: string,
      code: string,
      modifiers: KeyboardEventInit,
      node: HTMLElement = element
    ) => {
      const event = new KeyboardEvent('keydown', {
        key,
        code,
        cancelable: true,
        bubbles: true,
        ...modifiers,
      });
      node.dispatchEvent(event);
      node.dispatchEvent(
        new KeyboardEvent('keyup', { key, code, bubbles: true })
      );
      return event.defaultPrevented;
    };
    try {
      const mod = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
        ? { metaKey: true }
        : { ctrlKey: true };
      expect(press('+', 'Equal', { shiftKey: true, ...mod })).toBe(true);
      expect(press('я', 'KeyZ', { ctrlKey: true })).toBe(false);
      expect(press('®', 'KeyR', { altKey: true })).toBe(true);
      expect(press('ы', 'KeyS', { ctrlKey: true })).toBe(true);
      const control = document.createElement('div');
      element.appendChild(control);
      for (const role of [
        'checkbox',
        'radio',
        'button',
        'switch',
        'menuitemcheckbox',
      ]) {
        control.setAttribute('role', role);
        expect(press('z', 'KeyZ', { ctrlKey: true }, control)).toBe(false);
      }
      expect(calls).toEqual(['+', 'z', 'r', 'save']);
    } finally {
      unbind();
    }
  });

  test('Escape cancels the open drawing once without also rejecting a preview or reaching a page shortcut', async () => {
    const { view } = await setup();
    const { element } = ctx;
    const unbind = hotkeys.bind(element);
    mouseDrag(element, [85, 100], [135, 100]);
    expect(!!segmentation.getPreview(ctx.viewport)).toBe(true);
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
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(true);
      expect(pageCalls).toBe(0);
      press(true);
      release();
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(true);
      expect(press()).toBe(false);
      release();
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(false);
      expect(pageCalls).toBe(0);
      expect(press()).toBe(true);
      release();
      expect(pageCalls).toBe(1);
    } finally {
      unbind();
      document.removeEventListener('keydown', escape);
    }
  });

  test('one add projects the default collection, changing access unmounts the overlay and restores the same eye', async () => {
    const { view } = await setup(false);
    expect(view.drawTo).toBe('default');
    expect(view.activeSegmentationId).toBe('mask');
    expect(view.check('paint', target).allowed).toBe(true);
    const mask = segmentation.get(target.segmentationId);
    mask
      .segment(target.segmentIndex)
      .display.forViewport(ctx.viewport)
      .setVisible(false);
    expect(view.inspect(target).visible).toBe(false);
    mask.display.forViewport(ctx.viewport).setVisible(false);
    await expect.poll(missing).toBe(0);
    mask.display.forViewport(ctx.viewport).setVisible(true);
    await expect.poll(missing).toBe(1);
    expect(view.inspect(target).eye).toBe(false);
    view.configure({ collections: { other: 'edit' } });
    await expect.poll(missing).toBe(0);
    view.configure({ collections: { default: 'view' } });
    await expect.poll(missing).toBe(1);
    expect(view.inspect(target).eye).toBe(false);
    expect(view.check('paint', target)).toEqual({
      allowed: false,
      reason: 'view',
    });
  });

  test('refuses a locked hover silently, and a hover over another edit never consumes undo', async () => {
    const { bytes } = await setup();
    const tool = (ctx.toolGroup as Types.IToolGroup).getToolInstance(
      'preview brush'
    ) as BrushTool;
    const refused: Event[] = [];
    const record = (event: Event) => refused.push(event);
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, record);
    try {
      setReadOnly(target, true);
      mouseMove(ctx.element, [174, 190]);
      tool.previewCallback();
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(false);
      expect(refused).toEqual([]);
      setReadOnly(target, false);
      let undone = false;
      history.push({
        restoreMemo: () => {
          undone = true;
        },
      });
      mouseMove(ctx.element, [165, 210]);
      tool.previewCallback();
      await expect.poll(hasPaint).toBe(true);
      // Hover is transient feedback. Accept and Reject address completed work.
      expect(segmentation.getPreview(ctx.viewport)).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect(undone).toBe(true);
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(false);
      expect(bytes().some(Boolean)).toBe(false);
    } finally {
      eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, record);
    }
  });

  for (const preview of [true, false]) {
    for (const change of ['editing', 'collection', 'locked', 'readOnly']) {
      test(`restores only the interrupted stroke when ${change} changes (preview = ${preview})`, async () => {
        const { view, bytes } = await setup(preview);
        const { element, viewport } = ctx;
        const segment = segmentation.get('mask').segment(255);
        const revoke = (blocked: boolean) => {
          if (change === 'editing') view.configure({ editing: !blocked });
          if (change === 'collection')
            view.configure({
              collections: { default: blocked ? 'view' : 'edit' },
            });
          if (change === 'locked') blocked ? segment.lock() : segment.unlock();
          if (change === 'readOnly') setReadOnly(target, blocked);
        };
        history.clear();
        mouseDrag(element, [70, 80], [108, 80], { steps: 4 });
        await expect.poll(hasPaint).toBe(true);
        const committed = bytes().slice();
        const painted = colors().slice();
        const recorded = segmentation.getPreview(viewport);
        expect(!!recorded).toBe(preview);
        dispatchMouseDownOnElement(element, [108, 80], 1);
        try {
          dispatchMouseMoveOnDocument(element, [174, 170], 1);
          dispatchMouseMoveOnDocument(element, [223, 200], 1);
          revoke(true);
          revoke(false);
          dispatchMouseMoveOnDocument(element, [239, 210], 1);
        } finally {
          dispatchMouseUpOnDocument(element, [239, 210]);
        }
        expect(bytes()).toEqual(committed);
        await expect
          .poll(() => colors().every((v, i) => v === painted[i]))
          .toBe(true);
        if (change === 'locked') {
          expect(history.undo()).toBe(true);
          expect(segment.isLocked).toBe(true);
          expect(history.undo()).toBe(true);
        }
        expect(history.undo()).toBe(true);
        expect(history.canUndo).toBe(false);
        expect(bytes().some(Boolean)).toBe(false);
        expect(segmentation.getPreview(viewport)).toBeUndefined();
        mouseDrag(element, [145, 126], [211, 145], { steps: 4 });
        expect(!!segmentation.getPreview(viewport)).toBe(preview);
        expect(bytes().some(Boolean)).toBe(!preview);
        expect(history.canRedo).toBe(false);
      });
    }
  }

  test('a second brush only rejects the selected preview and preserves an independent read', async () => {
    const { view, bytes } = await setup();
    const { viewport, element } = ctx;
    const secondBrush = ctx.toolGroup.getToolInstance(
      BrushTool.toolName
    ) as BrushTool;
    history.clear();
    const stroke = async () => {
      mouseDrag(element, [70, 80], [108, 80], { steps: 4 });
      await expect.poll(hasPaint).toBe(true);
      expect(segmentation.getPreview(viewport)).toBeDefined();
    };
    await stroke();
    const retained = segmentation.getPreview(viewport);
    expect(secondBrush.rejectPreview()).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeDefined();
    expect(secondBrush.rejectPreview(element)).toBe(true);
    await expect.poll(hasPaint).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect(history.undo()).toBe(true);
    await expect.poll(hasPaint).toBe(true);
    expect(retained.accept()).toBe(false);
    expect(history.redo()).toBe(true);
    await expect.poll(hasPaint).toBe(false);
    expect(bytes().some(Boolean)).toBe(false);
    await stroke();
    expect(retained.accept()).toBe(false);
    expect(retained.reject()).toBe(false);
    view.configure({ collections: { B: 'edit' } });
    const other = await mountMask('other', 'B');
    await expect.poll(hasPaint).toBe(false);
    await stroke();
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    await expect.poll(hasPaint).toBe(false);
    expect(other.bytes().some(Boolean)).toBe(false);
    view.configure({
      collections: { default: 'edit' },
      activeSegmentationId: 'mask',
    });
    await expect.poll(hasPaint).toBe(true);
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    await expect.poll(hasPaint).toBe(false);
    expect(history.undo()).toBe(true);
    await expect.poll(hasPaint).toBe(true);
    expect(other.bytes().some(Boolean)).toBe(false);
    expect(bytes().some(Boolean)).toBe(false);
  });

  test('undo, scroll, disable, redo on a peer and reopen after closing the last pane', async () => {
    const { bytes } = await setup();
    const { renderingEngine, displaySetId, viewport, element } = ctx;
    const peerElement = document.createElement('div');
    peerElement.style.cssText = 'width:400px;height:400px';
    document.body.appendChild(peerElement);
    const open = async () => {
      const viewportId = 'peer';
      renderingEngine.enableElement({
        viewportId,
        element: peerElement,
        type: CoreEnums.ViewportType.PLANAR,
      });
      const peer = renderingEngine.getViewport<PlanarViewport>(viewportId);
      await peer.setDisplaySets({
        displaySetId,
        options: { initialImageIdIndex: 0 },
      });
      await expect.poll(() => !!colors(peer)).toBe(true);
      context.forViewport(peer).configure({ activeSegmentationId: 'mask' });
      return peer;
    };
    try {
      history.clear();
      mouseDrag(element, [135, 135], [201, 201], { steps: 6 });
      await expect.poll(hasPaint).toBe(true);
      const paint = colors().slice();
      expect(segmentation.getPreview(viewport).accept()).toBe(true);
      expect(bytes()).toEqual(committedPaint(paint));
      expect(history.undo()).toBe(true);
      const stale = segmentation.getPreview(viewport);
      await viewport.setImageIdIndex(1);
      await expect.poll(hasPaint).toBe(false);
      expect(bytes().some(Boolean)).toBe(false);
      expect(segmentation.getPreview(viewport)).toBeDefined();
      const peer = await open();
      await expect.poll(() => colors(peer)).toEqual(paint);
      renderingEngine.disableElement(viewport.id);
      expect(stale.accept()).toBe(false);
      expect(stale.reject()).toBe(false);
      expect(segmentation.getPreview(peer)).toBeDefined();
      expect(bytes().some(Boolean)).toBe(false);
      expect(history.redo()).toBe(true);
      expect(bytes()).toEqual(committedPaint(paint));
      expect(segmentation.getPreview(peer)).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect(segmentation.getPreview(peer)).toBeDefined();
      renderingEngine.disableElement(peer.id);
      expect(bytes().some(Boolean)).toBe(false);
      const reopened = await open();
      await expect.poll(() => colors(reopened)).toEqual(paint);
      const pending = segmentation.getPreview(reopened);
      expect(pending).toBeDefined();
      expect(unload({ segmentationId: 'mask' })).toBe(true);
      expect(pending.reject()).toBe(false);
      expect(segmentation.getPreview(reopened)).toBeUndefined();
      expect(history.canRedo || history.canUndo).toBe(false);
      await expect.poll(() => colors(reopened)).toBeUndefined();
    } finally {
      peerElement.remove();
    }
  });

  for (const source of ['brush', 'prediction'] as const) {
    test.each(['click', 'drag'])(
      `commits a normal %s independently of a ${source} preview`,
      async (gesture) => {
        const { bytes, view } = await setup(true, 'vtkFrame', undefined, true);
        const { element, viewport, toolGroup } = ctx;
        const pending = () => segmentation.getPreview(viewport);
        history.clear();
        if (source === 'brush') {
          mouseDrag(element, [120, 200], [270, 200], { steps: 10 });
        } else {
          expect(
            await segmentation.modifySegment(
              segmentation
                .get(target.segmentationId)
                .segment(target.segmentIndex),
              'set',
              ({ mask }) => mask.fill(1),
              { viewport, preview: true }
            )
          ).toBe(true);
        }
        await expect.poll(hasPaint).toBe(true);
        expect(pending()).toBeDefined();
        expect(bytes().some(Boolean)).toBe(false);
        toolGroup.addToolInstance('plain', BrushTool.toolName, {
          activeStrategy: 'FILL_INSIDE_CIRCLE',
          preview: { enabled: false },
        });
        toolGroup.setToolActive('plain', {
          bindings: [{ mouseButton: Enums.MouseBindings.Secondary }],
        });
        toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, 3);
        segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
        const options = { button: Enums.MouseBindings.Secondary };
        if (gesture === 'click') mouseClick(element, [200, 200], options);
        else
          mouseDrag(element, [200, 160], [200, 240], { ...options, steps: 8 });
        await expect.poll(() => bytes().some((v) => v === 2)).toBe(true);
        const written = Uint8Array.from(bytes());
        const center = Math.floor(Math.sqrt(written.length) / 2);
        const index = center * Math.sqrt(written.length) + center;
        expect(written[index]).toBe(2);
        expect(written.includes(255)).toBe(false);
        await expect.poll(() => colors()[index]).toBe(2);
        expect(pending().accept()).toBe(true);
        expect(bytes().some((v) => v === 255)).toBe(true);
        expect(bytes()[index]).toBe(2);
        expect(history.undo()).toBe(true);
        expect(bytes()).toEqual(written);
        await expect.poll(() => colors()[index]).toBe(2);
        expect(pending()).toBeDefined();
        expect(gesture === 'click' ? pending().reject() : view.cancel()).toBe(
          true
        );
        expect(pending()).toBeUndefined();
        expect(bytes()).toEqual(written);
        expect(history.undo()).toBe(true);
        expect(pending()).toBeDefined();
        expect(bytes()).toEqual(written);
        expect(history.undo()).toBe(true);
        expect(bytes().some(Boolean)).toBe(false);
        expect(history.redo()).toBe(true);
        expect(bytes()).toEqual(written);
        expect(history.redo()).toBe(true);
        expect(pending()).toBeUndefined();
      }
    );
  }

  test('refine after undoing Accept and keep redo only until a new edit', async () => {
    const { bytes } = await setup();
    const { element, viewport } = ctx;
    const pending = () => segmentation.getPreview(viewport);
    history.clear();
    mouseDrag(element, [70, 80], [108, 80], { steps: 4 });
    await expect.poll(hasPaint).toBe(true);
    const original = colors().slice();
    expect(pending().accept()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(pending().reject()).toBe(true);
    await expect.poll(hasPaint).toBe(false);
    expect(history.redo()).toBe(false);
    expect(history.undo()).toBe(true);
    await expect.poll(() => colors()).toEqual(original);
    expect(history.redo()).toBe(true);
    expect(pending()).toBeUndefined();
    expect(bytes().some(Boolean)).toBe(false);
    expect(history.undo()).toBe(true);
    await expect.poll(hasPaint).toBe(true);
    expect(bytes().some(Boolean)).toBe(false);
    mouseDrag(element, [260, 280], [305, 280], { steps: 4 });
    const count = (labels) => labels.filter(Boolean).length;
    await expect.poll(() => count(colors())).toBeGreaterThan(count(original));
    expect(history.canRedo).toBe(false);
    const refined = colors().slice();
    expect(pending().accept()).toBe(true);
    expect(bytes()).toEqual(committedPaint(refined));
    expect(history.undo()).toBe(true);
    expect(bytes().some(Boolean)).toBe(false);
    expect(pending().reject()).toBe(true);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(history.canRedo).toBe(true);
    const segment = segmentation.get('mask').segment(255);
    expect(segment.lock()).toBe(true);
    expect(history.canRedo).toBe(false);
    expect(bytes().some(Boolean)).toBe(false);
  });

  for (const [mode, fullPalette] of [
    ['vtkFrame', false],
    ['canvasFrame', false],
    ['vtkFrame', true],
    ['canvasFrame', true],
  ] as const) {
    test(`preview colors affect only new paint, including on Undo in ${mode} (full palette: ${fullPalette})`, async () => {
      const { bytes } = await setup(
        true,
        mode,
        { 255: [255, 0, 255, 255] },
        fullPalette
      );
      const { element, viewport } = ctx;
      const mask = segmentation.get('mask');
      mask.display.setStyle(
        { renderFill: true, fillAlpha: 1, renderOutline: false },
        'Labelmap'
      );
      const sample = () => {
        const c = viewport.getCanvas();
        const data = c
          .getContext('2d')
          .getImageData(0, 0, c.width, c.height).data;
        let pending = 0,
          stored = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i],
            g = data[i + 1],
            b = data[i + 2];
          if (r > g + 50 && b > g + 50) pending++;
          if (g > r + 50 && b > r + 40) stored++;
        }
        return { pending: pending > 10, stored: stored > 10 };
      };
      const pending = () => segmentation.getPreview(viewport);
      mouseDrag(element, [70, 80], [120, 80], { steps: 5 });
      await expect.poll(sample).toEqual({ pending: true, stored: false });
      expect(bytes().some(Boolean)).toBe(false);
      expect(pending().accept()).toBe(true);
      await expect.poll(sample).toEqual({ pending: false, stored: true });
      const prior = bytes().slice();
      mouseDrag(element, [258, 260], [311, 260], { steps: 5 });
      await expect.poll(sample).toEqual({ pending: true, stored: true });
      expect(bytes()).toEqual(prior);
      expect(pending().accept()).toBe(true);
      await expect.poll(sample).toEqual({ pending: false, stored: true });
      expect([...new Set(bytes())].sort()).toEqual([0, 255]);
      expect(history.undo()).toBe(true);
      await expect.poll(sample).toEqual({ pending: true, stored: true });
      expect(bytes()).toEqual(prior);
      expect(pending().reject()).toBe(true);
      await expect.poll(sample).toEqual({ pending: false, stored: true });
    });
  }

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
      await expect
        .poll(() => !!segmentation.getPreview(ctx.viewport))
        .toBe(true);
      await expect.poll(hasPaint).toBe(true);
      expect(bytes().some(Boolean)).toBe(false);
      expect(events).toEqual([]);
      expect(history.canUndo).toBe(true);
      expect(history.undo()).toBe(true);
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(false);
      await expect.poll(hasPaint).toBe(false);
      expect(history.redo()).toBe(true);
      await expect.poll(hasPaint).toBe(true);
      expect(events).toEqual([]);
      setReadOnly(target, true);
      expect(segmentation.getPreview(ctx.viewport)?.accept()).toBe(false);
      setReadOnly(target, false);
      expect(segmentation.getPreview(ctx.viewport)?.accept()).toBe(true);
      expect(bytes().some((value) => value === 255)).toBe(true);
      expect(events).toEqual(['write']);
      expect(history.undo()).toBe(true);
      expect(bytes().some(Boolean)).toBe(false);
      expect(!!segmentation.getPreview(ctx.viewport)).toBe(true);
      expect(view.cancel()).toBe(true);
      await expect.poll(hasPaint).toBe(false);
      expect(history.canRedo).toBe(false);
      expect(history.undo()).toBe(true);
      await expect.poll(hasPaint).toBe(true);
      expect(history.redo()).toBe(true);
      await expect.poll(hasPaint).toBe(false);
      expect(bytes().some(Boolean)).toBe(false);
      expect(events).toEqual(['write', 'write']);
      expect(segmentation.getPreview(ctx.viewport)).toBeUndefined();
    } finally {
      eventTarget.removeEventListener(
        Enums.Events.SEGMENTATION_DATA_MODIFIED,
        changed
      );
    }
  });
});
