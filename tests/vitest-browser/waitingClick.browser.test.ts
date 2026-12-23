import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as CoreEnums,
  imageLoader,
  init as initCore,
  RenderingEngine,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  batch,
  BrushTool,
  context,
  destroy,
  Enums,
  init as initTools,
  ProbeTool,
  ReferenceLinesTool,
  segmentation,
  StackScrollTool,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { registerHeldImageStack, type HeldImageStack } from './harness';
import { mouseWheel } from './harness/tools';
import { wait } from './harness/wait';

// The tools hold a click back for 400 ms, since it can be the first half of a
// double click. Until then the application, a synchronizer or a key that repeats
// can move on. The click belongs to what was there when the user made it.

const { AXIAL, SAGITTAL } = CoreEnums.OrientationAxis;
const { MOUSE_DOWN, MOUSE_CLICK, MOUSE_DOUBLE_CLICK } = Enums.Events;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const SIZE = 192;
const COUNT = 16;
const GROUP = 'waiting-click';
/** Longer than a click waits. */
const DELIVERED = 700;

let engine: RenderingEngine;
let stack: HeldImageStack;
let study: ReturnType<typeof createStudy> | undefined;
let elements: HTMLDivElement[] = [];
let masks: Types.IImage[] = [];

beforeEach(() => {
  initCore();
  initTools();
  [BrushTool, ProbeTool, StackScrollTool].forEach((tool) => addTool(tool));
  engine = new RenderingEngine('engine');
  stack = registerHeldImageStack({ name: 'ct', sliceCount: COUNT });
  displaySetRegistry.add('ct', { imageIds: stack.imageIds });
});

afterEach(() => {
  history.clear();
  segmentation.removeAllSegmentations();
  annotation.state.removeAllAnnotations();
  ToolGroupManager.destroy();
  engine.destroy();
  study?.dispose();
  study = undefined;
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

function createPane(viewportId: string) {
  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({
    viewportId,
    type: CoreEnums.ViewportType.PLANAR,
    element,
  });

  return engine.getViewport(viewportId) as PlanarViewport;
}

function addMask(imageIds: string[], segmentationId = 'mask') {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ] as never);

  return images;
}

function useTool(toolName: string, viewports: PlanarViewport[], id = GROUP) {
  const group = ToolGroupManager.createToolGroup(id);

  [BrushTool, ProbeTool, StackScrollTool].forEach((tool) =>
    group.addTool(tool.toolName)
  );
  viewports.forEach((viewport) => group.addViewport(viewport.id, engine.id));
  group.setToolActive(toolName, { bindings: [{ mouseButton: 1 }] });
  group.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: Enums.MouseBindings.Wheel }],
  });

  return group;
}

/** A pane on image 8 of the series, as images or as a volume, with a mask. */
async function open(
  kind: 'stack' | 'volume',
  toolName: string,
  renderBackend: 'gpu' | 'cpu' = 'cpu'
) {
  const viewport = createPane('pane');

  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: {
      renderBackend,
      ...(kind === 'volume' && { orientation: AXIAL }),
    },
  });
  masks = addMask(stack.imageIds);
  context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });

  const group = useTool(toolName, [viewport]);

  await viewport.setImageIdIndex(8);
  await wait(150);
  history.clear();

  return { viewport, group };
}

type Point = [number, number];
const MIDDLE: Point = [96, 96];

function press(
  { element }: PlanarViewport,
  [x, y]: Point,
  { detail = 1, type = 'mousedown' } = {}
) {
  const { left, top } = element.getBoundingClientRect();

  element.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      buttons: type === 'mousedown' || type === 'mousemove' ? 1 : 0,
      detail,
      clientX: left + x,
      clientY: top + y,
    })
  );
}

async function click(viewport: PlanarViewport, detail = 1, point = MIDDLE) {
  press(viewport, point, { detail });
  await wait(20);
  press(viewport, point, { detail, type: 'mouseup' });
}

/** The images that hold voxels, with the segments in them. */
const painted = (images = masks) =>
  images.flatMap(({ voxelManager }, index) => {
    const segments = new Set(voxelManager.getScalarData() as Uint8Array);

    segments.delete(0);

    return segments.size ? [`${index}: ${[...segments].join()}`] : [];
  });
const voxels = () =>
  masks.reduce(
    (sum, { voxelManager }) =>
      sum + (voxelManager.getScalarData() as Uint8Array).filter(Boolean).length,
    0
  );
const probes = () =>
  annotation.state
    .getAllAnnotations()
    .map(({ metadata }) => metadata.referencedImageId);
const shownImage = (viewport: PlanarViewport) =>
  stack.imageIds.indexOf(viewport.getCurrentImageId());

function countEvents({ element }: PlanarViewport) {
  const events: string[] = [];

  [MOUSE_DOWN, MOUSE_CLICK, MOUSE_DOUBLE_CLICK].forEach((name) =>
    element.addEventListener(name, () => events.push(name))
  );

  return events;
}

/** Desktop Firefox and Safari let no page create one. */
function canCreateTouch(): boolean {
  try {
    return !!new Touch({ identifier: 1, target: document.body });
  } catch {
    return false;
  }
}

const moves: Array<[string, (viewport: PlanarViewport) => void]> = [
  ['a scroll from code', (viewport) => void viewport.scroll(1)],
  [
    'a key that repeats, which the application scrolls with',
    (viewport) => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
          repeat: true,
        })
      );
      void viewport.scroll(1);
    },
  ],
  ['a wheel turn', (viewport) => mouseWheel(viewport.element, 100, MIDDLE)],
  [
    'five quick wheel turns',
    (viewport) => {
      for (let turn = 0; turn < 5; turn++) {
        mouseWheel(viewport.element, 100, MIDDLE);
      }
    },
  ],
  [
    'a jump to a reference',
    (viewport) =>
      viewport.setViewReference(viewport.getViewReference({ sliceIndex: 3 })),
  ],
  ['a turn', (viewport) => viewport.setOrientation(SAGITTAL)],
  ['a pan', (viewport) => viewport.setPan([30, 0])],
  ['a zoom', (viewport) => viewport.setZoom(3)],
  [
    'another series',
    (viewport) => {
      void viewport.setDisplaySets({
        displaySetId: 'ct',
        options: { initialImageIdIndex: 2 },
      });
    },
  ],
];

describe.each(['stack', 'volume'] as const)('A click on a %s', (kind) => {
  test.each(moves)(
    'paints the image under it, also before %s',
    async (_name, move) => {
      const { viewport } = await open(kind, BrushTool.toolName);
      const image = shownImage(viewport);
      const events = countEvents(viewport);

      // The same click without a move, for the size of the dab.
      await click(viewport);
      await wait(DELIVERED);
      expect(painted()).toEqual([`${image}: 1`]);

      const size = voxels();

      expect(history.undo()).toBe(true);
      expect(painted()).toEqual([]);
      history.clear();
      events.length = 0;

      await click(viewport);
      await wait(50);
      expect(painted()).toEqual([]);
      move(viewport);
      await wait(DELIVERED);

      expect(painted()).toEqual([`${image}: 1`]);
      expect(voxels()).toBe(size);
      // Once, and as one step.
      expect(events).toEqual([MOUSE_DOWN, MOUSE_CLICK]);
      expect(history.undo()).toBe(true);
      expect(history.canUndo).toBe(false);
      expect(painted()).toEqual([]);
      expect(history.redo()).toBe(true);
      expect(painted()).toEqual([`${image}: 1`]);
    }
  );

  test.each(moves)(
    'measures the image under it, also before %s',
    async (_name, move) => {
      const { viewport } = await open(kind, ProbeTool.toolName);
      const world = viewport.canvasToWorld(MIDDLE);
      const imageId = viewport.getCurrentImageId();

      await click(viewport);
      await wait(50);
      move(viewport);
      await wait(DELIVERED);

      expect(probes()).toEqual([imageId]);

      const [probe] = annotation.state.getAllAnnotations();

      probe.data.handles.points[0].forEach((value, axis) =>
        expect(value).toBeCloseTo(world[axis], 3)
      );
    }
  );
});

describe('A click that waits', () => {
  test('keeps the segment and the segmentation of its time', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);

    await click(viewport);
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
    await wait(DELIVERED);
    expect(painted()).toEqual(['8: 1']);

    const others = addMask(stack.imageIds, 'other');

    await click(viewport);
    context.forViewport(viewport).configure({ activeSegmentationId: 'other' });
    await wait(DELIVERED);
    expect(painted()).toEqual(['8: 2']);
    expect(painted(others)).toEqual([]);

    await click(viewport);
    segmentation.addSegment('other');
    await wait(DELIVERED);
    expect(painted(others)).toEqual(['8: 1']);

    // The dab goes with its segment, and not into the next one.
    segmentation.segmentIndex.setActiveSegmentIndex('other', 1);
    await viewport.setImageIdIndex(4);
    await click(viewport);
    segmentation.removeSegment('other', 1);
    await wait(DELIVERED);
    expect(painted(others)).toEqual([]);
    expect(history.undo()).toBe(true);
    expect(painted(others)).toEqual(['4: 1', '8: 1']);
  });

  test('keeps its place when the layout moves the pane', async () => {
    const { viewport } = await open('stack', ProbeTool.toolName);
    const points: number[][] = [];

    [MOUSE_DOWN, MOUSE_CLICK].forEach((name) =>
      viewport.element.addEventListener(name, (event) =>
        points.push((event as CustomEvent).detail.currentPoints.canvas)
      )
    );
    await click(viewport);
    viewport.element.style.marginLeft = '40px';
    await wait(DELIVERED);

    expect(points).toEqual([MIDDLE, MIDDLE]);
  });

  test.skipIf(!canCreateTouch())('can be a tap', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);
    const { element } = viewport;
    const taps: number[] = [];

    element.addEventListener(Enums.Events.TOUCH_TAP, () =>
      taps.push(shownImage(viewport))
    );
    for (const type of ['touchstart', 'touchend']) {
      const { left, top } = element.getBoundingClientRect();
      const touch = new Touch({
        identifier: 1,
        target: element,
        clientX: left + 96,
        clientY: top + 96,
        pageX: left + 96,
        pageY: top + 96,
      });

      element.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          touches: type === 'touchstart' ? [touch] : [],
          targetTouches: type === 'touchstart' ? [touch] : [],
          changedTouches: [touch],
        })
      );
    }
    expect(taps).toEqual([]);
    void viewport.scroll(1);
    await wait(DELIVERED);

    expect(taps).toEqual([8]);
  });

  test('stays with its tool when the application takes another one', async () => {
    const { viewport, group } = await open('stack', BrushTool.toolName);
    const bindings = [{ mouseButton: 1 }];

    await click(viewport);
    group.setToolPassive(BrushTool.toolName);
    group.setToolActive(ProbeTool.toolName, { bindings });
    await wait(DELIVERED);
    expect(painted()).toEqual(['8: 1']);
    expect(probes()).toEqual([]);

    await click(viewport);
    ToolGroupManager.destroyToolGroup(GROUP);
    useTool(BrushTool.toolName, [viewport], 'next group');
    history.clear();
    await wait(DELIVERED);
    expect(probes()).toEqual([stack.imageIds[8]]);
    expect(history.canUndo).toBe(false);
  });

  test('paints nothing on the image that comes in place of its own', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);
    const events = countEvents(viewport);

    // Image 9 is on its way, and the user still sees image 8.
    stack.hold(9);
    const shown = viewport.setImageIdIndex(9);

    await wait(50);
    expect(shownImage(viewport)).toBe(8);
    await click(viewport);
    stack.release(9);
    await shown;
    await wait(DELIVERED);

    expect(shownImage(viewport)).toBe(9);
    expect(painted()).toEqual([]);
    expect(events).toEqual([]);
    expect(history.canUndo).toBe(false);

    await click(viewport);
    await wait(DELIVERED);
    expect(painted()).toEqual(['9: 1']);
  });

  test('fails no batch that moves the pane, and paints nothing then', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);
    const segment = segmentation.get('mask').segment(2);

    await click(viewport);
    expect(
      batch(() => {
        segment.lock();
        void viewport.scroll(1);
      })
    ).toEqual({ ok: true, changed: true });
    await wait(DELIVERED);

    expect(segment.isLocked).toBe(true);
    expect(shownImage(viewport)).toBe(9);
    expect(painted()).toEqual([]);
    // The lock is the only step.
    expect(history.undo()).toBe(true);
    expect(segment.isLocked).toBe(false);
    expect(history.canUndo).toBe(false);
  });

  test('goes with a pane that closes', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);

    await click(viewport);
    engine.disableElement(viewport.id);
    await wait(DELIVERED);

    expect(painted()).toEqual([]);
    expect(history.canUndo).toBe(false);
  });
});

describe('A double click', () => {
  test('is one event, and paints nothing', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);
    const events = countEvents(viewport);

    await click(viewport);
    await wait(60);
    await click(viewport, 2);
    press(viewport, MIDDLE, { detail: 2, type: 'dblclick' });
    await wait(DELIVERED);

    expect(events).toEqual([MOUSE_DOUBLE_CLICK]);
    expect(painted()).toEqual([]);
  });

  test('stays one when nothing changes for its pane', async () => {
    const { viewport, group } = await open('stack', BrushTool.toolName);
    const neighbour = createPane('neighbour');

    await neighbour.setDisplaySets({ displaySetId: 'ct' });
    group.addViewport('neighbour', engine.id);
    addTool(ReferenceLinesTool);
    group.addTool(ReferenceLinesTool.toolName, { sourceViewportId: 'pane' });
    group.setToolEnabled(ReferenceLinesTool.toolName);
    await wait(100);

    const events = countEvents(viewport);

    await click(viewport);
    // What an application does again on each click, and another pane that plays.
    void viewport.setImageIdIndex(8);
    viewport.setPan(viewport.getPan());
    segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
    context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
    group.setToolActive(BrushTool.toolName, { bindings: [{ mouseButton: 1 }] });
    group.setToolConfiguration(BrushTool.toolName, {});
    // This tool draws, and takes no click.
    group.setToolConfiguration(ReferenceLinesTool.toolName, {
      sourceViewportId: 'neighbour',
    });
    void neighbour.scroll(1);
    await wait(60);
    void neighbour.scroll(1);
    await click(viewport, 2);
    press(viewport, MIDDLE, { detail: 2, type: 'dblclick' });
    await wait(DELIVERED);

    expect(events).toEqual([MOUSE_DOUBLE_CLICK]);
    expect(painted()).toEqual([]);
  });

  test('is two clicks when the pane moves on between them', async () => {
    const { viewport } = await open('stack', BrushTool.toolName);
    const events = countEvents(viewport);

    await click(viewport);
    void viewport.scroll(1);
    await wait(60);
    await click(viewport, 2);
    press(viewport, MIDDLE, { detail: 2, type: 'dblclick' });
    await wait(DELIVERED);

    expect(events).toEqual([MOUSE_DOWN, MOUSE_CLICK, MOUSE_DOWN, MOUSE_CLICK]);
    expect(painted()).toEqual(['8: 1', '9: 1']);
  });
});

test('A button that is still down paints only what the pane shows then', async () => {
  const { viewport } = await open('stack', BrushTool.toolName);

  press(viewport, MIDDLE);
  await wait(50);
  void viewport.scroll(1);
  await wait(DELIVERED);
  // The press alone ends nothing.
  expect(history.canUndo).toBe(false);

  press(viewport, [130, 96], { type: 'mousemove' });
  await wait(50);
  press(viewport, [130, 96], { type: 'mouseup' });
  await wait(DELIVERED);

  expect(painted()).toEqual(['9: 1']);
  expect(history.undo()).toBe(true);
  expect(history.canUndo).toBe(false);
});

test('A button that is still down sets a probe in the slice that shows then', async () => {
  const { viewport } = await open('volume', ProbeTool.toolName);

  press(viewport, MIDDLE);
  await wait(50);
  void viewport.scroll(1);
  await wait(DELIVERED);
  press(viewport, MIDDLE, { type: 'mouseup' });
  await wait(100);

  const [probe] = annotation.state.getAllAnnotations();
  const world = viewport.canvasToWorld(MIDDLE);

  expect(probes()).toEqual([viewport.getCurrentImageId()]);
  probe.data.handles.points[0].forEach((value, axis) =>
    expect(value).toBeCloseTo(world[axis], 3)
  );
});

describe.each(['shared', 'pinned'] as const)(
  'A click on a phase of a 4D series, %s',
  (phases) => {
    const open4D = async () => {
      study = createStudy(undefined, undefined, 8);
      const { displaySetId, imageIds } = study;
      const viewport = createPane('4D');

      await viewport.setDisplaySets({
        displaySetId,
        options: { orientation: AXIAL, renderBackend: 'cpu' },
      });
      masks = addMask(imageIds);
      context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
      useTool(BrushTool.toolName, [viewport]);

      const volume = study.volume as unknown as Types.IDynamicImageVolume;
      const show = (phase: number) => {
        if (phases === 'shared') volume.dimensionGroupNumber = phase;
        else viewport.setViewState({ dimensionGroupNumber: phase });
      };

      show(3);
      await wait(200);
      history.clear();

      const perPhase = imageIds.length / volume.numDimensionGroups;
      const paintedPhases = () =>
        painted().map((text) => Math.floor(parseInt(text) / perPhase) + 1);

      return { viewport, show, paintedPhases };
    };

    test('paints that phase, also when the next one shows', async () => {
      const { viewport, show, paintedPhases } = await open4D();

      await click(viewport);
      // A player of the application.
      for (let phase = 4; phase < 9; phase++) {
        show(phase);
        await wait(30);
      }
      await wait(DELIVERED);

      expect(paintedPhases()).toEqual([3]);
      expect(history.undo()).toBe(true);
      expect(history.canUndo).toBe(false);
      expect(paintedPhases()).toEqual([]);
    });

    test('and a double click there paints nothing', async () => {
      const { viewport, paintedPhases } = await open4D();
      const events = countEvents(viewport);

      await click(viewport);
      await wait(60);
      await click(viewport, 2);
      press(viewport, MIDDLE, { detail: 2, type: 'dblclick' });
      await wait(DELIVERED);

      expect(events).toEqual([MOUSE_DOUBLE_CLICK]);
      expect(paintedPhases()).toEqual([]);
    });
  }
);

test('A pane on a phase of its own keeps a double click while the shared phase plays', async () => {
  study = createStudy(undefined, undefined, 8);
  const viewport = createPane('4D');

  await viewport.setDisplaySets({
    displaySetId: study.displaySetId,
    options: { orientation: AXIAL, renderBackend: 'cpu' },
  });
  viewport.setViewState({ dimensionGroupNumber: 3 });
  masks = addMask(study.imageIds);
  context.forViewport(viewport).configure({ activeSegmentationId: 'mask' });
  useTool(BrushTool.toolName, [viewport]);
  await wait(200);

  const events = countEvents(viewport);
  const volume = study.volume as unknown as Types.IDynamicImageVolume;

  await click(viewport);
  volume.dimensionGroupNumber = 5;
  await wait(60);
  volume.dimensionGroupNumber = 6;
  await click(viewport, 2);
  press(viewport, MIDDLE, { detail: 2, type: 'dblclick' });
  await wait(DELIVERED);

  expect(events).toEqual([MOUSE_DOUBLE_CLICK]);
  expect(painted()).toEqual([]);
});

test('A click on the GPU paints the image under it before a scroll from code', async () => {
  const { viewport } = await open('volume', BrushTool.toolName, 'gpu');
  const image = shownImage(viewport);

  await click(viewport);
  void viewport.scroll(1);
  await wait(DELIVERED);

  expect(painted()).toEqual([`${image}: 1`]);
});
