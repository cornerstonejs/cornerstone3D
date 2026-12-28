import { describe, expect, test } from 'vitest';
import { ZoomTool } from '@cornerstonejs/tools';
import { setupTools } from './harness';

// Safari does not expose a Touch constructor on all versions. Send the same
// DOM contact sequence to the real touch listeners on every platform.
function gesture(element: HTMLDivElement) {
  const { left, top } = element.getBoundingClientRect();
  const center = [130, 96];
  function contact(identifier: number, span: number, dx = 0, dy = 0) {
    const clientX = left + center[0] + dx + (identifier ? span / 2 : -span / 2);
    const clientY = top + center[1] + dy;
    return {
      identifier,
      target: element,
      clientX,
      clientY,
      pageX: clientX + scrollX,
      pageY: clientY + scrollY,
    };
  }
  type Contact = ReturnType<typeof contact>;
  function emit(
    type: string,
    touches: Contact[],
    changedTouches: Contact[] = touches
  ) {
    element.dispatchEvent(
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        touches,
        changedTouches,
        targetTouches: touches,
      })
    );
  }
  return {
    start(span: number, simultaneous = false) {
      const a = contact(0, span),
        b = contact(1, span);
      if (!simultaneous) emit('touchstart', [a]);
      emit('touchstart', [a, b], simultaneous ? [a, b] : [b]);
    },
    move(span: number, dx = 0, dy = 0) {
      emit('touchmove', [contact(0, span, dx, dy), contact(1, span, dx, dy)]);
    },
    lift(span: number) {
      emit('touchend', [contact(0, span)], [contact(1, span)]);
    },
    end(span: number) {
      emit('touchend', [], [contact(0, span), contact(1, span)]);
    },
  };
}

describe('Pinch zoom on a single planar viewport', () => {
  test('doubling the finger span doubles zoom and returning to the start restores it', async () => {
    const h = await setupTools({
      tools: [ZoomTool],
      viewport: { width: 320, height: 300, renderMode: 'canvasFrame' },
    });
    const { viewport, element, toolGroup } = h;
    const fingers = gesture(element);
    toolGroup.setToolActive(ZoomTool.toolName, {
      bindings: [{ numTouchPoints: 2 }],
    });
    try {
      const anchor = viewport.canvasToWorld([130, 96]);
      const start = viewport.getZoom();
      fingers.start(80);
      for (let span = 90; span <= 160; span += 10) fingers.move(span);
      const max = viewport.getZoom() / start;
      const atMax = viewport.worldToCanvas(anchor);
      for (let span = 150; span >= 80; span -= 10) fingers.move(span);
      const returned = viewport.getZoom() / start;
      fingers.end(80);
      expect([max, returned].map((x) => Number(x.toFixed(5)))).toEqual([2, 1]);
      expect(atMax[0]).toBeCloseTo(130, 4);
      expect(atMax[1]).toBeCloseTo(96, 4);
      // A new gesture starts from the current zoom, independent of the step count.
      viewport.setScale(1.5);
      fingers.start(60, true);
      fingers.move(120);
      expect(viewport.getZoom()).toBeCloseTo(3, 6);
      fingers.lift(120);
      fingers.start(100);
      fingers.move(50);
      expect(viewport.getZoom()).toBeCloseTo(1.5, 6);
    } finally {
      fingers.end(50);
      h.cleanup();
    }
  });

  test('the previous midpoint follows a moving pinch and configured limits do not accumulate error', async () => {
    const h = await setupTools({
      tools: [ZoomTool],
      viewport: { width: 600, height: 480, renderMode: 'vtkFrame' },
    });
    const { viewport, element, toolGroup } = h;
    const fingers = gesture(element);
    toolGroup.setToolActive(ZoomTool.toolName, {
      bindings: [{ numTouchPoints: 2 }],
    });
    try {
      const world = viewport.canvasToWorld([130, 96]);
      fingers.start(80);
      fingers.move(120, 16, 4);
      fingers.move(160, 36, 20);
      expect(viewport.getZoom()).toBeCloseTo(2, 6);
      const p = viewport.worldToCanvas(world);
      expect(p[0]).toBeCloseTo(166, 4);
      expect(p[1]).toBeCloseTo(116, 4);
      fingers.end(160);
      toolGroup.setToolConfiguration(ZoomTool.toolName, {
        invert: true,
        pan: false,
        zoomToCenter: true,
        minZoomScale: 1.25,
        maxZoomScale: 2.5,
      });
      const center = viewport.canvasToWorld([300, 240]);
      fingers.start(80);
      fingers.move(160, 20, 20);
      expect(viewport.getZoom()).toBeCloseTo(1.25, 5);
      fingers.move(40, 5, 5);
      expect(viewport.getZoom()).toBeCloseTo(2.5, 5);
      const fixed = viewport.worldToCanvas(center);
      expect(fixed[0]).toBeCloseTo(300, 4);
      expect(fixed[1]).toBeCloseTo(240, 4);
      fingers.move(80);
      expect(viewport.getZoom()).toBeCloseTo(2, 6);
    } finally {
      fingers.end(80);
      h.cleanup();
    }
  });
});
