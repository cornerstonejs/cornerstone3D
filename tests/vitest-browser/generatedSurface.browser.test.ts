import { afterEach, expect, test, vi } from 'vitest';
import {
  cache,
  volumeLoader,
  imageLoader,
  utilities,
  Enums as CoreEnums,
  type PlanarViewport,
  type VolumeViewport3D,
  type Types,
} from '@cornerstonejs/core';
import { context, Enums, segmentation, unload } from '@cornerstonejs/tools';
import * as polySeg from '../../packages/polymorphic-segmentation/src';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { surfaceForLabelmap } from '../../packages/tools/src/stateManagement/segmentation/generatedSurfaces';
import { getConfig, setConfig } from '../../packages/tools/src/config';
import { setupTools, type ToolsContext } from './harness';

const id = 'surface-source';
const target = { segmentationId: id, segmentIndex: 1 };
const { Labelmap, Surface } = Enums.SegmentationRepresentations;
let ctx: ToolsContext;
const cleanup: Array<() => void> = [];
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const tick = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  );
const wait = (check: () => void) => vi.waitFor(check, { timeout: 6000 });
let config: ReturnType<typeof getConfig>;

function block(width: number) {
  const data = new Uint8Array(64 * 64 * 12);
  for (let z = 1; z <= 10; ++z) {
    for (let y = 20; y < 32; ++y) {
      const start = (z * 64 + y) * 64 + 20;
      data.fill(1, start, start + width);
    }
  }
  return data;
}

async function init(skipDisplaySets = false) {
  ctx = await setupTools({
    viewport: {
      skipDisplaySets,
      renderMode: 'vtkCpuSlice',
      stack: { sliceCount: 12 },
      width: 256,
      height: 256,
    },
  });
  config = getConfig();
  const compute = vi.fn(polySeg.computeSurfaceData);
  setConfig({
    ...config,
    addons: {
      ...config.addons,
      polySeg: { ...polySeg, computeSurfaceData: compute },
    },
  });
  return compute;
}

function addMask() {
  volumeLoader.createLocalVolume(id, {
    scalarData: block(12),
    dimensions: [64, 64, 12],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: {
      Modality: 'SEG',
      FrameOfReferenceUID: ctx.viewport.getFrameOfReferenceUID(),
      PhotometricInterpretation: 'MONOCHROME2',
      SamplesPerPixel: 1,
      BitsAllocated: 8,
      BitsStored: 8,
      PixelRepresentation: 0,
      HighBit: 7,
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [1, 1],
      Columns: 64,
      Rows: 64,
      VOILUTFunction: 'LINEAR',
      voiLut: [{ windowWidth: 255, windowCenter: 128 }],
      SeriesInstanceUID: id,
    },
  });
  segmentation.addSegmentations([
    {
      segmentationId: id,
      segments: { 1: { label: 'Region' } },
      representation: { type: Labelmap, data: { volumeId: id } },
    },
  ]);
}
async function start() {
  const compute = await init();
  addMask();
  context.forViewport(ctx.viewport).configure({ activeSegmentationId: id });
  const local = segmentation.get(id).display.forViewport(ctx.viewport);
  local.setRepresentation(Surface);
  await vi.waitFor(() => expect(surface()).toBeDefined(), { timeout: 6000 });
  return { local, compute };
}

function surface() {
  return segmentation.state
    .getSegmentation(id)
    ?.representationData.Surface?.geometryIds.get(1);
}

function shape(geometryId: string) {
  const mesh = cache.getGeometry(geometryId).data as Types.ISurface;
  return {
    points: mesh.points.length / 3,
    maxX: Math.max(...Array.from(mesh.points).filter((_, i) => i % 3 === 0)),
  };
}

afterEach(() => {
  if (segmentation.state.getSegmentation(id)) unload({ segmentationId: id });
  while (cleanup.length) cleanup.pop()();
  ctx?.cleanup();
  if (config) setConfig(config);
  ctx = config = undefined;
});

test('rebuilds the surface on demand after the last viewer switches to Labelmap', async () => {
  const { local, compute } = await start();
  const original = shape(surface());
  local.setRepresentation(Labelmap);
  await tick();
  expect(await segmentation.editSegmentMask(target, () => block(6))).toBe(true);
  const reference = await polySeg.computeSurfaceData(id, {
    viewport: ctx.viewport,
  });
  const freshId = reference.geometryIds.get(1);
  const fresh = shape(freshId);
  cache.removeGeometryLoadObject(freshId);
  expect(fresh.maxX).toBeLessThan(original.maxX);
  expect(compute).toHaveBeenCalledTimes(1);
  local.setRepresentation(Surface);
  await vi.waitFor(() => expect(surface() && shape(surface())).toEqual(fresh), {
    timeout: 2500,
  });
  expect(context.forViewport(ctx.viewport).activeSegmentationId).toBe(id);
}, 15000);

function enable(viewportId: string, type = CoreEnums.ViewportType.PLANAR) {
  const element = document.createElement('div');
  element.style.cssText = 'width:200px;height:200px';
  document.body.append(element);
  cleanup.push(() => element.remove());
  ctx.renderingEngine.enableElement({ viewportId, type, element });
}

async function peer(viewportId = 'peer', displaySetId = ctx.displaySetId) {
  enable(viewportId);
  const viewport = ctx.renderingEngine.getViewport<PlanarViewport>(viewportId);
  await viewport.setDisplaySets({ displaySetId });
  context.forViewport(viewport).configure({ activeSegmentationId: id });
  return viewport;
}

test('refreshes a visible surface after accepting a preview, undo and redo but reuses it on rejection, style and eye changes', async () => {
  const { local, compute } = await start();
  const original = surface();
  const before = shape(original);
  const editor = await peer();
  const editing = segmentation.get(id).display.forViewport(editor);
  editing.setRepresentation(Labelmap);
  local.setStyle({ color: [225, 190, 80] }, Surface);
  local.setVisible(false);
  await tick();
  local.setVisible(true);
  const preview = () =>
    segmentation.editSegmentMask(target, () => block(6), {
      viewport: editor,
      preview: true,
      recordHistory: true,
    });
  expect(await preview()).toBe(true);
  expect(segmentation.getPreview(editor).reject()).toBe(true);
  await tick();
  expect(surface()).toBe(original);
  expect(compute).toHaveBeenCalledTimes(1);
  expect(await preview()).toBe(true);
  expect(segmentation.getPreview(editor).accept()).toBe(true);
  await wait(() =>
    expect(surface() && shape(surface()).maxX).toBeLessThan(before.maxX)
  );
  const after = shape(surface());
  expect(cache.getGeometry(original)).toBeUndefined();
  expect(history.undo()).toBe(true);
  await wait(() => expect(surface() && shape(surface())).toEqual(before));
  expect(history.redo()).toBe(true);
  await wait(() => expect(surface() && shape(surface())).toEqual(after));
  expect(compute).toHaveBeenCalledTimes(4);
  expect(
    context.forViewport(ctx.viewport).inspect({ segmentationId: id })
      .representation
  ).toBe(Surface);
  expect(
    context.forViewport(editor).inspect({ segmentationId: id }).representation
  ).toBe(Labelmap);
  expect(context.forViewport(editor).activeSegmentationId).toBe(id);
}, 20000);

test('rebuilds on a new viewport after all panes displaying the mesh close', async () => {
  const { compute } = await start();
  const old = shape(surface());
  ctx.renderingEngine.disableElement(ctx.viewportId);
  expect(await segmentation.editSegmentMask(target, () => block(6))).toBe(true);
  expect(surface()).toBeUndefined();
  const other = await peer('reopened');
  segmentation.get(id).display.forViewport(other).setRepresentation(Surface);
  await wait(() =>
    expect(surface() && shape(surface()).maxX).toBeLessThan(old.maxX)
  );
  expect(compute).toHaveBeenCalledTimes(2);
}, 15000);

test('replaces the actual 3D actor after an edit, and removes it when the mask becomes empty', async () => {
  const { local, compute } = await start();
  local.setRepresentation(Labelmap);
  enable('three', CoreEnums.ViewportType.VOLUME_3D);
  const three = ctx.renderingEngine.getViewport<VolumeViewport3D>('three');
  const actorIds = () =>
    three
      .getActors()
      .filter((actor) => actor.representationUID)
      .map((actor) => actor.referencedId);
  segmentation.get(id).display.forViewport(three).setRepresentation(Surface);
  const initial = surface();
  await wait(() => expect(actorIds()).toEqual([initial]));
  expect(compute).toHaveBeenCalledTimes(1);
  const camera = {
    parallelProjection: true,
    focalPoint: [25, 25, 5] as Types.Point3,
    position: [25, 25, -110] as Types.Point3,
    viewUp: [0, -1, 0] as Types.Point3,
    parallelScale: 24,
  };
  three.setViewState(camera);
  expect(await segmentation.editSegmentMask(target, () => block(6))).toBe(true);
  await wait(() => {
    expect(surface()).toBeDefined();
    expect(surface()).not.toBe(initial);
    expect(actorIds()).toEqual([surface()]);
  });
  expect(three.getViewState()).toMatchObject(camera);
  expect(await segmentation.editSegmentMask(target, () => block(0))).toBe(true);
  await wait(() => expect(actorIds()).toEqual([]));
  expect(surface()).toBeUndefined();
}, 18000);

async function dynamicStudy() {
  const compute = await init(true);
  const study = createStudy();
  cleanup.push(study.dispose);
  const left = ctx.viewport;
  await left.setDisplaySets({ displaySetId: study.displaySetId });
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(
    study.imageIds
  );
  segmentation.addSegmentations([
    {
      segmentationId: id,
      segments: { 1: { label: 'Region' } },
      representation: {
        type: Labelmap,
        data: {
          imageIds: frames.map((f) => f.imageId),
          referencedImageIds: study.imageIds,
        },
      },
    },
  ]);
  const right = await peer('right', study.displaySetId);
  const third = await peer('other', study.displaySetId);
  for (const viewport of [left, right, third]) {
    await viewport.ensureVolume();
    viewport.setViewState({
      dimensionGroupNumber: viewport === right ? 20 : 10,
    });
    context.forViewport(viewport).configure({ activeSegmentationId: id });
    viewport.render();
  }
  const edit = (viewport: PlanarViewport, width: number) =>
    segmentation.editSegmentMask(
      target,
      ({ dimensions }) => {
        expect(dimensions).toEqual([64, 64, 5]);
        return block(width).slice(0, 64 * 64 * 5);
      },
      { viewport }
    );
  expect(await edit(left, 12)).toBe(true);
  expect(await edit(right, 6)).toBe(true);
  return { compute, left, right, third, edit };
}

test('a shared conversion follows its original group even when either pane changes groups in flight', async () => {
  const { compute, left, third } = await dynamicStudy();
  const request = (view: PlanarViewport) =>
    surfaceForLabelmap(segmentation.state.getSegmentation(id), view);
  const a = request(left);
  const b = request(third);
  third.setViewState({ dimensionGroupNumber: 20 });
  const wide = await a;
  expect(await b).toBeUndefined();
  expect(compute).toHaveBeenCalledTimes(1);

  left.setViewState({ dimensionGroupNumber: 20 });
  const first = request(left);
  const second = request(third);
  left.setViewState({ dimensionGroupNumber: 10 });
  expect(await first).toBeUndefined();
  const narrow = await second;
  expect(shape(narrow.geometryIds.get(1)).maxX).toBeLessThan(
    shape(wide.geometryIds.get(1)).maxX
  );
  expect(await request(left)).toBe(wide);
  expect(await request(third)).toBe(narrow);
  expect(compute).toHaveBeenCalledTimes(3);
}, 18000);

test('keeps groups 10 and 20 separate and shares only identical conversions', async () => {
  const { compute, left, right, third, edit } = await dynamicStudy();
  const display = (viewport: PlanarViewport) =>
    segmentation.get(id).display.forViewport(viewport);
  for (const vp of [left, right, third]) display(vp).setRepresentation(Surface);
  await wait(() => expect(compute).toHaveBeenCalledTimes(2));
  const results = new Map<number, string>();
  for (const [i, call] of compute.mock.calls.entries()) {
    const group = utilities.getViewportDimensionGroup(call[1].viewport);
    const data = await compute.mock.results[i].value;
    results.set(group, data.geometryIds.get(1));
  }
  const a = results.get(10),
    b = results.get(20);
  expect(shape(a).maxX).toBeGreaterThan(shape(b).maxX);
  expect(surface()).toBeUndefined();
  display(left).setRepresentation(Labelmap);
  await tick();
  expect(await edit(left, 8)).toBe(true);
  await wait(() => expect(compute).toHaveBeenCalledTimes(3));
  const edited = (await compute.mock.results[2].value).geometryIds.get(1);
  expect(
    utilities.getViewportDimensionGroup(compute.mock.calls[2][1].viewport)
  ).toBe(10);
  expect(cache.getGeometry(a)).toBeUndefined();
  expect(shape(edited).maxX).toBeGreaterThan(shape(b).maxX);
  display(left).setRepresentation(Surface);
  await tick();
  expect(compute).toHaveBeenCalledTimes(3);
  expect(
    [left, right, third].map((vp) => utilities.getViewportDimensionGroup(vp))
  ).toEqual([10, 20, 10]);
}, 18000);
