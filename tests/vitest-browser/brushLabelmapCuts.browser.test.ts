import { afterEach, expect, test, vi } from 'vitest';
import {
  cache,
  Enums as Core,
  eventTarget,
  type PlanarViewport,
  type Types,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  BrushTool,
  context,
  Enums,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement as down,
  dispatchMouseMoveOnDocument as move,
  dispatchMouseUpOnDocument as up,
  setupTools,
  type ToolsContext,
} from './harness/tools';
import { renderAndWait } from './harness/createPlanarViewport';

// A different image at the input of a slice actor means another cut and
// texture upload. Count changes of image, independent of frame rate.
const { Labelmap } = Enums.SegmentationRepresentations;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
let ctx: ToolsContext;
const peers: HTMLDivElement[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  history.clear();
  ctx?.cleanup();
  peers.splice(0).forEach((element) => element.remove());
});

function cut(view: PlanarViewport, id: string) {
  const entry = view
    .getActors()
    .find((a) => a.representationUID?.startsWith(id + '-Labelmap-'));
  return entry?.actor.getMapper().getInputData();
}

async function open(
  storage: Core.VoxelManagerEnum,
  { split = false, count = 2 } = {}
) {
  ctx = await setupTools({
    tools: [BrushTool],
    viewport: {
      renderMode: 'vtkGpuVolumeSlice',
      width: 256,
      height: 256,
      stack: { rows: 64, columns: 64, sliceCount: 15, barWidth: 0 },
    },
  });
  const { viewport, element, toolGroup, toolGroupId } = ctx;
  await viewport.setImageIdIndex(7);
  const ids = [
    'painted',
    'other',
    ...Array.from({ length: count - 2 }, (_, i) => 'spare-' + i),
  ];
  const masks = ids.map((id) => {
    const volume = volumeLoader.createAndCacheDerivedLabelmapVolume(
      viewport.getVolumeId(),
      {
        volumeId: id,
        voxelRepresentation: storage,
      }
    );
    if (split && id === 'painted') {
      for (let y = 30; y < 35; y++)
        for (let x = 45; x < 50; x++) volume.voxelManager.setAtIJK(x, y, 7, 2);
    }
    segmentation.addSegmentations([
      {
        segmentationId: id,
        segments: {
          1: { color: id === 'painted' ? [255, 0, 0] : [0, 255, 0] },
          ...(split && id === 'painted' ? { 2: { color: [0, 0, 255] } } : {}),
        },
        representation: { type: Labelmap, data: { volumeId: id } },
      },
    ]);
    if (split && id === 'painted')
      segmentation.helpers.moveSegmentToPrivateLabelmap(id, 2);
    const mask = segmentation.get(id);
    mask.display.setStyle(
      { renderFill: true, fillAlpha: 1, renderOutline: false },
      Labelmap
    );
    mask.display.forViewport(viewport).setVisible(true);
    return volume;
  });
  context.forViewport(viewport).configure({ activeSegmentationId: 'painted' });
  segmentation.segmentIndex.setActiveSegmentIndex('painted', 1);
  toolGroup.addToolInstance('brush', BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
  });
  toolGroup.setToolActive('brush', { bindings: [{ mouseButton: 1 }] });
  toolUtilities.segmentation.setBrushSizeForToolGroup(toolGroupId, 4);
  await expect.poll(() => ids.every((id) => !!cut(viewport, id))).toBe(true);
  await renderAndWait(element, viewport);
  history.clear();
  return { viewport, element, painted: masks[0], other: masks[1], ids };
}

function red(view: PlanarViewport, x: number, y: number) {
  const canvas = view.getCanvas();
  const scale = canvas.width / view.element.clientWidth;
  const [r, g, b] = canvas
    .getContext('2d')
    .getImageData(x * scale, y * scale, 1, 1).data;
  return r > 160 && g < 95 && b < 95;
}

function hasRed(view: PlanarViewport) {
  const canvas = view.getCanvas();
  const data = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height).data;
  for (let n = 0; n < data.length; n += 4) {
    if (data[n] - data[n + 1] > 120) return true;
  }
  return false;
}

async function startStroke() {
  const { element, viewport } = ctx;
  down(element, [46, 128], 1);
  move(element, [60, 128], 1);
  move(element, [76, 128], 1);
  await expect.poll(() => red(viewport, 68, 128)).toBe(true);
}

test.each([Core.VoxelManagerEnum.RLE, Core.VoxelManagerEnum.Volume])(
  'a live %s stroke leaves nine unrelated masks alone and commits only on release',
  async (storage) => {
    const { viewport, element, painted, other, ids } = await open(storage, {
      count: 10,
    });
    const hasPaint = (volume: typeof painted) =>
      Array.from(volume.voxelManager.getCompleteScalarDataArray()).some(
        Boolean
      );
    let changed = 0;
    const countChange = () => changed++;
    const event = Enums.Events.SEGMENTATION_DATA_MODIFIED;
    eventTarget.addEventListener(event, countChange);
    try {
      await startStroke();
      const others = ids.slice(1);
      const kept = others.map((id) => cut(viewport, id));
      for (const x of [112, 144, 180, 212]) {
        const previous = cut(viewport, 'painted');
        move(element, [x, 128], 1);
        await expect.poll(() => red(viewport, x, 128)).toBe(true);
        expect(cut(viewport, 'painted') !== previous).toBe(true);
        expect(others.filter((id, i) => cut(viewport, id) !== kept[i])).toEqual(
          []
        );
      }
      expect(hasPaint(painted)).toBe(false);
      expect(changed).toBe(0);
    } finally {
      up(element, [212, 128]);
      eventTarget.removeEventListener(event, countChange);
    }
    expect(changed).toBe(1);
    expect(hasPaint(painted)).toBe(true);
    expect(hasPaint(other)).toBe(false);
    expect(history.undo()).toBe(true);
    await expect.poll(() => red(viewport, 212, 128)).toBe(false);
    expect(hasPaint(painted)).toBe(false);
    expect(history.redo()).toBe(true);
    await expect.poll(() => red(viewport, 212, 128)).toBe(true);
  }
);

test('keeps a second layer until this same stroke takes voxels from it', async () => {
  const { viewport, element } = await open(Core.VoxelManagerEnum.RLE, {
    split: true,
  });
  const data =
    segmentation.state.getSegmentation('painted').representationData.Labelmap;
  const { labelmapId } = data.segmentBindings[2];
  const neighbor = () =>
    viewport
      .getActors()
      .find((a) => a.referencedId === labelmapId)
      ?.actor.getMapper()
      .getInputData();
  const count = () =>
    neighbor()?.getPointData().getScalars().getData().filter(Boolean).length;
  await expect.poll(count).toBe(25);
  await startStroke();
  const held = neighbor();
  move(element, [112, 128], 1);
  await expect.poll(() => red(viewport, 106, 128)).toBe(true);
  const unchanged = held === neighbor();
  move(element, [196, 128], 1);
  await expect.poll(count).toBe(0);
  up(element, [196, 128]);
  expect(unchanged).toBe(true);
  expect(history.undo()).toBe(true);
  await expect.poll(count).toBe(25);
  expect(history.redo()).toBe(true);
  await expect.poll(count).toBe(0);
});

async function peer(
  orientation: Core.OrientationAxis,
  slice?: number,
  renderBackend: 'cpu' | 'gpu' = Core.RenderBackends.GPU
) {
  const element = document.createElement('div');
  element.style.width = element.style.height = '256px';
  document.body.appendChild(element);
  peers.push(element);
  const viewportId = 'peer-' + peers.length;
  ctx.renderingEngine.enableElement({
    viewportId,
    type: Core.ViewportType.PLANAR,
    element,
    defaultOptions: { orientation },
  });
  const view = ctx.renderingEngine.getViewport<PlanarViewport>(viewportId);
  await view.setDisplaySets({
    displaySetId: ctx.displaySetId,
    options: {
      orientation,
      renderBackend,
      textureMode: '3d',
    },
  });
  if (slice !== undefined) await view.setImageIdIndex(slice);
  segmentation.get('painted').display.forViewport(view).setVisible(true);
  await expect.poll(() => !!cut(view, 'painted')).toBe(true);
  await renderAndWait(element, view);
  return view;
}

test('forty moves in ten viewports keep the second mask and paint every intersecting plane', async () => {
  const { viewport, element } = await open(Core.VoxelManagerEnum.RLE);
  const { ACQUISITION, SAGITTAL, CORONAL } = Core.OrientationAxis;
  const views = [viewport];
  for (const orientation of [
    SAGITTAL,
    CORONAL,
    ACQUISITION,
    SAGITTAL,
    CORONAL,
    ACQUISITION,
    SAGITTAL,
    CORONAL,
  ])
    views.push(await peer(orientation, orientation === ACQUISITION ? 7 : 32));
  const projection = await peer(CORONAL);
  for (const view of [...views.slice(1), projection]) {
    segmentation.get('other').display.forViewport(view).setVisible(true);
  }
  projection.setDisplaySetAppearance({
    slabThickness: 9,
    blendMode: Core.BlendModes.MAXIMUM_INTENSITY_BLEND,
  });
  await expect
    .poll(() => projection.getRenderPlan().map(({ slab }) => slab))
    .toEqual([9, 9, 9]);
  await expect
    .poll(() => views.every((view) => !!cut(view, 'other')))
    .toBe(true);
  await startStroke();
  const kept = views.map((view) => cut(view, 'other'));
  const replaced = new Set<string>();
  try {
    for (let x = 80; x <= 236; x += 4) {
      const before = cut(viewport, 'painted');
      move(element, [x, 128], 1);
      await expect
        .poll(() => cut(viewport, 'painted') !== before, { interval: 5 })
        .toBe(true);
      views.forEach((view, i) => {
        if (cut(view, 'other') !== kept[i]) replaced.add(view.id);
      });
    }
    // A reduction in work must not come from losing the live edit.
    expect(red(viewport, 235, 128)).toBe(true);
    await expect
      .poll(() =>
        views
          .filter(
            (view) =>
              !cut(view, 'painted')
                .getPointData()
                .getScalars()
                .getData()
                .some(Boolean)
          )
          .map((view) => [view.id, view.getCurrentImageIdIndex()])
      )
      .toEqual([]);
  } finally {
    up(element, [236, 128]);
  }
  // The tenth view is a projection. It updates when the pointer rests.
  await expect.poll(() => hasRed(projection)).toBe(true);
  expect(history.undo()).toBe(true);
  await expect.poll(() => hasRed(projection)).toBe(false);
  expect([...replaced]).toEqual([]);
});

test('a CPU side view shows a GPU stroke without expanding or scanning unmarked images', async () => {
  const { element, painted } = await open(Core.VoxelManagerEnum.RLE);
  const side = await peer(
    Core.OrientationAxis.SAGITTAL,
    undefined,
    Core.RenderBackends.CPU
  );
  expect(side.getRenderPlan()[1]?.draw).toBe('canvas');
  const visible = () => hasRed(side);
  await startStroke();
  expect(visible()).toBe(false);
  const runs = cache.getImage(painted.imageIds[2]).voxelManager
    .map as Types.RLEVoxelMap<number>;
  const reads = vi.spyOn(runs, 'get');
  const frames = vi.spyOn(runs, 'updateScalarData');
  try {
    move(element, [130, 128], 1);
    await expect.poll(visible).toBe(true);
    expect(reads).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
  } finally {
    up(element, [130, 128]);
  }
  expect(history.undo()).toBe(true);
  await expect.poll(visible).toBe(false);
  expect(history.redo()).toBe(true);
  await expect.poll(visible).toBe(true);
});

test('linked views redraw when the stroke reaches their plane and show it after scrolling', async () => {
  const { viewport, element } = await open(Core.VoxelManagerEnum.RLE);
  const axial = await peer(Core.OrientationAxis.ACQUISITION, 11);
  const sagittal = await peer(Core.OrientationAxis.SAGITTAL);
  const visible = (view: PlanarViewport) =>
    cut(view, 'painted').getPointData().getScalars().getData().some(Boolean);
  await startStroke();
  expect(visible(axial)).toBe(false);
  expect(visible(sagittal)).toBe(false);
  const far = cut(axial, 'painted');
  const beside = cut(sagittal, 'painted');
  let draws = 0;
  const count = () => draws++;
  for (const view of [sagittal, axial])
    view.element.addEventListener(Core.Events.IMAGE_RENDERED, count);
  move(element, [107, 128], 1);
  await expect.poll(() => red(viewport, 108, 128)).toBe(true);
  const missedBoth = {
    axial: cut(axial, 'painted') === far,
    sagittal: cut(sagittal, 'painted') === beside,
    draws,
  };
  for (const view of [sagittal, axial])
    view.element.removeEventListener(Core.Events.IMAGE_RENDERED, count);

  // The first of these moves crosses the sagittal view. Both can land
  // before a single animation frame.
  move(element, [130, 128], 1);
  move(element, [172, 128], 1);
  await expect.poll(() => visible(sagittal)).toBe(true);
  const stillFar = cut(axial, 'painted') === far;
  await axial.setImageIdIndex(7);
  await expect.poll(() => visible(axial)).toBe(true);
  up(element, [172, 128]);
  expect(missedBoth).toEqual({ axial: true, sagittal: true, draws: 0 });
  expect(stillFar).toBe(true);
  expect(history.undo()).toBe(true);
  await expect
    .poll(() => [visible(axial), visible(sagittal)])
    .toEqual([false, false]);
  expect(history.redo()).toBe(true);
  await expect
    .poll(() => [visible(axial), visible(sagittal)])
    .toEqual([true, true]);
});

test('repaints a resampled plane without replacing an unrelated cut, then honors an external edit', async () => {
  const { element, other } = await open(Core.VoxelManagerEnum.RLE);
  const view = await peer(Core.OrientationAxis.ACQUISITION, 7);
  segmentation.get('other').display.forViewport(view).setVisible(true);
  view.setOrientation({
    viewPlaneNormal: [0.5, 0, Math.sqrt(3) / 2],
    viewUp: [0, -1, 0],
  });
  await renderAndWait(view.element, view);
  await expect.poll(() => view.getRenderPlan()[1]?.reslice).toBe('resample');
  const visible = (id: string) =>
    cut(view, id)?.getPointData().getScalars().getData().some(Boolean);
  await startStroke();
  await expect.poll(() => visible('other')).toBe(false);
  expect(visible('painted')).toBe(false);
  const otherInput = cut(view, 'other');
  move(element, [130, 128], 1);
  await expect.poll(() => visible('painted')).toBe(true);
  const same = cut(view, 'other') === otherInput;
  // A full invalidation and a narrower draft can arrive before one draw.
  for (let j = 14; j < 19; j++)
    for (let i = 30; i < 35; i++) other.voxelManager.setAtIJK(i, j, 7, 1);
  segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
    'other',
    [7]
  );
  move(element, [170, 128], 1);
  await expect.poll(() => visible('other')).toBe(true);
  up(element, [170, 128]);
  expect(same).toBe(true);
  expect(history.undo()).toBe(true);
  await expect.poll(() => visible('painted')).toBe(false);
  expect(visible('other')).toBe(true);
});
