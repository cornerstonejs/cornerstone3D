// The markers of the AI package with several masks and time points, results that
// arrive after something else has changed, and what Undo and Redo may ask for.
// `aiPrompts` has the gestures.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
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
  annotation,
  context,
  destroy,
  Enums as ToolEnums,
  init,
  ProbeTool,
  segmentation,
  SynchronizerManager,
  synchronizers,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import { MarkerIncludeTool } from '@cornerstonejs/ai';
import { getToolCandidates } from '../../packages/tools/src/stateManagement/annotation/toolAnnotations';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { renderAndWait } from './harness';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseClick,
  mouseMove,
} from './harness/tools';
import { SquareModel } from './harness/squareModel';
import { wait } from './harness/wait';

type Point = [number, number];
const { MouseBindings, SegmentationRepresentations } = ToolEnums;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const INCLUDE = MarkerIncludeTool.toolName;
const SIZE = 256;
const MASK = 'mask';
const OTHER = 'other';
/** Three places whose squares do not meet. */
const PROBE = ProbeTool.toolName;
const PROBE_OPTIONS = { promptAnnotationTypes: [PROBE] };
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
  SynchronizerManager.destroy();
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

async function open(
  displaySetId: string,
  imageIds: string[],
  options: ConstructorParameters<typeof SquareModel>[0] = {}
) {
  engine = new RenderingEngine('ai');
  const group = ToolGroupManager.createToolGroup('ai');
  for (const tool of [MarkerIncludeTool, ProbeTool]) {
    addTool(tool);
    group.addTool(tool.toolName);
  }
  const use = (toolName: string) => {
    for (const other of [INCLUDE, ProbeTool.toolName])
      group.setToolPassive(other, { removeAllBindings: true });
    group.setToolActive(toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
  };
  use(INCLUDE);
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
    await viewport.setDisplaySets({ displaySetId });
    group.addViewport(viewportId, engine.id);
    return viewport;
  }
  const viewport = await pane('pane');
  const { element } = viewport;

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
    await settled();
  };
  const phase = (dimensionGroupNumber: number) =>
    encoded(() => viewport.setViewState({ dimensionGroupNumber }));
  const slice = (index: number) =>
    encoded(() => viewport.setImageIdIndex(index));
  ai = new SquareModel(options);
  ai.enabled = true;
  await ai.initModel();

  /** A click with the mouse. It gives a mask unless the model waits. */
  async function mark(point: Point) {
    const count = ai.requests.length + 1;
    mouseMove(element, point);
    mouseClick(element, point);
    // It counts once it can no longer become a double click.
    await wait(450);
    await expect.poll(() => ai.requests.length).toBe(count);
    await wait(50);
  }
  /** A drag with the mouse, once it can no longer become a double click. */
  async function drag(from: Point, to: Point) {
    mouseMove(element, from);
    dispatchMouseDownOnElement(element, from, 1);
    await wait(450);
    dispatchMouseMoveOnDocument(element, to, 1);
    dispatchMouseUpOnDocument(element, to);
    await wait(300);
  }
  const markers = (toolName = INCLUDE) =>
    getToolCandidates(toolName, element).map(({ data }) =>
      viewport.worldToCanvas(data.handles.points[0]).map(Math.round)
    );
  /** The stored voxels of a segment by image, on the layer that holds it. */
  const stored = (id = MASK, segmentIndex = 1) => {
    const { labelmaps, segmentBindings } =
      segmentation.state.getSegmentation(id).representationData.Labelmap;
    if (!segmentBindings[segmentIndex]) return {};
    const { labelmapId, labelValue } = segmentBindings[segmentIndex];
    return Object.fromEntries(
      labelmaps[labelmapId].imageIds.flatMap((imageId, image) => {
        const pixels = cache.getImage(imageId).voxelManager.getScalarData();
        const count = Array.from(pixels).filter((v) => v === labelValue).length;
        return count ? [[image, count]] : [];
      })
    );
  };
  /** The stored values of one image, voxel for voxel. */
  const pixels = (image: number, id = MASK) =>
    Array.from(
      cache.getImage(images[id][image]).voxelManager.getScalarData()
    ) as number[];
  const segment = (index: number, id = MASK) =>
    segmentation.get(id).segment(index);
  const preview = () => segmentation.getPreview(viewport);
  /** All panes have drawn, one that follows another shows its slice, and the
   * controller has seen the image and has nothing left to do. What has not come
   * by then never comes, however late the frames are. The engine also has the
   * hidden viewport in which the controller draws an image for the model. */
  async function settled() {
    const panes = engine
      .getViewports<PlanarViewport>()
      .filter((pane) => elements.includes(pane.element));
    for (const pane of panes) await renderAndWait(pane.element, pane);
    const slices = () => panes.map((pane) => pane.getCurrentImageIdIndex());
    await expect.poll(() => new Set(slices()).size).toBe(1);
    await renderAndWait(element, viewport);
    await expect
      .poll(() => !ai['isGpuInUse'] && ai['currentImage']?.imageId)
      .toBe(viewport.getCurrentImageId());
  }
  /** All that Undo and Redo restore. */
  const state = () => ({
    slice: viewport.getCurrentImageIdIndex(),
    markers: markers().sort(),
    probes: markers(ProbeTool.toolName),
    preview: !!preview(),
    stored: stored(),
  });
  /** Undo and Redo everything twice. The model has nothing to do. Undo and Redo
   * of a finding both show its slice, so those places differ. */
  async function replayTwice(samePlaces = true) {
    const asked = ai.requests.length;
    const look = () => ({ ...state(), ...(!samePlaces && { slice: null }) });
    const back = [look()];
    while (history.undo()) {
      await settled();
      back.unshift(look());
    }
    for (const again of [false, true]) {
      if (again) while (history.undo()) await settled();
      const forth = [look()];
      while (history.redo()) {
        await settled();
        forth.push(look());
      }
      expect(forth).toEqual(back);
    }
    expect(ai.requests).toHaveLength(asked);
    return back;
  }
  return {
    viewport,
    use,
    pane,
    drag,
    settled,
    state,
    replayTwice,
    labelmap,
    select,
    phase,
    slice,
    mark,
    markers,
    stored,
    pixels,
    segment,
    preview,
  };
}

/** A 4D series in a pane at time point 10. Its images start at 45. */
async function openPhases(options = {}) {
  study = createStudy();
  const scene = await open(study.displaySetId, study.imageIds, options);
  scene.viewport.setViewState({ dimensionGroupNumber: 10 });
  scene.viewport.render();
  await wait(100);
  ai.initViewport(scene.viewport);
  await expect.poll(() => ai.encoded).toBe(1);
  history.clear();
  // Slice 2 is on display.
  return { ...scene, ten: 9 * 5 + 2, twenty: 19 * 5 + 2 };
}

type PhasesScene = Awaited<ReturnType<typeof openPhases>>;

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
  /** The stored mask is the one that a new run gives for the same marker. */
  async function expectMaskOfNewRun({
    mark,
    pixels,
    preview,
    ten,
  }: PhasesScene) {
    const mask = pixels(ten);
    expect(mask.filter(Boolean).length).toBeGreaterThan(80);
    const runs = ai.requests.length;
    history.undo(2);
    expect(pixels(ten).some(Boolean)).toBe(false);
    await mark(A);
    expect(ai.requests).toHaveLength(runs + 1);
    expect(preview().accept()).toBe(true);
    expect(pixels(ten)).toEqual(mask);
  }

  test('is checked again after a stored edit refused it, without another run', async () => {
    const scene = await openPhases();
    const { viewport, segment, mark, markers, preview, stored, ten } = scene;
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
    expect(ai.requests).toHaveLength(1);
    expect(stored()[ten]).toBeGreaterThan(80);
    expect(stored(MASK, 2)).toEqual(edited);
    // Two edits, the mask and its acceptance.
    expect(replay(() => [markers(), stored()])).toHaveLength(5);
    await expectMaskOfNewRun(scene);
  });

  test('waits for a lock to go, and needs no other run', async () => {
    const scene = await openPhases();
    const { segment, mark, preview } = scene;
    ai.hold();
    await mark(A);
    segment(1).lock();
    ai.release();
    await wait(200);
    expect(preview().accept()).toBe(false);
    expect([ai.requests.length, history.canRedo]).toEqual([1, false]);
    segment(1).unlock();
    await expect.poll(() => preview().accept()).toBe(true);
    expect(ai.requests).toHaveLength(1);
    await expectMaskOfNewRun(scene);
  });

  describe('is worth nothing', () => {
    const add = (scene: PhasesScene) =>
      segmentation.modifySegment(
        scene.segment(2),
        'add',
        ({ mask }) => mask.fill(1, 0, 10),
        { viewport: scene.viewport }
      );
    const show = async ({ viewport }: PhasesScene, index: number) => {
      await viewport.setImageIdIndex(index);
      viewport.render();
      await wait(300);
    };
    /** The model has answered, and the mask waits for something else. */
    async function answered(
      hold: (scene: PhasesScene) => unknown,
      options = {}
    ) {
      const scene = await openPhases(options);
      if (options === PROBE_OPTIONS) scene.use(PROBE);
      ai.hold();
      await scene.mark(A);
      await hold(scene);
      ai.release();
      await wait(300);
      return scene;
    }

    test('for other markers', async () => {
      const { preview } = await answered(async (scene) => {
        await add(scene);
        mouseMove(elements[0], B);
        mouseClick(elements[0], B);
        await wait(550);
      });
      await expect.poll(() => preview().accept()).toBe(true);
      expect(ai.requests).toEqual([[1], [1, 1]]);
    });

    test('for another picture under the same image ID', async () => {
      const scene = await answered((scene) => show(scene, 3));
      ai.picture = 1;
      await show(scene, 2);
      await expect.poll(() => scene.preview().accept()).toBe(true);
      expect(ai.requests).toEqual([[1], [1]]);
    });

    test('for another decoder', async () => {
      const scene = await answered((scene) => show(scene, 3));
      const [session] = ai['sessions'];
      const { decoder } = session;
      session.decoder = { run: (input) => decoder.run(input) };
      await show(scene, 2);
      await expect.poll(() => scene.preview().accept()).toBe(true);
      expect(ai.requests).toEqual([[1], [1]]);
    });

    test('for a new request of the same finding', async () => {
      const scene = await answered((scene) => show(scene, 3), PROBE_OPTIONS);
      expect(context.forViewport(scene.viewport).cancel()).toBe(true);
      expect(scene.preview()).toBeUndefined();
      // The finding is still there and asks when its slice shows again.
      await show(scene, 2);
      await expect.poll(() => ai.requests.length).toBe(2);
    });

    test('for another time point', async () => {
      const scene = await answered(({ viewport }) => {
        viewport.setViewState({ dimensionGroupNumber: 20 });
        viewport.render();
      });
      await scene.mark(A);
      expect(ai.requests).toEqual([[1], [1]]);
      expect(scene.preview().accept()).toBe(true);
      expect(Object.keys(scene.stored())).toEqual([`${scene.twenty}`]);
      // The first request still has its own answer.
      await scene.phase(10);
      await expect.poll(() => scene.preview()?.accept()).toBe(true);
      expect(ai.requests).toHaveLength(2);
    });

    test.each<[string, (scene: PhasesScene) => unknown]>([
      ['Undo', () => history.undo()],
      ['Escape', ({ viewport }) => context.forViewport(viewport).cancel()],
      [
        'a new segment of that number',
        ({ segment }) => {
          segment(1).unlock();
          segmentation.removeSegment(MASK, 1);
          segmentation.addSegment(MASK, { segmentIndex: 1 });
        },
      ],
    ])('after %s, and does not return', async (_, end) => {
      const scene = await answered(({ segment }) => segment(1).lock());
      const { segment, mark, markers, preview } = scene;
      end(scene);
      segment(1).unlock();
      await wait(300);
      expect([markers(), preview()]).toEqual([[], undefined]);
      expect(ai.requests).toHaveLength(1);
      await mark(A);
      expect(ai.requests).toHaveLength(2);
    });

    // Such prompts can depend on what the mask holds.
    test.each([
      ['a finding is the prompt', PROBE_OPTIONS],
      [
        'the application reads the prompts',
        {
          getPromptAnnotations: (viewport) =>
            getToolCandidates(INCLUDE, viewport.element),
        },
      ],
    ])('after an edit when %s', async (_, options) => {
      const { preview } = await answered(add, options);
      await expect.poll(() => preview().accept()).toBe(true);
      expect(ai.requests).toEqual([[1], [1]]);
    });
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

  test.each([
    ['another slice', (scene) => scene.viewport.setImageIdIndex(3)],
    [
      'another time point',
      (scene) => scene.viewport.setViewState({ dimensionGroupNumber: 20 }),
    ],
  ] as [string, (scene: PhasesScene) => unknown][])(
    'waits while the user looks at %s, and the model runs once',
    async (_, leave) => {
      const scene = await openPhases();
      const { viewport, mark, markers, preview, stored, segment, ten } = scene;
      const { settled } = scene;
      const back = async () => {
        viewport.setViewState({ dimensionGroupNumber: 10 });
        await viewport.setImageIdIndex(2);
        await settled();
      };
      // Right after the click, and with a slow model.
      mouseMove(viewport.element, A);
      mouseClick(viewport.element, A);
      await leave(scene);
      viewport.render();
      await wait(700);
      expect(ai.requests).toHaveLength(1);
      await back();
      expect([markers(), !!preview()]).toEqual([[A], true]);
      expect(preview().accept()).toBe(true);
      ai.hold();
      await mark(B);
      await leave(scene);
      viewport.render();
      ai.release();
      await wait(300);
      // The mask can change meanwhile, and a lock holds the result back.
      const add = ({ mask }) => mask.fill(1, 0, 10);
      await segmentation.modifySegment(segment(2), 'add', add, { viewport });
      segment(1).lock();
      await back();
      expect(preview().accept()).toBe(false);
      segment(1).unlock();
      await expect.poll(() => preview().accept()).toBe(true);
      expect(ai.requests).toHaveLength(2);
      expect(Object.keys(stored())).toEqual([`${ten}`]);
      // Two masks, each accepted, with an edit, a lock and an unlock.
      const steps = replay(() => [markers(), stored(), stored(MASK, 2)]);
      expect(steps).toHaveLength(8);
      expect(ai.requests).toHaveLength(2);
    }
  );

  test('waits for a button to go up, and the model runs once', async () => {
    const { viewport, use, mark, preview } = await openPhases();
    ai.hold();
    await mark(A);
    use(ProbeTool.toolName);
    dispatchMouseDownOnElement(viewport.element, B, 1);
    await wait(450);
    ai.release();
    await wait(200);
    expect(history.canUndo).toBe(false);
    dispatchMouseUpOnDocument(viewport.element, B);
    await expect.poll(() => preview().accept()).toBe(true);
    expect(ai.requests).toHaveLength(1);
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

describe('the next slice, with markers that go along', () => {
  type Scene = Awaited<ReturnType<typeof openPhases>>;
  /** The mask of A is stored, and the model works on the next slice. */
  async function moveOn(hold = true) {
    const scene = await openPhases();
    await scene.mark(A);
    if (hold) ai.hold();
    expect(ai.interpolateScroll(scene.viewport, 1)).toBe(true);
    await expect.poll(() => ai.requests.length).toBe(2);
    await wait(50);
    expect(scene.state()).toMatchObject({
      slice: 3,
      markers: [A],
      preview: true,
    });
    return scene;
  }

  test('Undo and Redo of a move with its mask restore both', async () => {
    const { replayTwice, preview, stored, ten } = await moveOn(false);
    const [, , moved, ...rest] = await replayTwice();
    expect(rest).toEqual([]);
    expect(moved).toMatchObject({ slice: 3, markers: [A], preview: true });
    expect(preview().accept()).toBe(true);
    expect(Object.keys(stored())).toEqual([`${ten - 1}`, `${ten}`]);
    expect(ai.requests).toHaveLength(2);
  });

  test.each<[string, (scene: Scene) => unknown]>([
    ['Reject', ({ preview }) => preview().reject()],
    ['Escape', ({ viewport }) => context.forViewport(viewport).cancel()],
    ['Undo', () => history.undo()],
    ['Clear', ({ viewport }) => ai.clear(viewport)],
    [
      'Reject on another slice',
      async ({ viewport, preview }) => {
        await viewport.setImageIdIndex(1);
        preview().reject();
        await viewport.setImageIdIndex(3);
      },
    ],
  ])('a request that %s took back never returns', async (_, stop) => {
    const scene = await moveOn();
    const { state, replayTwice, mark, ten } = scene;
    await stop(scene);
    const left = {
      slice: 3,
      markers: [],
      preview: false,
      stored: { [ten]: expect.any(Number) },
    };
    expect(state()).toMatchObject(left);
    // The answer comes after the user went back and forth.
    history.undo();
    history.redo();
    ai.release();
    await wait(300);
    expect(state()).toMatchObject(left);
    // The first mask, and the move that accepted it.
    expect(await replayTwice()).toHaveLength(3);
    expect(state()).toMatchObject(left);
    expect(ai.requests).toHaveLength(2);
    // The slice takes a new marker.
    await mark(B);
    expect(state()).toMatchObject({ markers: [B], preview: true });
  });

  test('a marker of the user replaces the request, and Redo gives both back', async () => {
    const { mark, replayTwice } = await moveOn();
    mouseMove(elements[0], B);
    mouseClick(elements[0], B);
    await wait(550);
    ai.release();
    await expect.poll(() => ai.requests.length).toBe(3);
    await wait(50);
    expect(ai.requests[2]).toEqual([1, 1]);
    const steps = await replayTwice();
    expect(steps.map((step) => step.markers)).toEqual([
      [],
      [A],
      [],
      [A, B].sort(),
    ]);
    await mark(C);
    expect(ai.requests[3]).toEqual([1, 1, 1]);
  });

  test('a deleted segment takes the request along for good', async () => {
    const { replayTwice } = await moveOn();
    expect(segmentation.removeSegment(MASK, 1)).toBe(true);
    ai.release();
    await wait(200);
    const steps = await replayTwice();
    expect(steps.map((step) => step.markers)).toEqual([[], [A], [], []]);
  });
});

describe('markers that go before their mask', () => {
  test('Clear leaves no step, and the late mask never shows', async () => {
    const { viewport, mark, state } = await openPhases();
    const empty = state();
    ai.hold();
    await mark(A);
    ai.clear(viewport);
    expect([state(), history.canUndo]).toEqual([empty, false]);
    ai.release();
    await wait(300);
    expect([state(), history.canUndo]).toEqual([empty, false]);
  });

  test('without the newest marker the mask on display is still right', async () => {
    const { viewport, mark, state, replayTwice } = await openPhases();
    await mark(A);
    const shown = state();
    ai.hold();
    await mark(B);
    const last = getToolCandidates(INCLUDE, viewport.element).at(-1);
    annotation.state.removeAnnotation(last.annotationUID);
    ai.release();
    await wait(300);
    expect(state()).toEqual(shown);
    expect(await replayTwice()).toHaveLength(2);
    expect(ai.requests).toHaveLength(2);
  });

  test('Clear after Undo still empties the mask', async () => {
    const { viewport, mark, markers, preview, stored } = await openPhases();
    await mark(A);
    ai.interpolateScroll(viewport, 1);
    await expect.poll(() => ai.requests.length).toBe(2);
    await wait(50);
    expect(history.undo()).toBe(true);
    await wait(300);
    ai.clear(viewport);
    expect([markers(), history.canRedo]).toEqual([[], false]);
    expect(preview().accept()).toBe(true);
    expect(stored()).toEqual({});
  });
});

describe('Undo and Redo ask the model for nothing', () => {
  /** Segment 1 has a square on slice 2, which its neighbors take over. */
  async function openPropagation() {
    const scene = await openPhases({
      autoSegmentMode: true,
      numRandomPoints: 1,
      searchBreadth: 3,
    });
    await segmentation.modifySegment(
      scene.segment(1),
      'add',
      ({ mask }) => {
        for (let row = 24; row < 40; row++) {
          const start = (2 * 64 + row) * 64;
          mask.fill(1, start + 24, start + 40);
        }
        return mask;
      },
      { viewport: scene.viewport }
    );
    return scene;
  }

  test('when they restore a measurement that is a prompt', async () => {
    const scene = await openPhases({
      promptAnnotationTypes: [ProbeTool.toolName],
    });
    const { use, mark, drag, slice, replayTwice } = scene;
    use(ProbeTool.toolName);
    await mark(A);
    await drag(A, [116, 116]);
    await expect.poll(() => ai.requests.length).toBe(2);
    await slice(3);
    await mark(B);
    // Three changes of a Probe, each with its mask.
    expect(await replayTwice(false)).toHaveLength(7);
    // The user can go on.
    await drag(B, C);
    await expect.poll(() => ai.requests.length).toBe(4);
  });

  test('when they show a slice again, in propagation mode', async () => {
    const { viewport, slice, replayTwice } = await openPropagation();
    await slice(3);
    await expect.poll(() => ai.requests.length).toBe(1);
    await wait(50);
    ai.interpolateScroll(viewport, 1);
    await expect.poll(() => ai.requests.length).toBe(2);
    await wait(50);
    // The square, its copy, the move, and the next copy.
    const steps = await replayTwice();
    expect(steps.map((step) => step.slice)).toEqual([3, 3, 3, 4, 4]);
    // Scrolling by hand propagates as before.
    await slice(3);
    await slice(4);
    await expect.poll(() => ai.requests.length).toBeGreaterThan(2);
  });

  test.each([
    ['its slices', synchronizers.createImageSliceSynchronizer],
    ['its camera', synchronizers.createCameraPositionSynchronizer],
  ])('when they move a pane that this one follows by %s', async (_, link) => {
    const scene = await openPropagation();
    const { viewport, use, settled, replayTwice } = scene;
    const lead = await scene.pane('lead');
    lead.setViewState({ dimensionGroupNumber: 10 });
    lead.render();
    const sync = link('linked');
    for (const { id } of [lead, viewport])
      sync.add({ renderingEngineId: engine.id, viewportId: id });
    const go = async (index: number) => {
      await lead.setImageIdIndex(index);
      await settled();
      expect(viewport.getCurrentImageIdIndex()).toBe(index);
    };
    await go(3);
    expect(ai.requests).toHaveLength(1);
    use(ProbeTool.toolName);
    mouseMove(lead.element, B);
    mouseClick(lead.element, B);
    await wait(550);
    await go(1);
    expect(ai.requests).toHaveLength(2);
    // The square, its copy, the Probe and the other copy.
    expect(await replayTwice(false)).toHaveLength(5);
  });
});

describe('a marker changes only the mask that the pane works on', () => {
  const D: Point = [116, 116];

  test('the marker of another mask stays where it is', async () => {
    const { select, slice, drag, markers, preview, stored } =
      await openPhases();
    const own = async () => {
      select(MASK);
      await slice(3);
      await slice(2);
    };
    mouseMove(elements[0], A);
    mouseClick(elements[0], A);
    await expect.poll(() => ai.requests.length).toBe(1);
    await wait(550);
    select(OTHER);
    await drag(A, D);
    // The press belongs to the selected mask, which gets a marker of its own.
    await expect.poll(() => ai.requests.length).toBe(2);
    expect(markers()).toEqual([A, D]);
    await own();
    expect(ai.requests).toEqual([[1], [1]]);
    // With its mask selected it moves.
    await drag(A, B);
    await expect.poll(() => ai.requests.length).toBe(3);
    await wait(50);
    expect(markers().sort()).toEqual([B, D].sort());
    expect(preview().accept()).toBe(true);
    expect([markers(), stored(OTHER)]).toEqual([[D], {}]);
  });

  const display = (scene: Awaited<ReturnType<typeof openPhases>>) =>
    segmentation.get(MASK).display.forViewport(scene.viewport);
  const holds = [
    [
      'hidden',
      (scene) => display(scene).setVisible(false),
      (scene) => display(scene).setVisible(true),
    ],
    [
      'locked',
      (scene) => scene.segment(1).lock(),
      (scene) => scene.segment(1).unlock(),
    ],
  ] as const;

  test.each(holds)(
    'a %s mask refuses to move its marker and to take another',
    async (reason, hold, free) => {
      const scene = await openPhases();
      const { mark, drag, slice, markers, preview, stored } = scene;
      await mark(A);
      expect(preview().accept()).toBe(true);
      const accepted = stored();
      history.undo();
      hold(scene);
      const refused: string[] = [];
      const listener = ({ detail }: CustomEvent) => refused.push(detail.reason);
      eventTarget.addEventListener(ToolEnums.Events.CHANGE_REFUSED, listener);
      await drag(A, D);
      eventTarget.removeEventListener(
        ToolEnums.Events.CHANGE_REFUSED,
        listener
      );
      expect(refused).toContain(reason);
      free(scene);
      await slice(3);
      await slice(2);
      expect([markers(), ai.requests.length]).toEqual([[A], 1]);
      expect(preview().accept()).toBe(true);
      expect(stored()).toEqual(accepted);
    }
  );

  test.each(holds)(
    'a first click on a %s mask leaves no marker that asks later',
    async (_, hold, free) => {
      const scene = await openPhases();
      const { slice, mark, markers, preview } = scene;
      hold(scene);
      mouseMove(elements[0], A);
      mouseClick(elements[0], A);
      await wait(550);
      expect(markers()).toEqual([]);
      free(scene);
      await slice(3);
      await slice(2);
      expect([ai.requests, preview()]).toEqual([[], undefined]);
      await mark(A);
      expect([markers(), !!preview()]).toEqual([[A], true]);
    }
  );

  test('a mask that is hidden while the model runs keeps what it had', async () => {
    const scene = await openPhases();
    const { mark, markers, preview, replayTwice } = scene;
    await mark(A);
    ai.hold();
    await mark(B);
    display(scene).setVisible(false);
    ai.release();
    await expect.poll(markers).toEqual([A]);
    display(scene).setVisible(true);
    expect(await replayTwice()).toHaveLength(2);
    expect(preview().accept()).toBe(true);
  });
});

describe('the engine of a pane goes away while the model gets its image', () => {
  /** A pane of another engine with slice 3, on which nothing has asked yet. */
  async function openNext({ pane }: PhasesScene) {
    engine = new RenderingEngine('ai-next');
    const next = await pane('next');
    context.forViewport(next).configure({ activeSegmentationId: MASK });
    next.setViewState({ dimensionGroupNumber: 10 });
    await next.setImageIdIndex(3);
    await renderAndWait(next.element, next);
    return next;
  }

  test.each([
    ['opens afterwards', false],
    ['is connected already', true],
  ])('and a pane with the same image that %s gets it', async (_, already) => {
    const scene = await openPhases();
    const { viewport, stored } = scene;
    const old = engine;
    const opened = already && (await openNext(scene));
    // The controller draws the image in a hidden viewport of the engine.
    const drawing = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (old.getViewports().length === 1) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(document.body, { childList: true });
    });
    const moved = viewport.setImageIdIndex(3);
    await drawing;
    if (opened) ai.initViewport(opened);
    else ai.disconnectViewport(viewport);
    old.destroy();
    await moved;
    if (!opened) {
      await expect.poll(() => ai['isGpuInUse']).toBe(false);
      expect(ai.encoded).toBe(1);
    }
    const next = opened || (await openNext(scene));
    if (!opened) ai.initViewport(next);

    await expect.poll(() => ai.encoded).toBe(2);
    mouseMove(next.element, A);
    mouseClick(next.element, A);
    await expect.poll(() => !!segmentation.getPreview(next)).toBe(true);
    await renderAndWait(next.element, next);
    expect(segmentation.getPreview(next).accept()).toBe(true);
    const image = study.imageIds.indexOf(next.getCurrentImageId());
    expect(Object.keys(stored())).toEqual([`${image}`]);
    expect([ai.encoded, ai.requests]).toEqual([2, [[1]]]);
  });
});
