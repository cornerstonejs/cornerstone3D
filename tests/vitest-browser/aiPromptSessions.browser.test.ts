// The markers of the AI package with several masks and time points, and results
// that arrive after something else has changed. `aiPrompts` has the gestures.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  utilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  context,
  destroy,
  Enums as ToolEnums,
  init,
  segmentation,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import { MarkerIncludeTool } from '@cornerstonejs/ai';
import { getToolCandidates } from '../../packages/tools/src/stateManagement/annotation/toolAnnotations';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { mouseClick, mouseMove } from './harness/tools';
import { SquareModel } from './harness/squareModel';

type Point = [number, number];
const { MouseBindings, SegmentationRepresentations } = ToolEnums;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const INCLUDE = MarkerIncludeTool.toolName;
const SIZE = 256;
const MASK = 'mask';
const OTHER = 'other';
/** Three places whose squares do not meet. */
const A: Point = [84, 84];
const B: Point = [188, 84];
const C: Point = [84, 188];

let engine: RenderingEngine;
let ai: SquareModel;
let elements: HTMLDivElement[] = [];
let study: ReturnType<typeof createStudy> | undefined;

beforeEach(() => {
  coreInit();
  init();
  history.clear();
});

afterEach(() => {
  ai?.release();
  for (const viewport of engine.getViewports())
    ai?.disconnectViewport(viewport);
  ToolGroupManager.destroy();
  annotation.state.removeAllAnnotations();
  engine.destroy();
  cache.purgeCache();
  study?.dispose();
  study = undefined;
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(displaySetId: string, imageIds: string[]) {
  engine = new RenderingEngine('ai');
  const group = ToolGroupManager.createToolGroup('ai');
  addTool(MarkerIncludeTool);
  group.addTool(INCLUDE);
  group.setToolActive(INCLUDE, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
  const element = document.createElement('div');
  element.style.cssText = `width:${SIZE}px;height:${SIZE}px;position:absolute;left:0;top:0`;
  document.body.append(element);
  elements.push(element);
  engine.enableElement({
    viewportId: 'pane',
    type: Enums.ViewportType.PLANAR,
    element,
  });
  const viewport = engine.getViewport<PlanarViewport>('pane');
  await viewport.setDisplaySets({ displaySetId });
  group.addViewport('pane', 'ai');

  const images: Record<string, string[]> = {};
  const newImages = () =>
    imageLoader
      .createAndCacheDerivedLabelmapImages(imageIds)
      .map(({ imageId }) => imageId);
  const labelmap = (id: string) => {
    images[id] = newImages();
    return { imageIds: images[id], referencedImageIds: imageIds };
  };
  segmentation.addSegmentations(
    [MASK, OTHER].map((segmentationId) => ({
      segmentationId,
      segments: { 1: {}, 2: {} },
      activeSegmentIndex: 1,
      representation: {
        type: SegmentationRepresentations.Labelmap,
        data: labelmap(segmentationId),
      },
    }))
  );
  const select = (activeSegmentationId: string) =>
    context.forViewport(viewport).configure({ activeSegmentationId });
  select(MASK);

  /** The model has seen the image on display. */
  const encoded = async (change: () => unknown) => {
    const { encoded } = ai;
    await change();
    viewport.render();
    await expect.poll(() => ai.encoded).toBeGreaterThan(encoded);
    await wait(50);
  };
  const phase = (dimensionGroupNumber: number) =>
    encoded(() => viewport.setViewState({ dimensionGroupNumber }));
  const slice = (index: number) =>
    encoded(() => viewport.setImageIdIndex(index));
  ai = new SquareModel();
  ai.enabled = true;
  await ai.initModel();

  /** A click with the mouse. It gives a mask unless the model waits. */
  async function mark(point: Point) {
    const count = ai.requests.length + 1;
    mouseMove(element, point);
    mouseClick(element, point);
    await expect.poll(() => ai.requests.length).toBe(count);
    await wait(50);
  }
  const markers = () =>
    getToolCandidates(INCLUDE, element).map(({ data }) =>
      viewport.worldToCanvas(data.handles.points[0]).map(Math.round)
    );
  /** The stored voxels of a segment by image, on the layer that holds it. */
  const stored = (id = MASK, segmentIndex = 1) => {
    const { labelmaps, segmentBindings } =
      segmentation.state.getSegmentation(id).representationData.Labelmap;
    const { labelmapId, labelValue } = segmentBindings[segmentIndex];
    return Object.fromEntries(
      labelmaps[labelmapId].imageIds.flatMap((imageId, image) => {
        const pixels = cache.getImage(imageId).voxelManager.getScalarData();
        const count = Array.from(pixels).filter((v) => v === labelValue).length;
        return count ? [[image, count]] : [];
      })
    );
  };
  const segment = (index: number, id = MASK) =>
    segmentation.get(id).segment(index);
  const preview = () => segmentation.getPreview(viewport);
  return {
    viewport,
    labelmap,
    select,
    phase,
    slice,
    mark,
    markers,
    stored,
    segment,
    preview,
  };
}

/** A 4D series in a pane at time point 10. Its images start at 45. */
async function openPhases() {
  study = createStudy();
  const scene = await open(study.displaySetId, study.imageIds);
  scene.viewport.setViewState({ dimensionGroupNumber: 10 });
  scene.viewport.render();
  await wait(100);
  ai.initViewport(scene.viewport);
  await expect.poll(() => ai.encoded).toBe(1);
  history.clear();
  // Slice 2 is on display.
  return { ...scene, ten: 9 * 5 + 2, twenty: 19 * 5 + 2 };
}

/** Undo to the beginning and Redo to the end, with the scene at each step. */
function replay(state: () => unknown) {
  const back = [state()];
  while (history.undo()) back.unshift(state());
  const forth = [state()];
  while (history.redo()) forth.push(state());
  expect(forth).toEqual(back);
  return back;
}

describe('markers of two time points in one pane', () => {
  test('another time point neither shows them nor asks for a mask', async () => {
    const { viewport, phase, mark, markers, preview, stored, ten } =
      await openPhases();
    await mark(A);
    const circles = () =>
      viewport.element.querySelectorAll('.svg-layer circle').length;
    await expect.poll(circles).toBeGreaterThan(0);
    for (const n of [11, 12]) {
      await phase(n);
      expect(preview()).toBeUndefined();
      await expect.poll(circles).toBe(0);
    }
    expect(ai.requests).toHaveLength(1);
    await phase(10);
    expect([markers(), !!preview()]).toEqual([[A], true]);
    await expect.poll(circles).toBeGreaterThan(0);
    expect(preview().accept()).toBe(true);
    expect(Object.keys(stored())).toEqual([`${ten}`]);
    // The mask and its acceptance.
    expect(replay(() => [markers(), stored()])).toHaveLength(3);
  });

  test('each keeps its mask, its markers, its steps and its overwrite mode', async () => {
    const scene = await openPhases();
    const { viewport, phase, mark, markers, preview, stored, ten, twenty } =
      scene;
    await segmentation.modifySegment(
      scene.segment(2),
      'set',
      ({ mask }) => mask.fill(1),
      { viewport }
    );
    await phase(20);
    await segmentation.modifySegment(
      scene.segment(2),
      'set',
      ({ mask }) => mask.fill(1),
      { viewport }
    );
    await phase(10);
    const full = stored(MASK, 2)[ten];
    expect(stored(MASK, 2)[twenty]).toBe(full);
    history.clear();

    segmentation.setOverwriteMode('none');
    await mark(A);
    segmentation.setOverwriteMode('all');
    await phase(20);
    await mark(B);
    expect(ai.requests).toEqual([[1], [1]]);
    await phase(10);
    await mark(C);
    // The second marker of this time point corrects its first mask.
    expect(ai.requests[2]).toEqual([1, 1]);
    expect(preview().accept()).toBe(true);
    expect(markers()).toEqual([B]);
    const { [ten]: first } = stored();
    expect([stored(), stored(MASK, 2)[ten]]).toEqual([{ [ten]: first }, full]);
    await phase(20);
    expect(preview().accept()).toBe(true);
    const { [twenty]: second } = stored();
    expect(first).toBe(2 * second);
    expect(stored(MASK, 2)).toEqual(
      expect.objectContaining({ [ten]: full, [twenty]: full - second })
    );

    const seen = replay(() => [markers().sort(), stored()]);
    const both = { [ten]: first, [twenty]: second };
    expect(seen).toEqual([
      [[], {}],
      [[A], {}],
      [[A, B].sort(), {}],
      [[A, B, C].sort(), {}],
      [[B], { [ten]: first }],
      [[], both],
    ]);
    expect(ai.requests).toHaveLength(3);
  });
});

describe('markers of two masks in one pane', () => {
  test('selecting another mask gives it nothing, and each keeps its own', async () => {
    const { select, slice, mark, markers, preview, stored, ten } =
      await openPhases();
    await mark(A);
    select(OTHER);
    await slice(3);
    await slice(2);
    expect([ai.requests.length, preview()]).toEqual([1, undefined]);
    await mark(B);
    expect(ai.requests).toEqual([[1], [1]]);
    expect(preview().accept()).toBe(true);
    expect(markers()).toEqual([A]);
    select(MASK);
    await mark(C);
    expect(ai.requests[2]).toEqual([1, 1]);
    expect(preview().accept()).toBe(true);
    const { [ten]: square } = stored(OTHER);
    expect(stored()).toEqual({ [ten]: 2 * square });
    expect(
      replay(() => [markers().sort(), stored(), stored(OTHER)])
    ).toHaveLength(6);
  });

  test('a decision about one leaves the running request of the other', async () => {
    const { select, mark, markers, preview, stored, ten } = await openPhases();
    await mark(A);
    select(OTHER);
    ai.hold();
    await mark(B);
    select(MASK);
    expect(preview().accept()).toBe(true);
    expect(markers()).toEqual([B]);
    // The result arrives while the user works on the first mask.
    ai.release();
    await wait(200);
    expect(preview()).toBeUndefined();
    select(OTHER);
    expect(preview().accept()).toBe(true);
    expect(ai.requests).toHaveLength(2);
    expect([markers(), stored(OTHER)]).toEqual([[], stored()]);
    expect(Object.keys(stored())).toEqual([`${ten}`]);
  });
});

// The tools hold a click back, since it can be the first half of a double click.
describe('a marker belongs to what was there at its click, not 60 ms later', () => {
  async function markBefore(
    scene: Awaited<ReturnType<typeof openPhases>>,
    change: () => unknown
  ) {
    mouseMove(scene.viewport.element, A);
    mouseClick(scene.viewport.element, A);
    await wait(60);
    expect(ai.requests).toEqual([]);
    await change();
    // The view changed during the calculation, so the model can run once more.
    await expect.poll(() => ai.requests.length).toBeGreaterThan(0);
    await wait(500);
  }

  /** The mask and its acceptance, and nothing anywhere else. */
  async function acceptOn(
    { markers, preview, stored }: Awaited<ReturnType<typeof openPhases>>,
    image: number
  ) {
    await expect.poll(() => !!preview()).toBe(true);
    expect(markers()).toEqual([A]);
    expect(new Set(ai.requests.map(String))).toEqual(new Set(['1']));
    expect(preview().accept()).toBe(true);
    expect(Object.keys(stored())).toEqual([`${image}`]);
    expect(stored(OTHER)).toEqual({});
    expect(replay(() => [markers(), stored()])).toEqual([
      [[], {}],
      [[A], {}],
      [[], stored()],
    ]);
  }

  test('another time point', async () => {
    const scene = await openPhases();
    await markBefore(scene, () =>
      scene.viewport.setViewState({ dimensionGroupNumber: 20 })
    );
    expect(scene.preview()).toBeUndefined();
    await scene.phase(10);
    await acceptOn(scene, scene.ten);
  });

  test('another slice', async () => {
    const scene = await openPhases();
    await markBefore(scene, () => scene.viewport.setImageIdIndex(3));
    await scene.slice(2);
    await acceptOn(scene, scene.ten);
  });

  test('another mask', async () => {
    const scene = await openPhases();
    await markBefore(scene, () => scene.select(OTHER));
    expect(scene.preview()).toBeUndefined();
    scene.select(MASK);
    await acceptOn(scene, scene.ten);
  });
});

describe('a late result', () => {
  test('is asked for again when a stored edit refused it', async () => {
    const { viewport, segment, mark, markers, preview, stored, ten } =
      await openPhases();
    ai.hold();
    await mark(A);
    for (const index of [1, 2])
      await segmentation.modifySegment(
        segment(index),
        'add',
        ({ mask }) => mask.fill(1, 0, 10),
        { viewport }
      );
    const edited = stored(MASK, 2);
    ai.release();
    await expect.poll(() => preview().accept()).toBe(true);
    expect(ai.requests).toHaveLength(2);
    expect(stored()[ten]).toBeGreaterThan(80);
    expect(stored(MASK, 2)).toEqual(edited);
    // Two edits, the mask and its acceptance.
    expect(replay(() => [markers(), stored()])).toHaveLength(5);
  });

  test('waits for a lock to go', async () => {
    const { segment, mark, preview } = await openPhases();
    ai.hold();
    await mark(A);
    segment(1).lock();
    ai.release();
    await wait(200);
    expect(preview().accept()).toBe(false);
    expect([ai.requests.length, history.canRedo]).toEqual([1, false]);
    segment(1).unlock();
    await expect.poll(() => preview().accept()).toBe(true);
    expect(ai.requests).toHaveLength(2);
  });

  test('never comes after one Escape, and the marker goes with it', async () => {
    const { viewport, mark, markers, preview } = await openPhases();
    await mark(A);
    ai.hold();
    await mark(B);
    expect(markers()).toEqual([A, B]);
    expect(context.forViewport(viewport).cancel()).toBe(true);
    expect([markers(), !!preview()]).toEqual([[A], true]);
    ai.release();
    await wait(200);
    expect(ai.requests).toHaveLength(2);
    expect(replay(() => [markers(), !!preview()])).toEqual([
      [[], false],
      [[A], true],
    ]);
  });

  test('goes into the images that the mask has by then', async () => {
    const { labelmap, mark, preview, stored, ten } = await openPhases();
    ai.hold();
    await mark(A);
    segmentation.updateSegmentations([
      {
        segmentationId: MASK,
        payload: { representationData: { Labelmap: labelmap(MASK) } },
      },
    ]);
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      MASK
    );
    ai.release();
    await expect.poll(() => preview()?.accept()).toBe(true);
    await mark(B);
    expect(preview().accept()).toBe(true);
    expect(Object.keys(stored())).toEqual([`${ten}`]);
  });
});

test('a marker marks its own image in a stack that no volume can hold', async () => {
  // All images are at one position.
  const imageIds = [0, 1, 2].map((n) => `flat:${n}`);
  imageIds.forEach((imageId, n) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Uint8Array(32 * 32).fill(40 * n + 40),
      dimensions: [32, 32],
      spacing: [1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'flat',
    })
  );
  displaySetRegistry.add('flat', { imageIds });
  const { viewport, segment, mark, markers, preview, stored, slice } =
    await open('flat', imageIds);
  ai.initViewport(viewport);
  await expect.poll(() => ai.encoded).toBe(1);
  history.clear();
  await mark(A);
  await slice(1);
  // The session goes on with its segment and its overwrite mode.
  segmentation.segmentIndex.setActiveSegmentIndex(MASK, 2);
  segmentation.setOverwriteMode('none');
  await mark(B);
  expect(segment(1)).toBeDefined();
  expect(preview().accept()).toBe(true);
  expect(Object.keys(stored())).toEqual(['1']);
  expect(stored(MASK, 2)).toEqual({});
  expect(replay(() => [markers(), stored()])).toHaveLength(4);
});
