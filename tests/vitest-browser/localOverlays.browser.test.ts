import { afterEach, expect, test, vi } from 'vitest';
import {
  addImageSlicesToViewports,
  displaySetRegistry,
  cache,
  imageLoader,
  utilities,
  PlanarViewport,
  getRenderingEngine,
} from '@cornerstonejs/core';
import { createPlanarViewport, type PlanarViewportContext } from './harness';

const panes: PlanarViewportContext[] = [];
async function pane() {
  const ctx = await createPlanarViewport({ renderMode: 'vtkFrame' });
  panes.push(ctx);
  return ctx.viewport;
}
afterEach(() => {
  vi.restoreAllMocks();
  while (panes.length) panes.pop().cleanup();
  getRenderingEngine('test-thumbnails')?.destroy();
});
const imageOf = (v: PlanarViewport, id: string) =>
  v.getActors().find((e) => e.displaySetId === id)?.referencedId;
const overlay = (imageId: string, displaySetId = 'same') => ({
  imageId,
  displaySetId,
  reference: {
    kind: 'segmentation' as const,
    segmentationId: 'test',
    representationUID: displaySetId,
    labelmapId: imageId,
  },
});

test('two panes may concurrently show different images of the same representation without registering either one', async () => {
  const a = await pane(),
    b = await pane();
  const [left, right] = imageLoader.createAndCacheDerivedLabelmapImages(
    a.getImageIds()
  );
  const app = { imageIds: ['app'] };
  displaySetRegistry.add('same', app);
  await Promise.all([
    a.addImages([overlay(left.imageId)]),
    b.addImages([overlay(right.imageId)]),
  ]);
  expect(imageOf(a, 'same')).toBe(left.imageId);
  expect(a.getDisplaySets().map((item) => item.displaySetId)).toContain('same');
  expect(
    a
      .getDisplaySets({ includeSegmentations: false })
      .map((item) => item.displaySetId)
  ).toEqual([a.getSourceDisplaySetId()]);
  expect(imageOf(b, 'same')).toBe(right.imageId);
  expect(displaySetRegistry.get('same')).toBe(app);
  const shown = a.getDisplaySets();
  delete shown[1].options.role;
  await expect(a.setDisplaySets(shown[1])).rejects.toThrow(/source/);
  await a.setDisplaySets(...shown);
  expect(imageOf(a, 'same')).toBe(left.imageId);
  expect(imageOf(b, 'same')).toBe(right.imageId);
  expect(displaySetRegistry.get('same')).toBe(app);
  a.removeDisplaySet('same');
  await a.addDisplaySet('same', shown[1].options);
  expect(imageOf(a, 'same')).toBe(left.imageId);
  a.removeDisplaySet('same');
  expect(imageOf(b, 'same')).toBe(right.imageId);
  displaySetRegistry.add(left.imageId, app);
  await a.addImages([{ imageId: left.imageId }]);
  expect(displaySetRegistry.get(left.imageId)).toBe(app);
  b.destroy();
  expect(displaySetRegistry.get('same')).toBe(app);
});

test('removal invalidates queued and in-flight mounts, including after immediate id reuse', async () => {
  const v = await pane();
  const [left, right] = imageLoader.createAndCacheDerivedLabelmapImages(
    v.getImageIds()
  );
  const callback = vi.fn();
  const first = v.addImages([{ ...overlay(left.imageId), callback }]);
  v.removeDisplaySet('same');
  await first;
  expect(imageOf(v, 'same')).toBeUndefined();
  expect(callback).not.toHaveBeenCalled();
  const pending = v.addImages([{ ...overlay(left.imageId), callback }]);
  v.removeDisplaySet('same');
  const latest = v.addImages([overlay(right.imageId)]);
  await Promise.all([pending, latest]);
  expect(callback).not.toHaveBeenCalled();
  expect(imageOf(v, 'same')).toBe(right.imageId);
  const source = v.getSourceDisplaySetId();
  await expect(v.addImages([overlay(left.imageId, source)])).rejects.toThrow(
    /source/
  );
  expect(v.getSourceDisplaySetId()).toBe(source);
  expect(displaySetRegistry.has('same')).toBe(false);
});

test('addImageSlicesToViewports awaits the actual mount and propagates a refusal', async () => {
  const v = await pane();
  const [image] = imageLoader.createAndCacheDerivedLabelmapImages(
    v.getImageIds()
  );
  const engine = getRenderingEngine(v.renderingEngineId);
  await addImageSlicesToViewports(engine, [overlay(image.imageId)], [v.id]);
  expect(imageOf(v, 'same')).toBe(image.imageId);
  vi.spyOn(v, 'addImages').mockRejectedValueOnce(new Error('mount refused'));
  await expect(
    addImageSlicesToViewports(engine, [overlay(image.imageId)], [v.id])
  ).rejects.toThrow('mount refused');
});

test('a failed thumbnail leaves no temporary node or viewport and another render succeeds', async () => {
  const v = await pane();
  const image = cache.getImage(v.getImageIds()[0]);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 100;
  const id = 'test-thumbnails';
  const render = () =>
    utilities.renderToCanvasGPU(canvas, image, undefined, id);
  vi.spyOn(PlanarViewport.prototype, 'renderImageObject').mockRejectedValueOnce(
    new Error('deliberate failure')
  );
  await expect(render()).rejects.toThrow('deliberate failure');
  expect(document.querySelectorAll('[viewport-id-for-remove]')).toHaveLength(0);
  expect(getRenderingEngine(id)?.getViewports() ?? []).toHaveLength(0);
  await Promise.all([render(), render()]);
  await expect
    .poll(() => getRenderingEngine(id)?.getViewports().length ?? 0)
    .toBe(0);
  expect(document.querySelectorAll('[viewport-id-for-remove]')).toHaveLength(0);
});
