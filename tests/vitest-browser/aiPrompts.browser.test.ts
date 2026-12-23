// Markers and boxes for the AI package, placed with a real mouse. A small model
// takes the place of SAM, see `harness/squareModel.ts`.
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  utilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  AdvancedMagnifyTool,
  annotation,
  context,
  destroy,
  display,
  DragProbeTool,
  Enums as ToolEnums,
  EraserTool,
  hotkeys,
  init,
  LabelMapEditWithContourTool,
  ProbeTool,
  RectangleROITool,
  segmentation,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  BoxPromptTool,
  MarkerExcludeTool,
  MarkerIncludeTool,
} from '@cornerstonejs/ai';
import { getToolCandidates } from '../../packages/tools/src/stateManagement/annotation/toolAnnotations';
import { registerHeldImageStack, type HeldImageStack } from './harness';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseClick,
  mouseMove,
} from './harness/tools';
import { SquareModel } from './harness/squareModel';

type Point = [number, number];
const { Events, MouseBindings, SegmentationRepresentations } = ToolEnums;
const { state } = annotation;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const SIZE = 256;
const MASK = 'mask';
const INCLUDE = MarkerIncludeTool.toolName;
const EXCLUDE = MarkerExcludeTool.toolName;
const BOX = BoxPromptTool.toolName;
const PROMPTS = [INCLUDE, EXCLUDE, BOX];
// The middle of voxels 10 and 23.
const A: Point = [84, 84];
const B: Point = [188, 84];

let stack: HeldImageStack;
let engine: RenderingEngine;
let ai: SquareModel;
let elements: HTMLDivElement[] = [];
let disposers: (() => void)[] = [];

beforeEach(() => {
  coreInit();
  init();
  history.clear();
});

afterEach(() => {
  ai?.release();
  for (const viewport of engine.getViewports())
    ai?.disconnectViewport(viewport);
  disposers.forEach((dispose) => dispose());
  disposers = [];
  ToolGroupManager.destroy();
  state.removeAllAnnotations();
  engine.destroy();
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A click only counts once it can no longer become a double click. */
const afterClick = () => wait(550);

async function open(options = {}, segments: number[] = []) {
  stack = registerHeldImageStack({
    name: 'ai',
    value: (slice, column) => 20 * slice + 2 * column,
  });
  displaySetRegistry.add('ai', { imageIds: stack.imageIds });
  engine = new RenderingEngine('ai');
  const group = ToolGroupManager.createToolGroup('ai');
  const tools = [
    MarkerIncludeTool,
    MarkerExcludeTool,
    BoxPromptTool,
    ProbeTool,
    RectangleROITool,
    AdvancedMagnifyTool,
    DragProbeTool,
    EraserTool,
    LabelMapEditWithContourTool,
  ];
  for (const tool of tools) {
    addTool(tool);
    group.addTool(tool.toolName);
  }
  group.setToolConfiguration(AdvancedMagnifyTool.toolName, {
    magnifyingGlass: {
      radius: 30,
      zoomFactor: 2,
      zoomFactorList: [2],
      autoPan: { enabled: true, padding: 10 },
    },
  });
  let active: string;
  const use = (toolName: string) => {
    if (active) group.setToolPassive(active, { removeAllBindings: true });
    active = toolName;
    group.setToolActive(toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
  };

  async function pane(viewportId: string) {
    const element = document.createElement('div');
    element.style.cssText = `width:${SIZE}px;height:${SIZE}px;position:absolute;left:0;top:${
      elements.length * SIZE
    }px`;
    document.body.append(element);
    elements.push(element);
    engine.enableElement({
      viewportId,
      type: Enums.ViewportType.PLANAR,
      element,
    });
    const viewport = engine.getViewport<PlanarViewport>(viewportId);
    await viewport.setDisplaySets({ displaySetId: 'ai' });
    group.addViewport(viewportId, 'ai');
    return viewport;
  }
  const viewport = await pane('pane');
  const { element } = viewport;
  const masks = await imageLoader.createAndCacheDerivedLabelmapImages(
    stack.imageIds
  );
  segmentation.addSegmentations([
    {
      segmentationId: MASK,
      representation: {
        type: SegmentationRepresentations.Labelmap,
        data: { imageIds: masks.map(({ imageId }) => imageId) },
      },
      ...(segments.length && {
        segments: Object.fromEntries(
          segments.map((index) => [index, { label: `Segment ${index}` }])
        ),
      }),
    },
  ]);
  ai = new SquareModel(options);
  ai.enabled = true;
  await ai.initModel();
  ai.initViewport(viewport);
  await expect.poll(() => ai.encoded).toBe(1);

  /** The markers of a pane, on any slice: the tool and the voxel. */
  const markers = (view = viewport) =>
    PROMPTS.flatMap((toolName) =>
      getToolCandidates(toolName, view.element).map(({ data }) => [
        toolName,
        ...data.handles.points[0].map(Math.round),
      ])
    );
  /** The number of stored voxels of each slice that has any. */
  const stored = () =>
    Object.fromEntries(
      masks.flatMap(({ imageId }, slice) => {
        const pixels = cache.getImage(imageId).voxelManager.getScalarData();
        const count = Array.from(pixels).filter(Boolean).length;
        return count ? [[slice, count]] : [];
      })
    );
  /** The number of stored voxels of a segment, on the layer that holds it. */
  const voxelsOf = (segmentIndex: number) => {
    const { labelmaps, segmentBindings } =
      segmentation.state.getSegmentation(MASK).representationData.Labelmap;
    const binding = segmentBindings[segmentIndex];
    if (!binding) return 0;
    return labelmaps[binding.labelmapId].imageIds
      .flatMap((id) =>
        Array.from(cache.getImage(id).voxelManager.getScalarData())
      )
      .filter((value) => value === binding.labelValue).length;
  };
  const preview = () => segmentation.getPreview(viewport);
  const requests = (count: number) =>
    expect.poll(() => ai.requests.length, { timeout: 10000 }).toBe(count);
  /** A click that gives a mask. The next step starts when it is shown. */
  async function mark(point: Point, view = viewport) {
    const count = ai.requests.length + 1;
    mouseMove(view.element, point);
    mouseClick(view.element, point);
    await requests(count);
    await wait(50);
  }
  const scroll = async (slice: number) => {
    const encoded = ai.encoded;
    await viewport.setImageIdIndex(slice);
    await expect.poll(() => ai.encoded).toBeGreaterThan(encoded);
    await wait(50);
  };
  /** How many steps Undo can take back. The scene is the same afterwards. */
  const steps = () => {
    let count = 0;
    while (history.undo()) count++;
    if (count) history.redo(count);
    return count;
  };
  return {
    viewport,
    element,
    group,
    use,
    pane,
    markers,
    stored,
    voxelsOf,
    preview,
    requests,
    mark,
    scroll,
    steps,
  };
}

function record(...types: string[]) {
  const seen: string[] = [];
  for (const type of types) {
    const listener = ({ detail }: CustomEvent) =>
      seen.push(
        `${type.split('_').at(-1)} ${detail.annotation.metadata.toolName}`
      );
    eventTarget.addEventListener(type, listener);
    disposers.push(() => eventTarget.removeEventListener(type, listener));
  }
  return seen;
}

describe('a prompt from the mouse', () => {
  test.each([
    ['a click', INCLUDE, [1], [10, 10]],
    ['a drag', INCLUDE, [1], [23, 10]],
    ['a box', BOX, [2, 3], [10, 10]],
  ] as const)(
    '%s gives one mask, one step and no finding',
    async (kind, toolName, labels, [x, y]) => {
      const { element, use, markers, stored, preview, requests } = await open();
      disposers.push(hotkeys.bind(element));
      const seen = record(Events.ANNOTATION_ADDED, Events.ANNOTATION_COMPLETED);
      use(toolName);
      const position = { x: A[0], y: A[1] };
      if (kind === 'a click') await userEvent.click(element, { position });
      else
        await userEvent.dragAndDrop(element, element, {
          sourcePosition: position,
          targetPosition: { x: B[0], y: kind === 'a box' ? B[0] : B[1] },
        });
      await requests(1);
      expect(ai.requests).toEqual([[...labels]]);
      expect(seen).toEqual([`ADDED ${toolName}`, `COMPLETED ${toolName}`]);
      const placed = [[toolName, x, y, 0]];
      expect(markers()).toEqual(placed);
      expect(state.getAllAnnotations()).toEqual([]);
      expect(state.getAnnotations({ toolName })).toEqual([]);
      await expect.poll(() => !!preview()).toBe(true);
      expect(stored()).toEqual({});

      // The mask with its marker is the only step.
      expect(history.undo()).toBe(true);
      expect([markers(), !!preview()]).toEqual([[], false]);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect([markers(), !!preview()]).toEqual([placed, true]);

      element.tabIndex = 0;
      element.focus();
      await userEvent.keyboard('{Enter}');
      await expect.poll(() => markers()).toEqual([]);
      const { 0: count, ...others } = stored();
      expect(count).toBeGreaterThan(40);
      expect(others).toEqual({});
      expect(preview()).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect([markers(), !!preview(), stored()]).toEqual([placed, true, {}]);
      await userEvent.keyboard('{Escape}');
      await expect.poll(() => markers()).toEqual([]);
      expect(preview()).toBeUndefined();
      expect(history.undo()).toBe(true);
      expect([markers(), !!preview()]).toEqual([placed, true]);
      // None of this asked the model again.
      await wait(300);
      expect(ai.requests).toHaveLength(1);
    },
    30000
  );

  test('two clicks draw one box, and only the finished box is a prompt', async () => {
    const { element, use, markers, preview, requests, steps } = await open();
    use(BOX);
    mouseClick(element, A);
    await afterClick();
    mouseMove(element, [120, 120]);
    await wait(300);
    expect(ai.requests).toEqual([]);
    expect(preview()).toBeUndefined();
    mouseMove(element, [188, 188]);
    mouseClick(element, [188, 188]);
    await requests(1);
    await wait(50);
    expect(ai.requests).toEqual([[2, 3]]);
    expect(markers()).toEqual([[BOX, 10, 10, 0]]);
    expect(steps()).toBe(1);
  }, 20000);

  test('moving a marker is one step, and Undo puts it back', async () => {
    const { element, use, markers, requests, mark, steps } = await open();
    use(INCLUDE);
    await mark(A);
    await userEvent.dragAndDrop(element, element, {
      sourcePosition: { x: A[0], y: A[1] },
      targetPosition: { x: B[0], y: B[1] },
    });
    await requests(2);
    await wait(50);
    expect(markers()).toEqual([[INCLUDE, 23, 10, 0]]);
    expect(steps()).toBe(2);
    history.undo();
    expect(markers()).toEqual([[INCLUDE, 10, 10, 0]]);
  }, 20000);

  test('an exclude marker corrects the mask', async () => {
    const { use, markers, stored, preview, mark, steps } = await open();
    use(INCLUDE);
    await mark(A);
    preview().accept();
    const { 0: whole } = stored();
    history.undo();
    use(EXCLUDE);
    await mark([116, 84]);
    expect(ai.requests).toEqual([[1], [1, 0]]);
    expect(markers()).toHaveLength(2);
    expect(steps()).toBe(2);
    preview().accept();
    expect(stored()[0]).toBeGreaterThan(0);
    expect(stored()[0]).toBeLessThan(whole);
  }, 20000);
});

describe('an unfinished prompt', () => {
  type Scene = Awaited<ReturnType<typeof open>>;
  test.each<[string, (scene: Scene) => unknown]>([
    ['Escape', ({ viewport }) => context.forViewport(viewport).cancel()],
    ['Undo', () => history.undo()],
    ['another tool', ({ use }) => use(ProbeTool.toolName)],
    ['scrolling', ({ scroll }) => scroll(1)],
    [
      'its removal',
      ({ element }) => {
        const [{ annotationUID }] = getToolCandidates(BOX, element);
        state.removeAnnotation(annotationUID);
      },
    ],
  ])(
    'leaves nothing after %s',
    async (_, stop) => {
      const scene = await open();
      const { element, group, use, markers, preview, scroll } = scene;
      const seen = record(
        Events.ANNOTATION_COMPLETED,
        Events.ANNOTATION_REMOVED
      );
      use(BOX);
      mouseClick(element, A);
      await afterClick();
      mouseMove(element, [120, 120]);
      expect(markers()).toHaveLength(1);
      expect(history.canUndo).toBe(true);
      await stop(scene);
      expect(markers()).toEqual([]);
      expect(group.getToolInstance(BOX).editData).toBeNull();
      expect(seen).toEqual([`REMOVED ${BOX}`]);
      expect([history.canUndo, history.canRedo]).toEqual([false, false]);
      await wait(300);
      expect([ai.requests, preview()]).toEqual([[], undefined]);

      // The tool is ready for the next one.
      if (viewportSlice(scene)) await scroll(0);
      use(BOX);
      await userEvent.dragAndDrop(element, element, {
        sourcePosition: { x: A[0], y: A[1] },
        targetPosition: { x: 188, y: 188 },
      });
      await scene.requests(1);
      expect(markers()).toHaveLength(1);
    },
    20000
  );
  const viewportSlice = ({ viewport }: Scene) =>
    viewport.getCurrentImageIdIndex();

  test('keeps the mask that is on display when it is cancelled during a drag', async () => {
    const { viewport, element, use, markers, preview, mark, steps } =
      await open();
    use(INCLUDE);
    await mark(A);
    dispatchMouseDownOnElement(element, B, 1);
    dispatchMouseMoveOnDocument(element, [190, 100], 1);
    dispatchMouseMoveOnDocument(element, [200, 120], 1);
    expect(markers()).toHaveLength(2);
    expect(history.undo()).toBe(false);
    context.forViewport(viewport).cancel({ all: true });
    dispatchMouseUpOnDocument(element, [200, 120]);
    await wait(300);
    expect([markers(), !!preview()]).toEqual([[[INCLUDE, 10, 10, 0]], true]);
    expect(steps()).toBe(1);
    expect(ai.requests).toHaveLength(1);
  }, 20000);

  test('goes with its pane', async () => {
    const { element, use, pane } = await open();
    const seen = record(Events.ANNOTATION_REMOVED);
    await pane('other');
    use(BOX);
    mouseClick(element, A);
    await afterClick();
    engine.disableElement('pane');
    expect(seen).toEqual([`REMOVED ${BOX}`]);
    expect(history.canUndo).toBe(false);
  }, 20000);
});

describe('a request that still runs', () => {
  test('Undo takes the marker back, and the late mask never shows', async () => {
    const { use, markers, preview, mark, steps } = await open();
    use(INCLUDE);
    ai.hold();
    await mark(A);
    expect([markers().length, history.canUndo]).toEqual([1, true]);
    expect(history.undo()).toBe(true);
    ai.release();
    await wait(300);
    expect([markers(), preview(), history.canUndo]).toEqual([
      [],
      undefined,
      false,
    ]);
    await mark(A);
    ai.hold();
    await mark(B);
    expect(markers()).toHaveLength(2);
    expect(history.undo()).toBe(true);
    ai.release();
    await wait(300);
    expect([markers(), !!preview()]).toEqual([[[INCLUDE, 10, 10, 0]], true]);
    expect(steps()).toBe(1);
  }, 20000);
});

describe('markers on several slices', () => {
  test('scrolling decides about nothing', async () => {
    const { use, markers, stored, preview, mark, scroll, steps } = await open();
    use(INCLUDE);
    await mark(A);
    for (const slice of [1, 0, 2]) await scroll(slice);
    expect(ai.requests).toHaveLength(1);
    expect(markers()).toEqual([[INCLUDE, 10, 10, 0]]);
    expect(steps()).toBe(1);
    preview().accept();
    expect(Object.keys(stored())).toEqual(['0']);
    expect(markers()).toEqual([]);
  }, 20000);

  test('a marker on another slice replaces the mask and its markers, and Undo brings them back', async () => {
    const { use, markers, stored, preview, mark, scroll } = await open();
    use(INCLUDE);
    await mark(A);
    await scroll(1);
    await mark(B);
    expect(markers()).toEqual([[INCLUDE, 23, 10, 1]]);
    expect(history.undo()).toBe(true);
    expect(markers()).toEqual([[INCLUDE, 10, 10, 0]]);
    expect(history.undo()).toBe(true);
    expect([markers(), preview()]).toEqual([[], undefined]);
    expect(history.redo(2)).toBe(true);
    expect(markers()).toEqual([[INCLUDE, 23, 10, 1]]);
    preview().accept();
    expect(Object.keys(stored())).toEqual(['1']);
    expect(ai.requests).toHaveLength(2);
  }, 20000);

  test('Clear reaches the markers of a slice that is not on display', async () => {
    const { viewport, use, markers, mark, scroll } = await open();
    use(INCLUDE);
    await mark(A);
    await scroll(1);
    ai.clear(viewport);
    expect(markers()).toEqual([]);
    expect(history.undo()).toBe(true);
    expect(markers()).toEqual([[INCLUDE, 10, 10, 0]]);
  }, 20000);

  test('the next slice takes the markers along in one step', async () => {
    const { viewport, use, markers, stored, mark, requests } = await open();
    use(INCLUDE);
    await mark(A);
    expect(ai.interpolateScroll(viewport, 1)).toBe(true);
    await requests(2);
    await wait(50);
    const moved = [[INCLUDE, 10, 10, 1]];
    expect([markers(), Object.keys(stored())]).toEqual([moved, ['0']]);
    expect(history.undo()).toBe(true);
    expect(viewport.getCurrentImageIdIndex()).toBe(0);
    expect([markers(), stored()]).toEqual([[[INCLUDE, 10, 10, 0]], {}]);
    expect(history.redo()).toBe(true);
    expect([markers(), Object.keys(stored())]).toEqual([moved, ['0']]);
    await wait(300);
    expect(ai.requests).toHaveLength(2);
  }, 20000);
});

describe('markers leave with their mask', () => {
  test('when the segment is deleted, and come back with Undo', async () => {
    const { use, markers, preview, mark } = await open();
    use(INCLUDE);
    await mark(A);
    preview().accept();
    await mark(B);
    const placed = [[INCLUDE, 23, 10, 0]];
    expect(markers()).toEqual(placed);
    expect(segmentation.removeSegment(MASK, 1)).toBe(true);
    expect(markers()).toEqual([]);
    expect(history.undo()).toBe(true);
    expect([markers(), !!preview()]).toEqual([placed, true]);
    await wait(300);
    expect(ai.requests).toHaveLength(2);
  }, 20000);

  test.each([
    ['is unloaded', () => segmentation.removeSegmentation(MASK)],
    ['loses its collection', () => display.cancel({ collectionId: 'default' })],
  ])(
    'when the mask %s, also while the model runs',
    async (_, end) => {
      const { use, markers, preview, mark } = await open();
      use(INCLUDE);
      await mark(A);
      ai.hold();
      await mark(B);
      expect(markers()).toHaveLength(2);
      end();
      expect([markers(), preview()]).toEqual([[], undefined]);
      ai.release();
      await wait(300);
      expect([markers(), preview()]).toEqual([[], undefined]);
    },
    20000
  );

  test('when a marker in another pane replaces it', async () => {
    const { viewport, use, pane, markers, preview, mark, steps } = await open();
    const other = await pane('other');
    use(INCLUDE);
    await mark(A);
    const here = [[INCLUDE, 10, 10, 0]];
    expect([markers(), markers(other)]).toEqual([here, []]);
    // The other pane has no marker, which says nothing about this mask.
    ai.initViewport(other);
    await wait(300);
    expect([markers(), !!preview(), steps()]).toEqual([here, true, 1]);
    await mark(B, other);
    const there = [[INCLUDE, 23, 10, 0]];
    expect([markers(), markers(other)]).toEqual([[], there]);
    expect(history.undo()).toBe(true);
    expect([markers(), markers(other)]).toEqual([here, []]);
    expect(history.redo()).toBe(true);
    expect([markers(), markers(other)]).toEqual([[], there]);
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect([markers(), markers(other)]).toEqual([[], []]);
  }, 20000);

  test('and return when the pane of a newer request closes', async () => {
    const { use, pane, markers, preview, mark, steps } = await open();
    const other = await pane('other');
    use(INCLUDE);
    await mark(A);
    ai.initViewport(other);
    ai.hold();
    await mark(B, other);
    expect([markers(), markers(other)]).toEqual([[], [[INCLUDE, 23, 10, 0]]]);
    engine.disableElement('other');
    const here = [[INCLUDE, 10, 10, 0]];
    expect(markers()).toEqual(here);
    ai.release();
    await wait(300);
    expect([markers(), steps()]).toEqual([here, 1]);
    expect(preview().accept()).toBe(true);
    expect(markers()).toEqual([]);
  }, 20000);
});

describe('other segments under the mask', () => {
  const segment = (index: number) => segmentation.get(MASK).segment(index);

  /** Segment 2 covers the slice where the markers select segment 1. */
  async function openCovered() {
    const scene = await open({}, [1, 2]);
    await segmentation.modifySegment(
      segment(2),
      'set',
      ({ mask }) => mask.fill(1, 0, 32 * 32),
      { viewport: scene.viewport }
    );
    segmentation.segmentIndex.setActiveSegmentIndex(MASK, 1);
    history.clear();
    scene.use(INCLUDE);
    expect([scene.voxelsOf(1), scene.voxelsOf(2)]).toEqual([0, 1024]);
    return scene;
  }

  test('a running request and its session keep the overwrite mode', async () => {
    const { voxelsOf, preview, mark, steps } = await openCovered();
    const voxels = () => [voxelsOf(1), voxelsOf(2)];
    segmentation.setOverwriteMode('none');
    ai.hold();
    await mark(A);
    segmentation.setOverwriteMode('all');
    ai.release();
    await expect.poll(() => history.canUndo && !!preview()).toBe(true);
    await wait(100);
    await mark(B);
    expect(preview().accept()).toBe(true);
    const [first] = voxels();
    expect(first).toBeGreaterThan(80);
    expect(voxels()).toEqual([first, 1024]);

    // Accept ended the session, so the next marker follows the new mode.
    await mark([84, 188]);
    expect(segmentation.getOverwriteMode()).toBe('all');
    segmentation.setOverwriteMode('none');
    expect(preview().accept()).toBe(true);
    const [second, rest] = voxels();
    // The marker replaces nothing of segment 1 and takes its square from 2.
    expect(second).toBeGreaterThan(first);
    expect(rest).toBe(1024 - (second - first));

    // Undo and Redo do not depend on the mode of the moment.
    const count = steps();
    history.undo();
    expect(voxels()).toEqual([first, 1024]);
    history.redo();
    expect(voxels()).toEqual([second, rest]);
    expect(steps()).toBe(count);
  }, 30000);

  test('a locked segment keeps its voxels, and a locked target refuses Accept', async () => {
    const { voxelsOf, markers, preview, mark } = await openCovered();
    segment(2).lock();
    await mark(A);
    expect(preview().accept()).toBe(false);
    expect([markers().length, voxelsOf(1), voxelsOf(2)]).toEqual([1, 0, 1024]);
    segment(2).unlock();
    segment(1).lock();
    expect(preview().accept()).toBe(false);
    expect([markers().length, voxelsOf(1), voxelsOf(2)]).toEqual([1, 0, 1024]);
    segment(1).unlock();
    expect(preview().accept()).toBe(true);
    expect(markers()).toEqual([]);
    expect(voxelsOf(1)).toBeGreaterThan(40);
    expect(voxelsOf(1) + voxelsOf(2)).toBe(1024);
    expect(ai.requests).toHaveLength(1);
  }, 20000);

  test('a session stays with its segment when the user selects another one', async () => {
    const { voxelsOf, preview, mark } = await openCovered();
    await mark(A);
    segmentation.segmentIndex.setActiveSegmentIndex(MASK, 2);
    await mark(B);
    expect(preview().accept()).toBe(true);
    const first = voxelsOf(1);
    expect(first).toBeGreaterThan(80);
    // The next session belongs to the segment that is selected now.
    await mark(A);
    expect(preview().accept()).toBe(true);
    expect(voxelsOf(1)).toBeLessThan(first);
    expect(voxelsOf(1) + voxelsOf(2)).toBe(1024);
  }, 20000);
});

describe('findings and other tool state', () => {
  const list = () =>
    state.getAllAnnotations().map(({ metadata }) => metadata.toolName);

  test('stay apart from the markers', async () => {
    const { element, use, markers, mark, steps } = await open();
    use(ProbeTool.toolName);
    mouseClick(element, [30, 30]);
    await afterClick();
    use(RectangleROITool.toolName);
    await userEvent.dragAndDrop(element, element, {
      sourcePosition: { x: 30, y: 180 },
      targetPosition: { x: 70, y: 220 },
    });
    await wait(100);
    use(AdvancedMagnifyTool.toolName);
    // Away from the text boxes, which a click selects.
    mouseClick(element, [210, 40]);
    await afterClick();
    const glasses = () =>
      getToolCandidates(AdvancedMagnifyTool.toolName, element);
    expect(glasses()).toHaveLength(1);
    const findings = [ProbeTool.toolName, RectangleROITool.toolName];
    expect(list()).toEqual(findings);
    // Each finding is one step, and the glass is none.
    expect(steps()).toBe(2);

    use(INCLUDE);
    await mark(A);
    expect(ai.requests).toEqual([[1]]);
    expect(steps()).toBe(3);
    expect(list()).toEqual(findings);
    for (const toolName of [...PROMPTS, AdvancedMagnifyTool.toolName])
      expect(state.getAnnotations({ toolName })).toEqual([]);
    for (const toolName of findings)
      expect(state.getAnnotations({ toolName })).toHaveLength(1);
    const { records } = state.save();
    expect(records.map(({ metadata }) => metadata.toolName)).toEqual(findings);

    // A query for the markers removes nothing, and so does one for all.
    expect(state.removeAnnotations({ toolName: INCLUDE })).toBe(false);
    state.removeAnnotations({});
    expect([list(), markers().length, glasses().length]).toEqual([[], 1, 1]);
    // The eraser takes the glass, which a user placed, and no marker.
    use(EraserTool.toolName);
    mouseClick(element, A);
    await afterClick();
    expect(markers()).toHaveLength(1);
    state.removeAllAnnotations();
    expect([markers().length, glasses().length]).toEqual([1, 0]);
  }, 30000);

  test('a drag probe follows the pointer and leaves nothing', async () => {
    const { element, group, use } = await open();
    const { toolName } = DragProbeTool;
    use(toolName);
    const point = () =>
      group
        .getToolInstance(toolName)
        .editData?.annotation.data.handles.points[0].map(Math.round);
    dispatchMouseDownOnElement(element, A, 1);
    dispatchMouseMoveOnDocument(element, [100, 80], 1);
    dispatchMouseMoveOnDocument(element, B, 1);
    expect(point()).toEqual([23, 10, 0]);
    dispatchMouseUpOnDocument(element, B);
    expect(point()).toBeUndefined();
    expect([list(), history.canUndo]).toEqual([[], false]);
    await vi.waitFor(() =>
      expect(element.querySelector('.svg-layer circle')).toBeNull()
    );
  }, 20000);

  test('a trace on a mask leaves nothing when it is cancelled, and is one step when it is not', async () => {
    const { viewport, element, group, use, stored, steps } = await open();
    const { toolName } = LabelMapEditWithContourTool;
    const path: Point[] = [
      [150, 60],
      [150, 150],
      [60, 150],
      [60, 70],
    ];
    const draw = () => {
      dispatchMouseDownOnElement(element, [60, 60], 1);
      for (const point of path) dispatchMouseMoveOnDocument(element, point, 1);
    };
    use(toolName);
    draw();
    expect(getToolCandidates(toolName, element)).toHaveLength(1);
    expect(context.forViewport(viewport).cancel({ all: true })).toBe(true);
    expect(getToolCandidates(toolName, element)).toEqual([]);
    expect(group.getToolInstance(toolName).isDrawing).toBe(false);
    dispatchMouseUpOnDocument(element, [60, 60]);
    expect([stored(), history.canUndo]).toEqual([{}, false]);

    draw();
    dispatchMouseUpOnDocument(element, [60, 60]);
    await expect.poll(() => stored()[0] ?? 0).toBeGreaterThan(80);
    expect([steps(), list()]).toEqual([1, []]);
  }, 20000);

  test('a measurement that serves as a prompt stays a finding of the reader', async () => {
    const { use, preview, mark, scroll } = await open({
      promptAnnotationTypes: [ProbeTool.toolName],
    });
    use(ProbeTool.toolName);
    await mark(A);
    const [finding] = state.getAllAnnotations();
    expect(preview().accept()).toBe(true);
    expect(state.getAllAnnotations()).toEqual([finding]);
    expect(history.undo()).toBe(true);
    expect(state.getAllAnnotations()).toEqual([finding]);
    await scroll(1);
    await mark(B);
    expect(list()).toEqual([ProbeTool.toolName, ProbeTool.toolName]);
  }, 20000);
});
