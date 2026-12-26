import { afterEach, expect, test } from 'vitest';
import {
  cache,
  Enums as Core,
  imageLoader,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { Enums, segmentation } from '@cornerstonejs/tools';
import { cornerstoneNiftiImageLoader } from '@cornerstonejs/nifti-volume-loader';
import { editor } from '../../packages/codemods/test/editor/after';
import { niftiFile } from '../../packages/nifti-volume-loader/test/niftiFile';
import { setupTools, type ToolsContext } from './harness';

// The editor of packages/codemods/test/editor after its upgrade. Each choice
// that the codemod left to it does what the report says.

const { DefaultHistoryMemo: history } = utilities.HistoryMemo;
const segmentationId = 'organs';
const segmentIndex = 1;
let ctx: ToolsContext;

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  cache.purgeCache();
});

/** An MPR pane, as the legacy volume viewport showed one, with a mask. */
async function openMpr() {
  ctx = await setupTools({
    viewport: {
      renderMode: 'vtkGpuVolumeSlice',
      orientation: Core.OrientationAxis.CORONAL,
    },
  });
  const images = imageLoader.createAndCacheDerivedLabelmapImages(ctx.imageIds);
  const imageIds = images.map((image) => image.imageId);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { label: 'Liver' } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { imageIds, referencedImageIds: ctx.imageIds },
      },
    },
  ]);
  history.clear();
  const marked = () =>
    images.reduce(
      (count, image) =>
        count + image.getPixelData().filter((value) => value !== 0).length,
      0
    );
  return { app: editor(ctx.viewport), viewport: ctx.viewport, marked };
}

test('the reset keeps the slice, and the advice of the report goes to the middle', async () => {
  const { app, viewport } = await openMpr();
  const middle = Math.floor(viewport.getNumberOfSlices() / 2);
  expect(viewport.getSliceIndex()).toBe(middle);

  await viewport.setImageIdIndex(middle + 3);
  viewport.setViewFraming({ zoom: 2 });
  viewport.resetViewState();
  expect(viewport.getSliceIndex()).toBe(middle + 3);
  expect(viewport.getViewFraming().zoom).toBeCloseTo(1);

  viewport.setViewFraming({ zoom: 2 });
  await app.reset();
  expect(viewport.getSliceIndex()).toBe(middle);
  expect(viewport.getViewFraming().zoom).toBeCloseTo(1);
});

test('each edit is one undo step without the option, and loaded names are none', async () => {
  const { app, viewport, marked } = await openMpr();
  const label = (index: number) =>
    segmentation.state.getSegmentation(segmentationId).segments[index]?.label;
  const undoAll = () => {
    let steps = 0;
    while (history.undo()) steps++;
    return steps;
  };

  expect(app.loadNames(new Map([[1, 'From file']]))).toBe(true);
  expect(label(1)).toBe('From file');
  expect(history.canUndo).toBe(false);

  const added = app.addSegment('Spleen') as number;
  expect(app.rename(added, 'Kidney')).toBe(true);
  // The volume on display has the grid of the mask.
  const grid = cache.getVolume(viewport.getVolumeId());
  expect(await app.paint(grid, segmentIndex, 40)).toBe(true);
  expect(marked()).toBe(1);
  expect(app.clear(segmentIndex)).toBe(true);
  expect(marked()).toBe(0);

  expect(history.undo()).toBe(true);
  expect(marked()).toBe(1);
  expect(undoAll()).toBe(3);
  expect([marked(), label(added), label(1)]).toEqual([
    0,
    undefined,
    'From file',
  ]);
});

test('a model shows a preview, and a missing segment gives false', async () => {
  const { app, viewport, marked } = await openMpr();
  const model = async ({ mask }: { mask: Uint8Array }) => mask.fill(1, 0, 3);

  expect(await app.predict(7, model)).toBe(false);
  expect(await app.predict(segmentIndex, model)).toBe(true);
  expect(marked()).toBe(0);
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(marked()).toBe(3);
  expect(history.undo()).toBe(true);
  expect(segmentation.getPreview(viewport)).toBeDefined();
});

test('a NIfTI file opens with all its volumes or its only one', async () => {
  const { app } = await openMpr();
  imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);

  for (const [dims, groups] of [
    [[8, 8, 4], undefined],
    [[8, 8, 4, 3], 3],
  ] as const) {
    const file = niftiFile({ type: 'INT16', dims: [...dims], raw: (i) => i });
    const url = URL.createObjectURL(new Blob([file]));
    const volume = (await app.open(url)) as Types.IDynamicImageVolume;
    expect(volume.dimensions).toEqual([8, 8, 4]);
    expect(volume.numDimensionGroups).toBe(groups);
    URL.revokeObjectURL(url);
  }
});
