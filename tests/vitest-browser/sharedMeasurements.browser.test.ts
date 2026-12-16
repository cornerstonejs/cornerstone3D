import { afterEach, expect, test } from 'vitest';
import {
  Enums,
  imageLoader,
  metaData,
  displaySetRegistry,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { LengthTool, annotation, context } from '@cornerstonejs/tools';
import { setupTools, type ToolsContext } from './harness';

let ctx: ToolsContext;
const peers: HTMLElement[] = [];
const provider = (type: string, id: string) => {
  if (!id?.startsWith?.('shared:')) return;
  const [, set, group] = id.split(':');
  if (type === 'TemporalPositionIdentifier') return Number(group);
  if (type === 'generalSeriesModule')
    return { modality: set === 'ct' ? 'CT' : 'PT', seriesInstanceUID: set };
  if (type === 'voiLutModule')
    return { windowWidth: 256, windowCenter: 128, voiLUTFunction: 'LINEAR' };
};
afterEach(() => {
  ctx?.cleanup();
  peers.splice(0).forEach((element) => element.remove());
  metaData.removeProvider(provider);
});
function register(set: string, size: number, frame = 'shared', phases = 1) {
  const offset = (64 / size - 1) / 2;
  const imageIds = Array.from({ length: phases * 9 }, (_, i) => {
    const id = 'shared:' + set + ':' + (Math.floor(i / 9) + 1) + ':' + (i % 9);
    imageLoader.createAndCacheLocalImage(id, {
      scalarData: new Uint16Array(size * size).fill(50),
      dimensions: [size, size],
      spacing: [64 / size, 64 / size],
      origin: [offset, offset, 2 * (i % 9)],
      frameOfReferenceUID: frame,
    });
    return id;
  });
  displaySetRegistry.add(set, {
    imageIds,
    ...(phases > 1
      ? { volumeId: 'cornerstoneStreamingDynamicImageVolume:' + set }
      : {}),
  });
}
const share = (v: PlanarViewport) =>
  context
    .forViewport(v)
    .configure({ scope: { annotation: { dimensionGroup: 'same' } } });
const lines = (v: PlanarViewport) =>
  v.element.querySelectorAll('svg line,svg path').length;
async function start() {
  ctx = await setupTools({
    tools: [LengthTool],
    viewport: { skipDisplaySets: true },
  });
  ctx.toolGroup.setToolEnabled(LengthTool.toolName);
  metaData.addProvider(provider, 10000);
  register('ct', 64);
  await ctx.viewport.setDisplaySets({ displaySetId: 'ct' });
  await ctx.viewport.setImageIdIndex(4);
  return ctx.viewport;
}
async function peer(id: string, displaySetId: string, axial = false) {
  const element = document.createElement('div');
  element.style.cssText = 'width:180px;height:180px';
  document.body.append(element);
  peers.push(element);
  ctx.renderingEngine.enableElement({
    element,
    viewportId: id,
    type: Enums.ViewportType.PLANAR,
  });
  const v = ctx.renderingEngine.getViewport(id) as PlanarViewport;
  await v.setDisplaySets({
    displaySetId,
    ...(axial ? { options: { orientation: Enums.OrientationAxis.AXIAL } } : {}),
  });
  ctx.toolGroup.addViewport(id, ctx.renderingEngine.id);
  if (axial)
    v.setViewReference({
      ...v.getViewReference(),
      cameraFocalPoint: [30, 30, 8],
    });
  else await v.setImageIdIndex(4);
  return v;
}
test.each([32, 64])(
  'a CT Length shares its world plane with a %i pixel PET grid in either orientation mode',
  async (size) => {
    const ct = await start();
    register('pt', size);
    const pet = await peer('pet', 'pt');
    const mpr = await peer('reformatted', 'pt', true);
    const { annotationUID } = LengthTool.hydrate(ct, [
      [20, 30, 8],
      [40, 30, 8],
    ]);
    const inspect = (v: PlanarViewport) =>
      context.forViewport(v).inspect({ annotationUID });
    await expect.poll(() => lines(ct)).toBeGreaterThan(0);
    for (const v of [pet, mpr]) {
      expect(inspect(v)).toMatchObject({ eligible: false, reason: 'scope' });
      expect(lines(v)).toBe(0);
      share(v);
      expect(inspect(v)).toMatchObject({ eligible: true, wouldDraw: true });
      await expect.poll(() => lines(v)).toBeGreaterThan(0);
    }
    const eye = annotation.get(annotationUID).display.forViewport(pet);
    eye.setVisible(false);
    await expect.poll(() => lines(pet)).toBe(0);
    expect(inspect(mpr).wouldDraw).toBe(true);
    eye.setVisible(true);
    await pet.setImageIdIndex(5);
    expect(inspect(pet).wouldDraw).toBe(false);
    await expect.poll(() => lines(pet)).toBe(0);
    const reverse = LengthTool.hydrate(pet, [
      [20, 30, 10],
      [40, 30, 10],
    ]);
    share(ct);
    const reverseDraw = () =>
      context.forViewport(ct).inspect({ annotationUID: reverse.annotationUID })
        .wouldDraw;
    expect(reverseDraw()).toBe(false);
    await ct.setImageIdIndex(5);
    expect(reverseDraw()).toBe(true);
    expect(inspect(ct).wouldDraw).toBe(false);
    await expect.poll(() => lines(ct)).toBeGreaterThan(0);
    register('unrelated', size, 'another-frame');
    await pet.setDisplaySets({ displaySetId: 'unrelated' });
    await pet.setImageIdIndex(4);
    expect(inspect(pet).eligible).toBe(false);
  }
);
test('shared measurements still require a compatible phase', async () => {
  const ct = await start();
  register('cine', 32, 'shared', 2);
  const pet = await peer('cine', 'cine', true);
  const { annotationUID } = LengthTool.hydrate(
    ct,
    [
      [20, 30, 8],
      [40, 30, 8],
    ],
    { dimensionGroupNumber: 2 }
  );
  share(pet);
  const inspect = () => context.forViewport(pet).inspect({ annotationUID });
  expect(inspect().eligible).toBe(false);
  pet.setViewState({ dimensionGroupNumber: 2 });
  expect(inspect().wouldDraw).toBe(true);
});
