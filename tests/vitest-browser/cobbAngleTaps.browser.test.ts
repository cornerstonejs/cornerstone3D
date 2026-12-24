import { expect, test } from 'vitest';
import { cdp, server } from 'vitest/browser';
import { annotation, CobbAngleTool, LengthTool } from '@cornerstonejs/tools';
import { setupTools } from './harness';
import { wait } from './harness/wait';

type Point = [number, number];

// Only a real touch makes the browser send its own mouse events after a tap.
test.runIf(server.browser === 'chromium')(
  'four taps draw one Cobb angle, and the next tool draws right after',
  async () => {
    const h = await setupTools({
      tools: [CobbAngleTool, LengthTool],
      viewport: { width: 320, height: 300 },
    });
    const { element, toolGroup, viewport } = h;
    const session = cdp() as unknown as {
      send(method: string, params?: object): Promise<void>;
    };
    /** The debugger counts from the page, and the test runs in a frame of it. */
    function inPage([x, y]: Point) {
      const frame = window.frameElement as HTMLElement;
      const outer = frame.getBoundingClientRect();
      const scale = outer.width / frame.clientWidth;
      const pane = element.getBoundingClientRect();
      return {
        x: outer.left + (pane.left + x) * scale,
        y: outer.top + (pane.top + y) * scale,
      };
    }
    const touch = (type: string, ...points: Point[]) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(inPage),
      });
    const activate = (toolName: string) =>
      toolGroup.setToolActive(toolName, { bindings: [{ numTouchPoints: 1 }] });
    const records = (toolName: string) =>
      annotation.state
        .getAllAnnotations()
        .filter(({ metadata }) => metadata.toolName === toolName);

    let mouseEvents = 0;
    element.addEventListener('mousedown', () => mouseEvents++, true);
    await session.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    });
    try {
      activate(CobbAngleTool.toolName);
      const taps: Point[] = [
        [60, 60],
        [200, 90],
        [70, 220],
        [210, 200],
      ];
      for (const point of taps) {
        await touch('touchStart', point);
        await touch('touchEnd');
        // Longer than a tap and the click of a mouse wait.
        await wait(700);
      }

      expect(mouseEvents).toBe(4);
      const [cobb, ...others] = records(CobbAngleTool.toolName);
      expect(others).toEqual([]);
      const drawn = cobb.data.handles.points.map((point) =>
        viewport.worldToCanvas(point).map(Math.round)
      );
      expect(drawn).toEqual(taps);

      toolGroup.setToolPassive(CobbAngleTool.toolName, {
        removeAllBindings: true,
      });
      activate(LengthTool.toolName);
      await touch('touchStart', [120, 130]);
      await touch('touchMove', [150, 140]);
      await touch('touchMove', [240, 150]);
      await touch('touchEnd');
      await wait(100);
      expect(records(LengthTool.toolName)).toHaveLength(1);
      expect(records(CobbAngleTool.toolName)).toHaveLength(1);
    } finally {
      await session.send('Emulation.setTouchEmulationEnabled', {
        enabled: false,
      });
      h.cleanup();
    }
  }
);
