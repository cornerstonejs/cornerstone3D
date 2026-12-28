import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  init as coreInit,
  metaData,
  RenderingEngine,
  utilities as coreUtilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  BrushTool,
  context,
  destroy,
  Enums as ToolEnums,
  init,
  PlanarFreehandContourSegmentationTool as Freehand,
  segmentation,
  setReadOnly,
  ToolGroupManager,
  utilities,
} from '@cornerstonejs/tools';
import {
  mouseDrag,
  mouseDragPath,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness';
import { wait } from './harness/wait';

// Every pane shows what the mask images hold: a stack, a reformatted plane and
// a slab, when a slice has several mask images, when the mask was asked for
// before its headers, and after each edit, undo and redo.

const { BlendModes, OrientationAxis, ViewportType } = Enums;
const { Contour, Labelmap } = ToolEnums.SegmentationRepresentations;
const { triggerSegmentationDataModified } =
  segmentation.triggerSegmentationEvents;
const history = coreUtilities.HistoryMemo.DefaultHistoryMemo;
const SIZE = 64;
const COUNT = 16;
const PANE = 160;
const GREY = 80;
/** The reformatted panes cut here. */
const Y = 32;

let stack: HeldImageStack | undefined;
let engine: RenderingEngine | undefined;
const cleanups: Array<() => void> = [];

// A pane that draws a volume that is gone reports it here, and the next frame
// can look right again. The log keeps its own reference to the console.
const renderErrors: unknown[] = [];
const onRenderError = ({ detail }: CustomEvent) => renderErrors.push(detail);

beforeEach(() => {
  coreInit();
  init();
  eventTarget.addEventListener(Enums.Events.RENDER_PATH_ERROR, onRenderError);
});

afterEach(() => {
  eventTarget.removeEventListener(
    Enums.Events.RENDER_PATH_ERROR,
    onRenderError
  );
  const errors = renderErrors.splice(0);
  segmentation.removeAllSegmentations();
  annotation.state.removeAllAnnotations();
  ToolGroupManager.destroy();
  engine?.destroy();
  engine = undefined;
  history.clear();
  cache.purgeCache();
  stack?.unregister();
  stack = undefined;
  cleanups.splice(0).forEach((cleanup) => cleanup());
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  destroy();
  vi.restoreAllMocks();
  expect(errors).toEqual([]);
});

function createPane(viewportId: string) {
  engine ??= new RenderingEngine('engine');
  const element = document.createElement('div');
  element.style.cssText = `width:${PANE}px;height:${PANE}px;float:left`;
  document.body.appendChild(element);
  cleanups.push(() => element.remove());
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });
  return engine.getViewport<PlanarViewport>(viewportId);
}

async function openPane(
  viewportId: string,
  displaySetId: string,
  options: Record<string, unknown>
) {
  const pane = createPane(viewportId);
  await pane.setDisplaySets({
    displaySetId,
    options: {
      ...options,
      appearance: {
        voiRange: { lower: 0, upper: 255 },
        ...(options.appearance as object),
      },
    },
  });
  context.forViewport(pane).setDefaultStyle(Labelmap, {
    renderOutline: false,
    renderFill: true,
    fillAlpha: 0.5,
  });
  return pane;
}

/** What a pane shows at a point of the patient. */
function look(pane: PlanarViewport, [x, y, z]: number[]) {
  const canvas = pane.getCanvas();
  const [left, top] = pane.worldToCanvas([x, y, z]);
  const scale = canvas.width / PANE;
  const copy = document.createElement('canvas').getContext('2d');
  copy.drawImage(canvas, left * scale, top * scale, 1, 1, 0, 0, 1, 1);
  const [red, green, blue, alpha] = copy.getImageData(0, 0, 1, 1).data;
  if (!alpha) return 'empty';
  if (red - Math.max(green, blue) > 20) return 'red';
  if (blue - Math.max(red, green) > 20) return 'blue';
  if (green - Math.max(red, blue) > 20) return 'green';
  return Math.abs(red - GREY) < 6 ? 'picture' : `${red},${green},${blue}`;
}

/** Paints a square of one mask image. */
function fill(
  { voxelManager, width }: Types.IImage,
  [from, to]: [number, number],
  label: number
) {
  for (let y = Y - 6; y < Y + 6; y++)
    for (let x = from; x < to; x++)
      voxelManager.setAtIndex(y * width + x, label);
}

const segments = {
  1: { color: [255, 0, 0] },
  2: { color: [0, 0, 255] },
  3: { color: [0, 255, 0] },
};

describe.each(['gpu', 'cpu'] as const)(
  'a layer with several mask images for a slice, on the %s',
  (renderBackend) => {
    /** `double` slices have a second image, for segment 2. Segment 3 has its
     * own layer. A `full` mask has a segment for every label of the first one. */
    async function open({
      double = [2],
      reformats = true,
      full = false,
    }: { double?: number[]; reformats?: boolean; full?: boolean } = {}) {
      stack = registerHeldImageStack({
        name: 'ct',
        sliceCount: COUNT,
        size: SIZE,
        value: () => GREY,
      });
      const { imageIds } = stack;
      displaySetRegistry.add('ct', { imageIds });
      const slab = {
        slabThickness: 4,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      };
      const panes = {
        stack: await openPane('stack', 'ct', {
          renderBackend,
          initialImageIdIndex: 5,
        }),
        ...(reformats && {
          coronal: await openPane('coronal', 'ct', {
            renderBackend,
            orientation: OrientationAxis.CORONAL,
          }),
          slab: await openPane('slab', 'ct', {
            renderBackend,
            orientation: OrientationAxis.CORONAL,
            appearance: slab,
          }),
        }),
      };
      const derive = (ids: string[]) =>
        imageLoader.createAndCacheDerivedLabelmapImages(ids);
      const first = derive(imageIds);
      const second = double.length
        ? derive(double.map((slice) => imageIds[slice]))
        : [];
      const other = derive(imageIds);
      first.forEach((image) => fill(image, [4, 12], 1));
      second.forEach((image) => fill(image, [16, 24], 2));
      const more = Array.from({ length: full ? 253 : 0 }, (_, n) =>
        // Segment 3 left its label to another one.
        n ? [n + 3, n + 3] : [300, 3]
      );
      const layer = (labelmapId: string, images: Types.IImage[]) => ({
        labelmapId,
        storageKind: 'stack',
        imageIds: images.map(({ imageId }) => imageId),
        referencedImageIds: images.map(
          ({ referencedImageId }) => referencedImageId
        ),
      });
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          segments: {
            ...segments,
            ...Object.fromEntries(more.map(([index]) => [index, {}])),
          },
          representation: {
            type: Labelmap,
            data: {
              labelmaps: {
                shared: layer('shared', [...first, ...second]),
                other: layer('other', other),
              },
              primaryLabelmapId: 'shared',
              segmentBindings: {
                1: { labelmapId: 'shared', labelValue: 1 },
                2: { labelmapId: 'shared', labelValue: 2 },
                3: { labelmapId: 'other', labelValue: 1 },
                ...Object.fromEntries(
                  more.map(([index, labelValue]) => [
                    index,
                    { labelmapId: 'shared', labelValue },
                  ])
                ),
              },
            },
          },
        },
      ] as never);
      const all = Object.values(panes);
      for (const pane of all)
        segmentation.get('mask').display.forViewport(pane).setVisible(true);
      context
        .forViewport(panes.stack)
        .configure({ activeSegmentationId: 'mask' });
      const { labelmaps } =
        segmentation.state.getSegmentation('mask').representationData.Labelmap;

      /** Every pane that can show the point has this colour there. */
      const shows = async (x: number, slice: number, colour: string) => {
        const seen = () =>
          all
            .filter((pane) => pane !== panes.stack || slice === 5)
            .map((pane) => look(pane, [x, Y, slice]));
        await expect
          .poll(seen, { interval: 20, timeout: 4000 })
          .toEqual(seen().map(() => colour));
      };
      await shows(8, 5, 'red');
      if (double.length) await shows(20, double[0], 'blue');
      history.clear();
      return {
        panes,
        all,
        first,
        second,
        other,
        layer: labelmaps.shared,
        shows,
      };
    }

    /** A real brush in the stack pane. */
    function useBrush(pane: PlanarViewport, preview = false) {
      addTool(BrushTool);
      const group = ToolGroupManager.createToolGroup('group');
      group.addToolInstance('brush', BrushTool.toolName, {
        activeStrategy: 'FILL_INSIDE_CIRCLE',
        brushSize: 4,
        preview: { enabled: preview },
      });
      group.addViewport(pane.id, 'engine');
      group.setToolActive('brush', { bindings: [{ mouseButton: 1 }] });
      return (from: number, to: number) => {
        const [a, b] = [from, to].map((x) => pane.worldToCanvas([x, Y, 5]));
        mouseDrag(pane.element, a, b);
      };
    }

    test('shows a brush stroke in every pane, through undo and redo', async () => {
      const { panes, shows } = await open();
      const stroke = useBrush(panes.stack);
      segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
      await shows(45, 5, 'picture');
      stroke(42, 48);
      await shows(45, 5, 'red');
      // Only the slice of the stroke.
      await shows(45, 8, 'picture');
      await shows(45, 2, 'picture');
      // A stroke of the other segment, over the first one.
      segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
      stroke(46, 52);
      await shows(49, 5, 'blue');
      expect(history.undo()).toBe(true);
      await shows(49, 5, 'red');
      expect(history.undo()).toBe(true);
      await shows(45, 5, 'picture');
      expect(history.redo()).toBe(true);
      await shows(45, 5, 'red');
      expect(history.redo()).toBe(true);
      await shows(49, 5, 'blue');
    });

    test('shows edits of whole segments, also when the storage changes in between', async () => {
      const { shows } = await open({ double: [] });
      const { helpers } = segmentation;
      const mask = { segmentationId: 'mask' };
      const both = async (move: 'undo' | 'redo', colour: string) => {
        expect(history[move](2)).toBe(true);
        for (const slice of [5, 9]) await shows(8, slice, colour);
      };
      const copy = segmentation.copySegment({
        from: { ...mask, segmentIndex: 1 },
        to: mask,
        color: [0, 255, 0, 255],
      });
      expect(copy).toBe(4);
      expect(segmentation.removeSegment('mask', 1)).toBe(true);
      await shows(8, 5, 'green');
      await both('undo', 'red');
      // Nobody sees a move or a conversion, and Undo goes on after each.
      helpers.moveSegmentToPrivateLabelmap('mask', 1);
      await shows(8, 5, 'red');
      expect(history.canRedo).toBe(true);
      expect(helpers.clearSegmentValue('mask', 1)).toBe(true);
      expect(history.canRedo).toBe(false);
      await shows(8, 5, 'picture');
      expect(history.undo()).toBe(true);
      await shows(8, 5, 'red');
      expect(history.redo()).toBe(true);
      expect(await helpers.convertStackToVolumeLabelmap(mask)).toBe(true);
      await shows(8, 5, 'picture');
      expect(history.undo()).toBe(true);
      await shows(8, 5, 'red');
      const options = { removeOriginal: true };
      expect(
        await helpers.convertVolumeToStackLabelmap({ ...mask, options })
      ).toBe(true);
      await shows(8, 5, 'red');
      expect(history.redo()).toBe(true);
      await shows(8, 5, 'picture');
    });

    test('keeps the picture when a mask leaves its volume', async () => {
      const { shows } = await open({ double: [] });
      const { helpers } = segmentation;
      const segmentationId = 'mask';
      expect(
        await helpers.convertStackToVolumeLabelmap({ segmentationId })
      ).toBe(true);
      expect(helpers.clearSegmentValue('mask', 1)).toBe(true);
      await shows(8, 5, 'picture');
      expect(
        await helpers.convertVolumeToStackLabelmap({
          segmentationId,
          options: { removeOriginal: true },
        })
      ).toBe(true);
      expect(history.undo()).toBe(true);
      await shows(8, 5, 'red');
    });

    test('lets a segment leave a slice with two images, and edits it there', async () => {
      const { shows } = await open();
      const { helpers, modifySegment } = segmentation;
      const layer = helpers.moveSegmentToPrivateLabelmap('mask', 2);
      expect(layer).not.toBe('shared');
      await shows(20, 2, 'blue');
      const row = (Y * SIZE + 40) as number;
      const add = () =>
        modifySegment(
          segmentation.get('mask').segment(2),
          'add',
          ({ mask }) => {
            for (let y = -4; y < 4; y++)
              mask.fill(
                1,
                2 * SIZE * SIZE + row + y * SIZE,
                2 * SIZE * SIZE + row + y * SIZE + 8
              );
            return mask;
          }
        );
      expect(await add()).toBe(true);
      await shows(43, 2, 'blue');
      await shows(20, 2, 'blue');
      expect(history.undo()).toBe(true);
      await shows(43, 2, 'picture');
      await shows(20, 2, 'blue');
    });

    test('shows an image that the application puts in the place of another', async () => {
      const { layer, panes, shows } = await open({ double: [] });
      const [image] = imageLoader.createAndCacheDerivedLabelmapImages([
        layer.referencedImageIds[5],
      ]);
      fill(image, [40, 48], 2);
      layer.imageIds[5] = image.imageId;
      triggerSegmentationDataModified('mask');
      await shows(43, 5, 'blue');
      await shows(8, 9, 'red');
      for (const pane of Object.values(panes))
        await expect.poll(() => look(pane, [8, Y, 5])).toBe('picture');
    });

    test('shows a stroke while it is a proposal, and no longer when it is rejected', async () => {
      const { panes, shows } = await open();
      const stroke = useBrush(panes.stack, true);
      segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
      const proposed = () =>
        Object.values(panes).map((pane) => look(pane, [45, Y, 5]));
      for (const decision of ['reject', 'accept'] as const) {
        stroke(42, 48);
        await expect
          .poll(proposed, { interval: 20, timeout: 4000 })
          .not.toContain('picture');
        await shows(45, 0, 'picture');
        expect(segmentation.getPreview(panes.stack)[decision]()).toBe(true);
        await shows(45, 5, decision === 'accept' ? 'red' : 'picture');
      }
    });

    test.each([
      ['a slice with one image', [2], 8],
      ['a slice with two images', [2], 2],
      ['a layer with two images for every slice', [...Array(COUNT).keys()], 8],
    ])('shows a direct write to %s', async (_, double, slice) => {
      const { first, second, shows } = await open({ double });
      const write = (image: Types.IImage, label: number, x: number) => {
        fill(image, [x, x + 6], label);
        triggerSegmentationDataModified('mask', [slice]);
      };
      await shows(43, slice, 'picture');
      write(first[slice], 1, 40);
      await shows(43, slice, 'red');
      const over = double.indexOf(slice);
      if (over >= 0) {
        write(second[over], 2, 40);
        await shows(43, slice, 'blue');
        // The image below shows again.
        write(second[over], 0, 40);
        await shows(43, slice, 'red');
      }
      write(first[slice], 0, 40);
      await shows(43, slice, 'picture');
    });

    test('shows what a managed edit takes from both images of a slice', async () => {
      const { shows } = await open();
      const runs = [2, 5].flatMap((slice) =>
        Array.from({ length: 12 }, (_, row) => {
          const start = (slice * SIZE + Y - 6 + row) * SIZE;
          return [start + 4, start + 24];
        }).flat()
      );
      const grid = {
        dimensions: [SIZE, SIZE, COUNT] as Types.Point3,
        origin: [0, 0, 0] as Types.Point3,
        spacing: [1, 1, 1] as Types.Point3,
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] as Types.Mat3,
      };
      const edit = (index: number) =>
        segmentation.modifySegment(
          segmentation.get('mask').segment(index),
          'add',
          { grid, runs }
        );
      expect(await edit(3)).toBe(true);
      const after = async () => {
        await shows(8, 5, 'green');
        await shows(20, 2, 'green');
        await shows(8, 8, 'red');
      };
      await after();
      expect(history.undo()).toBe(true);
      await shows(8, 5, 'red');
      await shows(20, 2, 'blue');
      await shows(20, 5, 'picture');
      expect(history.redo()).toBe(true);
      await after();
      // Both images of slice 2 could take this label, so it gets its own layer.
      expect(await edit(1)).toBe(true);
      await shows(8, 5, 'red');
      await shows(20, 2, 'red');
      await shows(8, 8, 'red');
      expect(history.undo()).toBe(true);
      await after();
    });

    /** Rows of 12 voxels around `Y`, from one x to another. */
    const block = (slices: number[], from: number, to: number) => ({
      grid: {
        dimensions: [SIZE, SIZE, COUNT] as Types.Point3,
        origin: [0, 0, 0] as Types.Point3,
        spacing: [1, 1, 1] as Types.Point3,
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] as Types.Mat3,
      },
      runs: slices.flatMap((slice) =>
        Array.from({ length: 12 }, (_, row) => {
          const start = (slice * SIZE + Y - 6 + row) * SIZE;
          return [start + from, start + to];
        }).flat()
      ),
    });

    test.each(['all', 'none'] as const)(
      'shows a preview as it is stored, with overwriteMode %s',
      async (overwriteMode) => {
        const { panes, all, shows } = await open();
        const viewport = panes.stack;
        // Segment 2 is on the second image of slice 2, and on none of slice 5.
        const picture = () =>
          all.map((pane) =>
            [8, 20, 26].flatMap((x) =>
              [2, 5].map((slice) =>
                pane === panes.stack && slice !== 5
                  ? 'elsewhere'
                  : look(pane, [x, Y, slice])
              )
            )
          );
        const keeps = (expected: string[][]) =>
          expect
            .poll(picture, { interval: 20, timeout: 4000 })
            .toEqual(expected);
        const before = picture();
        const { modifySegment } = segmentation;
        expect(
          await modifySegment(
            segmentation.get('mask').segment(1),
            'add',
            block([2, 5], 16, 28),
            { viewport, overwriteMode, preview: true }
          )
        ).toBe(true);
        await shows(26, 2, 'red');
        await shows(26, 5, 'red');
        await shows(20, 5, 'red');
        const over = () => look(panes.coronal, [20, Y, 2]);
        if (overwriteMode === 'all') await shows(20, 2, 'red');
        // Both colours at once.
        else
          await expect
            .poll(over, { interval: 20, timeout: 4000 })
            .toMatch(/^\d+,\d+,\d+$/);
        await wait(60);
        const proposed = picture();
        expect(segmentation.getPreview(viewport).accept()).toBe(true);
        await wait(60);
        await keeps(proposed);
        expect(history.undo()).toBe(true);
        await wait(60);
        await keeps(proposed);
        expect(history.undo()).toBe(true);
        await keeps(before);
        expect(history.canUndo).toBe(false);
        for (let n = 0; n < 2; n++) {
          expect(history.redo()).toBe(true);
          await wait(60);
          await keeps(proposed);
        }
      }
    );

    test('shows a proposal as it is stored when the application writes under it', async () => {
      const { panes, other, shows } = await open();
      const viewport = panes.stack;
      expect(
        await segmentation.modifySegment(
          segmentation.get('mask').segment(1),
          'add',
          block([2, 5], 16, 28),
          { viewport, preview: true }
        )
      ).toBe(true);
      await shows(26, 5, 'red');
      // Segment 3 has a layer above, and the proposal takes these voxels too.
      const under = [2, 5].map((slice) => other[slice]);
      for (const image of under) fill(image, [22, 34], 1);
      triggerSegmentationDataModified('mask');
      const proposed = async () => {
        await shows(31, 5, 'green');
        await shows(31, 2, 'green');
        await shows(26, 5, 'red');
        await shows(26, 2, 'red');
      };
      await proposed();
      expect(segmentation.getPreview(viewport).accept()).toBe(true);
      await proposed();
      const at = Y * SIZE + 26;
      const stored = () => under.map((i) => i.voxelManager.getAtIndex(at));
      expect(stored()).toEqual([0, 0]);
      expect(history.undo()).toBe(true);
      expect(stored()).toEqual([1, 1]);
      await proposed();
      expect(segmentation.getPreview(viewport).reject()).toBe(true);
      await shows(26, 5, 'green');
      await shows(26, 2, 'green');
    });

    test('shows a segment that has no label left on the first layer', async () => {
      const { panes, all, shows } = await open({ full: true });
      const viewport = panes.stack;
      const add = (color: number[], from: number, preview = false) => {
        const index = segmentation.addSegment('mask', { color } as never);
        return segmentation.modifySegment(
          segmentation.get('mask').segment(index as number),
          'add',
          block([2, 5], from, from + 6),
          { viewport, preview }
        );
      };
      expect(await add([0, 255, 0], 9)).toBe(true);
      const { labelmaps } =
        segmentation.state.getSegmentation('mask').representationData.Labelmap;
      expect(Object.keys(labelmaps)).toHaveLength(3);
      const first = async () => {
        await shows(6, 5, 'red');
        await shows(12, 5, 'green');
        await shows(12, 2, 'green');
        await shows(20, 2, 'blue');
      };
      await first();
      // The next one shares the new layer, and takes from both others.
      expect(await add([0, 0, 255], 11, true)).toBe(true);
      expect(Object.keys(labelmaps)).toHaveLength(3);
      const second = async () => {
        await shows(6, 5, 'red');
        await shows(10, 5, 'green');
        await expect
          .poll(() => all.map((pane) => look(pane, [14, Y, 5])), {
            interval: 20,
            timeout: 4000,
          })
          .toEqual(all.map(() => 'blue'));
      };
      await second();
      expect(segmentation.getPreview(viewport).accept()).toBe(true);
      await second();
      expect(history.undo(3)).toBe(true);
      await first();
      expect(history.undo(2)).toBe(true);
      await shows(8, 5, 'red');
      await shows(12, 5, 'picture');
      expect(history.redo(5)).toBe(true);
      await second();
    });

    test('takes a brush where a slice has two images, also as a proposal', async () => {
      const { panes, shows } = await open({ double: [5] });
      const stroke = useBrush(panes.stack, true);
      segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
      await shows(20, 5, 'blue');
      const seen = () =>
        Object.values(panes).map((pane) => look(pane, [20, Y, 5]));
      for (const decision of ['reject', 'accept'] as const) {
        stroke(17, 23);
        // The lighter colour of the proposal, and nothing of segment 2.
        await expect
          .poll(seen, { interval: 20, timeout: 4000 })
          .not.toContain('blue');
        expect(seen()).not.toContain('picture');
        await shows(20, 4, 'picture');
        expect(segmentation.getPreview(panes.stack)[decision]()).toBe(true);
        await shows(20, 5, decision === 'accept' ? 'red' : 'blue');
      }
      expect(history.undo(2)).toBe(true);
      await shows(20, 5, 'blue');
    });

    test('shows an open proposal in a pane that comes later', async () => {
      const { panes, shows } = await open({ double: [], reformats: false });
      const { modifySegment } = segmentation;
      // Named by its image, so nothing needed a volume until now.
      const { runs } = block([0], 2, 28);
      const grid = { imageIds: [stack.imageIds[5]] };
      expect(
        await modifySegment(
          segmentation.get('mask').segment(3),
          'add',
          { grid, runs },
          { preview: true, viewport: panes.stack }
        )
      ).toBe(true);
      await shows(26, 5, 'green');
      await shows(8, 5, 'green');
      expect(cache.getVolumes()).toEqual([]);
      const late = await openPane('late', 'ct', {
        renderBackend,
        orientation: OrientationAxis.CORONAL,
      });
      segmentation.get('mask').display.forViewport(late).setVisible(true);
      const seen = () =>
        [
          [8, 5],
          [26, 5],
          [8, 7],
          [26, 7],
        ].map(([x, slice]) => look(late, [x, Y, slice]));
      await expect
        .poll(seen, { interval: 20, timeout: 4000 })
        .toEqual(['green', 'green', 'red', 'picture']);
      expect(segmentation.getPreview(panes.stack).reject()).toBe(true);
      await expect
        .poll(seen, { interval: 20, timeout: 4000 })
        .toEqual(['red', 'picture', 'red', 'picture']);
    });

    test.each([
      ['its own layer', 2, 'blue'],
      ['another layer', 3, 'green'],
    ])(
      'shows what a lock holds back from a proposal on %s, and its return',
      async (_, index, colour) => {
        const { panes, shows } = await open({ double: [] });
        const liver = { segmentationId: 'mask', segmentIndex: 1 };
        const { grid, runs } = block([5, 6], 8, 20);
        expect(
          await segmentation.modifySegment(
            segmentation.get('mask').segment(index),
            'add',
            { grid, runs },
            { viewport: panes.stack, preview: true }
          )
        ).toBe(true);
        const both = async (over: string) => {
          await shows(10, 5, over);
          await shows(10, 6, over);
          await shows(16, 5, colour);
          await shows(5, 5, 'red');
        };
        await both(colour);
        segmentation.get('mask').segment(1).lock();
        await both('red');
        segmentation.get('mask').segment(1).unlock();
        await both(colour);
        setReadOnly(liver, true);
        await both('red');
        expect(segmentation.getPreview(panes.stack).accept()).toBe(true);
        await both('red');
        expect(history.undo()).toBe(true);
        setReadOnly(liver, false);
        await both(colour);
        expect(segmentation.getPreview(panes.stack).accept()).toBe(true);
        await both(colour);
      }
    );

    test.each([
      ['every pane', true],
      ['a stack alone', false],
    ])(
      'shows in %s an edit after the mask images came back',
      async (_, reformats) => {
        const { layer, shows } = await open({ double: [], reformats });
        // The volume of the edits is there before.
        const edit = (index: number, from: number, to: number) =>
          segmentation.modifySegment(
            segmentation.get('mask').segment(index),
            'add',
            block([5, 8], from, to)
          );
        expect(await edit(2, 50, 54)).toBe(true);
        const fresh = imageLoader.createAndCacheDerivedLabelmapImages(
          stack.imageIds
        );
        // The same images under the same IDs, with other voxels behind them.
        layer.imageIds.forEach((imageId, slice) => {
          const image = cache.getImage(imageId);
          const { voxelManager } = fresh[slice];
          cache.removeImageLoadObject(imageId, { force: true });
          cache.putImageSync(imageId, {
            ...image,
            voxelManager,
            getPixelData: () => voxelManager.getScalarData(),
          } as Types.IImage);
          fill(cache.getImage(imageId), [4, 12], 1);
        });
        triggerSegmentationDataModified('mask');
        expect(await edit(2, 30, 40)).toBe(true);
        const both = async (colour: string) => {
          for (const slice of reformats ? [5, 8] : [5]) {
            await shows(35, slice, colour);
            await shows(8, slice, 'red');
          }
        };
        await both('blue');
        expect(history.undo()).toBe(true);
        await both('picture');
      }
    );

    test.each([
      ['a layer with one image for each slice', []],
      ['a layer with two images for a slice', [2]],
    ])('shows a segment that moves out of %s, and back', async (_, double) => {
      const errors = vi.spyOn(console, 'error');
      const { panes, layer, shows } = await open({ double });
      segmentation.setOverwriteMode('none');
      cleanups.push(() => segmentation.setOverwriteMode('all'));
      const stroke = useBrush(panes.stack);
      segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
      const count = () =>
        Object.keys(
          segmentation.state.getSegmentation('mask').representationData.Labelmap
            .labelmaps
        ).length;
      // From the picture into segment 1, which keeps its voxels.
      stroke(8, 30);
      const kept = double.length ? 'blue' : 'picture';
      // The brush needs one image for each slice, so that move is no part of the
      // stroke, and nobody sees that it stays.
      const moved = double.length > 0;
      const after = async () => {
        await shows(26, 5, 'blue');
        await shows(20, 2, kept);
        await shows(8, 8, 'red');
      };
      await after();
      expect(count()).toBe(3);
      const drawn = () =>
        cache
          .getVolumes()
          .filter(({ volumeId }) => volumeId.startsWith('labelmap-geometry'))
          .length;
      const volumes = drawn();
      for (let n = 0; n < 2; n++) {
        expect(history.undo()).toBe(true);
        await shows(26, 5, 'picture');
        await shows(8, 5, 'red');
        await shows(20, 2, kept);
        expect(count()).toBe(moved ? 3 : 2);
        await expect.poll(drawn).toBe(moved ? volumes : volumes - 1);
        expect(history.redo()).toBe(true);
        await after();
        expect(drawn()).toBe(volumes);
      }
      expect(layer.imageIds).toHaveLength(COUNT + double.length);
      expect(errors).not.toHaveBeenCalled();
    });

    test('shows an image that the layer gets, and gives up one that it loses', async () => {
      const { layer, shows, all } = await open();
      const old = layer as { geometryVolumeId?: string };
      const before = old.geometryVolumeId;
      const [added] = imageLoader.createAndCacheDerivedLabelmapImages([
        stack.imageIds[9],
      ]);
      fill(added, [40, 46], 2);
      layer.imageIds = [...layer.imageIds, added.imageId];
      layer.referencedImageIds = [
        ...layer.referencedImageIds,
        stack.imageIds[9],
      ];
      triggerSegmentationDataModified('mask');
      await shows(43, 9, 'blue');
      await shows(8, 9, 'red');
      await expect.poll(() => cache.getVolume(before)).toBeUndefined();

      layer.imageIds = layer.imageIds.slice(0, COUNT);
      layer.referencedImageIds = layer.referencedImageIds.slice(0, COUNT);
      triggerSegmentationDataModified('mask');
      await shows(43, 9, 'picture');
      await shows(20, 2, 'picture');
      await shows(8, 9, 'red');
      expect(cache.getImage(added.imageId)).toBeDefined();
      expect(all.every((pane) => !pane.isDestroyed)).toBe(true);
    });

    test('leaves nothing in the cache when the segmentation is removed', async () => {
      const errors = vi.spyOn(console, 'error');
      const { shows } = await open();
      const volumes = cache
        .getVolumes()
        .filter(({ volumeId }) => volumeId.startsWith('labelmap-'))
        .map(({ volumeId }) => volumeId);
      // The images that the library made, beside those of the application.
      const images = volumes
        .flatMap((id) => cache.getVolume(id).imageIds)
        .filter((id) => id.startsWith('labelmap-'));
      expect([volumes.length, images.length]).toEqual([2, 1]);
      segmentation.removeSegmentation('mask');
      await shows(8, 5, 'picture');
      await shows(20, 2, 'picture');
      await expect
        .poll(() => [
          volumes.filter((id) => cache.getVolume(id)),
          images.filter((id) => cache.getImage(id)),
        ])
        .toEqual([[], []]);
      expect(errors).not.toHaveBeenCalled();
    });
  }
);

describe('a 4D series', () => {
  const SLICES = COUNT / 2;
  let tagged = true;

  /** Two phases of eight slices. The phase of an image is known on request. */
  function addSeries() {
    stack = registerHeldImageStack({
      name: 'cine',
      sliceCount: COUNT,
      size: SIZE,
      value: () => GREY,
      position: (index) => index % SLICES,
    });
    const { imageIds } = stack;
    const provider = (type: string, imageId: string) => {
      const index = imageIds.indexOf(imageId);
      if (type === 'TemporalPositionIdentifier' && index >= 0 && tagged)
        return index < SLICES ? 1 : 2;
    };
    metaData.addProvider(provider, 30000);
    cleanups.push(() => {
      metaData.removeProvider(provider);
      tagged = true;
    });
    return imageIds;
  }

  const addCine = (imageIds: string[]) =>
    displaySetRegistry.add('cine', {
      imageIds,
      volumeId: 'cornerstoneStreamingDynamicImageVolume:cine',
    });

  const phasePane = async (phase: number, options: Record<string, unknown>) => {
    const pane = await openPane(`phase-${phase}`, 'cine', options);
    pane.setViewState({ dimensionGroupNumber: phase });
    pane.render();
    return pane;
  };

  test.each(['gpu', 'cpu'])(
    'shows each phase of a mask that was asked for before its headers, on the %s',
    async (renderBackend) => {
      const imageIds = addSeries();
      tagged = false;
      const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      images.forEach((image, index) =>
        fill(image, index < SLICES ? [8, 16] : [40, 48], index < SLICES ? 1 : 2)
      );
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          segments,
          representation: {
            type: Labelmap,
            data: {
              imageIds: images.map(({ imageId }) => imageId),
              referencedImageIds: imageIds,
            },
          },
        },
      ] as never);
      const { getUniqueSegmentIndices, getOrCreateSegmentationVolume } =
        utilities.segmentation;
      expect(getUniqueSegmentIndices('mask')).toEqual([1, 2]);
      expect(getOrCreateSegmentationVolume('mask')).toBeUndefined();
      expect(
        await segmentation.helpers.convertStackToVolumeLabelmap({
          segmentationId: 'mask',
        })
      ).toBe(false);

      tagged = true;
      addCine(imageIds);
      const panes = [];
      for (const phase of [1, 2]) {
        const pane = await phasePane(phase, {
          renderBackend,
          orientation: OrientationAxis.CORONAL,
        });
        segmentation.get('mask').display.forViewport(pane).setVisible(true);
        panes.push(pane);
      }
      const seen = () =>
        panes.map((pane) => [12, 44].map((x) => look(pane, [x, Y, 4])));
      await expect.poll(seen, { interval: 20, timeout: 4000 }).toEqual([
        ['red', 'picture'],
        ['picture', 'blue'],
      ]);
      expect(getOrCreateSegmentationVolume('mask').dimensions[2]).toBe(SLICES);
      expect(getUniqueSegmentIndices('mask', panes[0])).toEqual([1]);
      expect(getUniqueSegmentIndices('mask', panes[1])).toEqual([2]);

      // An edit of one phase stays on it.
      fill(images[SLICES + 4], [24, 32], 1);
      triggerSegmentationDataModified('mask', [4], 1, {
        dimensionGroupNumber: 2,
      });
      await expect
        .poll(() => panes.map((pane) => look(pane, [28, Y, 4])), {
          interval: 20,
          timeout: 4000,
        })
        .toEqual(['picture', 'red']);
    }
  );

  test.each(['gpu', 'cpu'])(
    'shows no other phase where one has no mask image, on the %s',
    async (renderBackend) => {
      const imageIds = addSeries();
      addCine(imageIds);
      // Phase 2 has no mask image for slice 4.
      const covered = imageIds.filter((_, n) => n !== SLICES + 4);
      const images = imageLoader.createAndCacheDerivedLabelmapImages(covered);
      images.forEach((image) => fill(image, [8, 16], 1));
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          segments,
          representation: {
            type: Labelmap,
            data: {
              imageIds: images.map(({ imageId }) => imageId),
              referencedImageIds: covered,
            },
          },
        },
      ] as never);
      const panes: PlanarViewport[] = [];
      for (const phase of [1, 2]) {
        const pane = await phasePane(phase, {
          renderBackend,
          orientation: OrientationAxis.CORONAL,
        });
        segmentation.get('mask').display.forViewport(pane).setVisible(true);
        context.forViewport(pane).configure({ activeSegmentationId: 'mask' });
        panes.push(pane);
      }
      const seen = (x: number) => () =>
        panes.map((pane) => [2, 4, 6].map((z) => look(pane, [x, Y, z])));
      const poll = (x: number) =>
        expect.poll(seen(x), { interval: 20, timeout: 4000 });
      const gap = [
        ['red', 'red', 'red'],
        ['red', 'picture', 'red'],
      ];
      await poll(12).toEqual(gap);
      // On the plane of the slices, a gap does not move the ones behind it.
      const plane = await openPane('plane', 'cine', {
        renderBackend,
        orientation: OrientationAxis.AXIAL,
      });
      segmentation.get('mask').display.forViewport(plane).setVisible(true);
      fill(images[SLICES + 5], [24, 32], 2);
      triggerSegmentationDataModified('mask', [6], 2, {
        dimensionGroupNumber: 2,
      });
      const shownAt = async (z: number, expected: string[]) => {
        plane.setViewState({ dimensionGroupNumber: 2 });
        plane.setViewReference({
          ...plane.getViewReference(),
          referencedImageId: imageIds[SLICES + z],
          cameraFocalPoint: [SIZE / 2, SIZE / 2, z],
        } as never);
        plane.render();
        await expect
          .poll(() => [12, 28].map((x) => look(plane, [x, Y, z])), {
            interval: 20,
            timeout: 4000,
          })
          .toEqual(expected);
      };
      await shownAt(6, ['red', 'blue']);
      await shownAt(5, ['red', 'picture']);
      await shownAt(4, ['picture', 'picture']);
      await shownAt(3, ['red', 'picture']);

      const row = (z: number) => (z * SIZE + Y) * SIZE + 40;
      const edit = (...slices: number[]) =>
        segmentation.modifySegment(
          segmentation.get('mask').segment(2),
          'add',
          ({ mask, dimensions }) => {
            expect(dimensions).toEqual([SIZE, SIZE, SLICES]);
            for (const z of slices)
              for (let y = -4; y < 4; y++)
                mask.fill(1, row(z) + y * SIZE, row(z) + y * SIZE + 8);
            return mask;
          },
          { viewport: panes[1], preview: true }
        );
      expect(await edit(2, 4)).toBe(false);
      expect(await edit(2, 6)).toBe(true);
      const nothing = ['picture', 'picture', 'picture'];
      const added = [nothing, ['blue', 'picture', 'blue']];
      await poll(44).toEqual(added);
      expect(segmentation.getPreview(panes[1]).accept()).toBe(true);
      await poll(44).toEqual(added);
      expect(history.undo(2)).toBe(true);
      await poll(44).toEqual([nothing, nothing]);
      await poll(12).toEqual(gap);
    }
  );

  test.each(['gpu', 'cpu'])(
    'shows a phase of the mask over another series, in each plane, on the %s',
    async (renderBackend) => {
      const imageIds = addSeries();
      const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      images.forEach((image, index) =>
        fill(image, index < SLICES ? [8, 16] : [40, 48], index < SLICES ? 1 : 2)
      );
      const ct = registerHeldImageStack({
        name: 'ct',
        sliceCount: SLICES,
        size: SIZE,
        value: () => GREY,
      });
      cleanups.push(() => ct.unregister());
      displaySetRegistry.add('ct', { imageIds: ct.imageIds });
      segmentation.addSegmentations([
        {
          segmentationId: 'mask',
          segments,
          representation: {
            type: Labelmap,
            data: {
              imageIds: images.map(({ imageId }) => imageId),
              referencedImageIds: imageIds,
            },
          },
        },
      ] as never);
      const panes: PlanarViewport[] = [];
      for (const orientation of [
        OrientationAxis.AXIAL,
        OrientationAxis.CORONAL,
      ]) {
        const pane = await openPane(orientation, 'ct', {
          renderBackend,
          orientation,
        });
        pane.setViewReference({
          ...pane.getViewReference(),
          cameraFocalPoint: [SIZE / 2, Y, 4],
        } as never);
        segmentation.get('mask').display.forViewport(pane).setVisible(true);
        panes.push(pane);
      }
      const shows = (expected: string[]) =>
        expect
          .poll(
            () =>
              panes.map((pane) => [12, 44].map((x) => look(pane, [x, Y, 4]))),
            { interval: 20, timeout: 4000 }
          )
          .toEqual([expected, expected]);
      await shows(['red', 'picture']);
      panes.forEach((pane) => {
        pane.setViewState({ dimensionGroupNumber: 2 });
        pane.render();
      });
      await shows(['picture', 'blue']);
    }
  );

  test('shows the copy of one phase of a drawn segment on that phase only', async () => {
    // Each pane shows the images one by one, as a stack.
    displaySetRegistry.add('cine', { imageIds: addSeries() });
    addTool(Freehand);
    const group = ToolGroupManager.createToolGroup('group');
    group.addTool(Freehand.toolName);
    group.setToolActive(Freehand.toolName, { bindings: [{ mouseButton: 1 }] });
    segmentation.addSegmentations([
      {
        segmentationId: 'rt',
        segments,
        source: { displaySetId: 'cine' },
        representation: { type: Contour },
      },
    ] as never);
    const panes = [];
    for (const phase of [1, 2]) {
      const pane = await openPane(`phase-${phase}`, 'cine', {
        initialImageIdIndex: phase === 1 ? 4 : SLICES + 4,
      });
      group.addViewport(pane.id, 'engine');
      context.forViewport(pane).configure({ activeSegmentationId: 'rt' });
      segmentation.get('rt').display.forViewport(pane).setVisible(true);
      panes.push(pane);
    }
    segmentation.segmentIndex.setActiveSegmentIndex('rt', 1);

    /** The segments that a pane draws, by the colour of their lines. */
    const lines = () =>
      panes.map(({ element }) =>
        [...element.querySelectorAll('svg.svg-layer path')]
          .map((path) => path.getAttribute('stroke'))
          .map((stroke) =>
            Object.keys(segments).find((index) =>
              stroke.includes(segments[index].color.join(', '))
            )
          )
          .sort()
      );
    const draws = (expected: string[][]) =>
      expect.poll(lines, { interval: 20, timeout: 4000 }).toEqual(expected);

    for (const [n, pane] of panes.entries()) {
      const middle = 60 + 30 * n;
      const ring = Array.from({ length: 13 }, (_, i) => {
        const angle = (i * Math.PI) / 6;
        return [
          middle + 25 * Math.cos(angle),
          middle + 25 * Math.sin(angle),
        ] as [number, number];
      });
      mouseDragPath(pane.element, ring);
      await draws([['1'], n ? ['1'] : []]);
    }

    const copy = (dimensionGroupNumber?: number, segmentIndex = 2) =>
      segmentation.copySegment({
        from: { segmentationId: 'rt', segmentIndex: 1 },
        to: { segmentationId: 'rt', segmentIndex },
        dimensionGroupNumber,
      });
    history.clear();
    expect(copy(1)).toBe(2);
    await draws([['1', '2'], ['1']]);
    // Without a phase, all of them.
    expect(copy(undefined, 3)).toBe(3);
    await draws([
      ['1', '2', '3'],
      ['1', '3'],
    ]);
    expect(history.undo()).toBe(true);
    await draws([['1', '2'], ['1']]);
    expect(history.undo()).toBe(true);
    await draws([['1'], ['1']]);
    expect(history.redo()).toBe(true);
    await draws([['1', '2'], ['1']]);
  });
});

test.each(['gpu', 'cpu'])(
  'edits images that are no regular grid without a volume, on the %s',
  async (renderBackend) => {
    stack = registerHeldImageStack({
      name: 'ct',
      sliceCount: 5,
      size: SIZE,
      value: () => GREY,
      position: (slice) => (slice > 2 ? slice + 7 : slice),
    });
    const { imageIds } = stack;
    displaySetRegistry.add('ct', { imageIds });
    const pane = await openPane('stack', 'ct', {
      renderBackend,
      initialImageIdIndex: 3,
    });
    const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    images.forEach((image) => fill(image, [8, 16], 1));
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        segments,
        representation: {
          type: Labelmap,
          data: {
            imageIds: images.map(({ imageId }) => imageId),
            referencedImageIds: imageIds,
          },
        },
      },
    ] as never);
    segmentation.get('mask').display.forViewport(pane).setVisible(true);
    context.forViewport(pane).configure({ activeSegmentationId: 'mask' });
    const seen = () => [12, 28].map((x) => look(pane, [x, Y, 10]));
    const poll = () => expect.poll(seen, { interval: 20, timeout: 4000 });
    await poll().toEqual(['red', 'picture']);
    const data = new Uint8Array(2 * SIZE * SIZE);
    for (const slice of [0, 1])
      for (let y = Y - 6; y < Y + 6; y++)
        data.fill(
          1,
          (slice * SIZE + y) * SIZE + 8,
          (slice * SIZE + y) * SIZE + 32
        );
    const grid = { imageIds: [imageIds[3], imageIds[1]] };
    expect(
      await segmentation.modifySegment(
        segmentation.get('mask').segment(2),
        'set',
        { grid, data },
        { viewport: pane, preview: true }
      )
    ).toBe(true);
    await poll().toEqual(['blue', 'blue']);
    expect(segmentation.getPreview(pane).accept()).toBe(true);
    await poll().toEqual(['blue', 'blue']);
    const at = (index: number, x: number) =>
      images[index].voxelManager.getAtIndex(Y * SIZE + x);
    expect([0, 1, 2, 3].map((index) => at(index, 28))).toEqual([0, 2, 0, 2]);
    expect(history.undo(2)).toBe(true);
    await poll().toEqual(['red', 'picture']);
    expect(cache.getVolumes()).toEqual([]);
  }
);
