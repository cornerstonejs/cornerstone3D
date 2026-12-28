import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  BrushTool,
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  mouseDrag,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness';

// A mask that is stored as a volume, on the images that it was drawn on. When
// segments overlap, or when one gets a layer of its own, the new layer has mask
// images while the first one still has only its volume. Every pane shows both.

const { OrientationAxis, ViewportType } = Enums;
const { Labelmap } = ToolEnums.SegmentationRepresentations;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const SIZE = 64;
const COUNT = 6;
const PANE = 160;
const GREY = 80;
/** The slice on display and the row that the coronal pane cuts. */
const SLICE = 2;
const Y = 32;

let stack: HeldImageStack;
let engine: RenderingEngine;
const elements: HTMLElement[] = [];

beforeEach(() => {
  coreInit();
  init();
  engine = new RenderingEngine('engine');
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  ToolGroupManager.destroy();
  engine.destroy();
  history.clear();
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  destroy();
  elements.splice(0).forEach((element) => element.remove());
});

async function openPane(viewportId: string, options: Record<string, unknown>) {
  const element = document.createElement('div');
  element.style.cssText = `width:${PANE}px;height:${PANE}px;float:left`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  const pane = engine.getViewport<PlanarViewport>(viewportId);

  await pane.setDisplaySets({
    displaySetId: 'ct',
    options: {
      ...options,
      appearance: { voiRange: { lower: 0, upper: 255 } },
    },
  });
  context.forViewport(pane).setDefaultStyle(Labelmap, {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 0.5,
  });
  return pane;
}

/** What a pane shows at a column of the row `Y`. */
function look(pane: PlanarViewport, x: number, slice = SLICE) {
  const canvas = pane.getCanvas();
  const scale = canvas.width / PANE;
  const [left, top] = pane.worldToCanvas([x, Y, slice]);
  const copy = document.createElement('canvas').getContext('2d');
  copy.drawImage(canvas, left * scale, top * scale, 1, 1, 0, 0, 1, 1);
  const [red, green, blue] = copy.getImageData(0, 0, 1, 1).data;
  const least = Math.min(red, green, blue);
  const seen = Object.entries({ red, green, blue }).filter(
    ([, value]) => value - least > 20
  );
  return seen.map(([name]) => name).join('+') || 'picture';
}

/** A mask on a volume made from the images, or on one that names none. */
const masks = {
  'made from the images': async () => {
    await volumeLoader.createAndCacheVolume('ct-volume', {
      imageIds: stack.imageIds,
    });
    return volumeLoader.createAndCacheDerivedLabelmapVolume('ct-volume', {
      volumeId: 'mask-volume',
    });
  },
  'without source images': async () =>
    volumeLoader.createLocalVolume('mask-volume', {
      scalarData: new Uint8Array(SIZE * SIZE * COUNT),
      dimensions: [SIZE, SIZE, COUNT],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: {
        Modality: 'SEG',
        FrameOfReferenceUID: 'held-frame',
      } as Types.Metadata,
    }),
};

/** Columns in the middle of each segment, and between them. */
const RED = 8;
const BLUE = 24;
const GREEN = 40;
const BETWEEN = 15;
const before = { [RED]: 'red', [BLUE]: 'blue', [GREEN]: 'green' };

describe.each(['gpu', 'cpu'] as const)('on the %s', (renderBackend) => {
  describe.each(Object.keys(masks) as (keyof typeof masks)[])(
    'a mask on a volume %s',
    (kind) => {
      async function open() {
        stack = registerHeldImageStack({
          name: 'ct',
          sliceCount: COUNT,
          size: SIZE,
          value: () => GREY,
        });
        displaySetRegistry.add('ct', { imageIds: stack.imageIds });

        const panes = {
          acquired: await openPane('acquired', {
            renderBackend,
            orientation: OrientationAxis.ACQUISITION,
            initialImageIdIndex: SLICE,
          }),
          coronal: await openPane('coronal', {
            renderBackend,
            orientation: OrientationAxis.CORONAL,
          }),
        };
        const { voxelManager } = await masks[kind]();

        // Segments 1, 2 and 3 side by side on the slices 1, 2 and 3.
        [RED, BLUE, GREEN].forEach((x, index) => {
          for (let k = 1; k <= 3; k++)
            for (let j = Y - 8; j < Y + 8; j++)
              for (let i = x - 4; i < x + 4; i++)
                voxelManager.setAtIJK(i, j, k, index + 1);
        });
        segmentation.addSegmentations([
          {
            segmentationId: 'mask',
            segments: {
              1: { color: [255, 0, 0] },
              2: { color: [0, 0, 255] },
              3: { color: [0, 255, 0] },
            },
            representation: {
              type: Labelmap,
              data: { volumeId: 'mask-volume' },
            },
          },
        ] as never);
        for (const pane of Object.values(panes)) {
          segmentation.get('mask').display.forViewport(pane).setVisible(true);
          context.forViewport(pane).configure({ activeSegmentationId: 'mask' });
        }

        /** Both panes have these colours at these columns. */
        const shows = async (colours: Record<number, string>) => {
          for (const pane of Object.values(panes))
            await expect
              .poll(
                () =>
                  Object.fromEntries(
                    Object.keys(colours).map((x) => [x, look(pane, Number(x))])
                  ),
                { message: pane.id, interval: 20, timeout: 4000 }
              )
              .toEqual(colours);
        };

        await shows({ ...before, [BETWEEN]: 'picture' });
        history.clear();
        return { ...panes, shows };
      }

      const layers = () =>
        Object.values(
          segmentation.state.getSegmentation('mask').representationData.Labelmap
            .labelmaps
        );

      test('shows every segment after an edit that lets two overlap', async () => {
        const { acquired, shows } = await open();
        const runs = Array.from({ length: 16 }, (_, row) => {
          const start = (SLICE * SIZE + Y - 8 + row) * SIZE;
          return [start + 10, start + 22];
        }).flat();

        expect(
          await segmentation.modifySegment(
            segmentation.get('mask').segment(1),
            'add',
            { grid: cache.getVolume('mask-volume'), runs } as never,
            { overwriteMode: 'none' }
          )
        ).toBe(true);
        expect(layers()).toHaveLength(2);

        const after = { ...before, [BETWEEN]: 'red' };

        await shows(after);
        // A slice of the mask that the edit left alone, and one without a mask.
        await acquired.setImageIdIndex(3);
        await expect.poll(() => look(acquired, BLUE, 3)).toBe('blue');
        await expect.poll(() => look(acquired, BETWEEN, 3)).toBe('picture');
        await acquired.setImageIdIndex(5);
        await expect.poll(() => look(acquired, BLUE, 5)).toBe('picture');
        await acquired.setImageIdIndex(SLICE);
        await shows(after);

        expect(history.undo()).toBe(true);
        await shows({ ...before, [BETWEEN]: 'picture' });
        expect(history.redo()).toBe(true);
        await shows(after);
      });

      test('shows a stroke next to a locked segment with a layer of its own', async () => {
        const { acquired, shows } = await open();

        segmentation.helpers.moveSegmentToPrivateLabelmap('mask', 2);
        expect(layers()).toHaveLength(2);
        await shows(before);
        segmentation.get('mask').segment(2).lock();
        history.clear();

        addTool(BrushTool);
        const group = ToolGroupManager.createToolGroup('group');
        group.addToolInstance('brush', BrushTool.toolName, {
          activeStrategy: 'FILL_INSIDE_CIRCLE',
          brushSize: 3,
        });
        group.addViewport(acquired.id, 'engine');
        group.setToolActive('brush', { bindings: [{ mouseButton: 1 }] });
        segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);

        const [from, to] = [14, 32].map((x) =>
          acquired.worldToCanvas([x, Y, SLICE])
        );

        mouseDrag(acquired.element, from, to);

        // The stroke stops at the locked segment and goes on behind it.
        const after = { ...before, [BETWEEN]: 'red', 31: 'red' };

        await shows(after);
        expect(history.undo()).toBe(true);
        await shows({ ...before, [BETWEEN]: 'picture', 31: 'picture' });
        expect(history.redo()).toBe(true);
        await shows(after);
      });
    }
  );
});
