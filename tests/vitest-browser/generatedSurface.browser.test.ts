import { afterEach, expect, test, vi } from 'vitest';
import {
  cache,
  geometryLoader,
  volumeLoader,
  imageLoader,
  utilities,
  Enums as CoreEnums,
  type PlanarViewport,
  type VolumeViewport3D,
  type Types,
} from '@cornerstonejs/core';
import { getSurfaceActorEntry } from '../../packages/tools/src/stateManagement/segmentation/helpers/getSegmentationActor';
import {
  annotation,
  context,
  Enums,
  segmentation,
  unload,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import * as polySeg from '../../packages/polymorphic-segmentation/src';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import { generatedSurfaceFor } from '../../packages/tools/src/stateManagement/segmentation/generatedSurfaces';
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

function addVolume(width = 12) {
  volumeLoader.createLocalVolume(id, {
    scalarData: block(width),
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
}

function addMask() {
  addVolume();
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
  return { compute, left, right, third, edit, volume: study.volume };
}

test('shared cine keeps both phase meshes until a real edit, eviction or unload', async () => {
  const { compute, left, right, third, edit, volume } = await dynamicStudy();
  const added = vi.spyOn(cache, 'incrementGeometryCacheSize');
  const freed = vi.spyOn(cache, 'decrementGeometryCacheSize');
  cleanup.push(() => {
    added.mockRestore();
    freed.mockRestore();
  });
  const total = (calls: [number][]) =>
    calls.reduce((n, [bytes]) => n + bytes, 0);
  const retained = () => total(added.mock.calls) - total(freed.mock.calls);
  const get = (viewport: PlanarViewport) =>
    generatedSurfaceFor(segmentation.state.getSegmentation(id), viewport);
  const [a, b] = await Promise.all([get(left), get(right)]);
  const aKey = a.geometryIds.get(1),
    bKey = b.geometryIds.get(1);
  const both =
    cache.getGeometry(aKey).sizeInBytes + cache.getGeometry(bKey).sizeInBytes;
  expect(both).toBeGreaterThan(0);
  expect(retained()).toBe(both);
  // A rapid cine in one pane and two fixed peers should use two meshes,
  // even when the shared volume's default group also changes.
  for (let frame = 0; frame < 30; frame++) {
    const phase = frame % 2 ? 10 : 20;
    volume.dimensionGroupNumber = phase;
    third.setViewState({ dimensionGroupNumber: phase });
    expect(await get(third)).toBe(phase === 10 ? a : b);
  }
  expect(retained()).toBe(both);
  expect(added).toHaveBeenCalledTimes(2);
  expect(cache.getGeometry(aKey)).toBeDefined();
  expect(cache.getGeometry(bKey)).toBeDefined();
  expect(await get(left)).toBe(a);
  expect(await get(right)).toBe(b);
  expect(compute).toHaveBeenCalledTimes(2);
  expect(await edit(left, 8)).toBe(true);
  expect(cache.getGeometry(aKey)).toBeUndefined();
  expect(await get(right)).toBe(b);
  const updated = await get(left);
  expect(compute).toHaveBeenCalledTimes(3);
  cache.removeGeometryLoadObject(bKey);
  expect(retained()).toBe(
    cache.getGeometry(updated.geometryIds.get(1)).sizeInBytes
  );
  const reloaded = await get(right);
  expect(compute).toHaveBeenCalledTimes(4);
  expect(reloaded).not.toBe(b);
  expect(await get(left)).toBe(updated);
  unload({ segmentationId: id });
  expect(retained()).toBe(0);
  for (const mesh of [a, b, updated, reloaded])
    expect(cache.getGeometry(mesh.geometryIds.get(1))).toBeUndefined();
}, 18000);

test('reordering, naming or adding an empty segment reuses the generated mesh', async () => {
  const { compute } = await start();
  const first = surface();
  const request = () =>
    generatedSurfaceFor(segmentation.state.getSegmentation(id), ctx.viewport);
  const change = (payload) =>
    segmentation.updateSegmentations([{ segmentationId: id, payload }]);
  expect(change({ segments: { 2: { label: 'Empty' } } })).toBe(true);
  expect((await request()).geometryIds.get(1)).toBe(first);
  expect(change({ segmentOrder: [2, 1] })).toBe(true);
  expect(change({ segments: { 1: { label: 'Renamed' } } })).toBe(true);
  expect((await request()).geometryIds.get(1)).toBe(first);
  expect(compute).toHaveBeenCalledTimes(1);
  const mask = segmentation.state.getSegmentation(id);
  const data = utilities.deepClone(mask.representationData.Labelmap);
  const bindings = data.segmentBindings;
  [bindings[1], bindings[2]] = [bindings[2], bindings[1]];
  expect(
    change({
      representationData: { ...mask.representationData, Labelmap: data },
    })
  ).toBe(true);
  const replaced = await request();
  expect(replaced.geometryIds.has(1)).toBe(false);
  expect(replaced.geometryIds.get(2)).toBeDefined();
  expect(compute).toHaveBeenCalledTimes(2);
}, 18000);

test.each(['edit', 'hide', 'reset', 'unload', 'reuse', 'destroy'])(
  'a queued 3D replacement respects a later %s',
  async (action) => {
    const { local } = await start();
    local.setRepresentation(Labelmap);
    enable('queue', CoreEnums.ViewportType.VOLUME_3D);
    const three = ctx.renderingEngine.getViewport<VolumeViewport3D>('queue');
    const display = segmentation.get(id).display.forViewport(three);
    display.setRepresentation(Surface);
    const actors = () =>
      three
        .getActors()
        .filter((row) => row.representationUID)
        .map((row) => row.referencedId);
    const first = surface();
    await wait(() => expect(actors()).toEqual([first]));
    three.setViewState({ parallelScale: 29 });
    let unblock: () => void;
    const hold = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    // Block the real viewport queue, leaving the segmentation renderer in progress.
    const queued = three['queueAddDisplaySet']('block', () => hold);
    const add = vi.spyOn(three, 'addDisplaySet');
    const mounted: string[] = [];
    three.element.addEventListener(CoreEnums.Events.DISPLAY_SETS_CHANGED, () =>
      mounted.push(...actors())
    );
    let old: string;
    try {
      expect(await segmentation.editSegmentMask(target, () => block(7))).toBe(
        true
      );
      await wait(() => expect(add).toHaveBeenCalled());
      old = add.mock.calls[0][0] as string;
      expect(old).not.toBe(first);
      if (action === 'edit')
        expect(await segmentation.editSegmentMask(target, () => block(5))).toBe(
          true
        );
      if (action === 'hide') display.setVisible(false);
      // Back to the source type, a labelmap, which a 3D viewport does not
      // draw: the replacement surface is no longer wanted there.
      if (action === 'reset') display.resetRepresentation();
      if (action === 'destroy') ctx.renderingEngine.disableElement('queue');
      if (action === 'reuse' || action === 'unload') {
        unload({ segmentationId: id });
        if (action === 'reuse') {
          segmentation.addSegmentations([
            {
              segmentationId: id,
              segments: { 1: { label: 'Replacement' } },
              representation: { type: Labelmap, data: { volumeId: id } },
            },
          ]);
          segmentation
            .get(id)
            .display.forViewport(three)
            .setRepresentation(Surface);
        }
      }
      await tick();
      expect(add).toHaveBeenCalledTimes(1);
    } finally {
      unblock();
    }
    await queued;
    await Promise.all(add.mock.results.map((r) => r.value));
    await tick();
    expect(mounted).not.toContain(old);
    if (action === 'destroy') return;
    if (action === 'edit' || action === 'reuse') {
      await wait(() => {
        expect(surface()).toBeDefined();
        expect(actors()).toEqual([surface()]);
      });
      expect(cache.getGeometry(old)).toBeUndefined();
      if (action === 'edit')
        expect(three.getViewState().parallelScale).toBeCloseTo(29);
    } else {
      await wait(() => expect(actors()).not.toContain(first));
      expect(actors()).not.toContain(old);
    }
  },
  18000
);

test('a queued surface cannot mount on a different phase or retire a peer mesh', async () => {
  const { left, right } = await dynamicStudy();
  const get = (viewport: PlanarViewport) =>
    generatedSurfaceFor(segmentation.state.getSegmentation(id), viewport);
  const [a, b] = await Promise.all([get(left), get(right)]);
  const key10 = a.geometryIds.get(1),
    key20 = b.geometryIds.get(1);
  enable('dynamic-3d', CoreEnums.ViewportType.VOLUME_3D);
  const three = ctx.renderingEngine.getViewport<VolumeViewport3D>('dynamic-3d');
  three.setViewState({ dimensionGroupNumber: 10 });
  let unblock: () => void;
  const hold = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const queue = three['queueAddDisplaySet']('block', () => hold);
  const add = vi.spyOn(three, 'addDisplaySet');
  const actors = () =>
    three
      .getActors()
      .filter((item) => item.representationUID)
      .map((item) => item.referencedId);
  const mounted: string[] = [];
  three.element.addEventListener(CoreEnums.Events.DISPLAY_SETS_CHANGED, () =>
    mounted.push(...actors())
  );
  try {
    segmentation.get(id).display.forViewport(three).setRepresentation(Surface);
    await wait(() => expect(add.mock.calls[0]?.[0]).toBe(key10));
    three.setViewState({ dimensionGroupNumber: 20 });
  } finally {
    unblock();
  }
  await queue;
  await wait(() =>
    expect({
      phase: three.getViewState().dimensionGroupNumber,
      actors: actors(),
    }).toEqual({ phase: 20, actors: [key20] })
  );
  expect(mounted).not.toContain(key10);
  expect(cache.getGeometry(key10)).toBeDefined();
  expect(await get(left)).toBe(a);
}, 18000);

test.each(['before', 'after'])(
  'contour edits and undo update the mesh and plane cut with an empty derived mask added %s conversion',
  async (order) => {
    const compute = await init();
    addVolume(0);
    const frame = ctx.viewport.getFrameOfReferenceUID();
    const color: Types.Point3 = [255, 0, 0];
    const square = (z: number, lo: number, hi: number): Types.Point3[] => [
      [lo, lo, z],
      [hi, lo, z],
      [hi, hi, z],
      [lo, hi, z],
    ];
    const geometryId = 'contour-input';
    await geometryLoader.createAndCacheGeometry(geometryId, {
      type: CoreEnums.GeometryType.CONTOUR,
      geometryData: {
        id: geometryId,
        frameOfReferenceUID: frame,
        color,
        segmentIndex: 1,
        data: [2, 5, 8].map((z) => ({
          points: square(z, 10, 46),
          type: CoreEnums.ContourType.CLOSED_PLANAR,
          color,
          segmentIndex: 1,
        })),
      },
    });
    segmentation.addSegmentations([
      {
        segmentationId: id,
        segments: { 1: { label: 'Outer' } },
        representation: {
          type: Enums.SegmentationRepresentations.Contour,
          data: { geometryIds: [geometryId] },
        },
      },
    ]);
    const addDerived = () =>
      segmentation.addRepresentationData({
        segmentationId: id,
        type: Labelmap,
        data: { volumeId: id },
      });
    if (order === 'before') expect(addDerived()).toBe(true);
    const v = ctx.viewport;
    v.setViewReference({
      ...v.getViewReference(),
      cameraFocalPoint: [32, 32, 5],
    });
    const cut = () =>
      getSurfaceActorEntry(v, id, 1)
        ?.actor.getMapper()
        .getInputData()
        ?.getNumberOfPoints();
    segmentation.get(id).display.forViewport(v).setRepresentation(Surface);
    await wait(() => expect(surface()).toBeDefined());
    await wait(() => expect(cut()).toBeGreaterThan(0));
    const initial = surface(),
      initialShape = shape(initial),
      initialCut = cut();
    if (order === 'after') expect(addDerived()).toBe(true);
    const ring = annotation.state.getAllAnnotations().find((a) => {
      const { segmentation, contour } =
        a.data as ToolTypes.ContourSegmentationAnnotation['data'];
      return (
        segmentation?.segmentationId === id && contour.polyline[0][2] === 5
      );
    });
    expect(
      annotation.get(ring.annotationUID).contour.addHole(square(5, 20, 35))
    ).toBeTruthy();
    await wait(() => {
      expect(surface()).toBeDefined();
      expect(surface()).not.toBe(initial);
    });
    const edited = surface();
    expect(shape(edited)).not.toEqual(initialShape);
    await wait(() => expect(cut()).toBeGreaterThan(initialCut));
    expect(history.undo()).toBe(true);
    await wait(() => {
      expect(surface()).toBeDefined();
      expect(surface()).not.toBe(edited);
      expect(cut()).toBe(initialCut);
    });
    expect(shape(surface())).toEqual(initialShape);
    expect(cache.getGeometry(edited)).toBeUndefined();
    expect(compute).toHaveBeenCalledTimes(3);
  },
  24000
);

test('a shared conversion follows its original group even when either pane changes groups in flight', async () => {
  const { compute, left, third } = await dynamicStudy();
  const request = (view: PlanarViewport) =>
    generatedSurfaceFor(segmentation.state.getSegmentation(id), view);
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

test.each(['edit', 'reopen'])(
  'a stalled conversion cannot block a later %s',
  async (action) => {
    const compute = await init();
    let finish: () => void;
    const stalled = new Promise<void>((resolve) => {
      finish = resolve;
    });
    compute.mockImplementationOnce(async (...args) => {
      await stalled;
      return polySeg.computeSurfaceData(...args);
    });
    addMask();
    segmentation
      .get(id)
      .display.forViewport(ctx.viewport)
      .setRepresentation(Labelmap);
    const open = (name: string) => {
      enable(name, CoreEnums.ViewportType.VOLUME_3D);
      const pane = ctx.renderingEngine.getViewport<VolumeViewport3D>(name);
      segmentation.get(id).display.forViewport(pane).setRepresentation(Surface);
      return pane;
    };
    let pane = open('stalled');
    await wait(() => expect(compute).toHaveBeenCalledTimes(1));
    if (action === 'edit') {
      expect(await segmentation.editSegmentMask(target, () => block(5))).toBe(
        true
      );
    } else {
      ctx.renderingEngine.disableElement('stalled');
      pane = open('replacement');
    }
    const actors = () =>
      pane
        .getActors()
        .filter((row) => row.representationUID)
        .map((row) => row.referencedId);
    try {
      await wait(() => {
        expect(surface()).toBeDefined();
        expect(actors()).toEqual([surface()]);
      });
      expect(compute).toHaveBeenCalledTimes(2);
    } finally {
      finish();
    }
    const current = surface();
    await Promise.allSettled([compute.mock.results[0].value]);
    await tick();
    expect(surface()).toBe(current);
    expect(actors()).toEqual([current]);
  },
  18000
);
