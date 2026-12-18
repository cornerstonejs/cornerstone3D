import { afterEach, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  eventTarget,
  Enums as Core,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import {
  BrushTool,
  context,
  segmentation,
  Enums,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { setupTools, type ToolsContext, renderAndWait } from './harness';
import { mouseClick } from './harness/tools';

// A labelmap volume derived from the reconstruction of a series with a
// missing slice. The reconstruction has one even step, so its grid puts the
// frames after the gap off the planes of their images.

let ctx: ToolsContext;
afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
});

const SPECIFICATION = [0, 1, 3, 4];
const LONGER_RUN = [0, 1, 3, 4, 5, 6, 7, 8, 9];
const history = utilities.HistoryMemo.DefaultHistoryMemo;

async function series(
  depths: number[],
  run: (imageIds: string[]) => Promise<void>
) {
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: {
      skipDisplaySets: true,
      width: 256,
      height: 256,
      stack: { sliceCount: depths.length, barWidth: 0 },
    },
  });
  const { imageIds } = ctx;
  const planes = imageIds.map((id) => metaData.get('imagePlaneModule', id));
  const provider = (type: string, id: string) => {
    const i = imageIds.indexOf(id);
    if (type === 'imagePlaneModule' && i >= 0)
      return { ...planes[i], imagePositionPatient: [0, 0, depths[i]] };
  };
  metaData.addProvider(provider, 20000);
  try {
    await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));
    await run(imageIds);
  } finally {
    metaData.removeProvider(provider);
  }
}

/** What an application does: reconstruct the series, derive a labelmap volume. */
function labelmapVolume(imageIds: string[]) {
  const reconstruction = volumeLoader.createAndCacheVolumeFromImagesSync(
    'local:irregular',
    imageIds
  );
  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(
    reconstruction.volumeId
  );
  // The label at (32, 32) of the frame of each image, as an export reads it.
  const labels = () =>
    imageIds.map((id) => {
      const frame = mask.imageIds[mask.referencedImageIds.indexOf(id)];
      return cache.getImage(frame).voxelManager.getAtIJK(32, 32, 0);
    });
  return { reconstruction, mask, labels };
}

async function showMask(
  data:
    | { volumeId: string }
    | { imageIds: string[]; referencedImageIds: string[] }
) {
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: { color: [0, 255, 0] } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data,
      },
    },
  ]);
  context.forViewport(ctx.viewport).configure({ activeSegmentationId: 'mask' });
  segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
  segmentation
    .get('mask')
    .display.setStyle(
      { renderFill: true, fillAlpha: 1, renderOutline: false },
      'Labelmap'
    );
  await renderAndWait(ctx.element, ctx.viewport);
  await expect.poll(() => ctx.viewport.getRenderPlan().length).toBe(2);
}

function setBrush(activeStrategy = 'FILL_INSIDE_CIRCLE', radius = 2) {
  ctx.toolGroup.addToolInstance('paint', BrushTool.toolName, {
    activeStrategy,
    preview: { enabled: false },
  });
  ctx.toolGroup.setToolActive('paint', {
    bindings: [{ mouseButton: Enums.MouseBindings.Secondary }],
  });
  toolUtilities.segmentation.setBrushSizeForToolGroup(ctx.toolGroupId, radius);
  history.clear();
}

async function centre(point: Types.Point3, imageIdIndex?: number) {
  ctx.viewport.setViewState({
    slice:
      imageIdIndex === undefined
        ? { kind: 'volumePoint', sliceWorldPoint: point }
        : { kind: 'stackIndex', imageIdIndex },
    anchorWorld: point,
    anchorCanvas: [0.5, 0.5],
  });
  await renderAndWait(ctx.element, ctx.viewport);
}

/** How much greener than grey the pane draws a point: the mask fill. */
function green(point: Types.Point3) {
  const view = ctx.viewport;
  const canvas = view.getCanvas();
  const [x, y] = view.worldToCanvas(point);
  const [red, green] = canvas
    .getContext('2d')
    .getImageData(
      Math.round((x * canvas.width) / view.element.clientWidth),
      Math.round((y * canvas.height) / view.element.clientHeight),
      1,
      1
    ).data;
  return green - red;
}

const paint = () =>
  mouseClick(ctx.element, [128, 128], {
    button: Enums.MouseBindings.Secondary,
  });

test.each([
  ['the specification', SPECIFICATION],
  ['a longer run after the gap', LONGER_RUN],
])(
  'in %s, a brush on the 3 mm image stores, draws and picks the 3 mm frame',
  async (_, depths) => {
    await series(depths, async (imageIds) => {
      const { viewport: v } = ctx;
      const { mask, labels } = labelmapVolume(imageIds);
      const image = depths.indexOf(3);
      displaySetRegistry.add('ct', { imageIds });
      await v.setDisplaySets({
        displaySetId: 'ct',
        options: {
          orientation: Core.OrientationAxis.ACQUISITION,
          initialImageIdIndex: image,
        },
      });
      await showMask({ volumeId: mask.volumeId });
      setBrush();
      const point: Types.Point3 = [32, 32, 3];
      await centre(point, image);
      expect(v.getVolumeId()).toBeUndefined();
      expect(v.getCurrentImageId()).toBe(imageIds[image]);
      paint();
      const expected = imageIds.map((_, i) => Number(i === image));
      await expect.poll(labels).toEqual(expected);
      await expect.poll(() => green(point)).toBeGreaterThan(150);
      expect(
        toolUtilities.segmentation.getSegmentIndexAtWorldPoint('mask', point, {
          viewport: v,
        })
      ).toBe(1);
      expect(history.undo()).toBe(true);
      expect(labels()).toEqual(imageIds.map(() => 0));
      await expect.poll(() => green(point)).toBeLessThan(20);
      expect(history.redo()).toBe(true);
      expect(labels()).toEqual(expected);
    });
  },
  16000
);

test('a brush on the 3 mm image of a pane that draws the images and names their cached reconstruction stores the 3 mm frame', async () => {
  await series(LONGER_RUN, async (imageIds) => {
    const { viewport: v } = ctx;
    const { reconstruction, mask, labels } = labelmapVolume(imageIds);
    const image = LONGER_RUN.indexOf(3);
    displaySetRegistry.add('ct', {
      imageIds,
      volumeId: reconstruction.volumeId,
    });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: {
        orientation: Core.OrientationAxis.ACQUISITION,
        initialImageIdIndex: image,
      },
    });
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    const point: Types.Point3 = [32, 32, 3];
    await centre(point, image);
    // The cache holds the volume of the images, so the pane names it, and
    // it still draws the images: the stroke follows the picture.
    expect(v.getVolumeId()).toBe(reconstruction.volumeId);
    expect(v.getVolumeIds()).toEqual([reconstruction.volumeId]);
    expect(v.getCurrentMode()).toBe('stack');
    expect(v.getCurrentImageId()).toBe(imageIds[image]);
    paint();
    await expect
      .poll(labels)
      .toEqual(imageIds.map((_, i) => Number(i === image)));
  });
}, 16000);

test('a sphere reaches the same frames as on a labelmap given as images', async () => {
  await series(LONGER_RUN, async (imageIds) => {
    const { viewport: v } = ctx;
    const image = LONGER_RUN.indexOf(5);
    displaySetRegistry.add('ct', { imageIds });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: {
        orientation: Core.OrientationAxis.ACQUISITION,
        initialImageIdIndex: image,
      },
    });
    setBrush('FILL_INSIDE_SPHERE', 1.5);
    const sphere = async (labels: () => number[]) => {
      await centre([32, 32, 5], image);
      paint();
      await expect.poll(() => labels().some(Boolean)).toBe(true);
      const painted = labels();
      expect(history.undo()).toBe(true);
      expect(labels().some(Boolean)).toBe(false);
      segmentation.removeSegmentation('mask');
      return painted;
    };
    // Each image has its own frame, which the brush reaches by its plane.
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    await showMask({
      imageIds: frames.map((f) => f.imageId),
      referencedImageIds: imageIds,
    });
    const byImage = await sphere(() =>
      frames.map((f) => f.voxelManager.getAtIJK(32, 32, 0))
    );
    const { mask, labels } = labelmapVolume(imageIds);
    await showMask({ volumeId: mask.volumeId });
    expect(await sphere(labels)).toEqual(byImage);
  });
}, 20000);

test('a pane on the same reconstruction paints the frame its slice draws', async () => {
  await series(LONGER_RUN, async (imageIds) => {
    const { viewport: v } = ctx;
    const { reconstruction, mask, labels } = labelmapVolume(imageIds);
    displaySetRegistry.add('ct', {
      imageIds,
      volumeId: reconstruction.volumeId,
    });
    await v.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: Core.OrientationAxis.AXIAL },
    });
    expect(v.getVolumeId()).toBe(reconstruction.volumeId);
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    // Slice k of the reconstruction draws its image k, which is not at k mm.
    const k = reconstruction.imageIds.indexOf(imageIds[LONGER_RUN.indexOf(3)]);
    const point = reconstruction.imageData.indexToWorld([
      32,
      32,
      k,
    ]) as Types.Point3;
    await centre(point);
    paint();
    await expect.poll(labels).toEqual(LONGER_RUN.map((z) => Number(z === 3)));
    await expect.poll(() => green(point)).toBeGreaterThan(150);
    expect(history.undo()).toBe(true);
    expect(labels()).toEqual(imageIds.map(() => 0));
  });
}, 16000);

test('an edit at the gap is refused before any write', async () => {
  await series(SPECIFICATION, async (imageIds) => {
    const { viewport: v } = ctx;
    const { mask, labels } = labelmapVolume(imageIds);
    // Another regular volume of the same frame of reference, with a slice at 2 mm.
    const other = volumeLoader.createLocalVolume('local:regular', {
      scalarData: new Uint8Array(64 * 64 * 5),
      dimensions: [64, 64, 5],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: {
        Modality: 'CT',
        FrameOfReferenceUID: metaData.get('imagePlaneModule', imageIds[0])
          .frameOfReferenceUID,
        PhotometricInterpretation: 'MONOCHROME2',
        SamplesPerPixel: 1,
        BitsAllocated: 8,
        BitsStored: 8,
        HighBit: 7,
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        PixelSpacing: [1, 1],
        Columns: 64,
        Rows: 64,
        VOILUTFunction: 'LINEAR',
        PixelRepresentation: 0,
        voiLut: [{ windowCenter: 128, windowWidth: 256 }],
      } as Types.Metadata,
    });
    displaySetRegistry.add('regular', { volumeId: other.volumeId });
    await v.setDisplaySets({
      displaySetId: 'regular',
      options: { orientation: Core.OrientationAxis.AXIAL },
    });
    await showMask({ volumeId: mask.volumeId });
    setBrush();
    await centre([32, 32, 2]);
    const refused: { reason: string }[] = [];
    const onRefuse = (evt: CustomEvent) => refused.push(evt.detail);
    eventTarget.addEventListener(Enums.Events.CHANGE_REFUSED, onRefuse);
    try {
      paint();
      await expect
        .poll(() => refused.map(({ reason }) => reason))
        .toEqual(['representation']);
      await renderAndWait(ctx.element, v);
      expect(labels()).toEqual([0, 0, 0, 0]);
      expect(history.canUndo).toBe(false);
    } finally {
      eventTarget.removeEventListener(Enums.Events.CHANGE_REFUSED, onRefuse);
    }
  });
}, 16000);
